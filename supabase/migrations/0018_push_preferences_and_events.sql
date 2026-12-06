-- =============================================================================
-- MK TRADERS — Migration 0018: Web Push Notification Preferences & Last-Used
-- =============================================================================
-- Forward-only migration (preserves migrations 0001–0017 unchanged):
--   1. Creates `public.push_notification_preferences` storing per-user,
--      per-scope (`customer` | `admin`) notification category preferences with
--      strict Row Level Security (`auth.uid() = user_id` + `public.is_admin()`).
--   2. Adds `last_used_at` timestamp column to `public.push_subscriptions` for
--      tracking active subscription usage alongside `created_at` and `last_success_at`.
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

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

UPDATE public.push_subscriptions
SET last_used_at = COALESCE(last_used_at, last_success_at, updated_at, created_at)
WHERE last_used_at IS NULL;

CREATE TABLE IF NOT EXISTS public.push_notification_preferences (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role_scope text NOT NULL CHECK (role_scope IN ('customer', 'admin')),
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_scope)
);

DROP TRIGGER IF EXISTS trg_push_preferences_updated_at ON public.push_notification_preferences;
CREATE TRIGGER trg_push_preferences_updated_at
  BEFORE UPDATE ON public.push_notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_push_updated_at();

CREATE INDEX IF NOT EXISTS idx_push_preferences_scope
  ON public.push_notification_preferences (role_scope, user_id);

-- Strict Row Level Security on `public.push_notification_preferences`:
-- - Authenticated users may only read/manage their own customer preferences.
-- - Only database-verified admins (`public.is_admin()`) may read/manage their own `'admin'` preferences.
ALTER TABLE public.push_notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_preferences_select_own ON public.push_notification_preferences;
CREATE POLICY push_preferences_select_own
  ON public.push_notification_preferences
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

DROP POLICY IF EXISTS push_preferences_insert_own ON public.push_notification_preferences;
CREATE POLICY push_preferences_insert_own
  ON public.push_notification_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

DROP POLICY IF EXISTS push_preferences_update_own ON public.push_notification_preferences;
CREATE POLICY push_preferences_update_own
  ON public.push_notification_preferences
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

DROP POLICY IF EXISTS push_preferences_delete_own ON public.push_notification_preferences;
CREATE POLICY push_preferences_delete_own
  ON public.push_notification_preferences
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND (role_scope = 'customer' OR (role_scope = 'admin' AND public.is_admin()))
  );

REVOKE ALL ON TABLE public.push_notification_preferences FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_notification_preferences TO authenticated;
GRANT ALL ON TABLE public.push_notification_preferences TO service_role;
