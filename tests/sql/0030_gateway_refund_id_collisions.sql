-- =============================================================================
-- MK TRADERS — Local PostgreSQL Validation Suite for Migration 0030 (Phase 8)
-- =============================================================================
-- Run AFTER migrations 0001–0030 on a local scratch database ONLY.
-- NEVER run against hosted or production Supabase.
--
-- Usage:
--   psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/0030_gateway_refund_id_collisions.sql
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
-- MAIN VALIDATION BLOCK
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-4111-8111-111111111130';
  v_super_admin_id uuid := '22222222-2222-4222-8222-222222222230';

  v_res record;
  v_fin record;
  v_wh record;
  v_out record;

  v_ref_a1 uuid;
  v_ref_a2 uuid;
  v_ref_b1 uuid;
  v_ref_b2 uuid;
  v_ref_c1 uuid;
  v_ref_c2 uuid;
  v_ref_d1 uuid;
  v_ref_d2 uuid;
  v_ref_e1 uuid;
  v_ref_e2 uuid;
  v_ref_f1 uuid;
  v_ref_g1 uuid;
  v_ref_h1 uuid;

  v_ord public.orders%ROWTYPE;
  v_ref public.order_refunds%ROWTYPE;
  v_count bigint;
  v_lock_count bigint;
  v_rec record;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 0. Seed auth users, RBAC roles, and scratch orders
  -- ---------------------------------------------------------------------------
  INSERT INTO auth.users (id)
  VALUES (v_admin_id), (v_super_admin_id)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES
    (v_admin_id, 'admin'),
    (v_super_admin_id, 'super_admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, delivery_address,
    subtotal_inr, total_inr, refunded_inr, payment_status,
    provider_currency, payment_currency, catalog_currency, provider_amount_subunits
  )
  VALUES
    ('T30-A', 'Order A', '9000000101', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-B', 'Order B', '9000000102', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-C', 'Order C', '9000000103', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-D', 'Order D', '9000000104', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-E', 'Order E', '9000000105', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-F', 'Order F', '9000000106', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-G', 'Order G', '9000000107', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000),
    ('T30-H', 'Order H', '9000000108', '{}'::jsonb, 1000, 1000, 0, 'paid', 'INR', 'INR', 'INR', 100000);

  -- ---------------------------------------------------------------------------
  -- 1. Trigger normalization, gateway_refund_id immutability, & cross-table 23505
  -- ---------------------------------------------------------------------------
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-A', 'razorpay', 200, 'INR', 20000, 't30-a-1', 'first valid refund', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T30-A reserve 1 should succeed');
  v_ref_a1 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_a1, 'T30-A', 'processed', '  rfnd_t30_owned_a  ', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(v_fin.ok AND v_fin.code = 'FINALIZED', 'T30-A finalize 1 should succeed');

  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_a1;
  PERFORM pg_temp.assert_true(v_ref.gateway_refund_id = 'rfnd_t30_owned_a', 'gateway_refund_id must be trimmed by trigger');
  PERFORM pg_temp.assert_true(v_ref.provider = 'razorpay', 'provider must be lowercase trimmed');

  -- Direct SQL attempt to silently overwrite gateway_refund_id on order_refunds must fail with 23514
  PERFORM pg_temp.expect_sqlstate(
    format('UPDATE public.order_refunds SET gateway_refund_id = %L WHERE id = %L', 'rfnd_t30_hijack', v_ref_a1),
    '23514'
  );
  -- Direct SQL attempt to clear gateway_refund_id while not merged must also fail with 23514
  PERFORM pg_temp.expect_sqlstate(
    format('UPDATE public.order_refunds SET gateway_refund_id = NULL WHERE id = %L', v_ref_a1),
    '23514'
  );

  -- Direct SQL insert with uppercase provider + whitespace variant into order_refunds on another order must raise 23505
  PERFORM pg_temp.expect_sqlstate(
    'INSERT INTO public.order_refunds (order_number, provider, gateway_refund_id, amount_inr, refund_currency, refund_amount_subunits, idempotency_key, status) '
    || 'VALUES (''T30-B'', ''  Razorpay  '', '' rfnd_t30_owned_a '', 200, ''INR'', 20000, ''t30-direct-dup-1'', ''processed'')',
    '23505'
  );

  -- Direct SQL insert into provider_refund_ledger on another order must raise 23505
  PERFORM pg_temp.expect_sqlstate(
    'INSERT INTO public.provider_refund_ledger (order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status, source) '
    || 'VALUES (''T30-B'', ''RAZORPAY'', ''rfnd_t30_owned_a'', ''INR'', 20000, 200, ''processed'', ''webhook'')',
    '23505'
  );

  -- Retiring a duplicate via status = 'merged' remains permitted by trigger
  INSERT INTO public.order_refunds (
    order_number, provider, gateway_refund_id, amount_inr, refund_currency,
    refund_amount_subunits, idempotency_key, status
  )
  VALUES ('T30-A', 'razorpay', 'rfnd_t30_retire_me', 50, 'INR', 5000, 't30-retire-1', 'failed')
  RETURNING id INTO v_ref_a2;

  UPDATE public.order_refunds
  SET status = 'merged', gateway_refund_id = NULL
  WHERE id = v_ref_a2;

  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_a2;
  PERFORM pg_temp.assert_true(v_ref.status = 'merged' AND v_ref.gateway_refund_id IS NULL, 'retiring row to merged must remain allowed');

  -- ---------------------------------------------------------------------------
  -- 2. Same-order duplicate gateway refund ID -> HELD (never auto-released)
  -- ---------------------------------------------------------------------------
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-A', 'razorpay', 200, 'INR', 20000, 't30-a-dup-2', 'second reservation same order', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'T30-A reserve 2 should succeed');
  v_ref_a2 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_a2, 'T30-A', 'processed', 'rfnd_t30_owned_a', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.code = 'DUPLICATE_GATEWAY_REFUND_ID', 'same-order duplicate gw id must return DUPLICATE_GATEWAY_REFUND_ID');
  PERFORM pg_temp.assert_true(v_fin.status = 'unknown', 'conflicting reservation must be held in status=unknown');
  PERFORM pg_temp.assert_true(v_fin.cumulative_refunded_inr = 200, 'T30-A refunded_inr must remain 200');

  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_a2;
  PERFORM pg_temp.assert_true(v_ref.status = 'unknown' AND v_ref.gateway_refund_id IS NULL, 'held duplicate reservation must not steal gateway_refund_id');
  PERFORM pg_temp.assert_true(COALESCE(v_ref.raw_meta->>'heldForReview', '') = 'true', 'heldForReview must be true');

  SELECT COUNT(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE refund_id = v_ref_a2 AND record_type = 'duplicate_gateway_refund_review' AND status = 'open';
  PERFORM pg_temp.assert_true(v_count = 1, 'duplicate_gateway_refund_review record must be created');

  -- ---------------------------------------------------------------------------
  -- 3. Cross-order collisions: BOTH order_refunds AND provider_refund_ledger
  -- ---------------------------------------------------------------------------
  -- 3a: Order B tries to finalize with Order A's gateway refund ID
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-B', 'razorpay', 200, 'INR', 20000, 't30-b-xord-1', 'cross-order collision test', v_admin_id
  );
  v_ref_b1 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b1, 'T30-B', 'processed', ' rfnd_t30_owned_a ', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(NOT v_fin.ok AND v_fin.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT', 'cross-order finalize must return CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
  PERFORM pg_temp.assert_true(v_fin.status = 'unknown', 'cross-order reservation must be held in unknown');

  SELECT * INTO v_ord FROM public.orders WHERE order_number = 'T30-B';
  PERFORM pg_temp.assert_true(v_ord.refunded_inr = 0 AND v_ord.payment_status = 'paid', 'T30-B order totals must remain untouched');

  -- 3b: Seed a provider_refund_ledger entry on T30-F (no order_refunds row)
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status, source
  )
  VALUES ('T30-F', 'stripe', 're_t30_pr_owner_f', 'INR', 15000, 150, 'processed', 'webhook');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-B', 'stripe', 150, 'INR', 15000, 't30-b-pr-xord-2', 'cross-order vs provider_refund_ledger', v_admin_id
  );
  v_ref_b2 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b2, 'T30-B', 'processed', 're_t30_pr_owner_f', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_fin.status = 'unknown',
    'finalize colliding with cross-order provider_refund_ledger must hold and return CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
  );

  -- 3c: Webhook on T30-B citing T30-F's provider_refund_ledger ID (case/space variant)
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-B', '  Stripe  ', ' re_t30_pr_owner_f ', 'processed', 'INR', 15000, 150, NULL, 'xord webhook', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_wh.ok AND v_wh.code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
    'webhook colliding with cross-order provider_refund_ledger must return CROSS_ORDER_GATEWAY_REFUND_CONFLICT'
  );

  SELECT COUNT(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE order_number = 'T30-B' AND related_order_number = 'T30-F'
    AND record_type = 'cross_order_refund_conflict' AND gateway_refund_id = 're_t30_pr_owner_f';
  PERFORM pg_temp.assert_true(v_count >= 1, 'cross_order_refund_conflict audit record must exist for T30-B vs T30-F');

  -- ---------------------------------------------------------------------------
  -- 4. Held-reservation bypass protection (finalize AND webhook CANNOT release)
  -- ---------------------------------------------------------------------------
  -- Attempt direct finalize(failed) on held v_ref_b1 -> MUST BE BLOCKED
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b1, 'T30-B', 'failed', NULL, 'attempted auto-release', '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION' AND v_fin.status = 'unknown',
    'direct finalize(failed) on held reservation must be blocked'
  );

  -- Attempt direct finalize(processed) on held v_ref_b1 -> MUST BE BLOCKED
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b1, 'T30-B', 'processed', 'rfnd_t30_fresh_bypass', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION' AND v_fin.status = 'unknown',
    'direct finalize(processed) on held reservation must be blocked'
  );

  -- Attempt webhook Match 2 (explicit p_refund_record_id) on held v_ref_b1 -> MUST BE BLOCKED
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-B', 'razorpay', 'rfnd_t30_wh_bypass', 'failed', 'INR', 20000, 200, v_ref_b1, 'wh bypass', 'err', '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_wh.ok AND v_wh.code = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION' AND v_wh.status = 'unknown',
    'webhook targeting held reservation must be blocked'
  );

  -- Verify v_ref_b1 is STILL held untouched!
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_b1;
  PERFORM pg_temp.assert_true(
    v_ref.status = 'unknown' AND COALESCE(v_ref.raw_meta->>'heldForReview', '') = 'true' AND v_ref.gateway_refund_id IS NULL,
    'held reservation v_ref_b1 must remain untouched after bypass attempts'
  );

  SELECT COUNT(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE refund_id = v_ref_b1 AND record_type = 'held_reservation_conflict_review' AND status = 'open';
  PERFORM pg_temp.assert_true(v_count >= 2, 'held_reservation_conflict_review records must be persisted');

  -- ---------------------------------------------------------------------------
  -- 5. Gateway refund-ID mismatch protection (never silently overwrite / UNCHANGED)
  -- ---------------------------------------------------------------------------
  -- 5a: On already-processed row v_ref_a1 (has rfnd_t30_owned_a)
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_a1, 'T30-A', 'processed', 'rfnd_t30_different_id', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'GATEWAY_REFUND_ID_MISMATCH' AND v_fin.status = 'processed',
    'finalize with mismatched gateway_refund_id on processed row must reject with GATEWAY_REFUND_ID_MISMATCH'
  );

  -- 5b: On pending row with pre-attached gateway_refund_id
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-C', 'razorpay', 100, 'INR', 10000, 't30-c-mismatch-1', 'pre-tagged pending', v_admin_id
  );
  v_ref_c1 := v_res.refund_id;
  UPDATE public.order_refunds SET gateway_refund_id = 'rfnd_t30_c_orig' WHERE id = v_ref_c1;

  -- Webhook with p_refund_record_id = v_ref_c1 but different gateway_refund_id -> MUST HOLD & REJECT
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-C', 'razorpay', 'rfnd_t30_c_other', 'processed', 'INR', 10000, 100, v_ref_c1, 'mismatch wh', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_wh.ok AND v_wh.code = 'GATEWAY_REFUND_ID_MISMATCH' AND v_wh.status = 'unknown',
    'webhook with mismatched gateway_refund_id must hold pending row and return GATEWAY_REFUND_ID_MISMATCH'
  );

  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_c1;
  PERFORM pg_temp.assert_true(
    v_ref.gateway_refund_id = 'rfnd_t30_c_orig' AND v_ref.status = 'unknown' AND COALESCE(v_ref.raw_meta->>'heldForReview', '') = 'true',
    'original gateway_refund_id must be preserved and row held'
  );

  SELECT COUNT(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE refund_id = v_ref_c1 AND record_type = 'gateway_refund_id_mismatch_review' AND status = 'open';
  PERFORM pg_temp.assert_true(v_count = 1, 'gateway_refund_id_mismatch_review must be recorded');

  -- ---------------------------------------------------------------------------
  -- 6. Ambiguous multi-reservation webhook matching (Match 3 refuses to guess)
  -- ---------------------------------------------------------------------------
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-D', 'razorpay', 250, 'INR', 25000, 't30-d-ambig-1', 'first identical pending', v_admin_id
  );
  v_ref_d1 := v_res.refund_id;

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-D', 'razorpay', 250, 'INR', 25000, 't30-d-ambig-2', 'second identical pending', v_admin_id
  );
  v_ref_d2 := v_res.refund_id;

  -- Webhook without p_refund_record_id matching both pending reservations -> MUST REFUSE TO GUESS
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-D', 'razorpay', 'rfnd_t30_d_ambig', 'processed', 'INR', 25000, 250, NULL, 'ambig wh', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_wh.ok AND v_wh.code = 'AMBIGUOUS_REFUND_RESERVATION_MATCH',
    'Match 3 with 2 identical unlinked pending rows must return AMBIGUOUS_REFUND_RESERVATION_MATCH'
  );

  -- Neither pending row may be mutated and T30-D totals must remain 0
  SELECT COUNT(*) INTO v_count
  FROM public.order_refunds
  WHERE id IN (v_ref_d1, v_ref_d2) AND status = 'pending' AND gateway_refund_id IS NULL;
  PERFORM pg_temp.assert_true(v_count = 2, 'both ambiguous pending reservations must remain untouched');

  SELECT * INTO v_ord FROM public.orders WHERE order_number = 'T30-D';
  PERFORM pg_temp.assert_true(v_ord.refunded_inr = 0, 'T30-D refunded_inr must remain 0 on ambiguity');

  SELECT * INTO v_rec
  FROM public.financial_reconciliation_records
  WHERE order_number = 'T30-D' AND record_type = 'ambiguous_webhook_refund_match' AND status = 'open'
  LIMIT 1;
  PERFORM pg_temp.assert_true(
    FOUND AND (v_rec.details->>'candidateCount')::int = 2,
    'ambiguous_webhook_refund_match record must capture candidateCount = 2'
  );

  -- Now hold v_ref_d1 via collision; then only v_ref_d2 is unlinked non-held pending ->
  -- Match 3 must EXCLUDE held v_ref_d1 and cleanly match v_ref_d2!
  PERFORM public.finalize_order_refund_atomic(
    v_ref_d1, 'T30-D', 'processed', 'rfnd_t30_owned_a', NULL, '{}'::jsonb
  );
  SELECT * INTO v_ref FROM public.order_refunds WHERE id = v_ref_d1;
  PERFORM pg_temp.assert_true(v_ref.status = 'unknown' AND COALESCE(v_ref.raw_meta->>'heldForReview', '') = 'true', 'v_ref_d1 now held');

  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-D', 'razorpay', 'rfnd_t30_d_ambig', 'processed', 'INR', 25000, 250, NULL, 'disambiguated wh', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    v_wh.ok AND v_wh.code = 'UPDATED' AND v_wh.refund_id = v_ref_d2 AND v_wh.cumulative_refunded_inr = 250,
    'Match 3 must exclude held reservation and cleanly match sole remaining non-held pending row'
  );

  -- ---------------------------------------------------------------------------
  -- 7. Same-order provider_refund_ledger contradictions & idempotent replay
  -- ---------------------------------------------------------------------------
  -- 7a: Seed a failed ledger entry on T30-E; finalize(processed) with same gw id -> GATEWAY_REFUND_LEDGER_CONFLICT
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status, source
  )
  VALUES ('T30-E', 'paypal', 'pp_t30_failed_e', 'INR', 10000, 100, 'failed', 'webhook');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-E', 'paypal', 100, 'INR', 10000, 't30-e-led-1', 'contradicts failed ledger', v_admin_id
  );
  v_ref_e1 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_e1, 'T30-E', 'processed', 'pp_t30_failed_e', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'GATEWAY_REFUND_LEDGER_CONFLICT' AND v_fin.status = 'unknown',
    'contradicting same-order provider_refund_ledger status must hold and return GATEWAY_REFUND_LEDGER_CONFLICT'
  );

  -- 7b: Seed a processed ledger entry with 30000 subunits on T30-E; reservation of 20000 tries same gw id -> GATEWAY_REFUND_AMOUNT_MISMATCH
  INSERT INTO public.provider_refund_ledger (
    order_number, provider, gateway_refund_id, currency, minor_units, amount_inr, status, source
  )
  VALUES ('T30-E', 'paypal', 'pp_t30_amt_e', 'INR', 30000, 300, 'processed', 'webhook');

  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-E', 'paypal', 200, 'INR', 20000, 't30-e-amt-2', 'wrong amount vs ledger', v_admin_id
  );
  v_ref_e2 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_e2, 'T30-E', 'processed', 'pp_t30_amt_e', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'GATEWAY_REFUND_AMOUNT_MISMATCH' AND v_fin.status = 'unknown',
    'mismatched minor_units vs provider_refund_ledger must hold and return GATEWAY_REFUND_AMOUNT_MISMATCH'
  );

  -- 7c: Exact same-order replay against provider_refund_ledger returns UNCHANGED (no duplicate row, no false over-refund)
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-F', 'stripe', 're_t30_pr_owner_f', 'processed', 'INR', 15000, 150, NULL, 'exact replay', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    v_wh.ok AND v_wh.code = 'UNCHANGED' AND v_wh.was_existing,
    'exact replay of same-order provider_refund_ledger row must return UNCHANGED'
  );

  -- Contradicting amount replay against provider_refund_ledger returns GATEWAY_REFUND_AMOUNT_MISMATCH
  SELECT * INTO v_wh FROM public.record_webhook_refund_atomic(
    'T30-F', 'stripe', 're_t30_pr_owner_f', 'processed', 'INR', 20000, 200, NULL, 'bad amt replay', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_wh.ok AND v_wh.code = 'GATEWAY_REFUND_AMOUNT_MISMATCH',
    'mismatched amount replay against provider_refund_ledger must return GATEWAY_REFUND_AMOUNT_MISMATCH'
  );

  -- 7d: Exact duplicate-consumption prevention when order_refunds links a matching same-order ledger entry
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-F', 'stripe', 150, 'INR', 15000, 't30-f-link-1', 'link matching ledger entry', v_admin_id
  );
  v_ref_f1 := v_res.refund_id;

  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_f1, 'T30-F', 'processed', 're_t30_pr_owner_f', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    v_fin.ok AND v_fin.code = 'FINALIZED' AND v_fin.cumulative_refunded_subunits = 15000 AND v_fin.cumulative_refunded_inr = 150,
    'linking matching same-order provider_refund_ledger entry must NOT double-count (expected 15000, got ' || COALESCE(v_fin.cumulative_refunded_subunits::text, 'NULL') || ')'
  );

  -- ---------------------------------------------------------------------------
  -- 8. Advisory locks + end-to-end recovery via Phase 6 resolve_held_refund_reservation
  -- ---------------------------------------------------------------------------
  -- 8a: Verify Level 2 and Level 5 advisory locks were acquired in this transaction
  SELECT COUNT(*) INTO v_lock_count
  FROM pg_locks
  WHERE pid = pg_backend_pid()
    AND locktype = 'advisory'
    AND objid IN (
      hashtext('order_refund:T30-B'),
      hashtext('gateway_refund:razorpay:rfnd_t30_owned_a')
    );
  PERFORM pg_temp.assert_true(v_lock_count >= 2, 'canonical L2 order_refund and L5 gateway_refund advisory locks must be held in tx');

  -- 8b: Recover held v_ref_b1 via admin confirm_processed with a valid distinct gateway ID
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_b1, 'confirm_processed', 'Verified actual refund on Razorpay dashboard',
    v_admin_id, 'rfnd_t30_b1_verified', '{}'::jsonb, 't30-resolve-b1-confirm'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok AND v_out.code = 'RESOLVED' AND v_out.refund_status = 'processed'
    AND v_out.gateway_refund_id = 'rfnd_t30_b1_verified' AND v_out.cumulative_refunded_inr = 200,
    'admin confirm_processed recovery must succeed via GUC-authorized finalize_order_refund_atomic'
  );

  -- Verify transaction-local GUC mk.resolving_held_refund was reset to 'off' immediately after delegation!
  PERFORM pg_temp.assert_true(
    COALESCE(current_setting('mk.resolving_held_refund', true), 'off') = 'off',
    'mk.resolving_held_refund GUC must be reset to off after resolve_held_refund_reservation returns'
  );

  -- Verify Phase 8 reconciliation records on v_ref_b1 were resolved!
  SELECT COUNT(*) INTO v_count
  FROM public.financial_reconciliation_records
  WHERE refund_id = v_ref_b1 AND status = 'open'
    AND record_type IN ('cross_order_refund_conflict', 'held_reservation_conflict_review');
  PERFORM pg_temp.assert_true(v_count = 0, 'all open conflict/held review records on v_ref_b1 must be resolved');

  -- 8c: Confirm held v_ref_b2 is STILL protected from direct finalize after v_ref_b1 resolved (GUC really is off)
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_b2, 'T30-B', 'failed', NULL, 'post-resolution bypass attempt', '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    NOT v_fin.ok AND v_fin.code = 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
    'held v_ref_b2 must still be protected after another reservation was resolved'
  );

  -- 8d: Recover held v_ref_b2 via admin release, verify Phase 8 records resolved & balance freed for retry
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_b2, 'release', 'Confirmed no Stripe refund occurred for T30-B',
    v_super_admin_id, NULL, '{}'::jsonb, 't30-resolve-b2-release'
  );
  PERFORM pg_temp.assert_true(
    v_out.ok AND v_out.code = 'RESOLVED' AND v_out.refund_status = 'failed',
    'admin release recovery must succeed'
  );

  -- Verify a fresh refund on T30-B succeeds cleanly after release
  SELECT * INTO v_res FROM public.reserve_order_refund_atomic(
    'T30-B', 'stripe', 150, 'INR', 15000, 't30-b-retry-after-release', 'retry after release', v_admin_id
  );
  PERFORM pg_temp.assert_true(v_res.ok, 'fresh refund reservation on T30-B after release must succeed');
  v_ref_g1 := v_res.refund_id;
  SELECT * INTO v_fin FROM public.finalize_order_refund_atomic(
    v_ref_g1, 'T30-B', 'processed', 're_t30_b_fresh_ok', NULL, '{}'::jsonb
  );
  PERFORM pg_temp.assert_true(
    v_fin.ok AND v_fin.code = 'FINALIZED' AND v_fin.cumulative_refunded_inr = 350,
    'fresh refund finalization after release must reach cumulative 350 INR'
  );

  -- 8e: Verify resolve_held_refund_reservation rejects conflicting gw id in Step 7 AND keeps GUC 'off'
  SELECT * INTO v_out FROM public.resolve_held_refund_reservation(
    v_ref_e2, 'confirm_processed', 'Attempting to confirm with mismatched amount ledger id',
    v_admin_id, 'pp_t30_amt_e', '{}'::jsonb, 't30-resolve-e2-bad-amt'
  );
  PERFORM pg_temp.assert_true(
    NOT v_out.ok AND v_out.code = 'GATEWAY_REFUND_AMOUNT_MISMATCH' AND v_out.refund_status = 'unknown',
    'resolve_held_refund_reservation must propagate GATEWAY_REFUND_AMOUNT_MISMATCH and keep reservation held'
  );
  PERFORM pg_temp.assert_true(
    COALESCE(current_setting('mk.resolving_held_refund', true), 'off') = 'off',
    'mk.resolving_held_refund GUC must remain off after failed resolution'
  );

  -- ---------------------------------------------------------------------------
  -- 9. Role-isolation verification
  -- ---------------------------------------------------------------------------
  PERFORM pg_temp.assert_true(
    NOT has_function_privilege('anon', 'public.finalize_order_refund_atomic(uuid,text,text,text,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.finalize_order_refund_atomic(uuid,text,text,text,text,jsonb)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.finalize_order_refund_atomic(uuid,text,text,text,text,jsonb)', 'EXECUTE'),
    'finalize_order_refund_atomic execute privileges must be service_role-only'
  );
  PERFORM pg_temp.assert_true(
    NOT has_function_privilege('anon', 'public.record_webhook_refund_atomic(text,text,text,text,text,bigint,numeric,uuid,text,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.record_webhook_refund_atomic(text,text,text,text,text,bigint,numeric,uuid,text,text,jsonb)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.record_webhook_refund_atomic(text,text,text,text,text,bigint,numeric,uuid,text,text,jsonb)', 'EXECUTE'),
    'record_webhook_refund_atomic execute privileges must be service_role-only'
  );
  PERFORM pg_temp.assert_true(
    NOT has_function_privilege('anon', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.resolve_held_refund_reservation(uuid,text,text,uuid,text,jsonb,text)', 'EXECUTE'),
    'resolve_held_refund_reservation execute privileges must be service_role-only'
  );
  PERFORM pg_temp.assert_true(
    NOT has_function_privilege('anon', 'public.hold_refund_reservation_for_review(uuid,text,text,uuid,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.hold_refund_reservation_for_review(uuid,text,text,uuid,text,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.hold_refund_reservation_for_review(uuid,text,text,uuid,text,jsonb)', 'EXECUTE'),
    'hold_refund_reservation_for_review must be internal-only (revoked from all roles)'
  );
  PERFORM pg_temp.assert_true(
    NOT has_function_privilege('anon', 'public.refund_gateway_id_ownership_guard()', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.refund_gateway_id_ownership_guard()', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public.refund_gateway_id_ownership_guard()', 'EXECUTE'),
    'refund_gateway_id_ownership_guard must be internal-only (revoked from all roles)'
  );

  RAISE NOTICE 'ALL 0030 PHASE 8 GATEWAY REFUND-ID COLLISION SQL ASSERTIONS PASSED';
END $$;

ROLLBACK;
