-- =============================================================================
-- MK TRADERS — Migration 0020: Targeted Remediation for Claude Findings D1–D3
-- =============================================================================
-- Forward-only migration (does NOT modify historical migrations 0001–0019):
--   1. D1: Fix `public.upsert_push_subscription_atomic` PL/pgSQL ambiguous column
--          reference (`ON CONFLICT ON CONSTRAINT uq_push_subscriptions_user_scope_endpoint`)
--          while preserving atomic advisory-locked cross-account ownership transfer,
--          same-user customer/admin scope coexistence, and service_role-only execution.
--   2. D2: Harden `public.record_webhook_refund_atomic` with a database-level guard
--          blocking zero/non-positive `amount_inr` or `refund_amount_subunits` inserts
--          (preventing `order_refunds.amount_inr > 0` CHECK violations), protecting
--          existing refund records from zero-amount `processed` corruption, and
--          reporting `UNCHANGED` vs `UPDATED` accurately for duplicate webhook replays.
--   3. D3: Add narrowly scoped `public.relinquish_push_endpoint_atomic` RPC
--          (`service_role`-only) so an authenticated browser detecting a post-reload
--          account switch can atomically deactivate only the previous account's rows
--          on that exact browser endpoint without weakening RLS or auto-subscribing.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. D1: FIX `upsert_push_subscription_atomic` AMBIGUOUS `ON CONFLICT` TARGET
-- -----------------------------------------------------------------------------

