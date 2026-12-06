-- =============================================================================
-- MK Traders — Migration 0021
-- Targeted Remediation of Independent Claude Audit Findings N1 & N2:
--   - N1 (CRITICAL): Fix ambiguous column references (`attempt_count`,
--     `max_attempts`, etc.) in `public.claim_due_push_outbox` caused by
--     RETURNS TABLE output variables colliding with unqualified columns in
--     Steps 1 and 2 UPDATE statements. Uses explicit table aliases and fully
--     qualified column references everywhere (no `#variable_conflict` hacks).
--   - N2 (HIGH): Fix `public.record_webhook_refund_atomic` to distinguish:
--       1. Genuine zero/negative-subunit refunds (`v_subunits <= 0`)
--       2. Positive-subunit refunds whose INR equivalent rounds to 0.00
--          (`v_subunits > 0 AND v_amount_inr <= 0`) -> never silently discarded,
--          never fabricated up to INR 1, preserves matched pending refund rows
--          without overwriting stored positive amounts, and returns explicit
--          `POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED` for unmatched events so
--          the Worker defers them safely for manual review / reconciliation.
--       3. Positive-subunit refunds with positive 2-decimal INR (`> 0`, e.g.,
--          40 paise = 0.40 INR) -> persisted accurately without fabrication.
--
-- Forward-only migration: does NOT modify migrations 0001–0020.
-- Safe on both fresh installs (0001 -> 0021) and upgrades (0020 -> 0021).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. N1: FIX `public.claim_due_push_outbox` AMBIGUOUS COLUMN REFERENCES
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_due_push_outbox(
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  event_key text,
  audience text,
  target_user_id uuid,
  order_number text,
  event_type text,
  title text,
  body text,
  target_url text,
  tag text,
  attempt_count integer,
  max_attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 20), 100));
