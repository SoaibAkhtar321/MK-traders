-- 0027: Reservation lifecycle (Phase 3: F4, F5, A4).
-- F4/F5: a gateway_refund_id collision used to either release the losing reservation as 'failed' (cross-order)
-- or leave it 'pending' forever (same-order duplicate). Both are now HELD as 'unknown' (still consuming balance),
-- tagged heldForReview, with durable reconciliation evidence, until an admin resolves via
-- resolve_held_refund_reservation(). Nothing is released automatically; no financial rows are deleted.
-- A4: no code change needed: pending/unknown reservations already consume balance; this migration adds no release path.
-- Reruns of 0024 remain unsupported (see 0025 header); this migration extends the record_type CHECK again.
DO $$
DECLARE v_con record;
BEGIN
  FOR v_con IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.financial_reconciliation_records'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%record_type%'
  LOOP EXECUTE format('ALTER TABLE public.financial_reconciliation_records DROP CONSTRAINT IF EXISTS %I', v_con.conname); END LOOP;
  ALTER TABLE public.financial_reconciliation_records
    ADD CONSTRAINT financial_reconciliation_records_record_type_check CHECK (record_type IN (
      'backfill_legacy_refund_discrepancy','backfill_over_refund_discrepancy','backfill_0022_payload_mismatch',
      'backfill_refund_total_increased','backfill_status_inconsistency','ambiguous_refund_pair','linked_refund_pair',
      'cross_order_refund_conflict','tiny_positive_zero_inr_refund','tiny_positive_refund_recorded','over_refund_blocked',
      'stale_refund_unmatched','fx_rounding_residual',
      'ownership_uncertain_refund_total','refund_total_decreased_review','backfill_automatic_increase_review',
      'duplicate_gateway_refund_review'));
END $$;

CREATE OR REPLACE FUNCTION public.hold_refund_reservation_for_review(
  p_refund_id uuid, p_code text, p_owning_order text, p_owning_id uuid, p_source text, p_meta jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE r public.order_refunds%ROWTYPE; v_gw text; v_prov text; v_held boolean;
BEGIN
  SELECT * INTO r FROM public.order_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_gw := COALESCE(p_meta->>'claimedGatewayRefundId', r.gateway_refund_id);
  v_prov := LOWER(COALESCE(r.provider, 'razorpay'));
  v_held := r.status IN ('pending', 'unknown');
  IF v_held THEN
    UPDATE public.order_refunds x SET
      status = 'unknown',
      error_message = left(p_code || ': gateway refund ID ' || COALESCE(v_gw, '') || ' already owned by order ' || COALESCE(p_owning_order, '?') || '; reservation HELD for review', 500),
      raw_meta = COALESCE(x.raw_meta, '{}'::jsonb) || COALESCE(p_meta, '{}'::jsonb) || jsonb_build_object(
        'conflictCode', p_code, 'owningOrderNumber', p_owning_order, 'owningRefundId', p_owning_id,
        'heldForReview', true, 'heldAt', now()),
      updated_at = now()
    WHERE x.id = r.id;
  END IF;
  INSERT INTO public.financial_reconciliation_records (
    dedup_key, record_type, status, order_number, related_order_number, provider,
    gateway_refund_id, refund_id, currency, minor_units, details)
  VALUES (
    CASE WHEN p_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
         THEN 'cross_order:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number
         ELSE 'dup_gw:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number || ':' || r.id::text END,
    CASE WHEN p_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN 'cross_order_refund_conflict' ELSE 'duplicate_gateway_refund_review' END,
    'open', r.order_number, p_owning_order, v_prov, v_gw, r.id,
    UPPER(COALESCE(r.refund_currency, 'INR')), r.refund_amount_subunits,
    jsonb_build_object('source', p_source, 'owningOrderNumber', p_owning_order, 'owningRefundId', p_owning_id,
      'reservationHeld', v_held, 'reservationReleased', false, 'priorStatus', r.status))
  ON CONFLICT (dedup_key) DO NOTHING;
END $f$;
REVOKE ALL ON FUNCTION public.hold_refund_reservation_for_review(uuid, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.resolve_held_refund_reservation(
  p_refund_id uuid, p_action text, p_notes text, p_actor_user_id uuid,
  p_gateway_refund_id text DEFAULT NULL, p_raw_meta jsonb DEFAULT '{}'::jsonb)
RETURNS TABLE(ok boolean, code text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE r public.order_refunds%ROWTYPE; v_fin record; v_res jsonb;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('release', 'confirm_processed') THEN RETURN QUERY SELECT false, 'INVALID_ACTION'::text; RETURN; END IF;
  IF COALESCE(trim(p_notes), '') = '' THEN RETURN QUERY SELECT false, 'NOTES_REQUIRED'::text; RETURN; END IF;
  SELECT * INTO r FROM public.order_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT false, 'NOT_FOUND'::text; RETURN; END IF;
  IF r.status <> 'unknown' OR COALESCE(r.raw_meta->>'heldForReview', 'false') <> 'true' THEN
    RETURN QUERY SELECT false, 'NOT_HELD'::text; RETURN;
  END IF;
  v_res := jsonb_build_object('action', p_action, 'actor', p_actor_user_id, 'notes', p_notes, 'at', now());
  IF p_action = 'release' THEN
    UPDATE public.order_refunds x SET status = 'failed',
      error_message = left('Released after review: ' || p_notes, 500),
      raw_meta = COALESCE(x.raw_meta, '{}'::jsonb) || jsonb_build_object('heldForReview', false, 'resolution', v_res),
      updated_at = now()
    WHERE x.id = r.id;
  ELSE
    IF COALESCE(trim(p_gateway_refund_id), '') = '' THEN RETURN QUERY SELECT false, 'GATEWAY_REFUND_ID_REQUIRED'::text; RETURN; END IF;
    SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(r.id, r.order_number, 'processed', trim(p_gateway_refund_id), NULL,
      COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object('heldForReview', false, 'resolution', v_res));
    IF NOT v_fin.ok THEN RETURN QUERY SELECT false, v_fin.code; RETURN; END IF;
  END IF;
  UPDATE public.financial_reconciliation_records fr SET status = 'resolved', resolved_at = now(),
    resolved_by = p_actor_user_id, resolution_notes = left(p_action || ': ' || p_notes, 1000), updated_at = now()
  WHERE fr.refund_id = r.id AND fr.status IN ('open', 'acknowledged')
    AND fr.record_type IN ('cross_order_refund_conflict', 'duplicate_gateway_refund_review');
  RETURN QUERY SELECT true, 'RESOLVED'::text;
END $f$;
REVOKE ALL ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb) TO service_role;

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
      -- Phase 3 (F4/F5): never release a non-terminal reservation on a gateway-ID collision. The provider
      -- outcome is uncertain, so HOLD it ('unknown' keeps consuming balance) and record durable evidence.
      PERFORM public.hold_refund_reservation_for_review(
        v_refund.id, v_conflict_code, v_owning_order, v_owning_id, 'finalize_order_refund_atomic',
        jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_next_status));
      RETURN QUERY SELECT
        false,
        v_conflict_code,
        CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_conflict_code END,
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
    PERFORM public.hold_refund_reservation_for_review(
      v_refund.id, v_conflict_code, v_gw_conflict.order_number, v_gw_conflict.id,
      'finalize_order_refund_atomic_unique_violation',
      jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_next_status));
    RETURN QUERY SELECT
      false,
      v_conflict_code,
      CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_conflict_code END,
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