-- Defensively verify the named unique constraint from migration 0016 exists.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'push_subscriptions'
      AND c.conname = 'uq_push_subscriptions_user_scope_endpoint'
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT uq_push_subscriptions_user_scope_endpoint
      UNIQUE (user_id, role_scope, endpoint);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.upsert_push_subscription_atomic(
  p_user_id uuid,
  p_role_scope text,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text DEFAULT NULL,
  p_device_label text DEFAULT 'Browser Device'
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  role_scope text,
  endpoint text,
  p256dh text,
  auth text,
  user_agent text,
  device_label text,
  is_active boolean,
  last_success_at timestamptz,
  last_used_at timestamptz,
  last_error text,
  failure_count integer,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope text := LOWER(TRIM(COALESCE(p_role_scope, '')));
  v_endpoint text := TRIM(COALESCE(p_endpoint, ''));
  v_p256dh text := TRIM(COALESCE(p_p256dh, ''));
  v_auth text := TRIM(COALESCE(p_auth, ''));
  v_label text := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_device_label, '')), ''), 'Browser Device'), 80);
  v_ua text := NULLIF(LEFT(TRIM(COALESCE(p_user_agent, '')), 512), '');
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'PUSH_USER_ID_REQUIRED';
  END IF;
  IF v_scope NOT IN ('customer', 'admin') THEN
    RAISE EXCEPTION 'INVALID_PUSH_ROLE_SCOPE:%', v_scope;
  END IF;
  IF v_endpoint NOT LIKE 'https://%' OR char_length(v_endpoint) NOT BETWEEN 20 AND 2048 THEN
    RAISE EXCEPTION 'INVALID_PUSH_ENDPOINT';
  END IF;
  IF v_p256dh = '' OR v_auth = '' THEN
    RAISE EXCEPTION 'INVALID_PUSH_KEYS';
  END IF;

  -- Serialize ownership transfers on the same browser push endpoint
  PERFORM pg_advisory_xact_lock(hashtext('push_endpoint:' || v_endpoint));

  -- Atomically deactivate any other account currently holding this endpoint
  -- across BOTH customer and admin scopes so Account A cannot receive pushes
  -- after Account B claims the browser endpoint. Same-user dual scopes are preserved.
  UPDATE public.push_subscriptions ps
  SET is_active = false,
      last_error = 'Endpoint transferred to another account',
      updated_at = now()
  WHERE ps.endpoint = v_endpoint
    AND ps.user_id <> p_user_id
    AND ps.is_active = true;

  -- Use the explicit constraint name so PL/pgSQL RETURNS TABLE OUT variables
  -- (user_id, role_scope, endpoint) never collide with ON CONFLICT column resolution.
  RETURN QUERY
  INSERT INTO public.push_subscriptions AS target (
    user_id,
    role_scope,
    endpoint,
    p256dh,
    auth,
    user_agent,
    device_label,
    is_active,
    failure_count,
    last_error,
    last_used_at,
    created_at,
    updated_at
  )
  VALUES (
    p_user_id,
    v_scope,
    v_endpoint,
    v_p256dh,
    v_auth,
    v_ua,
    v_label,
    true,
    0,
    NULL,
    now(),
    now(),
    now()
  )
  ON CONFLICT ON CONSTRAINT uq_push_subscriptions_user_scope_endpoint
  DO UPDATE SET
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = EXCLUDED.user_agent,
    device_label = EXCLUDED.device_label,
    is_active = true,
    failure_count = 0,
    last_error = NULL,
    last_used_at = now(),
    updated_at = now()
  RETURNING
    target.id,
    target.user_id,
    target.role_scope,
    target.endpoint,
    target.p256dh,
    target.auth,
    target.user_agent,
    target.device_label,
    target.is_active,
    target.last_success_at,
    target.last_used_at,
    target.last_error,
    target.failure_count,
    target.created_at,
    target.updated_at;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. D3: ATOMIC CROSS-ACCOUNT BROWSER ENDPOINT RELINQUISHMENT (NO AUTO-SUBSCRIBE)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.relinquish_push_endpoint_atomic(
  p_calling_user_id uuid,
  p_endpoint text
)
RETURNS TABLE (
  ok boolean,
  deactivated_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_endpoint text := TRIM(COALESCE(p_endpoint, ''));
  v_deactivated integer := 0;
BEGIN
  IF p_calling_user_id IS NULL THEN
    RAISE EXCEPTION 'PUSH_USER_ID_REQUIRED';
  END IF;
  IF v_endpoint NOT LIKE 'https://%' OR char_length(v_endpoint) NOT BETWEEN 20 AND 2048 THEN
    RAISE EXCEPTION 'INVALID_PUSH_ENDPOINT';
  END IF;

  -- Share the exact same advisory lock key as upsert_push_subscription_atomic
  PERFORM pg_advisory_xact_lock(hashtext('push_endpoint:' || v_endpoint));

  -- Narrowly deactivate ONLY other accounts' active rows on this exact browser endpoint.
  -- Never modifies the calling user's rows and never touches any other device endpoint.
  UPDATE public.push_subscriptions ps
  SET is_active = false,
      last_error = 'Endpoint relinquished after browser account switch',
      updated_at = now()
  WHERE ps.endpoint = v_endpoint
    AND ps.user_id <> p_calling_user_id
    AND ps.is_active = true;

  GET DIAGNOSTICS v_deactivated = ROW_COUNT;

  RETURN QUERY SELECT true, v_deactivated;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. D2: ZERO-AMOUNT GUARD & STATE-MACHINE HARDENING FOR `record_webhook_refund_atomic`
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

  -- Match 3: Oldest unlinked pending/unknown refund on this order matching provider, currency, and exact positive subunits
  IF NOT v_found AND v_subunits > 0 AND v_amount_inr > 0 THEN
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

    -- D2 State-machine guard on matched refunds:
    -- A malformed zero/negative-amount 'processed' webhook MUST NEVER finalize or mutate
    -- an existing pending/unknown/processed refund row.
    -- By contrast, a matched 'failed' webhook identified by gateway_refund_id or refund_record_id
    -- MAY legitimately omit/zero the amount while releasing a pending/unknown reservation,
    -- and we strictly preserve the existing row's positive amount_inr & refund_amount_subunits.
    IF v_target_status = 'processed' AND (v_subunits <= 0 OR v_amount_inr <= 0) THEN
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
    UPDATE public.order_refunds r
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
    -- D2 Database-level guard: NEVER insert a zero or negative amount row into public.order_refunds
    -- (enforces compatibility with public.order_refunds.amount_inr > 0 CHECK constraint).
    IF v_subunits <= 0 OR v_amount_inr <= 0 THEN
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

    -- Truly unmatched positive-amount dashboard/webhook refund: insert atomically with conflict safety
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

  UPDATE public.orders o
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
-- 4. STRICT SERVICE-ROLE-ONLY EXECUTE PERMISSIONS
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.upsert_push_subscription_atomic(
  uuid, text, text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_push_subscription_atomic(
  uuid, text, text, text, text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.relinquish_push_endpoint_atomic(
  uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.relinquish_push_endpoint_atomic(
  uuid, text
) TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) TO service_role;
