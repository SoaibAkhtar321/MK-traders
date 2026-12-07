-- Regression test suite for Migration 0031 (Phase 9: Payment & Refund Webhook Conflict Remediation)
-- Transactional: rolls back cleanly so no test data persists.

BEGIN;

DO $$
DECLARE
  v_order_a_id uuid;
  v_order_b_id uuid;
  v_order_c_id uuid;
  v_ord_a text := 'ORD-P9-SQL-A';
  v_ord_b text := 'ORD-P9-SQL-B';
  v_ord_c text := 'ORD-P9-SQL-C';
  v_begin record;
  v_ok boolean;
  v_trans record;
  v_disp record;
  v_ref record;
  v_rec_count integer;
  v_pw record;
  v_pay record;
  v_err_sqlstate text;
BEGIN
  -- Seed test orders
  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, delivery_address,
    payment_method, payment_provider, payment_status,
    fulfillment_status, provider_currency, payment_currency, catalog_currency,
    provider_amount_subunits, subtotal_inr, total_inr, refunded_inr
  ) VALUES
    (v_ord_a, 'Phase 9 A', '9000000901', '{}'::jsonb, 'card', 'razorpay', 'pending', 'pending', 'INR', 'INR', 'INR', 50000, 500, 500, 0),
    (v_ord_b, 'Phase 9 B', '9000000902', '{}'::jsonb, 'card', 'razorpay', 'pending', 'pending', 'INR', 'INR', 'INR', 60000, 600, 600, 0),
    (v_ord_c, 'Phase 9 C', '9000000903', '{}'::jsonb, 'card', 'stripe', 'pending', 'pending', 'USD', 'USD', 'INR', 2000, 1680, 1680, 0);

  SELECT id INTO v_order_a_id FROM public.orders WHERE order_number = v_ord_a;
  SELECT id INTO v_order_b_id FROM public.orders WHERE order_number = v_ord_b;
  SELECT id INTO v_order_c_id FROM public.orders WHERE order_number = v_ord_c;

  -- =========================================================================
  -- T1: Durable event-level idempotency & blank identifier rejection
  -- =========================================================================
  SELECT * INTO v_begin FROM public.begin_webhook_processing('', 'evt_blank', 'payment.captured', '{}'::jsonb, false);
  IF v_begin.outcome <> 'error' THEN
    RAISE EXCEPTION 'T1a failed: expected error for blank provider, got %', v_begin.outcome;
  END IF;

  SELECT * INTO v_begin FROM public.begin_webhook_processing('razorpay', 'evt_p9_1', 'payment.captured', '{"event":"payment.captured","seq":1}'::jsonb, false);
  IF v_begin.outcome <> 'claimed' OR v_begin.attempt_count <> 1 THEN
    RAISE EXCEPTION 'T1b failed: expected claimed/1, got %/%', v_begin.outcome, v_begin.attempt_count;
  END IF;

  -- Concurrent duplicate while processing -> in_progress
  SELECT * INTO v_begin FROM public.begin_webhook_processing('razorpay', 'evt_p9_1', 'payment.captured', '{"seq":1,"event":"payment.captured"}'::jsonb, false);
  IF v_begin.outcome <> 'in_progress' THEN
    RAISE EXCEPTION 'T1c failed: expected in_progress, got %', v_begin.outcome;
  END IF;

  -- Complete processing
  SELECT public.complete_webhook_processing('razorpay', 'evt_p9_1', NULL, NULL) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'T1d failed: complete_webhook_processing returned false';
  END IF;

  -- Identical redelivery (different JSON key order, same canonical payload) -> duplicate
  SELECT * INTO v_begin FROM public.begin_webhook_processing('razorpay', 'evt_p9_1', 'payment.captured', '{"seq":1,"event":"payment.captured"}'::jsonb, false);
  IF v_begin.outcome <> 'duplicate' THEN
    RAISE EXCEPTION 'T1e failed: expected duplicate for identical canonical payload, got %', v_begin.outcome;
  END IF;

  -- =========================================================================
  -- T2: Terminal 'processed' immutability (fail/defer/quarantine CANNOT revert)
  -- =========================================================================
  SELECT public.fail_webhook_processing('razorpay', 'evt_p9_1', 'late worker error') INTO v_ok;
  IF v_ok THEN
    RAISE EXCEPTION 'T2a failed: fail_webhook_processing mutated an already-processed webhook';
  END IF;

  SELECT public.defer_webhook_processing('razorpay', 'evt_p9_1', 'late defer', now() + interval '5 minutes', v_ord_a) INTO v_ok;
  IF v_ok THEN
    RAISE EXCEPTION 'T2b failed: defer_webhook_processing mutated an already-processed webhook';
  END IF;

  SELECT public.quarantine_webhook_processing('razorpay', 'evt_p9_1', 'LATE_REASON', 'late quarantine', v_ord_a, true) INTO v_ok;
  IF v_ok THEN
    RAISE EXCEPTION 'T2c failed: quarantine_webhook_processing mutated an already-processed webhook';
  END IF;

  SELECT * INTO v_pw FROM public.processed_webhooks WHERE provider = 'razorpay' AND event_id = 'evt_p9_1';
  IF v_pw.status <> 'processed' OR v_pw.processed_at IS NULL THEN
    RAISE EXCEPTION 'T2d failed: processed webhook was corrupted (status=%, processed_at=%)', v_pw.status, v_pw.processed_at;
  END IF;

  -- =========================================================================
  -- T3: Conflicting payload under same (provider, event_id)
  -- =========================================================================
  SELECT * INTO v_begin FROM public.begin_webhook_processing('razorpay', 'evt_p9_1', 'payment.captured', '{"event":"payment.captured","seq":999}'::jsonb, false);
  IF v_begin.outcome <> 'payload_conflict' THEN
    RAISE EXCEPTION 'T3a failed: expected payload_conflict, got %', v_begin.outcome;
  END IF;

  SELECT COUNT(*) INTO v_rec_count
  FROM public.financial_reconciliation_records
  WHERE record_type = 'webhook_event_payload_conflict' AND provider = 'razorpay';
  IF v_rec_count < 1 THEN
    RAISE EXCEPTION 'T3b failed: expected webhook_event_payload_conflict reconciliation record';
  END IF;

  -- Original processed row remains intact
  SELECT * INTO v_pw FROM public.processed_webhooks WHERE provider = 'razorpay' AND event_id = 'evt_p9_1';
  IF v_pw.status <> 'processed' THEN
    RAISE EXCEPTION 'T3c failed: payload conflict mutated processed webhook status to %', v_pw.status;
  END IF;

  -- =========================================================================
  -- T4: Atomic payment capture & duplicate capture idempotency
  -- =========================================================================
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_a, 'razorpay', 'evt_cap_a1', 'payment.captured', 'captured',
    'gw_ord_a', 'pay_p9_a', 50000, 'INR', NULL, NULL, '{"src":"test"}'::jsonb
  );
  IF NOT v_trans.ok OR v_trans.code <> 'APPLIED' OR NOT v_trans.applied OR v_trans.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'T4a failed: expected ok/APPLIED/paid, got ok=% code=% applied=% status=%',
      v_trans.ok, v_trans.code, v_trans.applied, v_trans.payment_status;
  END IF;

  -- Duplicate capture with same gateway_payment_id -> ALREADY_APPLIED, applied = false
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_a, 'razorpay', 'evt_cap_a2', 'payment.captured', 'captured',
    'gw_ord_a', 'pay_p9_a', 50000, 'INR', NULL, NULL, '{"src":"dup"}'::jsonb
  );
  IF NOT v_trans.ok OR v_trans.code <> 'ALREADY_APPLIED' OR v_trans.applied THEN
    RAISE EXCEPTION 'T4b failed: expected ok/ALREADY_APPLIED/false, got ok=% code=% applied=%',
      v_trans.ok, v_trans.code, v_trans.applied;
  END IF;

  -- =========================================================================
  -- T5: Out-of-order payment.failed and payment.authorized after capture
  -- =========================================================================
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_a, 'razorpay', 'evt_fail_a_late', 'payment.failed', 'failed',
    'gw_ord_a', 'pay_p9_a', 50000, 'INR', 'BAD_CARD', 'Late failure', '{}'::jsonb
  );
  IF NOT v_trans.ok OR v_trans.code <> 'OUT_OF_ORDER_IGNORED' OR v_trans.applied OR v_trans.payment_status <> 'paid' THEN
    RAISE EXCEPTION 'T5a failed: late failure corrupted paid order (ok=% code=% status=%)',
      v_trans.ok, v_trans.code, v_trans.payment_status;
  END IF;

  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_a, 'razorpay', 'evt_auth_a_late', 'payment.authorized', 'authorized',
    'gw_ord_a', 'pay_p9_a', 50000, 'INR', NULL, NULL, '{}'::jsonb
  );
  IF NOT v_trans.ok OR v_trans.code <> 'OUT_OF_ORDER_IGNORED' OR v_trans.applied THEN
    RAISE EXCEPTION 'T5b failed: late auth was not ignored (code=%)', v_trans.code;
  END IF;

  SELECT * INTO v_pay FROM public.payments WHERE provider = 'razorpay' AND gateway_payment_id = 'pay_p9_a';
  IF v_pay.status <> 'captured' THEN
    RAISE EXCEPTION 'T5c failed: payments.status regressed to %', v_pay.status;
  END IF;

  -- =========================================================================
  -- T6: Conflicting gateway_payment_id on already-paid order
  -- =========================================================================
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_a, 'razorpay', 'evt_cap_a_conflict', 'payment.captured', 'captured',
    'gw_ord_a', 'pay_p9_DIFFERENT', 50000, 'INR', NULL, NULL, '{}'::jsonb
  );
  IF v_trans.ok OR v_trans.code <> 'CONFLICTING_GATEWAY_PAYMENT_ID' OR v_trans.reconciliation_id IS NULL THEN
    RAISE EXCEPTION 'T6a failed: expected CONFLICTING_GATEWAY_PAYMENT_ID with reconciliation_id, got ok=% code=% rec=%',
      v_trans.ok, v_trans.code, v_trans.reconciliation_id;
  END IF;

  IF v_trans.gateway_payment_id <> 'pay_p9_a' THEN
    RAISE EXCEPTION 'T6b failed: existing gateway_payment_id was overwritten to %', v_trans.gateway_payment_id;
  END IF;

  -- =========================================================================
  -- T7: Cross-order gateway_payment_id collision (RPC + trigger + upsert_payment_ledger)
  -- =========================================================================
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_b, 'razorpay', 'evt_cap_b_steal', 'payment.captured', 'captured',
    'gw_ord_b', 'pay_p9_a', 60000, 'INR', NULL, NULL, '{}'::jsonb
  );
  IF v_trans.ok OR v_trans.code <> 'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT'
     OR v_trans.conflict_order_number <> v_ord_a
     OR v_trans.reconciliation_id IS NULL THEN
    RAISE EXCEPTION 'T7a failed: expected CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT against %, got ok=% code=% conflict=%',
      v_ord_a, v_trans.ok, v_trans.code, v_trans.conflict_order_number;
  END IF;

  -- Verify Order B remained pending
  IF (SELECT payment_status FROM public.orders WHERE order_number = v_ord_b) <> 'pending' THEN
    RAISE EXCEPTION 'T7b failed: Order B was mutated during cross-order payment conflict';
  END IF;

  -- Direct upsert_payment_ledger cross-order collision must raise 23505
  BEGIN
    PERFORM * FROM public.upsert_payment_ledger(
      v_order_b_id, v_ord_b, 'razorpay', 'gw_ord_b', 'pay_p9_a', 'evt_direct', 60000, 'INR', 'captured'
    );
    RAISE EXCEPTION 'T7c failed: upsert_payment_ledger allowed cross-order gateway_payment_id reuse';
  EXCEPTION WHEN unique_violation THEN
    -- expected 23505
    NULL;
  END;

  -- Direct trigger check: monotonic status downgrade on public.payments must raise 23514
  BEGIN
    UPDATE public.payments SET status = 'failed' WHERE id = v_pay.id;
    RAISE EXCEPTION 'T7d failed: trigger allowed regressing captured payment to failed';
  EXCEPTION WHEN check_violation THEN
    -- expected 23514
    NULL;
  END;

  -- =========================================================================
  -- T8: Dispute transitions (monotonic + cross-order protection)
  -- =========================================================================
  SELECT * INTO v_disp FROM public.apply_webhook_dispute_transition_atomic(
    v_ord_a, 'razorpay', 'disp_p9_1', 'pay_p9_a', 50000, 'INR', 'fraudulent', 'open', NULL, '{}'::jsonb
  );
  IF NOT v_disp.ok OR v_disp.code <> 'APPLIED' OR NOT v_disp.applied THEN
    RAISE EXCEPTION 'T8a failed: expected APPLIED for initial dispute, got %/%', v_disp.ok, v_disp.code;
  END IF;

  SELECT * INTO v_disp FROM public.apply_webhook_dispute_transition_atomic(
    v_ord_a, 'razorpay', 'disp_p9_1', 'pay_p9_a', 50000, 'INR', 'fraudulent', 'won', NULL, '{}'::jsonb
  );
  IF NOT v_disp.ok OR v_disp.code <> 'APPLIED' OR v_disp.dispute_status <> 'won' THEN
    RAISE EXCEPTION 'T8b failed: expected APPLIED/won, got %/%/%', v_disp.ok, v_disp.code, v_disp.dispute_status;
  END IF;

  -- Out-of-order open after won -> OUT_OF_ORDER_IGNORED
  SELECT * INTO v_disp FROM public.apply_webhook_dispute_transition_atomic(
    v_ord_a, 'razorpay', 'disp_p9_1', 'pay_p9_a', 50000, 'INR', 'fraudulent', 'open', NULL, '{}'::jsonb
  );
  IF NOT v_disp.ok OR v_disp.code <> 'OUT_OF_ORDER_IGNORED' OR v_disp.applied OR v_disp.dispute_status <> 'won' THEN
    RAISE EXCEPTION 'T8c failed: out-of-order dispute regressed terminal state (code=%, status=%)', v_disp.code, v_disp.dispute_status;
  END IF;

  -- Cross-order dispute ID collision -> CROSS_ORDER_DISPUTE_CONFLICT
  SELECT * INTO v_disp FROM public.apply_webhook_dispute_transition_atomic(
    v_ord_b, 'razorpay', 'disp_p9_1', NULL, 60000, 'INR', 'fraudulent', 'open', NULL, '{}'::jsonb
  );
  IF v_disp.ok OR v_disp.code <> 'CROSS_ORDER_DISPUTE_CONFLICT' OR v_disp.conflict_order_number <> v_ord_a THEN
    RAISE EXCEPTION 'T8d failed: expected CROSS_ORDER_DISPUTE_CONFLICT, got ok=% code=%', v_disp.ok, v_disp.code;
  END IF;

  -- =========================================================================
  -- T9: Transient failure & recovery + Phase 8 refund collision compatibility
  -- =========================================================================
  SELECT * INTO v_begin FROM public.begin_webhook_processing('stripe', 'evt_p9_recover', 'payment_intent.succeeded', '{"id":"evt_p9_recover"}'::jsonb, false);
  IF v_begin.outcome <> 'claimed' OR v_begin.attempt_count <> 1 THEN
    RAISE EXCEPTION 'T9a failed: expected claimed/1';
  END IF;

  SELECT public.fail_webhook_processing('stripe', 'evt_p9_recover', 'transient network failure') INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'T9b failed: fail_webhook_processing should succeed on processing event';
  END IF;

  -- Retry same payload -> claimed with attempt_count = 2
  SELECT * INTO v_begin FROM public.begin_webhook_processing('stripe', 'evt_p9_recover', 'payment_intent.succeeded', '{"id":"evt_p9_recover"}'::jsonb, false);
  IF v_begin.outcome <> 'claimed' OR v_begin.attempt_count <> 2 THEN
    RAISE EXCEPTION 'T9c failed: expected claimed/2 on recovery retry, got %/%', v_begin.outcome, v_begin.attempt_count;
  END IF;

  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_c, 'stripe', 'evt_p9_recover', 'payment_intent.succeeded', 'captured',
    'pi_p9_c', 'pi_p9_c', 2000, 'USD', NULL, NULL, '{}'::jsonb
  );
  IF NOT v_trans.ok OR NOT v_trans.applied THEN
    RAISE EXCEPTION 'T9d failed: recovery transition failed (code=%)', v_trans.code;
  END IF;

  SELECT public.complete_webhook_processing('stripe', 'evt_p9_recover', NULL, NULL) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'T9e failed: recovery completion failed';
  END IF;

  -- Verify Phase 8 refund collision protection still operates seamlessly after capture
  SELECT * INTO v_ref FROM public.record_webhook_refund_atomic(
    v_ord_a, 'razorpay', 'rfnd_p9_shared', 'processed', 'INR', 10000::bigint, 100.00::numeric, NULL::uuid, 'Partial refund A', NULL::text, '{}'::jsonb
  );
  IF NOT v_ref.ok THEN
    RAISE EXCEPTION 'T9f failed: Order A refund failed (code=%)', v_ref.code;
  END IF;

  -- Capture Order B with its own legitimate payment ID, then attempt conflicting reuse of rfnd_p9_shared
  SELECT * INTO v_trans FROM public.apply_webhook_payment_transition_atomic(
    v_ord_b, 'razorpay', 'evt_cap_b_ok', 'payment.captured', 'captured',
    'gw_ord_b', 'pay_p9_b', 60000, 'INR', NULL, NULL, '{}'::jsonb
  );
  IF NOT v_trans.ok OR NOT v_trans.applied THEN
    RAISE EXCEPTION 'T9g failed: Order B legitimate capture failed';
  END IF;

  SELECT * INTO v_ref FROM public.record_webhook_refund_atomic(
    v_ord_b, 'razorpay', 'rfnd_p9_shared', 'processed', 'INR', 10000::bigint, 100.00::numeric, NULL::uuid, 'Cross-order refund collision', NULL::text, '{}'::jsonb
  );
  IF v_ref.ok OR v_ref.code NOT IN ('CROSS_ORDER_GATEWAY_REFUND_CONFLICT', 'CROSS_ORDER_REFUND_CONFLICT') THEN
    RAISE EXCEPTION 'T9h failed: expected cross-order refund conflict, got ok=% code=%', v_ref.ok, v_ref.code;
  END IF;

  -- =========================================================================
  -- T10: Role isolation checks (service_role only, anon/authenticated revoked)
  -- =========================================================================
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'anon'
  ) THEN
    IF has_function_privilege('anon', 'public.apply_webhook_payment_transition_atomic(text,text,text,text,text,text,text,bigint,text,text,text,jsonb)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.apply_webhook_payment_transition_atomic(text,text,text,text,text,text,text,bigint,text,text,text,jsonb)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.apply_webhook_dispute_transition_atomic(text,text,text,text,bigint,text,text,text,timestamptz,jsonb)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.apply_webhook_dispute_transition_atomic(text,text,text,text,bigint,text,text,text,timestamptz,jsonb)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.begin_webhook_processing(text,text,text,jsonb,boolean)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.fail_webhook_processing(text,text,text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'T10 failed: anon or authenticated has EXECUTE on Phase 9 webhook RPCs';
    END IF;
  END IF;

  RAISE NOTICE 'ALL PHASE 9 (0031) SQL REGRESSION TESTS PASSED (T1-T10)';
END $$;

ROLLBACK;
