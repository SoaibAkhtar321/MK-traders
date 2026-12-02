-- ============================================================================
-- Migration 0006: Security Persistence, Rate Limiting & Webhook Idempotency
-- ============================================================================
-- Persists all security-critical Worker state in PostgreSQL so multi-isolate
-- Cloudflare Workers deployments never lose rate limits, session revocations,
-- webhook idempotency locks, pending payment sessions, or order idempotency.
-- All tables enforce RLS with service_role-only access (no anon/auth policies).
-- ============================================================================

-- 1. Persisted Sliding/Fixed Window Rate Limits + Progressive Lockout
CREATE TABLE IF NOT EXISTS public.rate_limits (
  key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  count INTEGER NOT NULL DEFAULT 1,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_updated_at
  ON public.rate_limits (updated_at);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;

-- Atomic rate limit increment & progressive lockout RPC (service_role only)
CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER,
  p_lockout_threshold INTEGER DEFAULT NULL,
  p_lockout_seconds INTEGER DEFAULT 900
)
RETURNS TABLE (
  allowed BOOLEAN,
  current_count INTEGER,
  retry_after_seconds INTEGER,
  locked BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_row public.rate_limits%ROWTYPE;
  v_window_end TIMESTAMPTZ;
  v_retry INTEGER;
BEGIN
  IF p_key IS NULL OR length(trim(p_key)) = 0 THEN
    RETURN QUERY SELECT FALSE, 0, 60, FALSE;
    RETURN;
  END IF;

  INSERT INTO public.rate_limits (key, window_start, count, locked_until, updated_at)
  VALUES (p_key, v_now, 0, NULL, v_now)
  ON CONFLICT (key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.rate_limits
  WHERE key = p_key
  FOR UPDATE;

  -- Check active progressive lockout first
  IF v_row.locked_until IS NOT NULL AND v_row.locked_until > v_now THEN
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.locked_until - v_now)))::INTEGER);
    RETURN QUERY SELECT FALSE, v_row.count, v_retry, TRUE;
    RETURN;
  END IF;

  v_window_end := v_row.window_start + make_interval(secs => GREATEST(1, p_window_seconds));

  IF v_now >= v_window_end THEN
    UPDATE public.rate_limits
    SET window_start = v_now,
        count = 1,
        locked_until = NULL,
        updated_at = v_now
    WHERE key = p_key;

    RETURN QUERY SELECT TRUE, 1, 0, FALSE;
    RETURN;
  END IF;

  IF v_row.count >= p_limit THEN
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_window_end - v_now)))::INTEGER);

    IF p_lockout_threshold IS NOT NULL AND (v_row.count + 1) >= p_lockout_threshold THEN
      UPDATE public.rate_limits
      SET count = v_row.count + 1,
          locked_until = v_now + make_interval(secs => GREATEST(60, COALESCE(p_lockout_seconds, 900))),
          updated_at = v_now
      WHERE key = p_key;

      RETURN QUERY SELECT FALSE, v_row.count + 1, GREATEST(60, COALESCE(p_lockout_seconds, 900)), TRUE;
      RETURN;
    END IF;

    RETURN QUERY SELECT FALSE, v_row.count, v_retry, FALSE;
    RETURN;
  END IF;

  UPDATE public.rate_limits
  SET count = v_row.count + 1,
      updated_at = v_now
  WHERE key = p_key;

  RETURN QUERY SELECT TRUE, v_row.count + 1, 0, FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER, INTEGER, INTEGER) TO service_role;

-- 2. Revoked Admin Sessions (persisted JWT/token revocation across isolates)
CREATE TABLE IF NOT EXISTS public.revoked_admin_sessions (
  jti TEXT PRIMARY KEY,
  user_id UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_revoked_admin_sessions_expires_at
  ON public.revoked_admin_sessions (expires_at);

ALTER TABLE public.revoked_admin_sessions ENABLE ROW LEVEL SECURITY;

-- 3. Processed Payment Webhooks (unique lock prevents double-processing)
CREATE TABLE IF NOT EXISTS public.processed_webhooks (
  id BIGSERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_processed_webhooks_provider_event UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_processed_webhooks_processed_at
  ON public.processed_webhooks (processed_at);

ALTER TABLE public.processed_webhooks ENABLE ROW LEVEL SECURITY;

-- 4. Pending Payment Sessions (survives Worker isolate restarts)
CREATE TABLE IF NOT EXISTS public.pending_payment_sessions (
  gateway_order_id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  amount_subunits BIGINT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  method TEXT NOT NULL,
  guest_access_token_hash TEXT NOT NULL,
  draft_order JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pending_payment_sessions_expires_at
  ON public.pending_payment_sessions (expires_at);

ALTER TABLE public.pending_payment_sessions ENABLE ROW LEVEL SECURITY;

-- 5. Idempotent Orders Registry (strict unique idempotency_key)
CREATE TABLE IF NOT EXISTS public.idempotent_orders (
  idempotency_key TEXT PRIMARY KEY,
  order_id UUID,
  order_number TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_idempotent_orders_order_number
  ON public.idempotent_orders (order_number);

ALTER TABLE public.idempotent_orders ENABLE ROW LEVEL SECURITY;

-- 6. Customer Carts JSON snapshot table (fast persisted account cart)
CREATE TABLE IF NOT EXISTS public.customer_carts (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.customer_carts ENABLE ROW LEVEL SECURITY;

-- 7. Maintenance cleanup RPC for expired ephemeral security rows
CREATE OR REPLACE FUNCTION public.cleanup_expired_security_records()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.revoked_admin_sessions WHERE expires_at < NOW();
  DELETE FROM public.pending_payment_sessions WHERE expires_at < NOW();
  DELETE FROM public.rate_limits
  WHERE updated_at < NOW() - INTERVAL '24 hours'
    AND (locked_until IS NULL OR locked_until < NOW());
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_security_records() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_security_records() TO service_role;
