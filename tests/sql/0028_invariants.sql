-- Local PostgreSQL validation script for migration 0028 (run AFTER 0001-0028 on a scratch DB, never on hosted Supabase).
-- Usage: psql -v ON_ERROR_STOP=1 -d <scratch_db> -f tests/sql/0028_invariants.sql
-- Everything runs in one transaction and is rolled back.
BEGIN;
INSERT INTO public.orders(order_number,customer_name,customer_phone,delivery_address,subtotal_inr,total_inr,payment_status,provider_currency,payment_currency,catalog_currency)
VALUES ('T28-A','a','1','{}',16000,16000,'paid','JPY','JPY','INR'),('T28-B','b','1','{}',16000,16000,'paid','JPY','JPY','INR');

CREATE FUNCTION pg_temp.expect_sqlstate(p_sql text, p_state text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> p_state THEN RAISE EXCEPTION 'expected % got % (%) for: %', p_state, SQLSTATE, SQLERRM, p_sql; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'expected % but statement succeeded: %', p_state, p_sql;
END $$;

-- A2: gateway refund id single owner across both tables
INSERT INTO public.order_refunds(order_number,provider,gateway_refund_id,amount_inr,status) VALUES ('T28-A','razorpay','t28_x','1','processed');
SELECT pg_temp.expect_sqlstate($q$INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-B','razorpay','t28_x','JPY',1,'processed')$q$, '23505');
INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-A','razorpay','t28_x','JPY',1,'processed'); -- same order: allowed
-- F6: same-table cross-order must not be swallowed by ON CONFLICT DO NOTHING
INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-A','razorpay','t28_y','JPY',1,'processed');
SELECT pg_temp.expect_sqlstate($q$INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-B','razorpay','t28_y','JPY',1,'processed') ON CONFLICT (provider, gateway_refund_id) DO NOTHING$q$, '23505');
-- FK ownership
SELECT pg_temp.expect_sqlstate($q$INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-NONE','razorpay','t28_z','JPY',1,'processed')$q$, '23503');
SELECT pg_temp.expect_sqlstate($q$INSERT INTO public.order_refunds(order_number,provider,gateway_refund_id,amount_inr,status) VALUES ('T28-NONE','razorpay','t28_z2','1','processed')$q$, '23503');
SELECT pg_temp.expect_sqlstate($q$DELETE FROM public.orders WHERE order_number='T28-A'$q$, '23503');
-- F6: ledger immutability and terminal status
INSERT INTO public.provider_refund_ledger(order_number,provider,gateway_refund_id,currency,minor_units,status) VALUES ('T28-A','razorpay','t28_p','JPY',3,'pending');
SELECT pg_temp.expect_sqlstate($q$UPDATE public.provider_refund_ledger SET minor_units=9 WHERE gateway_refund_id='t28_p'$q$, '23514');
UPDATE public.provider_refund_ledger SET status='processed' WHERE gateway_refund_id='t28_p';
SELECT pg_temp.expect_sqlstate($q$UPDATE public.provider_refund_ledger SET status='failed' WHERE gateway_refund_id='t28_p'$q$, '23514');
-- payments identity
SELECT pg_temp.expect_sqlstate($q$INSERT INTO public.payments(order_id,provider,amount_subunits,order_number) SELECT id,'razorpay',100,'WRONG' FROM public.orders WHERE order_number='T28-B'$q$, '23514');
INSERT INTO public.payments(order_id,provider,amount_subunits) SELECT id,'razorpay',100 FROM public.orders WHERE order_number='T28-B';
DO $$ BEGIN IF (SELECT order_number FROM public.payments ORDER BY created_at DESC LIMIT 1) <> 'T28-B' THEN RAISE EXCEPTION 'order_number not derived'; END IF; END $$;
-- RPC regression
DO $$ DECLARE c text; BEGIN
  SELECT code INTO c FROM public.record_webhook_refund_atomic('T28-A','razorpay','t28_r','processed','JPY',1,0);
  IF c <> 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED' THEN RAISE EXCEPTION 'tiny-positive got %', c; END IF;
  SELECT code INTO c FROM public.record_webhook_refund_atomic('T28-A','razorpay','t28_r','processed','JPY',1,0);
  IF c <> 'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED' THEN RAISE EXCEPTION 'replay got %', c; END IF;
  SELECT code INTO c FROM public.record_webhook_refund_atomic('T28-B','razorpay','t28_r','processed','JPY',1,0);
  IF c <> 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN RAISE EXCEPTION 'cross-order got %', c; END IF;
END $$;
\echo 'ALL 0028 INVARIANT CHECKS PASSED'
ROLLBACK;
