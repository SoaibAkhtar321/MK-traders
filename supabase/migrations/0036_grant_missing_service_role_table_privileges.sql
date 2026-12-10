-- Migration 0036
-- Grant service_role (the Worker) the table privileges that 0032 left out.
-- Without SELECT on revoked_admin_sessions the production session check fails
-- closed, so every administrator is reported as signed out.
-- RLS and existing policies are unchanged. Nothing is granted to anon or authenticated.

GRANT SELECT, INSERT, UPDATE ON TABLE public.revoked_admin_sessions TO service_role;

GRANT INSERT ON TABLE public.audit_logs TO service_role;
GRANT SELECT ON TABLE public.back_in_stock_subscriptions TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.customer_carts TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.idempotent_orders TO service_role;
GRANT INSERT ON TABLE public.order_events TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pending_payment_sessions TO service_role;
GRANT SELECT ON TABLE public.product_media TO service_role;
GRANT SELECT ON TABLE public.rate_limits TO service_role;
GRANT INSERT ON TABLE public.stock_movements TO service_role;

-- product_media uses a serial id in some environments; inserts need the sequence.
DO $$
DECLARE
  v_seq text := pg_get_serial_sequence('public.product_media', 'id');
BEGIN
  IF v_seq IS NOT NULL THEN
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO service_role', v_seq);
  END IF;
END
$$;
