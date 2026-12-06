-- =============================================================================
-- MK TRADERS — Migration 0022: Remediate F3–F7 Refund, Currency & Webhook Findings
-- =============================================================================
-- Forward-only, idempotent migration (preserves migrations 0001–0021 unchanged):
--   1. F4: Migrate `public.orders.refunded_inr` from `integer` to `numeric(12,2)`
--          and update refund RPCs so sub-rupee INR paise and multi-currency FX
--          refunds persist with exact 2-decimal precision instead of integer truncation.
--          Reconciles existing `orders.refunded_inr` safely from `order_refunds`.
--   2. F3: Enforce cross-order `(provider, gateway_refund_id)` conflict detection
--          inside `record_webhook_refund_atomic` and `finalize_order_refund_atomic`
--          so a gateway_refund_id belonging to Order A can never lock/mutate Order B.
--   3. F7: Enforce order & captured-payment currency consistency inside
--          `reserve_order_refund_atomic` and `record_webhook_refund_atomic`, and scope
--          every `refund_amount_subunits` summation in refund RPCs & `get_admin_analytics`
--          strictly to the order's currency (`refund_currency = v_order_currency`).
--   4. F5/F6: Extend `public.processed_webhooks` with manual-review & quarantine
--          audit columns (`review_required`, `quarantine_reason`, `resolved_by`,
--          `resolved_action`, `resolution_notes`) plus `quarantine_webhook_processing`
--          and `resolve_unresolved_webhook_event_atomic` RPCs.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. F4: EXACT `numeric(12,2)` PRECISION FOR `public.orders.refunded_inr`
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'orders'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%refunded_inr%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.orders
  ALTER COLUMN refunded_inr TYPE numeric(12, 2)
  USING ROUND(COALESCE(refunded_inr, 0)::numeric, 2);

ALTER TABLE public.orders
  ALTER COLUMN refunded_inr SET DEFAULT 0;

ALTER TABLE public.orders
  ALTER COLUMN refunded_inr SET NOT NULL;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_refunded_inr_nonnegative
  CHECK (refunded_inr >= 0);

-- Reconcile existing orders where processed `order_refunds` hold fractional INR
-- values that were previously truncated to 0 or rounded to integer on `orders.refunded_inr`.
WITH refund_totals AS (
  SELECT
    o.id AS order_id,
    o.total_inr,
    COALESCE(
      NULLIF(o.provider_amount_subunits, 0),
      ROUND(COALESCE(o.total_inr, 0) * 100)::bigint
    ) AS order_total_sub,
    UPPER(
      COALESCE(
        NULLIF(trim(o.provider_currency), ''),
        NULLIF(trim(o.payment_currency), ''),
        NULLIF(trim(o.currency), ''),
        'INR'
      )
    ) AS order_currency,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric AS sum_inr,
    COALESCE(
      SUM(
        CASE
          WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), UPPER(
            COALESCE(
              NULLIF(trim(o.provider_currency), ''),
              NULLIF(trim(o.payment_currency), ''),
              NULLIF(trim(o.currency), ''),
              'INR'
            )
          ))) = UPPER(
            COALESCE(
              NULLIF(trim(o.provider_currency), ''),
              NULLIF(trim(o.payment_currency), ''),
              NULLIF(trim(o.currency), ''),
              'INR'
            )
          )
          THEN COALESCE(r.refund_amount_subunits, 0)
          ELSE 0
        END
      ),
      0
    )::bigint AS sum_sub
  FROM public.orders o
  JOIN public.order_refunds r
    ON r.order_number = o.order_number
   AND r.status = 'processed'
  GROUP BY o.id
)
UPDATE public.orders AS o
SET
  refunded_inr = LEAST(
    GREATEST(COALESCE(rt.total_inr, 0), 0)::numeric,
    ROUND(GREATEST(rt.sum_inr, 0)::numeric, 2)
  ),
  payment_status = CASE
    WHEN rt.sum_sub <= 0 AND rt.sum_inr <= 0 THEN o.payment_status
    WHEN (rt.order_total_sub > 0 AND rt.sum_sub >= rt.order_total_sub)
      OR (COALESCE(rt.total_inr, 0) > 0 AND LEAST(GREATEST(COALESCE(rt.total_inr, 0), 0)::numeric, ROUND(rt.sum_inr, 2)) >= rt.total_inr)
      THEN 'refunded'
    WHEN o.payment_status = 'refunded' THEN 'refunded'
    ELSE 'partially_refunded'
  END,
  updated_at = now()
