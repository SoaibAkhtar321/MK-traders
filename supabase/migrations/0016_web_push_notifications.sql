-- =============================================================================
-- MK TRADERS — Migration 0016: Web Push Subscriptions & Persistent Push Outbox
-- =============================================================================
-- Forward-only migration introducing:
--   1. `public.push_subscriptions` — multi-device browser push endpoints per
--      authenticated customer or verified administrator (`role_scope`), protected
--      by strict Row Level Security (`auth.uid() = user_id` and `public.is_admin()`).
--   2. `public.push_notification_outbox` — deduplicated (`event_key`), retry-capable
--      persistent push delivery queue with atomic `claim_due_push_outbox(p_limit)`
--      RPC strictly locked to `service_role`.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.touch_push_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_scope text NOT NULL CHECK (role_scope IN ('customer', 'admin')),
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  device_label text,
  is_active boolean NOT NULL DEFAULT true,
  last_success_at timestamptz,
  last_error text,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_push_subscriptions_user_scope_endpoint UNIQUE (user_id, role_scope, endpoint)
);

DROP TRIGGER IF EXISTS trg_push_subscriptions_updated_at ON public.push_subscriptions;
CREATE TRIGGER trg_push_subscriptions_updated_at
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_push_updated_at();

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_scope_active
  ON public.push_subscriptions (user_id, role_scope)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_admin_active
  ON public.push_subscriptions (role_scope)
  WHERE role_scope = 'admin' AND is_active = true;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint
  ON public.push_subscriptions (endpoint);

-- Strict Row Level Security on `public.push_subscriptions`:
-- - Authenticated users can only view/manage their own customer subscriptions.
-- - Only database-verified admins (`public.is_admin()`) can view/manage their own `'admin'`-scoped subscriptions.
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_select_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_select_own
  ON public.push_subscriptions
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

DROP POLICY IF EXISTS push_subscriptions_insert_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_insert_own
  ON public.push_subscriptions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

DROP POLICY IF EXISTS push_subscriptions_update_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_update_own
  ON public.push_subscriptions
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  )
  WITH CHECK (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_delete_own
  ON public.push_subscriptions
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;

-- =============================================================================
-- Persistent Web Push Outbox (strictly service_role-only)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.push_notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  audience text NOT NULL CHECK (audience IN ('customer', 'admin')),
  target_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  order_number text,
  event_type text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  target_url text NOT NULL DEFAULT '/',
  tag text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'partial', 'failed', 'skipped')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  delivered_count integer NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_push_outbox_updated_at ON public.push_notification_outbox;
CREATE TRIGGER trg_push_outbox_updated_at
  BEFORE UPDATE ON public.push_notification_outbox
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_push_updated_at();

CREATE INDEX IF NOT EXISTS idx_push_outbox_due
  ON public.push_notification_outbox (status, next_retry_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_push_outbox_order
  ON public.push_notification_outbox (order_number)
  WHERE order_number IS NOT NULL;

ALTER TABLE public.push_notification_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_notification_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.push_notification_outbox TO service_role;

-- Atomic outbox claim RPC using FOR UPDATE SKIP LOCKED.
-- Also recovers stale rows stuck in 'processing' for > 10 minutes.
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
  UPDATE public.push_notification_outbox
  SET status = 'pending',
      updated_at = now()
  WHERE status = 'processing'
    AND updated_at < now() - interval '10 minutes';

  RETURN QUERY
  WITH due AS (
    SELECT p.id
    FROM public.push_notification_outbox p
    WHERE p.status = 'pending'
      AND p.next_retry_at <= now()
      AND p.attempt_count < p.max_attempts
    ORDER BY p.next_retry_at ASC, p.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.push_notification_outbox target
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

REVOKE ALL ON FUNCTION public.claim_due_push_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_push_outbox(integer) TO service_role;
