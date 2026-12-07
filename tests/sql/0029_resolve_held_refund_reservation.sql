-- =============================================================================
-- MK TRADERS — Local PostgreSQL Validation Suite for Migration 0029 (Phase 6)
-- =============================================================================
-- Run AFTER migrations 0001–0029 on a local scratch database ONLY.
-- NEVER run against hosted or production Supabase.
--
-- Usage:
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/0029_resolve_held_refund_reservation.sql
--
-- Everything executes inside a single transaction and ends with ROLLBACK.
-- =============================================================================

BEGIN;

CREATE FUNCTION pg_temp.expect_sqlstate(p_sql text, p_state text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state THEN
      RAISE EXCEPTION 'expected SQLSTATE % got % (%) for: %', p_state, SQLSTATE, SQLERRM, p_sql;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'expected SQLSTATE % but statement succeeded: %', p_state, p_sql;
END;
$$;

CREATE FUNCTION pg_temp.assert_true(p_cond boolean, p_msg text)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT COALESCE(p_cond, false) THEN
    RAISE EXCEPTION 'ASSERTION FAILED: %', p_msg;
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 0. FIXTURES: AUTH USERS, RBAC ROLES, AND ORDERS
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-4111-8111-111111111111';
  v_super_admin_id uuid := '22222222-2222-4222-8222-222222222222';
  v_customer_id uuid := '33333333-3333-4333-8333-333333333333';
  v_no_role_id uuid := '44444444-4444-4444-8444-444444444444';
  v_revoked_admin_id uuid := '55555555-5555-4555-8555-555555555555';
  v_ghost_id uuid := '99999999-9999-4999-8999-999999999999';

  v_res record;
  v_fin record;
  v_out record;
  v_out2 record;

  v_ref_b_owner uuid;
  v_ref_a_held uuid;
  v_ref_a_second uuid;
  v_ref_c_held1 uuid;
  v_ref_c_held2 uuid;
  v_ref_c_pending uuid;
  v_ref_c_unheld_unknown uuid;
  v_ref_legacy_held uuid;
  v_ref_jpy_held uuid;
  v_ref_gw_tests uuid;
  v_ref_same_ledger_held uuid;
  v_ref_unkeyed_held uuid;
  v_ref_attached_gw_held uuid;

  v_audit_rel_id uuid;
  v_audit_conf1_id uuid;
  v_audit_unkeyed_id uuid;

  v_count bigint;
  v_ord public.orders%ROWTYPE;
  v_ref public.order_refunds%ROWTYPE;
  v_audit public.refund_reservation_resolution_audit%ROWTYPE;
  v_lock_count bigint;
BEGIN
  -- Seed auth.users (compatible with Supabase auth.users schema)
  INSERT INTO auth.users (id)
  VALUES
    (v_admin_id),
    (v_super_admin_id),
    (v_customer_id),
    (v_no_role_id),
    (v_revoked_admin_id)
  ON CONFLICT (id) DO NOTHING;

  -- Seed authoritative RBAC roles
  INSERT INTO public.user_roles (user_id, role)
  VALUES
    (v_admin_id, 'admin'),
    (v_super_admin_id, 'super_admin'),
    (v_customer_id, 'customer'),
    (v_revoked_admin_id, 'admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  -- Seed test orders
  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, delivery_address,
    subtotal_inr, total_inr, refunded_inr, payment_status,
    provider_currency, payment_currency, catalog_currency, provider_amount_subunits
  )
  VALUES
    ('T29-A', 'Customer A', '9000000001', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T29-B', 'Customer B', '9000000002', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T29-C', 'Customer C', '9000000003', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T29-LEGACY', 'Customer Legacy', '9000000004', '{}'::jsonb, 1000, 1000, 600, 'partially_refunded', 'INR', 'INR', 'INR', 100000),
    ('T29-JPY', 'Customer JPY', '9000000005', '{}'::jsonb, 550, 550, 0, 'paid', 'JPY', 'JPY', 'INR', 1000),
    ('T29-GW', 'Customer GW', '9000000006', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T29-LED', 'Customer Ledger', '9000000007', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000);

  -- Establish a legitimate processed refund on T29-B owning 'rfnd_t29_owned_b'
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-B', 'razorpay', 200, 'INR', 20000, 't29-b-owner-1', 'valid refund', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T29-B owner reserve should succeed');
  v_ref_b_owner := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b_owner, 'T29-B', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(v_fin.ok AND v_fin.status = 'processed', 'T29-B owner finalize should succeed');

  -- Establish a provider_refund_ledger row on T29-B owning 'rfnd_t29_ledger_b'
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status
  )
  VALUES ('T29-B', 'razorpay', 'rfnd_t29_ledger_b', 'INR', 5000, 50.00, 'processed');

  -- Establish a HELD reservation on T29-A via real Phase 3 cross-order collision
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-A', 'razorpay', 600, 'INR', 60000, 't29-a-hold-1', 'partial refund', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T29-A reserve should succeed');
  v_ref_a_held := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_a_held, 'T29-A', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_fin.status = 'unknown',
    'T29-A collision must hold reservation at unknown'
  );

  -- ===========================================================================
  -- TEST 1: PRIVILEGE HARDENING & DATABASE-ENFORCED ADMIN AUTHORIZATION
  -- ===========================================================================
  -- Verify RLS enabled on audit table
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'refund_reservation_resolution_audit'
    AND c.relrowsecurity = true;
  PERFORM pg_temp.assert_true(v_count = 1, 'RLS must be enabled on refund_reservation_resolution_audit');

  -- Verify function & table privileges (when Supabase roles exist in scratch DB)
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    PERFORM pg_temp.assert_true(
      NOT has_function_privilege('anon', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE'),
      'anon must NOT have EXECUTE on resolve_held_refund_reservation'
    );
    PERFORM pg_temp.assert_true(
      NOT has_table_privilege('anon', 'public.refund_reservation_resolution_audit', 'SELECT'),
      'anon must NOT have SELECT on audit table'
    );
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    PERFORM pg_temp.assert_true(
      NOT has_function_privilege('authenticated', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE'),
      'authenticated must NOT have EXECUTE on resolve_held_refund_reservation'
    );
    PERFORM pg_temp.assert_true(
      NOT has_table_privilege('authenticated', 'public.refund_reservation_resolution_audit', 'SELECT'),
      'authenticated must NOT have SELECT on audit table'
    );
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    PERFORM pg_temp.assert_true(
      has_function_privilege('service_role', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE'),
      'service_role MUST have EXECUTE on resolve_held_refund_reservation'
    );
    PERFORM pg_temp.assert_true(
      NOT has_function_privilege('service_role', 'public.resolve_authorized_refund_admin_role(uuid)', 'EXECUTE'),
      'service_role must NOT have direct EXECUTE on internal role helper'
    );
    PERFORM pg_temp.assert_true(
      has_table_privilege('service_role', 'public.refund_reservation_resolution_audit', 'SELECT')
      AND NOT has_table_privilege('service_role', 'public.refund_reservation_resolution_audit', 'INSERT')
      AND NOT has_table_privilege('service_role', 'public.refund_reservation_resolution_audit', 'UPDATE')
      AND NOT has_table_privilege('service_role', 'public.refund_reservation_resolution_audit', 'DELETE'),
      'service_role must have SELECT-only privilege on audit table'
    );
  END IF;

  -- NULL actor rejected
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Attempt with NULL actor', NULL
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'NULL actor must fail with UNAUTHORIZED_ACTOR');

  -- Non-existent user UUID rejected
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Attempt with ghost user', v_ghost_id
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'Ghost actor must fail with UNAUTHORIZED_ACTOR');

  -- Customer role rejected
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Attempt by customer', v_customer_id
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'Customer actor must fail with UNAUTHORIZED_ACTOR');

  -- Auth user with zero user_roles rows rejected
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Attempt by user without role', v_no_role_id
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'User without role must fail with UNAUTHORIZED_ACTOR');

  -- Unauthorized actor on non-existent refund_id STILL returns UNAUTHORIZED_ACTOR (no existence leak)
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    gen_random_uuid(), 'release', 'Probe nonexistent refund', v_customer_id
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'Unauthorized probe must fail with UNAUTHORIZED_ACTOR');

  -- Revoked admin rejected immediately after role removal
  DELETE FROM public.user_roles WHERE user_id = v_revoked_admin_id;
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Attempt by revoked admin', v_revoked_admin_id
  );
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'UNAUTHORIZED_ACTOR', 'Revoked admin must fail with UNAUTHORIZED_ACTOR');

  -- Confirm held reservation remained completely untouched after all unauthorized attempts
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_a_held;
  PERFORM pg_temp.assert_true(
    v_ref.status = 'unknown' AND v_ref.raw_meta->>'heldForReview' = 'true',
    'Unauthorized attempts must not alter held reservation'
  );

  -- ===========================================================================
  -- TEST 2: INPUT VALIDATION & HELD-STATE GUARDS
  -- ===========================================================================
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'approve', 'Bad action', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'INVALID_ACTION', 'Invalid action rejected');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'release', '   ', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'NOTES_REQUIRED', 'Blank notes rejected');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'release', 'Valid notes', v_admin_id, 'rfnd_unexpected');
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE', 'Gateway ID rejected on release');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'confirm_processed', 'Missing gw id', v_admin_id, '   ');
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'GATEWAY_REFUND_ID_REQUIRED', 'Missing gateway ID rejected on confirm_processed');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'confirm_processed', 'Short gw id', v_admin_id, 'ab');
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'INVALID_GATEWAY_REFUND_ID', 'Too-short gateway ID rejected');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'confirm_processed', 'Space gw id', v_admin_id, 'rfnd with space');
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'INVALID_GATEWAY_REFUND_ID', 'Whitespace in gateway ID rejected');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_a_held, 'release', 'Long idem', v_admin_id, NULL, '{}'::jsonb, repeat('k', 129));
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'INVALID_IDEMPOTENCY_KEY', 'Overlong idempotency key rejected');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(gen_random_uuid(), 'release', 'Missing refund', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'NOT_FOUND', 'Unknown refund_id returns NOT_FOUND');

  -- Non-held rows (processed, pending, unheld unknown) must return NOT_HELD
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_b_owner, 'release', 'Try on processed row', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'NOT_HELD', 'Processed row must return NOT_HELD');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-C', 'razorpay', 100, 'INR', 10000, 't29-c-pending', 'pending check', v_admin_id
  );
  v_ref_c_pending := v_res.refund_id;
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_c_pending, 'release', 'Try on pending row', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'NOT_HELD', 'Pending row must return NOT_HELD');

  -- Transition pending row to plain unknown (without heldForReview = true) and verify NOT_HELD
  UPDATE public.order_refunds SET status = 'unknown', updated_at = now() WHERE id = v_ref_c_pending;
  v_ref_c_unheld_unknown := v_ref_c_pending;
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(v_ref_c_unheld_unknown, 'release', 'Try on unheld unknown', v_admin_id);
  PERFORM pg_temp.assert_true(NOT v_out.ok AND v_out.code = 'NOT_HELD', 'Unheld unknown row must return NOT_HELD');

  -- Fail out the helper row so T29-C starts clean with 100000 refundable balance
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(v_ref_c_unheld_unknown, 'T29-C', 'failed', NULL, 'cleanup', '{}'::jsonb);
  PERFORM pg_temp.assert_true(v_fin.ok AND v_fin.status = 'failed', 'Helper row cleanup should succeed');

  -- ===========================================================================
  -- TEST 3: RELEASE LIFECYCLE & BALANCE RESTORATION
  -- ===========================================================================
  -- While T29-A's 60000 reservation is HELD, reserving 50000 must be blocked (only 40000 free)
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-A', 'razorpay', 500, 'INR', 50000, 't29-a-blocked-while-held', 'should fail', v_admin_id
  );
  PERFORM pg_temp.assert_true(NOT v_res.ok, 'Held reservation must continue consuming balance before admin release');

  -- Admin releases T29-A held reservation
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Verified in Razorpay: refund never created', v_admin_id,
    NULL, '{"ticket":"SUP-101"}'::jsonb, 'idem-t29-rel-a'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.code = 'RESOLVED'
    AND v_out.idempotent_replay = false
    AND v_out.refund_id = v_ref_a_held
    AND v_out.order_number = 'T29-A'
    AND v_out.refund_status = 'failed'
    AND v_out.action = 'release'
    AND v_out.gateway_refund_id IS NULL
    AND v_out.cumulative_refunded_subunits = 0
    AND v_out.cumulative_refunded_inr = 0
    AND v_out.order_payment_status = 'paid'
    AND v_out.audit_id IS NOT NULL,
    'Release resolution should succeed with expected return fields'
  );
  v_audit_rel_id := v_out.audit_id;

  -- Check order_refunds, orders, financial_reconciliation_records, and audit table
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_a_held;
  PERFORM pg_temp.assert_true(
    v_ref.status = 'failed'
    AND v_ref.raw_meta->>'heldForReview' = 'false'
    AND v_ref.raw_meta->'resolution'->>'action' = 'release'
    AND v_ref.raw_meta->'resolution'->>'actorRole' = 'admin',
    'Released order_refunds row metadata and status must be updated'
  );

  SELECT * INTO v_ord FROM public.orders WHERE order_number = 'T29-A';
  PERFORM pg_temp.assert_true(
    v_ord.refunded_inr = 0 AND v_ord.payment_status = 'paid',
    'Release must NOT mutate orders.refunded_inr or payment_status'
  );

  SELECT count(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE refund_id = v_ref_a_held AND status = 'resolved' AND resolved_by = v_admin_id;
  PERFORM pg_temp.assert_true(v_count = 1, 'Open cross_order_refund_conflict record must be marked resolved');

  SELECT * INTO v_audit FROM public.refund_reservation_resolution_audit WHERE id = v_audit_rel_id;
  PERFORM pg_temp.assert_true(
    v_audit.outcome = 'resolved'
    AND v_audit.outcome_code = 'RESOLVED'
    AND v_audit.action = 'release'
    AND v_audit.actor_user_id = v_admin_id
    AND v_audit.actor_role = 'admin'
    AND v_audit.prior_status = 'unknown'
    AND v_audit.new_status = 'failed'
    AND v_audit.idempotency_key = 'idem-t29-rel-a'
    AND array_length(v_audit.reconciliation_record_ids, 1) = 1,
    'Append-only audit row must capture release details and resolved reconciliation IDs'
  );

  -- Full 100000 balance is now restored and reservable on T29-A
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-A', 'razorpay', 1000, 'INR', 100000, 't29-a-after-release', 'full refund after release', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'Released balance must be immediately available to reserve again');
  v_ref_a_second := v_res.refund_id;

  -- ===========================================================================
  -- TEST 4: CONFIRM_PROCESSED LIFECYCLE & PHASES 1–5 ACCOUNTING INVARIANTS
  -- ===========================================================================
  -- Reserve 40000 on T29-C and hold it via real collision
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-C', 'razorpay', 400, 'INR', 40000, 't29-c-hold-1', 'partial 400', v_super_admin_id
  );
  v_ref_c_held1 := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_c_held1, 'T29-C', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.status = 'unknown', 'T29-C first reservation must be held');

  -- Super admin confirms processed with authentic gateway refund ID
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_c_held1, 'confirm_processed', 'Confirmed settlement in Razorpay dashboard', v_super_admin_id,
    'rfnd_t29_real_c1', '{"ticket":"SUP-201"}'::jsonb, 'idem-t29-conf-c1'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.code = 'RESOLVED'
    AND v_out.idempotent_replay = false
    AND v_out.refund_status = 'processed'
    AND v_out.action = 'confirm_processed'
    AND v_out.gateway_refund_id = 'rfnd_t29_real_c1'
    AND v_out.cumulative_refunded_subunits = 40000
    AND v_out.cumulative_refunded_inr = 400.00
    AND v_out.order_payment_status = 'partially_refunded'
    AND v_out.audit_id IS NOT NULL,
    'confirm_processed should finalize partial refund accurately'
  );
  v_audit_conf1_id := v_out.audit_id;

  -- Verify Phase 1 (0025) provenance corroborated
  SELECT * INTO v_ord FROM public.orders WHERE order_number = 'T29-C';
  PERFORM pg_temp.assert_true(
    v_ord.refunded_inr = 400.00
    AND v_ord.payment_status = 'partially_refunded'
    AND v_ord.refund_amount_provenance = 'runtime_corroborated'
    AND v_ord.refund_backfill_evaluated_at IS NOT NULL,
    'confirm_processed must preserve 0025 runtime_corroborated provenance'
  );

  -- Verify Phase 2 (0026) cap protection: 70000 blocked, 60000 allowed
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-C', 'razorpay', 700, 'INR', 70000, 't29-c-over', 'over refund', v_admin_id
  );
  PERFORM pg_temp.assert_true(NOT v_res.ok, 'Over-refund after confirm_processed must be blocked');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-C', 'razorpay', 600, 'INR', 60000, 't29-c-hold-2', 'remaining 600', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'Remaining 60000 reservation should succeed');
  v_ref_c_held2 := v_res.refund_id;

  -- Hold second reservation via same-order duplicate collision with 'rfnd_t29_real_c1'
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_c_held2, 'T29-C', 'processed', 'rfnd_t29_real_c1', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'DUPLICATE_GATEWAY_REFUND_ID' AND v_fin.status = 'unknown',
    'Same-order duplicate collision must hold second reservation'
  );

  -- Confirm second held reservation with distinct gateway ID -> full refund
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_c_held2, 'confirm_processed', 'Second refund settled with distinct ID', v_admin_id,
    'rfnd_t29_real_c2', '{}'::jsonb, 'idem-t29-conf-c2'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.code = 'RESOLVED'
    AND v_out.refund_status = 'processed'
    AND v_out.cumulative_refunded_subunits = 100000
    AND v_out.cumulative_refunded_inr = 1000.00
    AND v_out.order_payment_status = 'refunded',
    'Confirming remaining held reservation must transition order to fully refunded'
  );

  -- Verify legacy floor preservation (Phase 2 / 0026): T29-LEGACY starts at refunded_inr = 600
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-LEGACY', 'razorpay', 400, 'INR', 40000, 't29-leg-1', 'remaining 400', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T29-LEGACY reserve 40000 should succeed');
  v_ref_legacy_held := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_legacy_held, 'T29-LEGACY', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.status = 'unknown', 'T29-LEGACY collision should hold');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_legacy_held, 'confirm_processed', 'Confirmed legacy remainder', v_admin_id,
    'rfnd_t29_legacy_ok', '{}'::jsonb, 'idem-t29-legacy'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.cumulative_refunded_subunits = 100000
    AND v_out.cumulative_refunded_inr = 1000.00
    AND v_out.order_payment_status = 'refunded',
    'confirm_processed must respect 0026 canonical legacy floor and reach refunded'
  );

  -- Verify multi-currency JPY order accounting
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-JPY', 'stripe', 550, 'JPY', 1000, 't29-jpy-1', 'full JPY refund', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T29-JPY reserve should succeed');
  v_ref_jpy_held := v_res.refund_id;
  -- Hold via helper directly for stripe collision test
  UPDATE public.order_refunds
  SET status = 'unknown', raw_meta = raw_meta || '{"heldForReview":true}'::jsonb, updated_at = now()
  WHERE id = v_ref_jpy_held;

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_jpy_held, 'confirm_processed', 'Confirmed full JPY refund in Stripe', v_admin_id,
    're_t29_jpy_full', '{}'::jsonb, 'idem-t29-jpy'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.cumulative_refunded_subunits = 1000
    AND v_out.cumulative_refunded_inr = 550.00
    AND v_out.order_payment_status = 'refunded',
    'Multi-currency JPY confirm_processed must update subunits, INR, and payment_status accurately'
  );

  -- ===========================================================================
  -- TEST 5: IDEMPOTENT IDENTICAL RETRIES
  -- ===========================================================================
  -- Identical retry of release
  SELECT * INTO v_out2 FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'release', 'Verified in Razorpay: refund never created', v_admin_id,
    NULL, '{"ticket":"SUP-101"}'::jsonb, 'idem-t29-rel-a'
  );
  PERFORM pg_temp.assert_true(
    v_out2.ok
    AND v_out2.code = 'ALREADY_RESOLVED'
    AND v_out2.idempotent_replay = true
    AND v_out2.audit_id = v_audit_rel_id
    AND v_out2.refund_status = 'failed',
    'Identical release retry must return ALREADY_RESOLVED with idempotent_replay = true'
  );

  -- Identical retry of confirm_processed (no double accounting!)
  SELECT * INTO v_out2 FROM public.resolve_held_refund_reservation(
    v_ref_c_held1, 'confirm_processed', 'Confirmed settlement in Razorpay dashboard', v_super_admin_id,
    'rfnd_t29_real_c1', '{"ticket":"SUP-201"}'::jsonb, 'idem-t29-conf-c1'
  );
  PERFORM pg_temp.assert_true(
    v_out2.ok
    AND v_out2.code = 'ALREADY_RESOLVED'
    AND v_out2.idempotent_replay = true
    AND v_out2.audit_id = v_audit_conf1_id
    AND v_out2.refund_status = 'processed'
    AND v_out2.gateway_refund_id = 'rfnd_t29_real_c1'
    AND v_out2.cumulative_refunded_inr = 1000.00,
    'Identical confirm_processed retry must be idempotent without double counting'
  );

  SELECT count(*) INTO v_count
  FROM public.refund_reservation_resolution_audit
  WHERE refund_id = v_ref_c_held1 AND outcome = 'resolved';
  PERFORM pg_temp.assert_true(v_count = 1, 'Exactly one resolved audit row must exist after identical retry');

  -- Unkeyed (NULL idempotency_key) identical retry
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-GW', 'razorpay', 100, 'INR', 10000, 't29-gw-unkeyed', 'unkeyed test', v_admin_id
  );
  v_ref_unkeyed_held := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_unkeyed_held, 'T29-GW', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_unkeyed_held, 'release', 'Unkeyed release', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_out.ok AND v_out.code = 'RESOLVED', 'Unkeyed release should succeed');
  v_audit_unkeyed_id := v_out.audit_id;

  SELECT * INTO v_out2 FROM public.resolve_held_refund_reservation(
    v_ref_unkeyed_held, 'release', 'Unkeyed release retry', v_admin_id
  );
  PERFORM pg_temp.assert_true(
    v_out2.ok AND v_out2.code = 'ALREADY_RESOLVED' AND v_out2.idempotent_replay = true AND v_out2.audit_id = v_audit_unkeyed_id,
    'Unkeyed identical retry must return ALREADY_RESOLVED'
  );

  -- ===========================================================================
  -- TEST 6: CONFLICTING RETRIES REJECTION
  -- ===========================================================================
  -- 6a. Opposite action on released reservation (release -> confirm_processed)
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_a_held, 'confirm_processed', 'Trying to flip released to processed', v_admin_id,
    'rfnd_t29_flip_attempt', '{}'::jsonb, 'idem-t29-rel-a'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'RESOLUTION_CONFLICT' AND v_out.refund_status = 'failed' AND v_out.audit_id IS NOT NULL,
    'Flipping released reservation to confirm_processed must fail with RESOLUTION_CONFLICT'
  );

  -- 6b. Opposite action on confirmed reservation (confirm_processed -> release)
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_c_held1, 'release', 'Trying to flip confirmed to release', v_admin_id,
    NULL, '{}'::jsonb, 'idem-t29-conf-c1'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'RESOLUTION_CONFLICT' AND v_out.refund_status = 'processed',
    'Flipping confirmed reservation to release must fail with RESOLUTION_CONFLICT'
  );

  -- 6c. Same action with DIFFERENT gateway_refund_id
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_c_held1, 'confirm_processed', 'Trying different gateway ID', v_admin_id,
    'rfnd_t29_different_gw', '{}'::jsonb, 'idem-t29-conf-c1'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'RESOLUTION_CONFLICT' AND v_out.gateway_refund_id = 'rfnd_t29_real_c1',
    'Different gateway_refund_id on retry must fail with RESOLUTION_CONFLICT without mutating row'
  );

  -- 6d. Same action & gateway_refund_id with DIFFERENT idempotency_key
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_c_held1, 'confirm_processed', 'Trying different idem key', v_admin_id,
    'rfnd_t29_real_c1', '{}'::jsonb, 'idem-t29-conf-DIFFERENT'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'RESOLUTION_CONFLICT',
    'Different idempotency_key on resolved reservation must fail with RESOLUTION_CONFLICT'
  );

  -- 6e. Reusing an already-resolved idempotency_key on a DIFFERENT held reservation
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-GW', 'razorpay', 250, 'INR', 25000, 't29-gw-hold-main', 'gw ownership tests', v_admin_id
  );
  v_ref_gw_tests := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_gw_tests, 'T29-GW', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.status = 'unknown', 'T29-GW reservation must be held');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_gw_tests, 'release', 'Reusing key from T29-A', v_admin_id,
    NULL, '{}'::jsonb, 'idem-t29-rel-a'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'IDEMPOTENCY_KEY_CONFLICT',
    'Reusing resolved idempotency_key on another reservation must fail with IDEMPOTENCY_KEY_CONFLICT'
  );
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_gw_tests;
  PERFORM pg_temp.assert_true(
    v_ref.status = 'unknown' AND v_ref.raw_meta->>'heldForReview' = 'true',
    'IDEMPOTENCY_KEY_CONFLICT must leave target held reservation intact'
  );

  -- ===========================================================================
  -- TEST 7: GATEWAY REFUND-ID OWNERSHIP VALIDATION
  -- ===========================================================================
  -- 7a. Gateway ID owned by another order in public.order_refunds
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_gw_tests, 'confirm_processed', 'Attempt cross-order order_refunds ID', v_admin_id,
    'rfnd_t29_owned_b', '{}'::jsonb, 'idem-t29-gw-xord1'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_out.refund_status = 'unknown' AND v_out.audit_id IS NOT NULL,
    'Cross-order order_refunds gateway ID must fail with CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
  );

  -- 7b. Gateway ID owned by another order in public.provider_refund_ledger
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_gw_tests, 'confirm_processed', 'Attempt cross-order ledger ID', v_admin_id,
    'rfnd_t29_ledger_b', '{}'::jsonb, 'idem-t29-gw-xord2'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_out.refund_status = 'unknown' AND v_out.audit_id IS NOT NULL,
    'Cross-order provider_refund_ledger gateway ID must fail with CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
  );

  -- 7c. Gateway ID already owned by another refund on the SAME order in order_refunds
  INSERT INTO public.order_refunds (
    order_number, provider, gateway_refund_id, amount_inr, refund_currency, refund_amount_subunits, status
  )
  VALUES ('T29-GW', 'razorpay', 'rfnd_t29_gw_same_order', 100, 'INR', 10000, 'processed');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_gw_tests, 'confirm_processed', 'Attempt same-order duplicate ID', v_admin_id,
    'rfnd_t29_gw_same_order', '{}'::jsonb, 'idem-t29-gw-dup'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'DUPLICATE_GATEWAY_REFUND_ID' AND v_out.refund_status = 'unknown' AND v_out.audit_id IS NOT NULL,
    'Same-order duplicate gateway ID must fail with DUPLICATE_GATEWAY_REFUND_ID'
  );

  -- 7d. Gateway ID marked terminal 'failed' on SAME order in provider_refund_ledger
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status
  )
  VALUES ('T29-GW', 'razorpay', 'rfnd_t29_gw_failed_led', 'INR', 25000, 250.00, 'failed');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_gw_tests, 'confirm_processed', 'Attempt ledger-failed ID', v_admin_id,
    'rfnd_t29_gw_failed_led', '{}'::jsonb, 'idem-t29-gw-ledfail'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'GATEWAY_REFUND_FAILED_IN_LEDGER' AND v_out.refund_status = 'unknown',
    'Gateway ID failed in same-order ledger must fail with GATEWAY_REFUND_FAILED_IN_LEDGER'
  );

  -- Verify hold remained strictly intact and T29-B owning order remained untouched
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_gw_tests;
  PERFORM pg_temp.assert_true(
    v_ref.status = 'unknown' AND v_ref.raw_meta->>'heldForReview' = 'true' AND v_ref.gateway_refund_id IS NULL,
    'All gateway conflicts must keep reservation HELD without releasing or attaching ID'
  );
  SELECT * INTO v_ord FROM public.orders WHERE order_number = 'T29-B';
  PERFORM pg_temp.assert_true(
    v_ord.refunded_inr = 200.00 AND v_ord.payment_status = 'partially_refunded',
    'Owning order T29-B must remain completely untouched after cross-order conflict attempts'
  );

  -- 7e. Already-attached gateway_refund_id mismatch check
  INSERT INTO public.order_refunds (
    order_number, provider, gateway_refund_id, amount_inr, refund_currency, refund_amount_subunits, status, raw_meta
  )
  VALUES (
    'T29-GW', 'razorpay', 'rfnd_t29_attached_orig', 50, 'INR', 5000, 'unknown',
    '{"heldForReview":true}'::jsonb
  )
  RETURNING id INTO v_ref_attached_gw_held;

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_attached_gw_held, 'confirm_processed', 'Attempt overriding attached gateway ID', v_admin_id,
    'rfnd_t29_attached_other', '{}'::jsonb, 'idem-t29-attached-mismatch'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'GATEWAY_REFUND_ID_MISMATCH' AND v_out.gateway_refund_id = 'rfnd_t29_attached_orig',
    'Mismatched gateway ID against already-attached row must fail with GATEWAY_REFUND_ID_MISMATCH'
  );

  -- 7f. Same-order processed provider_refund_ledger linkage is legal and deduplicated (no double-counting!)
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status
  )
  VALUES ('T29-LED', 'razorpay', 'rfnd_t29_same_led_ok', 'INR', 30000, 300.00, 'processed');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T29-LED', 'razorpay', 300, 'INR', 30000, 't29-led-hold', 'link with same-order ledger', v_admin_id
  );
  v_ref_same_ledger_held := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_same_ledger_held, 'T29-LED', 'processed', 'rfnd_t29_owned_b', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.status = 'unknown', 'T29-LED reservation must be held');

  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_same_ledger_held, 'confirm_processed', 'Link to same-order processed ledger row', v_admin_id,
    'rfnd_t29_same_led_ok', '{}'::jsonb, 'idem-t29-same-led'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok
    AND v_out.code = 'RESOLVED'
    AND v_out.cumulative_refunded_subunits = 30000
    AND v_out.cumulative_refunded_inr = 300.00
    AND v_out.order_payment_status = 'partially_refunded',
    'Linking to same-order provider_refund_ledger row must succeed and deduplicate subunits (30000, not 60000)'
  );

  -- ===========================================================================
  -- TEST 8: CONCURRENCY LOCKING & SCHEMA-LEVEL UNIQUENESS INVARIANTS
  -- ===========================================================================
  -- Verify transaction-scoped advisory locks from the L1/L2/L5 hierarchy are held in pg_locks
  SELECT count(*) INTO v_lock_count
  FROM pg_locks
  WHERE pid = pg_backend_pid()
    AND locktype = 'advisory'
    AND granted = true
    AND (
      objid = hashtext('order_refund:T29-LED')
      OR objid = hashtext('refund_res_idem:idem-t29-same-led')
      OR objid = hashtext('gateway_refund:razorpay:rfnd_t29_same_led_ok')
    );
  PERFORM pg_temp.assert_true(
    v_lock_count = 3,
    format('Expected all 3 L1/L2/L5 advisory locks to be held in pg_locks, found %s', v_lock_count)
  );

  -- Schema-level invariant: cannot insert a second outcome='resolved' row for same refund_id
  PERFORM pg_temp.expect_sqlstate(
    format(
      $q$INSERT INTO public.refund_reservation_resolution_audit
         (refund_id, order_number, provider, action, outcome, outcome_code, actor_user_id, actor_role, prior_status, new_status, notes)
         VALUES (%L, 'T29-A', 'razorpay', 'release', 'resolved', 'RESOLVED', %L, 'admin', 'unknown', 'failed', 'duplicate resolved attempt')$q$,
      v_ref_a_held, v_admin_id
    ),
    '23505'
  );

  -- Schema-level invariant: cannot insert a second outcome='resolved' row with same idempotency_key
  PERFORM pg_temp.expect_sqlstate(
    format(
      $q$INSERT INTO public.refund_reservation_resolution_audit
         (refund_id, order_number, provider, idempotency_key, action, outcome, outcome_code, actor_user_id, actor_role, prior_status, new_status, notes)
         VALUES (%L, 'T29-GW', 'razorpay', 'idem-t29-rel-a', 'release', 'resolved', 'RESOLVED', %L, 'admin', 'unknown', 'failed', 'duplicate idem attempt')$q$,
      v_ref_gw_tests, v_admin_id
    ),
    '23505'
  );

  -- FK ON DELETE RESTRICT protects audited refund & order rows
  PERFORM pg_temp.expect_sqlstate(
    format($q$DELETE FROM public.order_refunds WHERE id = %L$q$, v_ref_a_held),
    '23503'
  );
  PERFORM pg_temp.expect_sqlstate(
    $q$DELETE FROM public.orders WHERE order_number = 'T29-A'$q$,
    '23503'
  );

  -- ===========================================================================
  -- TEST 9: APPEND-ONLY AUDIT IMMUTABILITY (UPDATE / DELETE / TRUNCATE BLOCKED)
  -- ===========================================================================
  PERFORM pg_temp.expect_sqlstate(
    format($q$UPDATE public.refund_reservation_resolution_audit SET notes = 'tampered' WHERE id = %L$q$, v_audit_rel_id),
    '23514'
  );
  PERFORM pg_temp.expect_sqlstate(
    format($q$DELETE FROM public.refund_reservation_resolution_audit WHERE id = %L$q$, v_audit_rel_id),
    '23514'
  );
  PERFORM pg_temp.expect_sqlstate(
    $q$TRUNCATE public.refund_reservation_resolution_audit$q$,
    '23514'
  );

  RAISE NOTICE 'ALL 0029 HELD-RESERVATION LIFECYCLE CHECKS PASSED';
END;
$$;

ROLLBACK;