FROM refund_totals rt
WHERE o.id = rt.order_id
  AND (
    o.refunded_inr IS DISTINCT FROM LEAST(
      GREATEST(COALESCE(rt.total_inr, 0), 0)::numeric,
      ROUND(GREATEST(rt.sum_inr, 0)::numeric, 2)
    )
    OR (
      (rt.sum_sub > 0 OR rt.sum_inr > 0)
      AND o.payment_status NOT IN ('refunded', 'partially_refunded')
    )
  );

-- -----------------------------------------------------------------------------
-- 2. F5/F6: QUARANTINE & ADMIN REVIEW COLUMNS ON `public.processed_webhooks`
-- -----------------------------------------------------------------------------

ALTER TABLE public.processed_webhooks
  ADD COLUMN IF NOT EXISTS review_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS quarantine_reason text,
  ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_action text,
  ADD COLUMN IF NOT EXISTS resolution_notes text;

CREATE INDEX IF NOT EXISTS idx_processed_webhooks_review_queue
  ON public.processed_webhooks(review_required, status, updated_at DESC);

CREATE OR REPLACE FUNCTION public.complete_webhook_processing(
  p_provider text,
  p_event_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    review_required = false,
    last_error = NULL,
    next_retry_at = NULL,
    processed_at = now(),
    resolved_at = COALESCE(pw.resolved_at, now()),
    resolved_action = COALESCE(pw.resolved_action, 'auto_replayed'),
    updated_at = now()
  WHERE pw.provider = LOWER(trim(p_provider))
    AND pw.event_id = trim(p_event_id);
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.quarantine_webhook_processing(
  p_provider text,
  p_event_id text,
  p_quarantine_reason text,
  p_error text,
  p_order_number text DEFAULT NULL,
  p_review_required boolean DEFAULT true
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_reason text := left(COALESCE(NULLIF(trim(p_quarantine_reason), ''), 'MANUAL_REVIEW_REQUIRED'), 120);
  v_error text := left(COALESCE(NULLIF(trim(p_error), ''), 'Webhook event quarantined for admin review'), 1000);
  v_order_num text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_review boolean := COALESCE(p_review_required, true);
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  UPDATE public.processed_webhooks pw
  SET
    status = 'unresolved',
    review_required = v_review,
    quarantine_reason = v_reason,
    last_error = v_error,
    next_retry_at = NULL,
    order_number = COALESCE(v_order_num, pw.order_number),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
    AND pw.status <> 'processed';

  IF FOUND THEN
    RETURN true;
  END IF;

  INSERT INTO public.processed_webhooks (
    provider,
    event_id,
    status,
    attempt_count,
    review_required,
    quarantine_reason,
    last_error,
    next_retry_at,
    order_number,
    started_at,
    processed_at,
    updated_at
  )
  VALUES (
    v_provider,
    v_event_id,
    'unresolved',
    1,
    v_review,
    v_reason,
    v_error,
    NULL,
    v_order_num,
    now(),
    NULL,
    now()
  )
  ON CONFLICT (provider, event_id) DO UPDATE
  SET
    status = CASE
      WHEN public.processed_webhooks.status = 'processed' THEN 'processed'
      ELSE 'unresolved'
    END,
    review_required = CASE
      WHEN public.processed_webhooks.status = 'processed' THEN public.processed_webhooks.review_required
      ELSE EXCLUDED.review_required
    END,
    quarantine_reason = CASE
      WHEN public.processed_webhooks.status = 'processed' THEN public.processed_webhooks.quarantine_reason
      ELSE EXCLUDED.quarantine_reason
    END,
    last_error = CASE
      WHEN public.processed_webhooks.status = 'processed' THEN public.processed_webhooks.last_error
      ELSE EXCLUDED.last_error
    END,
    next_retry_at = CASE
      WHEN public.processed_webhooks.status = 'processed' THEN public.processed_webhooks.next_retry_at
      ELSE NULL
    END,
    order_number = COALESCE(EXCLUDED.order_number, public.processed_webhooks.order_number),
    updated_at = now()
  WHERE public.processed_webhooks.status <> 'processed';

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_unresolved_webhook_event_atomic(
  p_provider text,
  p_event_id text,
  p_action text,
  p_actor_user_id uuid DEFAULT NULL,
  p_resolution_notes text DEFAULT NULL,
  p_order_number text DEFAULT NULL
)
RETURNS TABLE (
  ok boolean,
  code text,
  status text,
  review_required boolean,
  resolved_action text,
  resolved_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_action text := LOWER(trim(COALESCE(p_action, '')));
  v_notes text := left(NULLIF(trim(COALESCE(p_resolution_notes, '')), ''), 1000);
  v_order_num text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_existing public.processed_webhooks%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF v_action NOT IN ('mark_resolved', 'dismiss') THEN
    RETURN QUERY SELECT false, 'INVALID_RESOLUTION_ACTION'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_provider = '' OR v_event_id = '' THEN
    RETURN QUERY SELECT false, 'WEBHOOK_NOT_FOUND'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  SELECT pw.* INTO v_existing
  FROM public.processed_webhooks pw
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'WEBHOOK_NOT_FOUND'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_existing.status = 'processed' THEN
    RETURN QUERY SELECT
      false,
      'ALREADY_RESOLVED'::text,
      v_existing.status,
      v_existing.review_required,
      v_existing.resolved_action,
      v_existing.resolved_at;
    RETURN;
  END IF;

  IF v_existing.status = 'processing' AND v_existing.updated_at > now() - interval '5 minutes' THEN
    RETURN QUERY SELECT
      false,
      'WEBHOOK_IN_PROGRESS'::text,
      v_existing.status,
      v_existing.review_required,
      v_existing.resolved_action,
      v_existing.resolved_at;
    RETURN;
  END IF;

  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    review_required = false,
    next_retry_at = NULL,
    processed_at = COALESCE(pw.processed_at, v_now),
    resolved_at = v_now,
    resolved_by = COALESCE(p_actor_user_id, pw.resolved_by),
    resolved_action = v_action,
    resolution_notes = COALESCE(v_notes, pw.resolution_notes),
    order_number = COALESCE(v_order_num, pw.order_number),
    updated_at = v_now
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id;

  RETURN QUERY SELECT
    true,
    'RESOLVED'::text,
    'processed'::text,
    false,
    v_action,
    v_now;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. F4 & F7: `reserve_order_refund_atomic` (Currency-Scoped & Captured-Ledger Checked)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_order_refund_atomic(
  p_order_number text,
  p_provider text,
  p_amount_inr numeric,
  p_refund_currency text,
  p_refund_amount_subunits bigint,
  p_idempotency_key text DEFAULT NULL,
  p_reason text DEFAULT '',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  ok boolean,
  code text,
  was_duplicate boolean,
  refund_id uuid,
  status text,
  gateway_refund_id text,
  refund_currency text,
  refund_amount_subunits bigint,
  amount_inr numeric,
  already_reserved_subunits bigint,
  order_total_subunits bigint,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing public.order_refunds%ROWTYPE;
  v_idem text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_req_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_order_currency text;
  v_captured_currency text;
  v_order_total_sub bigint;
  v_reserved_sub bigint := 0;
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

  -- Authoritative sum across processed, in-flight pending, and unresolved unknown refunds
  -- strictly scoped to the order currency so mixed currencies never sum raw minor units.
  SELECT COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint
  INTO v_reserved_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown')
    AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency;

  IF v_reserved_sub = 0 AND COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_reserved := GREATEST(v_reserved_sub, v_legacy_sub);

  IF v_order.payment_status = 'refunded' OR (v_order_total_sub > 0 AND v_effective_reserved >= v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'ALREADY_REFUNDED'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF COALESCE(p_refund_amount_subunits, 0) <= 0
     OR v_amount_inr <= 0
     OR (v_effective_reserved + p_refund_amount_subunits) > v_order_total_sub THEN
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
$$;

-- -----------------------------------------------------------------------------
-- 4. F3, F4 & F7: `finalize_order_refund_atomic`
--    (Drops legacy integer-return signature, prevents cross-order gateway_refund_id
--     collisions, scopes subunit sums by currency, preserves numeric(12,2) INR)
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
);

CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic(
  p_refund_id uuid,
  p_order_number text,
  p_status text,
  p_gateway_refund_id text DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  status text,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_currency text;
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_processed_inr numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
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
    RETURN QUERY SELECT false, NULL::text, 0::bigint, 0::numeric, NULL::text;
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

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false,
      NULL::text,
      0::bigint,
      ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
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
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- F3: Prevent assigning a gateway_refund_id already owned by a different order/refund row
  IF v_gw_refund_id IS NOT NULL THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
          ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
        END,
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
        v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  IF v_refund.status = 'processed' THEN
    IF v_next_status <> 'processed' THEN
      RETURN QUERY SELECT
        false,
        v_refund.status,
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
        v_order.payment_status;
      RETURN;
    END IF;

    UPDATE public.order_refunds r
    SET
      gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
      raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE r.id = v_refund.id;

    RETURN QUERY SELECT
      true,
      'processed'::text,
      v_processed_sub,
      ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
      v_order.payment_status;
    RETURN;
  END IF;

  IF v_refund.status = 'failed' THEN
    IF v_next_status <> 'failed' THEN
      RETURN QUERY SELECT
        false,
        v_refund.status,
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
        v_order.payment_status;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      true,
      'failed'::text,
      v_processed_sub,
      ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
      v_order.payment_status;
    RETURN;
  END IF;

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

  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  v_next_refunded_inr := LEAST(
    GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric,
    GREATEST(0::numeric, ROUND(v_processed_inr::numeric, 2))
  );

  IF v_processed_sub <= 0 THEN
    v_next_refunded_inr := ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2);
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
    v_next_status,
    v_processed_sub,
    v_next_refunded_inr,
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. F3, F4 & F7: `record_webhook_refund_atomic`
--    (Drops legacy integer-return signature, detects cross-order gateway_refund_id
--     conflicts without touching the wrong order, enforces order & captured-payment
--     currency consistency, scopes subunit sums by currency, preserves numeric(12,2))
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
);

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
  cumulative_refunded_inr numeric,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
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
  v_conflict_id uuid;
  v_conflict_order text;
  v_conflict_status text;
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_processed_inr numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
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

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- F7: Validate refund currency matches authoritative order currency and captured payment currency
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
      v_processed_sub,
      ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
      v_order.payment_status;
    RETURN;
  END IF;

  -- F3: Global (provider, gateway_refund_id) ownership check BEFORE matching/locking rows.
  -- If another order already owns this gateway_refund_id, abort without mutating either order.
  SELECT r.* INTO v_gw_conflict
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
  LIMIT 1;

  IF FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN
    RETURN QUERY SELECT
      false,
      'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
      v_gw_conflict.id,
      v_gw_conflict.status,
      true,
      v_processed_sub,
      ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
      v_order.payment_status;
    RETURN;
  END IF;

  -- Match 1: Exact (provider, gateway_refund_id) scoped strictly to target order_number
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.order_number = v_order.order_number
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

  -- Match 3: Oldest unlinked pending/unknown refund on this order matching provider,
  -- currency, and exact positive gateway subunits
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
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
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
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
        v_order.payment_status;
      RETURN;
    END IF;

    v_was_already_target := (
      v_refund.status = v_target_status
      AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
    );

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
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
        v_order.payment_status;
      RETURN;
    END IF;

    IF v_amount_inr <= 0 THEN
      RETURN QUERY SELECT
        true,
        'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
        NULL::uuid,
        NULL::text,
        false,
        v_processed_sub,
        ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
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
      LIMIT 1;

      IF v_conflict_order IS NOT NULL AND v_conflict_order <> v_order.order_number THEN
        RETURN QUERY SELECT
          false,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
          v_conflict_id,
          v_conflict_status,
          true,
          v_processed_sub,
          ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2),
          v_order.payment_status;
        RETURN;
      END IF;

      v_inserted_id := v_conflict_id;
      v_found := true;
      v_was_already_target := true;
    END IF;
  END IF;

  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  v_next_refunded_inr := LEAST(
    GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric,
    GREATEST(0::numeric, ROUND(v_processed_inr::numeric, 2))
  );

  IF v_processed_sub <= 0 THEN
    v_next_refunded_inr := ROUND(COALESCE(v_order.refunded_inr, 0)::numeric, 2);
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
-- 6. F7: UPDATE `get_admin_analytics` WITH CURRENCY-SCOPED `refund_amount_subunits`
--    SUMMATION IN `byCurrency` (AND FULL `numeric(12,2)` `refunded_inr` COMPATIBILITY)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_admin_analytics(
  p_from timestamptz DEFAULT now() - interval '30 days',
  p_to timestamptz DEFAULT now(),
  p_granularity text DEFAULT 'day'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from timestamptz := COALESCE(p_from, now() - interval '30 days');
  v_to timestamptz := COALESCE(p_to, now());
  v_span interval;
  v_prev_from timestamptz;
  v_gran text := CASE
    WHEN lower(COALESCE(p_granularity, 'day')) IN ('day', 'week', 'month')
      THEN lower(p_granularity)
    ELSE 'day'
  END;

  v_kpis jsonb;
  v_prev_kpis jsonb;
  v_series jsonb;
  v_by_category jsonb;
  v_top_products jsonb;
  v_by_status jsonb;
  v_by_payment jsonb;
  v_by_currency jsonb;
  v_low_stock jsonb;
BEGIN
  IF v_from > v_to THEN
    v_span := v_from - v_to;
    v_prev_from := v_to;
    v_to := v_from;
    v_from := v_prev_from;
  END IF;

  v_span := GREATEST(interval '1 day', v_to - v_from);
  v_prev_from := v_from - v_span;

  WITH scoped AS (
    SELECT
      o.id,
      o.total_inr,
      COALESCE(o.refunded_inr, 0)::numeric AS refunded_inr,
      COALESCE(o.fulfillment_status, 'pending') AS fulfillment_status,
      COALESCE(o.payment_status, 'pending') AS payment_status,
      COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') AS provider,
      (
        COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
        AND COALESCE(o.payment_status, 'pending') <> 'refunded'
        AND (
          COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
          OR (
            COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
            AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
          )
        )
      ) AS is_qualified,
      GREATEST(0::numeric, COALESCE(o.total_inr, 0)::numeric - COALESCE(o.refunded_inr, 0)::numeric) AS net_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
  ),
  new_cust AS (
    SELECT COUNT(*)::int AS cnt
    FROM public.profiles p
    WHERE p.created_at >= v_from AND p.created_at <= v_to
  )
  SELECT jsonb_build_object(
    'revenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric, 2),
    'ordersCount', COUNT(*) FILTER (WHERE is_qualified),
    'aovINR', CASE
      WHEN COUNT(*) FILTER (WHERE is_qualified) > 0
        THEN ROUND((COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric / COUNT(*) FILTER (WHERE is_qualified)), 2)
      ELSE 0
    END,
    'newCustomers', (SELECT cnt FROM new_cust),
    'refundsCount', COUNT(*) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0),
    'refundsINR', ROUND(COALESCE(SUM(
      CASE
        WHEN payment_status = 'refunded' THEN GREATEST(refunded_inr, total_inr::numeric)
        ELSE refunded_inr
      END
    ) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0), 0)::numeric, 2),
    'codOrders', COUNT(*) FILTER (WHERE is_qualified AND provider = 'cod'),
    'codRevenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified AND provider = 'cod'), 0)::numeric, 2),
    'prepaidOrders', COUNT(*) FILTER (WHERE is_qualified AND provider <> 'cod'),
    'prepaidRevenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified AND provider <> 'cod'), 0)::numeric, 2)
  ) INTO v_kpis
  FROM scoped;

  WITH prev_scoped AS (
    SELECT
      o.total_inr,
      COALESCE(o.refunded_inr, 0)::numeric AS refunded_inr,
      COALESCE(o.payment_status, 'pending') AS payment_status,
      (
        COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
        AND COALESCE(o.payment_status, 'pending') <> 'refunded'
        AND (
          COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
          OR (
            COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
            AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
          )
        )
      ) AS is_qualified,
      GREATEST(0::numeric, COALESCE(o.total_inr, 0)::numeric - COALESCE(o.refunded_inr, 0)::numeric) AS net_inr
    FROM public.orders o
    WHERE o.created_at >= v_prev_from AND o.created_at < v_from
  ),
  prev_cust AS (
    SELECT COUNT(*)::int AS cnt
    FROM public.profiles p
    WHERE p.created_at >= v_prev_from AND p.created_at < v_from
  )
  SELECT jsonb_build_object(
    'revenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric, 2),
    'ordersCount', COUNT(*) FILTER (WHERE is_qualified),
    'aovINR', CASE
      WHEN COUNT(*) FILTER (WHERE is_qualified) > 0
        THEN ROUND((COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric / COUNT(*) FILTER (WHERE is_qualified)), 2)
      ELSE 0
    END,
    'newCustomers', (SELECT cnt FROM prev_cust),
    'refundsINR', ROUND(COALESCE(SUM(
      CASE
        WHEN payment_status = 'refunded' THEN GREATEST(refunded_inr, total_inr::numeric)
        ELSE refunded_inr
      END
    ) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0), 0)::numeric, 2)
  ) INTO v_prev_kpis
  FROM prev_scoped;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.bucket_date), '[]'::jsonb) INTO v_series
  FROM (
    SELECT
      to_char(date_trunc(v_gran, o.created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS bucket_date,
      ROUND(COALESCE(SUM(GREATEST(0::numeric, COALESCE(o.total_inr, 0)::numeric - COALESCE(o.refunded_inr, 0)::numeric)), 0)::numeric, 2) AS revenue_inr,
      COUNT(*)::int AS orders_count
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_category
  FROM (
    SELECT
      COALESCE(NULLIF(p.category_slug, ''), 'general') AS category_slug,
      COALESCE(NULLIF(c.name, ''), initcap(replace(COALESCE(NULLIF(p.category_slug, ''), 'general'), '-', ' '))) AS category_name,
      ROUND(COALESCE(SUM(oi.line_total_inr_snapshot), 0)::numeric, 2) AS revenue_inr,
      COALESCE(SUM(oi.quantity), 0)::int AS units_sold
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    LEFT JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.categories c ON c.slug = p.category_slug
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1, 2
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_top_products
  FROM (
    SELECT
      COALESCE(NULLIF(oi.product_id, ''), NULLIF(oi.sku_snapshot, ''), NULLIF(oi.sku, ''), 'unknown') AS product_id,
      COALESCE(NULLIF(oi.product_name_snapshot, ''), oi.product_id, 'Product') AS product_name,
      ROUND(COALESCE(SUM(oi.line_total_inr_snapshot), 0)::numeric, 2) AS revenue_inr,
      COALESCE(SUM(oi.quantity), 0)::int AS units_sold
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1, 2
    ORDER BY revenue_inr DESC, units_sold DESC
    LIMIT 10
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.count DESC), '[]'::jsonb) INTO v_by_status
  FROM (
    SELECT
      COALESCE(o.fulfillment_status, 'pending') AS status,
      COUNT(*)::int AS count,
      ROUND(COALESCE(SUM(o.total_inr), 0)::numeric, 2) AS total_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
    GROUP BY 1
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_payment
  FROM (
    SELECT
      COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') AS method,
      COUNT(*)::int AS orders_count,
      ROUND(COALESCE(SUM(GREATEST(0::numeric, COALESCE(o.total_inr, 0)::numeric - COALESCE(o.refunded_inr, 0)::numeric)), 0)::numeric, 2) AS revenue_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1
  ) t;

  -- Currency-scoped refunded subunit summation so mixed-currency rows never sum together.
  WITH currency_orders AS (
    SELECT
      UPPER(COALESCE(NULLIF(o.provider_currency, ''), NULLIF(o.payment_currency, ''), NULLIF(o.currency, ''), 'INR')) AS currency,
      COALESCE(o.provider_amount_subunits, ROUND(COALESCE(o.total_inr, 0) * 100)::bigint) AS gross_sub,
      GREATEST(0::numeric, COALESCE(o.total_inr, 0)::numeric - COALESCE(o.refunded_inr, 0)::numeric) AS net_inr,
      COALESCE(
        (
          SELECT SUM(COALESCE(r.refund_amount_subunits, 0))::bigint
          FROM public.order_refunds r
          WHERE r.order_number = o.order_number
            AND r.status = 'processed'
            AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), UPPER(COALESCE(NULLIF(o.provider_currency, ''), NULLIF(o.payment_currency, ''), NULLIF(o.currency, ''), 'INR'))))
              = UPPER(COALESCE(NULLIF(o.provider_currency, ''), NULLIF(o.payment_currency, ''), NULLIF(o.currency, ''), 'INR'))
        ),
        CASE
          WHEN COALESCE(o.refunded_inr, 0) > 0 AND COALESCE(o.total_inr, 0) > 0
            THEN ROUND(
              COALESCE(o.provider_amount_subunits, ROUND(COALESCE(o.total_inr, 0) * 100)::bigint)
              * LEAST(1::numeric, COALESCE(o.refunded_inr, 0)::numeric / o.total_inr::numeric)
            )::bigint
          ELSE 0::bigint
        END
      ) AS refunded_sub
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
  )
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_currency
  FROM (
    SELECT
      currency,
      COUNT(*)::int AS orders_count,
      GREATEST(0, COALESCE(SUM(gross_sub), 0) - COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0))::bigint AS net_subunits,
      GREATEST(0, COALESCE(SUM(gross_sub), 0) - COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0))::bigint AS gross_subunits,
      COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0)::bigint AS refunded_subunits,
      ROUND(COALESCE(SUM(net_inr), 0)::numeric, 2) AS revenue_inr
    FROM currency_orders
    GROUP BY currency
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_low_stock
  FROM (
    SELECT
      p.id AS product_id,
      p.name,
      p.category_slug,
      COALESCE(p.stock_quantity, 0)::int AS stock_quantity,
      COALESCE(p.low_stock_threshold, 10)::int AS low_stock_threshold,
      COALESCE(p.availability, 'in_stock') AS availability
    FROM public.products p
    WHERE COALESCE(p.status, 'published') <> 'archived'
      AND (
        p.availability = 'out_of_stock'
        OR (p.stock_quantity IS NOT NULL AND p.stock_quantity <= COALESCE(p.low_stock_threshold, 10))
      )
    ORDER BY COALESCE(p.stock_quantity, 0) ASC, p.updated_at DESC
    LIMIT 20
  ) t;

  RETURN jsonb_build_object(
    'timezone', 'Asia/Kolkata',
    'granularity', v_gran,
    'from', v_from,
    'to', v_to,
    'kpis', v_kpis,
    'previousKpis', v_prev_kpis,
    'series', v_series,
    'byCategory', v_by_category,
    'topProducts', v_top_products,
    'byStatus', v_by_status,
    'byPaymentMethod', v_by_payment,
    'byCurrency', v_by_currency,
    'lowStock', v_low_stock
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. STRICT SERVICE-ROLE-ONLY EXECUTE PERMISSIONS
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.complete_webhook_processing(text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_processing(text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.quarantine_webhook_processing(
  text, text, text, text, text, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quarantine_webhook_processing(
  text, text, text, text, text, boolean
) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_unresolved_webhook_event_atomic(
  text, text, text, uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_unresolved_webhook_event_atomic(
  text, text, text, uuid, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_order_refund_atomic(
  text, text, numeric, text, bigint, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_order_refund_atomic(
  text, text, numeric, text, bigint, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text)
  TO service_role;
