-- =============================================================================
-- MK TRADERS — Migration 0012: Persistent Transactional Email Outbox & Retries
-- =============================================================================
-- Forward-only migration introducing `public.email_outbox` and atomic claim RPC
-- `public.claim_due_email_outbox(p_limit)` so order/payment/refund/shipping
-- notifications survive transient provider outages, deduplicate by `event_key`,
-- and retry via scheduled Cloudflare Cron runs.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  event_type text NOT NULL,
  order_number text,
  recipient_email text NOT NULL,
  subject text NOT NULL,
  html_body text NOT NULL,
  text_body text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_outbox_due
  ON public.email_outbox (status, next_retry_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_email_outbox_order_number
  ON public.email_outbox (order_number)
  WHERE order_number IS NOT NULL;

-- Lock down table strictly to service_role (zero anon/authenticated access)
ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.email_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.email_outbox TO service_role;

-- Atomic outbox claim RPC using FOR UPDATE SKIP LOCKED.
-- Also recovers stale rows stuck in 'processing' for > 10 minutes (e.g. worker crash).
CREATE OR REPLACE FUNCTION public.claim_due_email_outbox(
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  event_key text,
  event_type text,
  order_number text,
  recipient_email text,
  subject text,
  html_body text,
  text_body text,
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
  -- Recover stale in-flight rows whose worker exited unexpectedly
  UPDATE public.email_outbox
  SET status = 'pending',
      updated_at = now()
  WHERE status = 'processing'
    AND updated_at < now() - interval '10 minutes';

  RETURN QUERY
  WITH due AS (
    SELECT e.id
    FROM public.email_outbox e
    WHERE e.status = 'pending'
      AND e.next_retry_at <= now()
      AND e.attempt_count < e.max_attempts
    ORDER BY e.next_retry_at ASC, e.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.email_outbox target
  SET status = 'processing',
      attempt_count = target.attempt_count + 1,
      updated_at = now()
  FROM due
  WHERE target.id = due.id
  RETURNING
    target.id,
    target.event_key,
    target.event_type,
    target.order_number,
    target.recipient_email,
    target.subject,
    target.html_body,
    target.text_body,
    target.attempt_count,
    target.max_attempts;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_email_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_email_outbox(integer) TO service_role;
