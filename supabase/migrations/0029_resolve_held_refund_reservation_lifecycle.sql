-- =============================================================================
-- MK TRADERS — Migration 0029: Held Refund Reservation Resolution Lifecycle
--              (Phase 6)
-- =============================================================================
-- Forward-only, idempotent migration. Historical migrations 0001–0028 are
-- preserved untouched. Zero existing financial rows are altered or deleted.
-- Held refund reservations are NEVER released automatically.
--
-- Completes the database lifecycle for held refund reservations introduced in
-- migration 0027 while preserving all Phases 1–5 invariants:
--   1. Database-enforced admin authorization:
--        Verifies `p_actor_user_id` exists in `auth.users` and holds an
--        authoritative `admin` or `super_admin` row in `public.user_roles`
--        (matching `payments:manage` RBAC). Unauthenticated, NULL, revoked, or
--        customer actors fail closed with `UNAUTHORIZED_ACTOR`.
--   2. Append-only resolution audit (`public.refund_reservation_resolution_audit`):
--        RLS enabled, `service_role` SELECT-only (inserts occur strictly inside
--        the SECURITY DEFINER RPC), `BEFORE UPDATE OR DELETE` and `BEFORE
--        TRUNCATE` triggers unconditionally raise SQLSTATE `23514`.
--        Partial unique indexes guarantee at the schema level:
--          - At most one `outcome = 'resolved'` row per `refund_id`.
--          - At most one `outcome = 'resolved'` row per non-null `idempotency_key`.
--   3. Deadlock-free concurrency safety:
--        Enforces a strict total lock hierarchy compatible with
--        `reserve_order_refund_atomic`, `finalize_order_refund_atomic`,
--        `record_webhook_refund_atomic`, and the 0028 ownership triggers:
--          L1: `refund_res_idem:<idempotency_key>` (when key provided)
--          L2: `order_refund:<order_number>`
--          L3: `public.orders FOR UPDATE`
--          L4: `public.order_refunds FOR UPDATE`
--          L5: `gateway_refund:<provider>:<gateway_refund_id>` (on confirm)
--   4. Idempotent identical retries & rejection of conflicting retries:
--        - Replaying the identical `(action, gateway_refund_id, idempotency_key)`
--          on an already-resolved reservation returns `ok = true`,
--          `code = 'ALREADY_RESOLVED'`, `idempotent_replay = true` with zero
--          state mutation or duplicate accounting.
--        - Retrying with a conflicting action, gateway_refund_id, or
--          idempotency_key returns `ok = false`, `code = 'RESOLUTION_CONFLICT'`
--          (or `IDEMPOTENCY_KEY_CONFLICT` if reusing a key across reservations),
--          leaves financial state untouched, and appends a `'rejected'` audit row.
--   5. Gateway refund-ID validation & cross-table ownership verification:
--        Validates format, rejects gateway IDs on `release`, enforces no
--        mismatch with any already-attached `gateway_refund_id`, and checks
--        both `public.order_refunds` and `public.provider_refund_ledger` under
--        the L5 gateway advisory lock before finalization. Any conflict keeps
--        the reservation HELD (`unknown`, `heldForReview = true`), leaves the
--        owning order untouched, and logs an append-only `'rejected'` audit row.
--   6. Preserves Phases 1–5 invariants:
--        - 0025: `confirm_processed` delegates finalization to
--                `finalize_order_refund_atomic`, corroborating provenance.
--        - 0026: Canonical `refund_effective_consumed_sub()` reporting.
--        - 0027: Held reservations never auto-released; reconciliation records
--                resolved atomically with resolution metadata.
--        - 0028: Single-owner gateway refund ID trigger, ledger immutability,
--                and FK integrity remain strictly enforced.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. APPEND-ONLY AUDIT TABLE (`public.refund_reservation_resolution_audit`)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.refund_reservation_resolution_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id uuid NOT NULL REFERENCES public.order_refunds(id) ON DELETE RESTRICT,
  order_number text NOT NULL REFERENCES public.orders(order_number) ON DELETE RESTRICT,
  provider text NOT NULL,
  idempotency_key text,
  action text NOT NULL CHECK (action IN ('release', 'confirm_processed')),
  outcome text NOT NULL CHECK (outcome IN ('resolved', 'rejected')),
  outcome_code text NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('admin', 'super_admin')),
  prior_status text NOT NULL,
  new_status text NOT NULL,
  gateway_refund_id text,
  notes text NOT NULL CHECK (length(trim(notes)) > 0),
  reconciliation_record_ids uuid[] NOT NULL DEFAULT '{}',
  raw_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refund_res_audit_refund_created
  ON public.refund_reservation_resolution_audit(refund_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_refund_res_audit_order_created
  ON public.refund_reservation_resolution_audit(order_number, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_refund_res_audit_actor_created
  ON public.refund_reservation_resolution_audit(actor_user_id, created_at DESC);

-- Schema-level invariant: a held reservation can be resolved at most once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_res_audit_one_resolved_per_refund
  ON public.refund_reservation_resolution_audit(refund_id)
  WHERE outcome = 'resolved';

-- Schema-level invariant: a resolved idempotency key belongs to at most one reservation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_res_audit_unique_resolved_idem_key
  ON public.refund_reservation_resolution_audit(idempotency_key)
  WHERE outcome = 'resolved' AND idempotency_key IS NOT NULL;

ALTER TABLE public.refund_reservation_resolution_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.refund_reservation_resolution_audit
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.refund_reservation_resolution_audit TO service_role;

-- Append-only immutability trigger (blocks UPDATE, DELETE, and TRUNCATE)
CREATE OR REPLACE FUNCTION public.refund_reservation_resolution_audit_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'refund_reservation_resolution_audit is append-only; TRUNCATE is forbidden'
      USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'refund_reservation_resolution_audit is append-only; % is forbidden (row %)',
    TG_OP, OLD.id
    USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION public.refund_reservation_resolution_audit_append_only_guard()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_refund_res_audit_append_only ON public.refund_reservation_resolution_audit;
CREATE TRIGGER trg_refund_res_audit_append_only
  BEFORE UPDATE OR DELETE ON public.refund_reservation_resolution_audit
  FOR EACH ROW
  EXECUTE FUNCTION public.refund_reservation_resolution_audit_append_only_guard();

DROP TRIGGER IF EXISTS trg_refund_res_audit_no_truncate ON public.refund_reservation_resolution_audit;
CREATE TRIGGER trg_refund_res_audit_no_truncate
  BEFORE TRUNCATE ON public.refund_reservation_resolution_audit
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.refund_reservation_resolution_audit_append_only_guard();

-- -----------------------------------------------------------------------------
-- 2. INTERNAL DB-ENFORCED ADMIN AUTHORIZATION HELPER
-- -----------------------------------------------------------------------------
-- Resolves the actor's highest authoritative refund-resolution role directly
-- from `public.user_roles` joined to `auth.users`. Mirrors `payments:manage`
-- RBAC (`admin` and `super_admin` only; `customer` and absent/revoked rows
-- return NULL). Never callable directly by clients or service_role.

CREATE OR REPLACE FUNCTION public.resolve_authorized_refund_admin_role(p_actor_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT ur.role
  INTO v_role
  FROM public.user_roles ur
  JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.user_id = p_actor_user_id
    AND ur.role IN ('super_admin', 'admin')
  ORDER BY CASE ur.role WHEN 'super_admin' THEN 0 ELSE 1 END
  LIMIT 1;

  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_authorized_refund_admin_role(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. UPGRADED ATOMIC HELD-RESERVATION RESOLUTION RPC
-- -----------------------------------------------------------------------------
-- Drop the 0027 6-argument stub and any prior 7-argument version so there is
-- strictly one unambiguous overload (backward-compatible with 4–6 positional
-- arguments as well as named PostgREST RPC parameters).

DROP FUNCTION IF EXISTS public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text);

CREATE FUNCTION public.resolve_held_refund_reservation(
  p_refund_id uuid,
  p_action text,
  p_notes text,
  p_actor_user_id uuid,
  p_gateway_refund_id text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE(
  ok boolean,
  code text,
  refund_id uuid,
  order_number text,
  refund_status text,
  action text,
  gateway_refund_id text,
  idempotent_replay boolean,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text,
  audit_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_actor_role text;
  v_action text := LOWER(trim(COALESCE(p_action, '')));
  v_notes text := trim(COALESCE(p_notes, ''));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_idem_key text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_meta jsonb := COALESCE(p_raw_meta, '{}'::jsonb);

  v_order_number text;
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_prior_audit public.refund_reservation_resolution_audit%ROWTYPE;
  v_idem_other public.refund_reservation_resolution_audit%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
  v_pr_same public.provider_refund_ledger%ROWTYPE;
  v_fin record;

  v_legacy_action text;
  v_conflict_code text;
  v_owning_order text;
  v_owning_id uuid;
  v_res jsonb;
  v_resolved_recon_ids uuid[] := '{}';
  v_audit_id uuid;

  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_refunded_inr numeric(12, 2);
  v_processed_sub bigint := 0;
  v_pr_processed_sub bigint := 0;
  v_eff_sub bigint := 0;
BEGIN
  -- ---------------------------------------------------------------------------
  -- Step 1: Database-enforced admin authorization (fail closed before lookup)
  -- ---------------------------------------------------------------------------
  v_actor_role := public.resolve_authorized_refund_admin_role(p_actor_user_id);
  IF v_actor_role IS NULL THEN
    RETURN QUERY SELECT
      false, 'UNAUTHORIZED_ACTOR'::text, p_refund_id, NULL::text, NULL::text,
      NULLIF(v_action, ''), v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 2: Strict input validation
  -- ---------------------------------------------------------------------------
  IF v_action NOT IN ('release', 'confirm_processed') THEN
    RETURN QUERY SELECT
      false, 'INVALID_ACTION'::text, p_refund_id, NULL::text, NULL::text,
      NULLIF(v_action, ''), v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_notes = '' THEN
    RETURN QUERY SELECT
      false, 'NOTES_REQUIRED'::text, p_refund_id, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_idem_key IS NOT NULL THEN
    IF length(v_idem_key) > 128 OR v_idem_key ~ '[[:cntrl:]]' THEN
      RETURN QUERY SELECT
        false, 'INVALID_IDEMPOTENCY_KEY'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  IF v_action = 'release' THEN
    IF v_gw_refund_id IS NOT NULL THEN
      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    -- confirm_processed requires a well-formed non-empty gateway refund ID
    IF v_gw_refund_id IS NULL THEN
      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_REQUIRED'::text, p_refund_id, NULL::text, NULL::text,
        v_action, NULL::text, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
    IF length(v_gw_refund_id) < 3 OR length(v_gw_refund_id) > 255
       OR v_gw_refund_id ~ '[[:space:][:cntrl:]]' THEN
      RETURN QUERY SELECT
        false, 'INVALID_GATEWAY_REFUND_ID'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  IF p_refund_id IS NULL THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, NULL::uuid, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 3: Level 1 lock on idempotency_key (if provided) + cross-refund guard
  -- ---------------------------------------------------------------------------
  IF v_idem_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('refund_res_idem:' || v_idem_key));

    SELECT a.* INTO v_idem_other
    FROM public.refund_reservation_resolution_audit a
    WHERE a.idempotency_key = v_idem_key
      AND a.outcome = 'resolved'
      AND a.refund_id <> p_refund_id
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        false, 'IDEMPOTENCY_KEY_CONFLICT'::text, p_refund_id, v_idem_other.order_number, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, v_idem_other.id;
      RETURN;
    END IF;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 4: Unlocked order lookup -> canonical Level 2 -> Level 3 -> Level 4 locks
  -- (Exact same lock order as reserve/finalize/webhook RPCs: zero deadlock cycle)
  -- ---------------------------------------------------------------------------
  SELECT r.order_number
  INTO v_order_number
  FROM public.order_refunds r
  WHERE r.id = p_refund_id;

  IF NOT FOUND OR v_order_number IS NULL THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, p_refund_id, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || v_order_number));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = v_order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, p_refund_id, v_order_number, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, p_refund_id, v_order.order_number, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, v_order.payment_status, NULL::uuid;
    RETURN;
  END IF;

  -- Precompute canonical order currency & totals for consistent return reporting
  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT COALESCE(SUM(
    CASE
      WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
      THEN COALESCE(r.refund_amount_subunits, 0)
      ELSE 0
    END
  ), 0)::bigint
  INTO v_processed_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_processed_sub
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

  v_eff_sub := public.refund_effective_consumed_sub(
    v_refunded_inr, v_total_inr, v_order_total_sub, v_processed_sub + v_pr_processed_sub
  );

  -- ---------------------------------------------------------------------------
  -- Step 5: Idempotent retry vs. conflicting retry detection
  -- ---------------------------------------------------------------------------
  SELECT a.* INTO v_prior_audit
  FROM public.refund_reservation_resolution_audit a
  WHERE a.refund_id = v_refund.id
    AND a.outcome = 'resolved'
  LIMIT 1;

  IF FOUND THEN
    IF v_prior_audit.action = v_action
       AND v_prior_audit.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
       AND v_prior_audit.idempotency_key IS NOT DISTINCT FROM v_idem_key THEN
      -- Identical retry: no state change, no duplicate ledger/audit write
      RETURN QUERY SELECT
        true, 'ALREADY_RESOLVED'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_prior_audit.action, v_refund.gateway_refund_id,
        true, v_eff_sub, v_refunded_inr, v_order.payment_status, v_prior_audit.id;
      RETURN;
    END IF;

    -- Conflicting retry on an already-resolved reservation: reject & audit
    INSERT INTO public.refund_reservation_resolution_audit (
      refund_id, order_number, provider, idempotency_key, action,
      outcome, outcome_code, actor_user_id, actor_role,
      prior_status, new_status, gateway_refund_id, notes, raw_meta
    )
    VALUES (
      v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
      v_idem_key, v_action, 'rejected', 'RESOLUTION_CONFLICT',
      p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
      v_gw_refund_id, left(v_notes, 1000),
      v_meta || jsonb_build_object(
        'priorResolutionAuditId', v_prior_audit.id,
        'priorAction', v_prior_audit.action,
        'priorGatewayRefundId', v_prior_audit.gateway_refund_id,
        'priorIdempotencyKey', v_prior_audit.idempotency_key
      )
    )
    RETURNING id INTO v_audit_id;

    RETURN QUERY SELECT
      false, 'RESOLUTION_CONFLICT'::text, v_refund.id, v_order.order_number,
      v_refund.status, v_action, v_refund.gateway_refund_id,
      false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
    RETURN;
  END IF;

  -- Legacy 0027 resolution compatibility (resolved prior to 0029 audit table)
  IF COALESCE(v_refund.raw_meta->>'heldForReview', 'false') = 'false'
     AND (v_refund.raw_meta ? 'resolution')
     AND v_refund.status IN ('failed', 'processed') THEN
    v_legacy_action := LOWER(trim(COALESCE(v_refund.raw_meta->'resolution'->>'action', '')));
    IF v_legacy_action IN ('release', 'confirm_processed') THEN
      IF v_legacy_action = v_action
         AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
         AND v_idem_key IS NULL THEN
        RETURN QUERY SELECT
          true, 'ALREADY_RESOLVED'::text, v_refund.id, v_order.order_number,
          v_refund.status, v_legacy_action, v_refund.gateway_refund_id,
          true, v_eff_sub, v_refunded_inr, v_order.payment_status, NULL::uuid;
        RETURN;
      END IF;

      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_idem_key, v_action, 'rejected', 'RESOLUTION_CONFLICT',
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object(
          'legacyResolution', v_refund.raw_meta->'resolution',
          'priorGatewayRefundId', v_refund.gateway_refund_id
        )
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, 'RESOLUTION_CONFLICT'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 6: Verify reservation is genuinely HELD for review
  -- ---------------------------------------------------------------------------
  IF v_refund.status <> 'unknown'
     OR COALESCE(v_refund.raw_meta->>'heldForReview', 'false') <> 'true' THEN
    RETURN QUERY SELECT
      false, 'NOT_HELD'::text, v_refund.id, v_order.order_number,
      v_refund.status, v_action, v_refund.gateway_refund_id,
      false, v_eff_sub, v_refunded_inr, v_order.payment_status, NULL::uuid;
    RETURN;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 7: Gateway refund-ID ownership validation (confirm_processed)
  -- ---------------------------------------------------------------------------
  IF v_action = 'confirm_processed' THEN
    -- Never silently replace an already-attached gateway refund ID
    IF v_refund.gateway_refund_id IS NOT NULL
       AND v_refund.gateway_refund_id <> v_gw_refund_id THEN
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_idem_key, v_action, 'rejected', 'GATEWAY_REFUND_ID_MISMATCH',
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object('existingGatewayRefundId', v_refund.gateway_refund_id)
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_MISMATCH'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;

    -- Level 5 lock: serializes gateway refund ID ownership across concurrent orders
    PERFORM pg_advisory_xact_lock(
      hashtext('gateway_refund:' || v_refund.provider || ':' || v_gw_refund_id)
    );

    -- Check order_refunds for cross-order or same-order duplicate ownership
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
      v_conflict_code := CASE
        WHEN v_gw_conflict.order_number <> v_order.order_number
          THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
    ELSE
      -- Check provider_refund_ledger for cross-order ownership
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE pl.provider = v_refund.provider
        AND pl.gateway_refund_id = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;

      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
        v_conflict_code := 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text;
      ELSE
        -- Check provider_refund_ledger on same order for terminal failed contradiction
        SELECT pl.* INTO v_pr_same
        FROM public.provider_refund_ledger pl
        WHERE pl.provider = v_refund.provider
          AND pl.gateway_refund_id = v_gw_refund_id
          AND pl.order_number = v_order.order_number
          AND pl.status = 'failed'
        LIMIT 1;

        IF FOUND THEN
          v_owning_order := v_pr_same.order_number;
          v_owning_id := v_pr_same.id;
          v_conflict_code := 'GATEWAY_REFUND_FAILED_IN_LEDGER'::text;
        END IF;
      END IF;
    END IF;

    IF v_conflict_code IS NOT NULL THEN
      -- Hold remains strictly intact; owning order/refund untouched; audit rejected attempt
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_idem_key, v_action, 'rejected', v_conflict_code,
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object(
          'owningOrderNumber', v_owning_order,
          'owningRecordId', v_owning_id,
          'reservationHeld', true
        )
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, v_conflict_code, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 8: Execute atomic resolution
  -- ---------------------------------------------------------------------------
  v_res := jsonb_build_object(
    'action', v_action,
    'actor', p_actor_user_id,
    'actorRole', v_actor_role,
    'idempotencyKey', v_idem_key,
    'notes', left(v_notes, 1000),
    'at', now()
  );

  IF v_action = 'release' THEN
    UPDATE public.order_refunds x
    SET
      status = 'failed',
      error_message = left('Released after review: ' || v_notes, 500),
      raw_meta = COALESCE(x.raw_meta, '{}'::jsonb) || v_meta
        || jsonb_build_object('heldForReview', false, 'resolution', v_res),
      updated_at = now()
    WHERE x.id = v_refund.id;

    -- Re-read updated reservation; orders.refunded_inr & payment_status untouched
    SELECT r.* INTO v_refund FROM public.order_refunds r WHERE r.id = v_refund.id;
  ELSE
    -- confirm_processed: delegate to finalize_order_refund_atomic to preserve
    -- 100% of Phases 1–5 canonical accounting, FX residual handling, and 0025 provenance
    SELECT * INTO v_fin
    FROM public.finalize_order_refund_atomic(
      v_refund.id,
      v_refund.order_number,
      'processed',
      v_gw_refund_id,
      NULL,
      v_meta || jsonb_build_object('heldForReview', false, 'resolution', v_res)
    );

    IF NOT COALESCE(v_fin.ok, false) THEN
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_idem_key, v_action, 'rejected', COALESCE(v_fin.code, 'FINALIZE_FAILED'),
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object('finalizeCode', v_fin.code, 'finalizeStatus', v_fin.status)
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, COALESCE(v_fin.code, 'FINALIZE_FAILED')::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;

    -- Refresh order & refund snapshots after canonical finalization
    SELECT o.* INTO v_order FROM public.orders o WHERE o.id = v_order.id;
    SELECT r.* INTO v_refund FROM public.order_refunds r WHERE r.id = v_refund.id;
    v_eff_sub := COALESCE(v_fin.cumulative_refunded_subunits, v_eff_sub);
    v_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  END IF;

  -- ---------------------------------------------------------------------------
  -- Step 9: Resolve matching open/acknowledged reconciliation records
  -- ---------------------------------------------------------------------------
  WITH resolved_recs AS (
    UPDATE public.financial_reconciliation_records fr
    SET
      status = 'resolved',
      resolved_at = now(),
      resolved_by = p_actor_user_id,
      resolution_notes = left(v_action || ' (' || v_actor_role || '): ' || v_notes, 1000),
      updated_at = now()
    WHERE fr.refund_id = v_refund.id
      AND fr.status IN ('open', 'acknowledged')
      AND fr.record_type IN ('cross_order_refund_conflict', 'duplicate_gateway_refund_review')
    RETURNING fr.id
  )
  SELECT COALESCE(array_agg(id ORDER BY id), '{}'::uuid[])
  INTO v_resolved_recon_ids
  FROM resolved_recs;

  -- ---------------------------------------------------------------------------
  -- Step 10: Append immutable audit record for completed resolution
  -- ---------------------------------------------------------------------------
  INSERT INTO public.refund_reservation_resolution_audit (
    refund_id, order_number, provider, idempotency_key, action,
    outcome, outcome_code, actor_user_id, actor_role,
    prior_status, new_status, gateway_refund_id, notes,
    reconciliation_record_ids, raw_meta
  )
  VALUES (
    v_refund.id, v_order.order_number, LOWER(COALESCE(v_refund.provider, 'razorpay')),
    v_idem_key, v_action, 'resolved', 'RESOLVED',
    p_actor_user_id, v_actor_role, 'unknown', v_refund.status,
    v_refund.gateway_refund_id, left(v_notes, 1000),
    v_resolved_recon_ids,
    v_meta || jsonb_build_object(
      'cumulativeRefundedSubunits', v_eff_sub,
      'cumulativeRefundedInr', v_refunded_inr,
      'orderPaymentStatus', v_order.payment_status
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY SELECT
    true, 'RESOLVED'::text, v_refund.id, v_order.order_number,
    v_refund.status, v_action, v_refund.gateway_refund_id,
    false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
END;
$f$;

REVOKE ALL ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)
  TO service_role;
