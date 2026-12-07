-- 0026: Canonical effective refund consumption (Phase 2 / F3).
-- Defect: reserve used GREATEST(processed ledger, legacy refunded_inr) + in-flight, but finalize and
-- webhook computed payment_status from processed ledger sums only, so a legacy floor could be exceeded
-- while status stayed 'partially_refunded' (e.g. legacy 500 + ledger 200, then +500 => refunded_inr 1000, status partial).
-- Fix: ONE definition, refund_effective_consumed_sub(), reused by reserve, finalize and webhook.
-- It is a conservative CAP-PROTECTION floor, not a claim about who owns a legacy amount (see 0025 fence/review).
-- Amounts are not modified by this migration; no data is touched. Function bodies below are the 0025-state
-- definitions with only the marked consumption/status expressions replaced. Analytics read orders.refunded_inr /
-- payment_status, which are now written consistently, so get_admin_analytics is unchanged.
CREATE OR REPLACE FUNCTION public.refund_effective_consumed_sub(
  p_refunded_inr numeric, p_total_inr numeric, p_total_sub bigint, p_ledger_sub bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public, pg_temp AS $f$
  SELECT GREATEST(
    COALESCE(p_ledger_sub, 0),
    CASE WHEN COALESCE(p_refunded_inr, 0) > 0 AND COALESCE(p_total_inr, 0) > 0 AND COALESCE(p_total_sub, 0) > 0
         THEN LEAST(p_total_sub, ROUND((p_refunded_inr / p_total_inr) * p_total_sub)::bigint) ELSE 0 END)
$f$;
REVOKE ALL ON FUNCTION public.refund_effective_consumed_sub(numeric, numeric, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_effective_consumed_sub(numeric, numeric, bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_order_refund_atomic(p_order_number text, p_provider text, p_amount_inr numeric, p_refund_currency text, p_refund_amount_subunits bigint, p_idempotency_key text DEFAULT NULL::text, p_reason text DEFAULT ''::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(ok boolean, code text, was_duplicate boolean, refund_id uuid, status text, gateway_refund_id text, refund_currency text, refund_amount_subunits bigint, amount_inr numeric, already_reserved_subunits bigint, order_total_subunits bigint, order_payment_status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing public.order_refunds%ROWTYPE;
  v_idem text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_req_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_order_currency text;
  v_captured_currency text;
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_inflight_sub bigint := 0;
  v_pr_processed_sub bigint := 0;
  v_pr_inflight_sub bigint := 0;
  v_legacy_sub bigint := 0;
  v_effective_reserved bigint := 0;
  v_inserted_id uuid;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_reason text := left(COALESCE(trim(p_reason), ''), 500);
  v_amount_inr numeric(12, 2) := ROUND(GREATEST(COALESCE(p_amount_inr, 0), 0)::numeric, 2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_req_currency, 0::bigint, 0::numeric, 0::bigint, 0::bigint, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT UPPER(NULLIF(trim(p.currency), ''))
  INTO v_captured_currency
  FROM public.payments p
  WHERE p.order_number = v_order.order_number
    AND p.status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
  ORDER BY p.captured_at DESC NULLS LAST, p.updated_at DESC NULLS LAST, p.created_at DESC NULLS LAST
  LIMIT 1;

  IF v_req_currency <> v_order_currency
     OR (v_captured_currency IS NOT NULL AND v_req_currency <> v_captured_currency) THEN
    RETURN QUERY SELECT
      false, 'REFUND_CURRENCY_MISMATCH'::text, false, NULL::uuid, NULL::text, NULL::text,
      COALESCE(v_captured_currency, v_order_currency), 0::bigint, 0::numeric, 0::bigint, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT r.* INTO v_existing
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.idempotency_key = v_idem
      AND r.status <> 'merged'
    FOR UPDATE;

    IF FOUND THEN
      IF COALESCE(v_existing.refund_amount_subunits, 0) <> COALESCE(p_refund_amount_subunits, 0)
         OR UPPER(COALESCE(v_existing.refund_currency, v_order_currency)) <> v_req_currency THEN
        RETURN QUERY SELECT
          false, 'IDEMPOTENCY_CONFLICT'::text, false, v_existing.id, v_existing.status,
          v_existing.gateway_refund_id, UPPER(COALESCE(v_existing.refund_currency, v_order_currency)),
          COALESCE(v_existing.refund_amount_subunits, 0::bigint), COALESCE(v_existing.amount_inr, 0::numeric),
          0::bigint, v_order_total_sub, v_order.payment_status;
        RETURN;
      END IF;

      RETURN QUERY SELECT
        true, 'IDEMPOTENT_REPLAY'::text, true, v_existing.id, v_existing.status,
        v_existing.gateway_refund_id, UPPER(COALESCE(v_existing.refund_currency, v_order_currency)),
        COALESCE(v_existing.refund_amount_subunits, 0::bigint), COALESCE(v_existing.amount_inr, 0::numeric),
        0::bigint, v_order_total_sub, v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  -- Separate settled ('processed') vs in-flight ('pending', 'unknown') rows cleanly
  SELECT
    COALESCE(SUM(
      CASE
        WHEN r.status = 'processed'
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(
      CASE
        WHEN r.status IN ('pending', 'unknown')
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint
  INTO v_processed_sub, v_inflight_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown');

  -- Include non-duplicated cumulative tiny-positive provider refunds
  SELECT
    COALESCE(SUM(CASE WHEN pl.status = 'processed' AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint,
    COALESCE(SUM(CASE WHEN pl.status IN ('pending', 'unknown') AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint
  INTO v_pr_processed_sub, v_pr_inflight_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status IN ('processed', 'pending', 'unknown')
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_processed_sub := v_processed_sub + v_pr_processed_sub;
  v_inflight_sub := v_inflight_sub + v_pr_inflight_sub;

  IF COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 AND v_order_total_sub > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  -- Authoritative cumulative floor: never let small ledger rows mask higher legacy refunded_inr,
  -- and always count active in-flight reservations on top of settled balance.
  v_effective_reserved := public.refund_effective_consumed_sub(v_order.refunded_inr, v_order.total_inr, v_order_total_sub, v_processed_sub) + v_inflight_sub;

  IF v_order.payment_status = 'refunded'
     OR (v_order_total_sub > 0 AND v_effective_reserved >= v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'ALREADY_REFUNDED'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF COALESCE(p_refund_amount_subunits, 0) <= 0
     OR v_amount_inr <= 0
     OR (v_order_total_sub > 0 AND (v_effective_reserved + p_refund_amount_subunits) > v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'EXCEEDS_REFUNDABLE_BALANCE'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  INSERT INTO public.order_refunds (
    order_number,
    provider,
    gateway_refund_id,
    amount_inr,
    refund_currency,
    refund_amount_subunits,
    idempotency_key,
    reason,
    status,
    actor_user_id,
    raw_meta,
    created_at,
    updated_at
  )
  VALUES (
    v_order.order_number,
    v_provider,
    NULL,
    v_amount_inr,
    v_req_currency,
    p_refund_amount_subunits,
    v_idem,
    v_reason,
    'pending',
    p_actor_user_id,
    jsonb_build_object('reservedAt', now()),
    now(),
    now()
  )
  RETURNING id INTO v_inserted_id;

  RETURN QUERY SELECT
    true, 'RESERVED'::text, false, v_inserted_id, 'pending'::text, NULL::text,
    v_req_currency, p_refund_amount_subunits, v_amount_inr,
    v_effective_reserved + p_refund_amount_subunits, v_order_total_sub, v_order.payment_status;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic(p_refund_id uuid, p_order_number text, p_status text, p_gateway_refund_id text DEFAULT NULL::text, p_error_message text DEFAULT NULL::text, p_raw_meta jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(ok boolean, code text, status text, cumulative_refunded_subunits bigint, cumulative_refunded_inr numeric, order_payment_status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_post_processed_sub bigint := 0;
  v_post_processed_inr numeric := 0;
  v_pr_post_sub bigint := 0;
  v_delta_inr numeric := 0;
  v_residual_gap numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
  v_eff_sub bigint;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_conflict_code text;
  v_owning_order text;
  v_owning_id uuid;
BEGIN
  IF v_next_status NOT IN ('processed', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'INVALID_REFUND_FINALIZE_STATUS:%', v_next_status;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::text, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_prev_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
    AND r.status <> 'merged'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false,
      'REFUND_NOT_FOUND'::text,
      NULL::text,
      0::bigint,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_pre_processed_sub, v_pre_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- Cross-order / duplicate gateway_refund_id pre-check across both ledgers
  IF v_gw_refund_id IS NOT NULL THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;

    IF FOUND THEN
      v_owning_order := v_gw_conflict.order_number;
      v_owning_id := v_gw_conflict.id;
    ELSE
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE pl.provider = v_refund.provider
        AND pl.gateway_refund_id = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;
      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
      END IF;
    END IF;

    IF v_owning_order IS NOT NULL THEN
      v_conflict_code := CASE
        WHEN v_owning_order <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
      IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
        -- Immediately release losing non-terminal reservation so balance is never stuck pending
        IF v_refund.status IN ('pending', 'unknown') THEN
          UPDATE public.order_refunds r
          SET
            status = 'failed',
            error_message = left(
              'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: Gateway refund ID ' || v_gw_refund_id || ' belongs to order ' || v_owning_order,
              500
            ),
            raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object(
              'conflictCode', 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              'owningOrderNumber', v_owning_order,
              'owningRefundId', v_owning_id,
              'releasedAt', now()
            ),
            updated_at = now()
          WHERE r.id = v_refund.id;
        END IF;

        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_owning_order,
          LOWER(COALESCE(v_refund.provider, 'razorpay')),
          v_gw_refund_id,
          v_refund.id,
          UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
          v_refund.refund_amount_subunits,
          jsonb_build_object(
            'source', 'finalize_order_refund_atomic',
            'owningOrderNumber', v_owning_order,
            'owningRefundId', v_owning_id,
            'targetStatus', v_next_status,
            'reservationReleased', (v_refund.status IN ('pending', 'unknown'))
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
      RETURN QUERY SELECT
        false,
        v_conflict_code,
        CASE WHEN v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_refund.status IN ('pending', 'unknown') THEN 'failed'::text ELSE v_conflict_code END,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  IF v_refund.status = 'processed' THEN
    IF v_next_status <> 'processed' THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.status,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    IF v_gw_refund_id IS NOT NULL AND v_refund.gateway_refund_id IS NULL THEN
      BEGIN
        UPDATE public.order_refunds r
        SET
          gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
          raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
          updated_at = now()
        WHERE r.id = v_refund.id;
      EXCEPTION WHEN unique_violation THEN
        SELECT r.* INTO v_gw_conflict
        FROM public.order_refunds r
        WHERE r.provider = v_refund.provider
          AND r.gateway_refund_id = v_gw_refund_id
          AND r.id <> v_refund.id
          AND r.status <> 'merged'
        LIMIT 1;
        v_conflict_code := CASE
          WHEN FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
          ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
        END;
        IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
          INSERT INTO public.financial_reconciliation_records (
            dedup_key, record_type, status, order_number, related_order_number,
            provider, gateway_refund_id, refund_id, currency, minor_units, details
          )
          VALUES (
            'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
            'cross_order_refund_conflict',
            'open',
            v_order.order_number,
            v_gw_conflict.order_number,
            LOWER(COALESCE(v_refund.provider, 'razorpay')),
            v_gw_refund_id,
            v_refund.id,
            UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
            v_refund.refund_amount_subunits,
            jsonb_build_object(
              'source', 'finalize_order_refund_atomic_unique_violation',
              'owningOrderNumber', v_gw_conflict.order_number,
              'owningRefundId', v_gw_conflict.id
            )
          )
          ON CONFLICT (dedup_key) DO NOTHING;
        END IF;
        RETURN QUERY SELECT
          false,
          v_conflict_code,
          v_conflict_code,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END;
    ELSE
      UPDATE public.order_refunds r
      SET
        raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
        updated_at = now()
      WHERE r.id = v_refund.id;
    END IF;

    RETURN QUERY SELECT
      true,
      'UNCHANGED'::text,
      'processed'::text,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  IF v_refund.status = 'failed' THEN
    IF v_next_status <> 'failed' THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.status,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      true,
      'UNCHANGED'::text,
      'failed'::text,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  BEGIN
    UPDATE public.order_refunds r
    SET
      status = v_next_status,
      gateway_refund_id = COALESCE(v_gw_refund_id, r.gateway_refund_id),
      error_message = CASE
        WHEN v_next_status = 'processed' THEN NULL
        ELSE left(COALESCE(p_error_message, r.error_message), 500)
      END,
      raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE r.id = v_refund.id;
  EXCEPTION WHEN unique_violation THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;
    v_conflict_code := CASE
      WHEN FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
      ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
    END;
    IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
      IF v_refund.status IN ('pending', 'unknown') THEN
        UPDATE public.order_refunds r
        SET
          status = 'failed',
          error_message = left(
            'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: Gateway refund ID ' || COALESCE(v_gw_refund_id, '') || ' belongs to order ' || v_gw_conflict.order_number,
            500
          ),
          raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object(
            'conflictCode', 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            'owningOrderNumber', v_gw_conflict.order_number,
            'owningRefundId', v_gw_conflict.id,
            'releasedAt', now()
          ),
          updated_at = now()
        WHERE r.id = v_refund.id;
      END IF;

      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, related_order_number,
        provider, gateway_refund_id, refund_id, currency, minor_units, details
      )
      VALUES (
        'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'cross_order_refund_conflict',
        'open',
        v_order.order_number,
        v_gw_conflict.order_number,
        LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_gw_refund_id,
        v_refund.id,
        UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
        v_refund.refund_amount_subunits,
        jsonb_build_object(
          'source', 'finalize_order_refund_atomic_unique_violation',
          'owningOrderNumber', v_gw_conflict.order_number,
          'owningRefundId', v_gw_conflict.id,
          'reservationReleased', (v_refund.status IN ('pending', 'unknown'))
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
    RETURN QUERY SELECT
      false,
      v_conflict_code,
      CASE WHEN v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_refund.status IN ('pending', 'unknown') THEN 'failed'::text ELSE v_conflict_code END,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END;

  IF v_next_status IN ('processed', 'failed') THEN
    UPDATE public.financial_reconciliation_records fr
    SET
      status = 'resolved',
      resolved_at = COALESCE(fr.resolved_at, now()),
      resolution_notes = COALESCE(fr.resolution_notes, 'Resolved after refund finalization'),
      updated_at = now()
    WHERE fr.dedup_key = 'stale_refund:' || v_refund.id::text || ':' || v_order.order_number
      AND fr.status IN ('open', 'acknowledged');
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_post_processed_sub, v_post_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_post_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status = 'processed'
    AND UPPER(pl.currency) = v_order_currency
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  IF v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || (v_post_processed_sub + v_pr_post_sub)::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_refund.id,
        v_order_currency,
        v_post_processed_sub + v_pr_post_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'finalize_order_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  v_eff_sub := public.refund_effective_consumed_sub(v_next_refunded_inr, v_total_inr, v_order_total_sub, v_post_processed_sub + v_pr_post_sub);

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_eff_sub >= v_order_total_sub)
     OR (v_order_total_sub <= 0 AND v_total_inr > 0 AND v_next_refunded_inr >= v_total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders o
  SET
    refunded_inr = GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    payment_status = v_next_payment_status,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN QUERY SELECT
    true,
    'FINALIZED'::text,
    v_next_status,
    v_eff_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic(p_order_number text, p_provider text, p_gateway_refund_id text, p_status text, p_refund_currency text, p_refund_amount_subunits bigint, p_amount_inr numeric, p_refund_record_id uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text, p_error_message text DEFAULT NULL::text, p_raw_meta jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(ok boolean, code text, refund_id uuid, status text, was_existing boolean, cumulative_refunded_subunits bigint, cumulative_refunded_inr numeric, order_payment_status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_existing_pr public.provider_refund_ledger%ROWTYPE;
  v_found boolean := false;
  v_was_already_target boolean := false;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_target_status text := LOWER(trim(COALESCE(p_status, '')));
  v_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_order_currency text;
  v_captured_currency text;
  v_subunits bigint := COALESCE(p_refund_amount_subunits, 0);
  v_amount_inr numeric(12, 2) := ROUND(COALESCE(p_amount_inr, 0)::numeric, 2);
  v_reason text := left(COALESCE(NULLIF(trim(p_reason), ''), 'Gateway webhook refund (' || v_provider || ')'), 500);
  v_idem_key text;
  v_inserted_id uuid;
  v_inserted_pr_id uuid;
  v_conflict_id uuid;
  v_conflict_order text;
  v_conflict_status text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_inflight_sub bigint := 0;
  v_pr_pre_processed_sub bigint := 0;
  v_pr_pre_inflight_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_legacy_sub bigint := 0;
  v_effective_used_sub bigint := 0;
  v_post_processed_sub bigint := 0;
  v_pr_post_sub bigint := 0;
  v_post_processed_inr numeric := 0;
  v_delta_inr numeric := 0;
  v_residual_gap numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
  v_eff_sub bigint;
BEGIN
  IF v_target_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'INVALID_WEBHOOK_REFUND_STATUS:%', v_target_status;
  END IF;

  IF v_gw_refund_id IS NULL THEN
    RETURN QUERY SELECT false, 'MISSING_GATEWAY_REFUND_ID'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_prev_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(
      CASE
        WHEN r.status = 'processed'
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(
      CASE
        WHEN r.status IN ('pending', 'unknown')
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(CASE WHEN r.status = 'processed' THEN COALESCE(r.amount_inr, 0) ELSE 0 END), 0)::numeric
  INTO v_pre_processed_sub, v_pre_inflight_sub, v_pre_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown');

  SELECT
    COALESCE(SUM(CASE WHEN pl.status = 'processed' AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint,
    COALESCE(SUM(CASE WHEN pl.status IN ('pending', 'unknown') AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint
  INTO v_pr_pre_processed_sub, v_pr_pre_inflight_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status IN ('processed', 'pending', 'unknown')
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_pre_processed_sub := v_pre_processed_sub + v_pr_pre_processed_sub;
  v_pre_inflight_sub := v_pre_inflight_sub + v_pr_pre_inflight_sub;

  IF COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 AND v_order_total_sub > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_used_sub := GREATEST(v_pre_processed_sub, v_legacy_sub) + v_pre_inflight_sub;

  -- Validate refund currency matches authoritative order currency & captured payment currency
  SELECT UPPER(NULLIF(trim(p.currency), ''))
  INTO v_captured_currency
  FROM public.payments p
  WHERE p.order_number = v_order.order_number
    AND p.status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
  ORDER BY p.captured_at DESC NULLS LAST, p.updated_at DESC NULLS LAST, p.created_at DESC NULLS LAST
  LIMIT 1;

  IF v_currency <> v_order_currency
     OR (v_captured_currency IS NOT NULL AND v_currency <> v_captured_currency) THEN
    RETURN QUERY SELECT
      false,
      'REFUND_CURRENCY_MISMATCH'::text,
      NULL::uuid,
      NULL::text,
      false,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- Global (provider, gateway_refund_id) ownership check across both ledgers BEFORE locking rows
  SELECT r.id, r.order_number, r.status
  INTO v_conflict_id, v_conflict_order, v_conflict_status
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.status <> 'merged'
  LIMIT 1;

  IF v_conflict_order IS NULL THEN
    SELECT pl.id, pl.order_number, pl.status
    INTO v_conflict_id, v_conflict_order, v_conflict_status
    FROM public.provider_refund_ledger pl
    WHERE pl.provider = v_provider
      AND pl.gateway_refund_id = v_gw_refund_id
    LIMIT 1;
  END IF;

  IF v_conflict_order IS NOT NULL AND v_conflict_order <> v_order.order_number THEN
    INSERT INTO public.financial_reconciliation_records (
      dedup_key, record_type, status, order_number, related_order_number,
      provider, gateway_refund_id, refund_id, currency, minor_units, details
    )
    VALUES (
      'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
      'cross_order_refund_conflict',
      'open',
      v_order.order_number,
      v_conflict_order,
      v_provider,
      v_gw_refund_id,
      v_conflict_id,
      v_currency,
      v_subunits,
      jsonb_build_object(
        'source', 'record_webhook_refund_atomic',
        'owningOrderNumber', v_conflict_order
      )
    )
    ON CONFLICT (dedup_key) DO NOTHING;

    RETURN QUERY SELECT
      false,
      'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
      v_conflict_id,
      v_conflict_status,
      true,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- Match 1: Exact (provider, gateway_refund_id) scoped to target order_number (excluding retired merged rows)
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.order_number = v_order.order_number
    AND r.status <> 'merged'
  FOR UPDATE;
  v_found := FOUND;

  -- Match 2: Explicit internal refund_record_id from gateway notes/metadata
  IF NOT v_found AND p_refund_record_id IS NOT NULL THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.id = p_refund_record_id
      AND r.order_number = v_order.order_number
      AND r.status <> 'merged'
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  -- Match 3: Oldest unlinked pending/unknown refund matching provider, currency, exact subunits
  IF NOT v_found AND v_subunits > 0 THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.provider = v_provider
      AND r.gateway_refund_id IS NULL
      AND r.status IN ('pending', 'unknown')
      AND UPPER(COALESCE(r.refund_currency, v_order_currency)) = v_currency
      AND COALESCE(r.refund_amount_subunits, 0) = v_subunits
    ORDER BY r.created_at ASC
    LIMIT 1
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  IF v_found THEN
    IF (v_refund.status = 'processed' AND v_target_status <> 'processed')
       OR (v_refund.status = 'failed' AND v_target_status <> 'failed') THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    IF v_target_status = 'processed' AND v_subunits <= 0 THEN
      RETURN QUERY SELECT
        true,
        'INVALID_ZERO_AMOUNT_IGNORED'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Prevent re-activating a failed row to processed if effective balance + subunits > total
    IF v_target_status = 'processed' AND v_refund.status <> 'processed' AND v_refund.status NOT IN ('pending', 'unknown')
       AND v_order_total_sub > 0 AND (v_effective_used_sub + v_subunits) > v_order_total_sub THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'over_refund:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'over_refund_blocked',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_refund.id,
        v_currency,
        v_subunits,
        v_total_inr,
        ROUND((GREATEST(v_prev_refunded_inr, v_pre_processed_inr) + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'effectiveUsedSubunits', v_effective_used_sub,
          'processedSubunits', v_pre_processed_sub,
          'legacySubunits', v_legacy_sub,
          'inflightSubunits', v_pre_inflight_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_effective_used_sub >= v_order_total_sub THEN 'ALREADY_REFUNDED'::text
          ELSE 'EXCEEDS_REFUNDABLE_BALANCE'::text
        END,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    v_was_already_target := (
      v_refund.status = v_target_status
      AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
    );

    BEGIN
      UPDATE public.order_refunds AS r
      SET
        status = v_target_status,
        gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
        error_message = CASE
          WHEN v_target_status = 'processed' THEN NULL
          ELSE left(COALESCE(NULLIF(trim(p_error_message), ''), r.error_message, 'Gateway refund failed'), 500)
        END,
        raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
        updated_at = now()
      WHERE r.id = v_refund.id;
    EXCEPTION WHEN unique_violation THEN
      SELECT r.* INTO v_gw_conflict
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
        AND r.id <> v_refund.id
        AND r.status <> 'merged'
      LIMIT 1;

      IF FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_gw_conflict.order_number,
          v_provider,
          v_gw_refund_id,
          v_gw_conflict.id,
          v_currency,
          v_subunits,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_unique_violation',
            'owningOrderNumber', v_gw_conflict.order_number
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          false,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
          v_gw_conflict.id,
          v_gw_conflict.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      RETURN QUERY SELECT
        false,
        'DUPLICATE_GATEWAY_REFUND_ID'::text,
        COALESCE(v_gw_conflict.id, v_refund.id),
        COALESCE(v_gw_conflict.status, v_refund.status),
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END;

    IF v_target_status IN ('processed', 'failed') THEN
      UPDATE public.financial_reconciliation_records fr
      SET
        status = 'resolved',
        resolved_at = COALESCE(fr.resolved_at, now()),
        resolution_notes = COALESCE(fr.resolution_notes, 'Resolved by webhook refund match'),
        updated_at = now()
      WHERE fr.dedup_key = 'stale_refund:' || v_refund.id::text || ':' || v_order.order_number
        AND fr.status IN ('open', 'acknowledged');
    END IF;

    v_inserted_id := v_refund.id;
  ELSE
    -- Check exact replay in provider_refund_ledger on this order BEFORE cumulative cap check
    SELECT pl.* INTO v_existing_pr
    FROM public.provider_refund_ledger pl
    WHERE pl.provider = v_provider
      AND pl.gateway_refund_id = v_gw_refund_id
      AND pl.order_number = v_order.order_number
    FOR UPDATE;

    IF FOUND THEN
      IF (v_existing_pr.status = 'processed' AND v_target_status <> 'processed')
         OR (v_existing_pr.status = 'failed' AND v_target_status <> 'failed') THEN
        RETURN QUERY SELECT
          false,
          'TERMINAL_STATE_CONFLICT'::text,
          v_existing_pr.id,
          v_existing_pr.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      IF v_existing_pr.amount_inr <= 0 OR v_amount_inr <= 0 THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, provider,
          gateway_refund_id, currency, minor_units, expected_inr, observed_inr, details
        )
        VALUES (
          'tiny_positive:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'tiny_positive_zero_inr_refund',
          'open',
          v_order.order_number,
          v_provider,
          v_gw_refund_id,
          v_currency,
          v_subunits,
          0::numeric,
          0::numeric,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_replay',
            'targetStatus', v_target_status,
            'providerLedgerId', v_existing_pr.id
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          true,
          'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
          v_existing_pr.id,
          v_existing_pr.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;
    END IF;

    IF v_subunits <= 0 THEN
      RETURN QUERY SELECT
        true,
        CASE
          WHEN v_target_status = 'failed' THEN 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED'::text
          ELSE 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED'::text
        END,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Over-refund protection BEFORE inserting any unmatched processed refund
    -- (enforces GREATEST(processed, legacy) + inflight + incoming <= order_total_subunits,
    --  INCLUDING tiny-positive non-INR refunds!)
    IF v_target_status = 'processed' AND (
      v_order.payment_status = 'refunded'
      OR (v_order_total_sub > 0 AND (v_effective_used_sub + v_subunits) > v_order_total_sub)
    ) THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'over_refund:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'over_refund_blocked',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        v_total_inr,
        ROUND((GREATEST(v_prev_refunded_inr, v_pre_processed_inr) + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'effectiveUsedSubunits', v_effective_used_sub,
          'processedSubunits', v_pre_processed_sub,
          'legacySubunits', v_legacy_sub,
          'inflightSubunits', v_pre_inflight_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_order.payment_status = 'refunded' OR (v_order_total_sub > 0 AND v_effective_used_sub >= v_order_total_sub)
            THEN 'ALREADY_REFUNDED'::text
          ELSE 'EXCEEDS_REFUNDABLE_BALANCE'::text
        END,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Tiny-positive non-INR refund within provider-currency cap:
    -- Durably persist in `provider_refund_ledger` (exact currency + minor units, amount_inr = 0)
    -- + open reconciliation record without fabricating INR.
    IF v_amount_inr <= 0 THEN
      INSERT INTO public.provider_refund_ledger (
        order_number,
        provider,
        gateway_refund_id,
        currency,
        minor_units,
        amount_inr,
        status,
        source,
        raw_meta,
        created_at,
        updated_at
      )
      VALUES (
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        0::numeric,
        v_target_status,
        'webhook',
        COALESCE(p_raw_meta, '{}'::jsonb),
        now(),
        now()
      )
      ON CONFLICT (provider, gateway_refund_id) DO NOTHING
      RETURNING public.provider_refund_ledger.id INTO v_inserted_pr_id;

      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'tiny_positive:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'tiny_positive_zero_inr_refund',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        0::numeric,
        0::numeric,
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'targetStatus', v_target_status,
          'providerLedgerId', v_inserted_pr_id,
          'cumulativeProviderSubunits', v_pre_processed_sub + CASE WHEN v_target_status = 'processed' THEN v_subunits ELSE 0 END
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        true,
        'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
        v_inserted_pr_id,
        v_target_status,
        false,
        v_pre_processed_sub + CASE WHEN v_target_status = 'processed' THEN v_subunits ELSE 0 END,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    v_idem_key := 'webhook:' || v_provider || ':' || v_gw_refund_id;

    INSERT INTO public.order_refunds (
      order_number,
      provider,
      gateway_refund_id,
      amount_inr,
      refund_currency,
      refund_amount_subunits,
      idempotency_key,
      reason,
      status,
      error_message,
      raw_meta,
      created_at,
      updated_at
    )
    VALUES (
      v_order.order_number,
      v_provider,
      v_gw_refund_id,
      v_amount_inr,
      v_currency,
      v_subunits,
      v_idem_key,
      v_reason,
      v_target_status,
      CASE
        WHEN v_target_status = 'failed' THEN left(COALESCE(NULLIF(trim(p_error_message), ''), 'Gateway refund failed'), 500)
        ELSE NULL
      END,
      COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object('source', 'webhook'),
      now(),
      now()
    )
    ON CONFLICT DO NOTHING
    RETURNING public.order_refunds.id INTO v_inserted_id;

    IF v_inserted_id IS NULL THEN
      SELECT r.id, r.order_number, r.status
      INTO v_conflict_id, v_conflict_order, v_conflict_status
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
        AND r.status <> 'merged'
      LIMIT 1;

      IF v_conflict_order IS NOT NULL AND v_conflict_order <> v_order.order_number THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_conflict_order,
          v_provider,
          v_gw_refund_id,
          v_conflict_id,
          v_currency,
          v_subunits,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_insert_conflict',
            'owningOrderNumber', v_conflict_order
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          false,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
          v_conflict_id,
          v_conflict_status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      v_inserted_id := v_conflict_id;
      v_found := true;
      v_was_already_target := true;
    END IF;
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_post_processed_sub, v_post_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_post_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status = 'processed'
    AND UPPER(pl.currency) = v_order_currency
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  IF v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || (v_post_processed_sub + v_pr_post_sub)::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        v_provider,
        v_inserted_id,
        v_order_currency,
        v_post_processed_sub + v_pr_post_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'record_webhook_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  v_eff_sub := public.refund_effective_consumed_sub(v_next_refunded_inr, v_total_inr, v_order_total_sub, v_post_processed_sub + v_pr_post_sub);

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_eff_sub >= v_order_total_sub)
     OR (v_order_total_sub <= 0 AND v_total_inr > 0 AND v_next_refunded_inr >= v_total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders AS o
  SET
    refunded_inr = GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    payment_status = v_next_payment_status,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN QUERY SELECT
    true,
    CASE
      WHEN v_was_already_target THEN 'UNCHANGED'::text
      WHEN v_found THEN 'UPDATED'::text
      ELSE 'CREATED'::text
    END,
    v_inserted_id,
    v_target_status,
    v_found,
    v_eff_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$function$;