BEGIN
  -- Step 1 (F15 + N1): Transition stale 'processing' or orphaned 'pending' rows that
  -- have exhausted max_attempts directly to terminal 'partial' (if >= 1 device succeeded)
  -- or 'failed'. All column references are explicitly qualified via alias `o` so they
  -- never collide with RETURNS TABLE output parameters.
  UPDATE public.push_notification_outbox AS o
  SET status = CASE WHEN o.delivered_count > 0 THEN 'partial' ELSE 'failed' END,
      sent_at = CASE WHEN o.delivered_count > 0 THEN COALESCE(o.sent_at, now()) ELSE o.sent_at END,
      last_error = COALESCE(
        NULLIF(o.last_error, ''),
        'Exceeded maximum push delivery attempts after stale worker claim.'
      ),
      updated_at = now()
  WHERE (
      (o.status = 'processing' AND o.updated_at < now() - interval '10 minutes')
      OR o.status = 'pending'
    )
    AND o.attempt_count >= o.max_attempts;

  -- Step 2 (N1): Requeue stale 'processing' rows that still have remaining retry budget.
  -- Explicitly qualified via alias `o`.
  UPDATE public.push_notification_outbox AS o
  SET status = 'pending',
      next_retry_at = now(),
      updated_at = now()
  WHERE o.status = 'processing'
    AND o.updated_at < now() - interval '10 minutes'
    AND o.attempt_count < o.max_attempts;

  -- Step 3 (N1): Atomically claim due pending rows with row-level FOR UPDATE SKIP LOCKED
  -- so concurrent cron workers never claim the same outbox item.
  RETURN QUERY
  WITH due AS (
    SELECT p.id
    FROM public.push_notification_outbox AS p
    WHERE p.status = 'pending'
      AND p.next_retry_at <= now()
      AND p.attempt_count < p.max_attempts
    ORDER BY p.next_retry_at ASC, p.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.push_notification_outbox AS target
  SET status = 'processing',
      attempt_count = target.attempt_count + 1,
      updated_at = now()
  FROM due
  WHERE target.id = due.id
  RETURNING
    target.id,
    target.event_key,
    target.audience,
    target.target_user_id,
    target.order_number,
    target.event_type,
    target.title,
    target.body,
    target.target_url,
    target.tag,
    target.attempt_count,
    target.max_attempts;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. N2: FIX `public.record_webhook_refund_atomic` POSITIVE SUBUNIT / ZERO INR
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic(
  p_order_number text,
  p_provider text,
  p_gateway_refund_id text,
  p_status text,
  p_refund_currency text,
  p_refund_amount_subunits bigint,
  p_amount_inr numeric,
  p_refund_record_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  refund_id uuid,
  status text,
  was_existing boolean,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr integer,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_found boolean := false;
  v_was_already_target boolean := false;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_target_status text := LOWER(trim(COALESCE(p_status, '')));
  v_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_subunits bigint := COALESCE(p_refund_amount_subunits, 0);
  v_amount_inr numeric(12, 2) := ROUND(COALESCE(p_amount_inr, 0)::numeric, 2);
  v_reason text := left(COALESCE(NULLIF(trim(p_reason), ''), 'Gateway webhook refund (' || v_provider || ')'), 500);
  v_idem_key text;
  v_inserted_id uuid;
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_processed_inr numeric := 0;
  v_next_refunded_inr integer;
  v_next_payment_status text;
BEGIN
  IF v_target_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'INVALID_WEBHOOK_REFUND_STATUS:%', v_target_status;
  END IF;

  IF v_gw_refund_id IS NULL THEN
    RETURN QUERY SELECT false, 'MISSING_GATEWAY_REFUND_ID'::text, NULL::uuid, NULL::text, false, 0::bigint, 0, NULL::text;
    RETURN;
  END IF;

  -- Share the exact same advisory lock key as reserve_order_refund_atomic & finalize_order_refund_atomic
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::text, false, 0::bigint, 0, NULL::text;
    RETURN;
  END IF;

  -- Match 1: Exact (provider, gateway_refund_id)
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
  FOR UPDATE;
  v_found := FOUND;

  -- Match 2: Explicit internal refund_record_id from gateway notes/metadata
  IF NOT v_found AND p_refund_record_id IS NOT NULL THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.id = p_refund_record_id
      AND r.order_number = v_order.order_number
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  -- Match 3 (N2): Oldest unlinked pending/unknown refund on this order matching provider,
  -- currency, and exact positive gateway subunits (even if webhook's rounded INR equivalent is 0.00,
  -- because the existing row already holds its authoritative positive amount_inr).
  IF NOT v_found AND v_subunits > 0 THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.provider = v_provider
      AND r.gateway_refund_id IS NULL
      AND r.status IN ('pending', 'unknown')
      AND UPPER(COALESCE(r.refund_currency, 'INR')) = v_currency
      AND COALESCE(r.refund_amount_subunits, 0) = v_subunits
    ORDER BY r.created_at ASC
    LIMIT 1
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  IF v_found THEN
    -- Terminal-state guard (F5): never downgrade 'processed' to 'failed' or mutate 'failed' to 'processed'
    IF (v_refund.status = 'processed' AND v_target_status <> 'processed')
       OR (v_refund.status = 'failed' AND v_target_status <> 'failed') THEN
      SELECT
        COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
        COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
      INTO v_processed_sub, v_processed_inr
      FROM public.order_refunds r
      WHERE r.order_number = v_order.order_number
        AND r.status = 'processed';

      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    -- D2 + N2 State-machine guard on matched refunds:
    -- 1. A malformed genuine zero/negative-subunit 'processed' webhook (v_subunits <= 0)
    --    MUST NEVER finalize or mutate an existing refund row.
    -- 2. A positive-subunit 'processed' webhook (v_subunits > 0), even if its webhook-computed
    --    INR equivalent rounded to 0.00, MAY safely finalize a matched pending/unknown row
    --    because the existing row's stored positive amount_inr & refund_amount_subunits are
    --    strictly preserved and NEVER overwritten.
    -- 3. A matched 'failed' webhook identified by gateway_refund_id / refund_record_id may
    --    release a pending/unknown reservation even if gateway omitted the amount.
    IF v_target_status = 'processed' AND v_subunits <= 0 THEN
      SELECT
        COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
        COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
      INTO v_processed_sub, v_processed_inr
      FROM public.order_refunds r
      WHERE r.order_number = v_order.order_number
        AND r.status = 'processed';

      RETURN QUERY SELECT
        true,
        'INVALID_ZERO_AMOUNT_IGNORED'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    v_was_already_target := (
      v_refund.status = v_target_status
      AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
    );

    -- Note: amount_inr and refund_amount_subunits are NEVER overwritten on matched rows.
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

    v_inserted_id := v_refund.id;
  ELSE
    -- N2 Case A: Genuine zero/negative gateway subunit refund (unmatched) -> safe ignore
    IF v_subunits <= 0 THEN
      SELECT
        COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
        COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
      INTO v_processed_sub, v_processed_inr
      FROM public.order_refunds r
      WHERE r.order_number = v_order.order_number
        AND r.status = 'processed';

      RETURN QUERY SELECT
        true,
        CASE
          WHEN v_target_status = 'failed' THEN 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED'::text
          ELSE 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED'::text
        END,
        NULL::uuid,
        NULL::text,
        false,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    -- N2 Case B: Genuine positive gateway subunits whose INR equivalent rounds to 0.00
    -- (e.g., sub-paisa FX conversion or missing FX baseline on an unmatched webhook).
    -- NEVER silently discard as zero-amount, NEVER fabricate INR 1, and NEVER insert an
    -- invalid row violating `order_refunds.amount_inr > 0`. Return a distinct code so
    -- the Worker defers the webhook as `unresolved` with full gateway details preserved
    -- for manual review / reconciliation.
    IF v_amount_inr <= 0 THEN
      SELECT
        COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
        COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
      INTO v_processed_sub, v_processed_inr
      FROM public.order_refunds r
      WHERE r.order_number = v_order.order_number
        AND r.status = 'processed';

      RETURN QUERY SELECT
        true,
        'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
        NULL::uuid,
        NULL::text,
        false,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    -- N2 Case C: Unmatched positive-subunit refund with positive 2-decimal INR equivalent
    -- (including sub-rupee INR paise refunds such as 40 paise -> 0.40 INR).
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
      SELECT r.id INTO v_inserted_id
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
      LIMIT 1;
      v_found := true;
      v_was_already_target := true;
    END IF;
  END IF;

  -- Recompute authoritative order refunded totals strictly from 'processed' rows
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  v_next_refunded_inr := LEAST(
    GREATEST(COALESCE(v_order.total_inr, 0), 0),
    GREATEST(0, ROUND(v_processed_inr)::integer)
  );

  IF v_processed_sub <= 0 THEN
    v_next_refunded_inr := COALESCE(v_order.refunded_inr, 0);
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_processed_sub >= v_order_total_sub)
     OR (COALESCE(v_order.total_inr, 0) > 0 AND v_next_refunded_inr >= v_order.total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders AS o
  SET
    refunded_inr = v_next_refunded_inr,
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
    v_processed_sub,
    v_next_refunded_inr,
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. STRICT SERVICE-ROLE-ONLY EXECUTE PERMISSIONS
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.claim_due_push_outbox(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_push_outbox(integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) TO service_role;
