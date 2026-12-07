-- 0031: Complete payment and refund webhook conflict remediation (Phase 9).
--
-- Builds forward-only on Phases 1–8 (migrations 0001–0030 untouched).
-- Preserves all existing RPC signatures, return schemas, canonical refund accounting
-- (0026), held-reservation lifecycle (0027/0029), identity invariants (0028), and
-- gateway refund-ID collision protections (0030).
--
-- Defects remediated at the database layer:
--   1. Durable webhook lifecycle hardening (`processed_webhooks`):
--      - Adds nullable `payload_fingerprint` column (canonical MD5 of `jsonb::text`)
--        to detect conflicting payloads redelivered under the same `(provider, event_id)`.
--      - Hardens `begin_webhook_processing`, `complete_webhook_processing`,
--        `fail_webhook_processing`, `defer_webhook_processing`, and
--        `quarantine_webhook_processing` with `SET search_path = public, pg_temp`,
--        canonical `webhook:<provider>:<event_id>` advisory locking, and `service_role`-only
--        execution grants.
--      - `fail_webhook_processing` can NO LONGER revert an already `'processed'` webhook
--        back to `'failed'` or clear `processed_at` (`AND pw.status <> 'processed'`).
--      - `begin_webhook_processing` rejects blank `provider`/`event_id`, detects payload
--        fingerprint conflicts on an existing `(provider, event_id)` (recording durable
--        `webhook_event_payload_conflict` reconciliation evidence and quarantining
--        non-processed rows without mutating `'processed'` rows).
--   2. Monotonic payment & cross-order gateway_payment_id ownership enforcement:
--      - Adds `payments_state_and_owner_guard()` trigger on `public.payments` enforcing
--        normalized `(provider, gateway_payment_id)` single-order ownership (`23505`),
--        `order_id` / `order_number` immutability once assigned, `gateway_payment_id`
--        immutability once captured/refunded, monotonic status progression, and
--        non-decreasing `refunded_amount_subunits`.
--      - Hardens `upsert_payment_ledger` (`SET search_path = public, pg_temp`) to acquire
--        `gateway_payment:<provider>:<gateway_payment_id>` advisory lock, reject
--        cross-order `gateway_payment_id` collisions (`CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT`),
--        and prevent regressing `partially_refunded`/`fully_refunded`/`refunded` back to
--        `captured`.
--   3. Authoritative atomic payment & dispute webhook transition RPCs:
--      - `apply_webhook_payment_transition_atomic(...)`: locks order (L2 -> L3) and
--        gateway payment (L5), validates order & provider ownership, blocks cross-order
--        `gateway_payment_id` collisions (`CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT`) and
--        conflicting `gateway_payment_id` on an already-paid/refunded order
--        (`CONFLICTING_GATEWAY_PAYMENT_ID`) with durable `financial_reconciliation_records`
--        evidence, handles duplicate captures (`ALREADY_APPLIED`) and out-of-order
--        `authorized`/`failed` events after capture/refund (`OUT_OF_ORDER_IGNORED`), and
--        atomically updates BOTH `public.orders` AND `public.payments` in one transaction.
--      - `apply_webhook_dispute_transition_atomic(...)` + `payment_disputes_state_and_owner_guard()`
--        trigger: prevents cross-order dispute ID collisions (`CROSS_ORDER_DISPUTE_CONFLICT`)
--        and out-of-order regression from terminal dispute statuses (`won`/`lost`/`closed`).

-- ---------------------------------------------------------------------------
-- 1. Extend financial_reconciliation_records.record_type CHECK (strict superset of 0030)
-- ---------------------------------------------------------------------------
DO $$
DECLARE v_con record;
BEGIN
  FOR v_con IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.financial_reconciliation_records'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%record_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.financial_reconciliation_records DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.financial_reconciliation_records
    ADD CONSTRAINT financial_reconciliation_records_record_type_check CHECK (record_type IN (
      'backfill_legacy_refund_discrepancy','backfill_over_refund_discrepancy','backfill_0022_payload_mismatch',
      'backfill_refund_total_increased','backfill_status_inconsistency','ambiguous_refund_pair','linked_refund_pair',
      'cross_order_refund_conflict','tiny_positive_zero_inr_refund','tiny_positive_refund_recorded','over_refund_blocked',
      'stale_refund_unmatched','fx_rounding_residual',
      'ownership_uncertain_refund_total','refund_total_decreased_review','backfill_automatic_increase_review',
      'duplicate_gateway_refund_review',
      'orphan_refund_row','cross_order_gateway_refund_existing','payment_order_identity_mismatch',
      'gateway_refund_id_mismatch_review','ambiguous_webhook_refund_match',
      'held_reservation_conflict_review','gateway_refund_reference_mismatch',
      'webhook_event_payload_conflict','webhook_payment_identifier_conflict',
      'cross_order_payment_conflict','webhook_out_of_order_conflict','webhook_dispute_conflict'));
END $$;

-- ---------------------------------------------------------------------------
-- 2. Add payload_fingerprint to processed_webhooks & backfill existing rows
-- ---------------------------------------------------------------------------
ALTER TABLE public.processed_webhooks
  ADD COLUMN IF NOT EXISTS payload_fingerprint text;

UPDATE public.processed_webhooks
SET payload_fingerprint = md5(payload::text)
WHERE payload IS NOT NULL
  AND payload_fingerprint IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Harden webhook lifecycle RPCs (canonical lock, search_path, terminal protection)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.begin_webhook_processing(
  p_provider text,
  p_event_id text,
  p_event_type text DEFAULT NULL,
  p_payload jsonb DEFAULT NULL,
  p_allow_quarantined_retry boolean DEFAULT false
)
RETURNS TABLE (
  outcome text,
  attempt_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_payload_fp text := CASE WHEN p_payload IS NOT NULL THEN md5(p_payload::text) ELSE NULL END;
  v_existing public.processed_webhooks%ROWTYPE;
  v_existing_fp text;
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    outcome := 'error';
    attempt_count := 0;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  SELECT pw.* INTO v_existing
  FROM public.processed_webhooks pw
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.processed_webhooks (
      provider,
      event_id,
      event_type,
      status,
      attempt_count,
      payload,
      payload_fingerprint,
      started_at,
      processed_at,
      next_retry_at,
      resolved_at,
      updated_at
    )
    VALUES (
      v_provider,
      v_event_id,
      NULLIF(trim(COALESCE(p_event_type, '')), ''),
      'processing',
      1,
      p_payload,
      v_payload_fp,
      now(),
      NULL,
      NULL,
      NULL,
      now()
    );
    outcome := 'claimed';
    attempt_count := 1;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Detect conflicting payload delivered under an existing (provider, event_id).
  -- Never mutate a processed row; quarantine non-processed rows and persist durable audit evidence.
  v_existing_fp := COALESCE(
    v_existing.payload_fingerprint,
    CASE WHEN v_existing.payload IS NOT NULL THEN md5(v_existing.payload::text) ELSE NULL END
  );

  IF v_payload_fp IS NOT NULL
     AND v_existing_fp IS NOT NULL
     AND v_payload_fp <> v_existing_fp
     AND NOT COALESCE(p_allow_quarantined_retry, false) THEN
    INSERT INTO public.financial_reconciliation_records (
      dedup_key,
      record_type,
      status,
      order_number,
      provider,
      details
    )
    VALUES (
      'webhook_payload_conflict:' || v_provider || ':' || v_event_id || ':' || left(v_payload_fp, 12),
      'webhook_event_payload_conflict',
      'open',
      v_existing.order_number,
      v_provider,
      jsonb_build_object(
        'event_id', v_event_id,
        'existing_event_type', v_existing.event_type,
        'incoming_event_type', p_event_type,
        'existing_status', v_existing.status,
        'existing_fingerprint', v_existing_fp,
        'incoming_fingerprint', v_payload_fp,
        'detected_at', now()
      )
    )
    ON CONFLICT (dedup_key) DO UPDATE
      SET details = public.financial_reconciliation_records.details || EXCLUDED.details,
          updated_at = now();

    IF v_existing.status <> 'processed' AND NOT COALESCE(v_existing.review_required, false) THEN
      UPDATE public.processed_webhooks pw
      SET
        status = 'unresolved',
        review_required = true,
        quarantine_reason = 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
        last_error = left(
          'Conflicting webhook payload fingerprint received for event ' || v_event_id
            || ' (existing=' || left(v_existing_fp, 12) || ', incoming=' || left(v_payload_fp, 12) || ')',
          1000
        ),
        next_retry_at = NULL,
        updated_at = now()
      WHERE pw.provider = v_provider
        AND pw.event_id = v_event_id
        AND pw.status <> 'processed';
    END IF;

    outcome := 'payload_conflict';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_existing.status = 'processed' THEN
    outcome := 'duplicate';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Gateway redelivery of an already quarantined webhook MUST NOT downgrade
  -- or overwrite review_required / quarantine_reason / last_error / status.
  IF v_existing.review_required = true AND NOT COALESCE(p_allow_quarantined_retry, false) THEN
    outcome := 'quarantined';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_existing.status = 'processing' AND v_existing.updated_at > now() - interval '5 minutes' THEN
    outcome := 'in_progress';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Claim previously failed, unresolved, stale processing, or explicitly retried quarantined event
  -- while preserving review_required & quarantine_reason until processing succeeds.
  UPDATE public.processed_webhooks pw
  SET
    status = 'processing',
    event_type = COALESCE(NULLIF(trim(COALESCE(p_event_type, '')), ''), pw.event_type),
    attempt_count = v_existing.attempt_count + 1,
    last_error = CASE WHEN pw.review_required THEN pw.last_error ELSE NULL END,
    next_retry_at = NULL,
    payload = COALESCE(p_payload, pw.payload),
    payload_fingerprint = COALESCE(pw.payload_fingerprint, v_payload_fp),
    started_at = now(),
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
    AND pw.status <> 'processed'
  RETURNING pw.attempt_count INTO attempt_count;

  IF NOT FOUND THEN
    outcome := 'duplicate';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  outcome := 'claimed';
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_webhook_processing(
  p_provider text,
  p_event_id text,
  p_resolved_action text DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_action text := CASE
    WHEN LOWER(trim(COALESCE(p_resolved_action, ''))) IN ('auto_replayed', 'admin_retried')
      THEN LOWER(trim(p_resolved_action))
    ELSE NULL
  END;
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    review_required = false,
    quarantine_reason = NULL,
    last_error = NULL,
    next_retry_at = NULL,
    processed_at = COALESCE(pw.processed_at, now()),
    resolved_at = COALESCE(
      pw.resolved_at,
      CASE WHEN v_action IS NOT NULL THEN now() ELSE NULL END
    ),
    resolved_action = COALESCE(pw.resolved_action, v_action),
    resolved_by = COALESCE(
      pw.resolved_by,
      CASE WHEN v_action = 'admin_retried' THEN p_actor_user_id ELSE NULL END
    ),
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_webhook_processing(
  p_provider text,
  p_event_id text,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  -- Terminal guard: NEVER revert an already-'processed' webhook to 'failed' or clear processed_at.
  UPDATE public.processed_webhooks pw
  SET
    status = CASE WHEN pw.review_required THEN 'unresolved' ELSE 'failed' END,
    next_retry_at = CASE WHEN pw.review_required THEN NULL ELSE pw.next_retry_at END,
    last_error = left(COALESCE(NULLIF(trim(p_error), ''), pw.last_error, 'Processing error'), 1000),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
    AND pw.status <> 'processed';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.defer_webhook_processing(
  p_provider text,
  p_event_id text,
  p_error text,
  p_next_retry_at timestamptz DEFAULT now() + interval '5 minutes',
  p_order_number text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  UPDATE public.processed_webhooks pw
  SET
    status = 'unresolved',
    last_error = CASE
      WHEN pw.review_required THEN pw.last_error
      ELSE left(COALESCE(p_error, 'Target order not found yet for webhook event'), 1000)
    END,
    next_retry_at = CASE
      WHEN pw.review_required THEN NULL
      ELSE COALESCE(p_next_retry_at, now() + interval '5 minutes')
    END,
    order_number = COALESCE(NULLIF(trim(p_order_number), ''), pw.order_number),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
    AND pw.status <> 'processed';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.quarantine_webhook_processing(
  p_provider text,
  p_event_id text,
  p_quarantine_reason text,
  p_error text,
  p_order_number text DEFAULT NULL,
  p_review_required boolean DEFAULT true
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_reason text := left(COALESCE(NULLIF(trim(p_quarantine_reason), ''), 'MANUAL_REVIEW_REQUIRED'), 120);
  v_error text := left(COALESCE(NULLIF(trim(p_error), ''), 'Webhook event quarantined for admin review'), 1000);
  v_order_num text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_review boolean := COALESCE(p_review_required, true);
  v_existing_status text;
BEGIN
  IF v_provider = '' OR v_event_id = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  SELECT pw.status INTO v_existing_status
  FROM public.processed_webhooks pw
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_status = 'processed' THEN
      RETURN false;
    END IF;

    UPDATE public.processed_webhooks pw
    SET
      status = 'unresolved',
      review_required = v_review,
      quarantine_reason = v_reason,
      last_error = v_error,
      next_retry_at = NULL,
      order_number = COALESCE(v_order_num, pw.order_number),
      processed_at = NULL,
      updated_at = now()
    WHERE pw.provider = v_provider
      AND pw.event_id = v_event_id
      AND pw.status <> 'processed';
    RETURN FOUND;
  END IF;

  INSERT INTO public.processed_webhooks (
    provider,
    event_id,
    status,
    attempt_count,
    review_required,
    quarantine_reason,
    last_error,
    next_retry_at,
    order_number,
    started_at,
    processed_at,
    updated_at
  )
  VALUES (
    v_provider,
    v_event_id,
    'unresolved',
    1,
    v_review,
    v_reason,
    v_error,
    NULL,
    v_order_num,
    now(),
    NULL,
    now()
  );
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Monotonic payment state & cross-order gateway_payment_id ownership guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payments_state_and_owner_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_other_order text;
  v_old_gw text;
  v_old_rank integer;
  v_new_rank integer;
BEGIN
  IF NEW.provider IS NOT NULL THEN
    NEW.provider := LOWER(trim(NEW.provider));
  END IF;
  IF NEW.gateway_payment_id IS NOT NULL THEN
    NEW.gateway_payment_id := NULLIF(trim(NEW.gateway_payment_id), '');
  END IF;
  IF NEW.gateway_order_id IS NOT NULL THEN
    NEW.gateway_order_id := NULLIF(trim(NEW.gateway_order_id), '');
  END IF;
  IF NEW.status IS NOT NULL THEN
    NEW.status := LOWER(trim(NEW.status));
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Prevent reassigning an existing payment record to a different order
    IF OLD.order_id IS NOT NULL AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
      RAISE EXCEPTION 'payments.order_id is immutable once assigned (payment %, old %, new %)',
        OLD.id, OLD.order_id, NEW.order_id
        USING ERRCODE = '23514', CONSTRAINT = 'payments_order_id_immutable';
    END IF;

    IF OLD.order_number IS NOT NULL
       AND NEW.order_number IS NOT NULL
       AND trim(NEW.order_number) <> trim(OLD.order_number) THEN
      RAISE EXCEPTION 'payments.order_number is immutable once assigned (payment %, old %, new %)',
        OLD.id, OLD.order_number, NEW.order_number
        USING ERRCODE = '23514', CONSTRAINT = 'payments_order_number_immutable';
    END IF;

    -- Prevent replacing an already-captured/refunded gateway_payment_id
    v_old_gw := NULLIF(trim(COALESCE(OLD.gateway_payment_id, '')), '');
    IF v_old_gw IS NOT NULL
       AND OLD.status IN ('captured', 'refund_initiated', 'partially_refunded', 'fully_refunded', 'refunded')
       AND NEW.gateway_payment_id IS DISTINCT FROM v_old_gw THEN
      RAISE EXCEPTION 'payments.gateway_payment_id is immutable once captured (payment %, old %, new %)',
        OLD.id, v_old_gw, COALESCE(NEW.gateway_payment_id, '<NULL>')
        USING ERRCODE = '23514', CONSTRAINT = 'payments_gateway_id_immutable';
    END IF;

    -- Enforce monotonic status progression after capture/refund
    v_old_rank := CASE OLD.status
      WHEN 'fully_refunded' THEN 4
      WHEN 'refunded' THEN 4
      WHEN 'partially_refunded' THEN 3
      WHEN 'refund_initiated' THEN 2
      WHEN 'captured' THEN 2
      ELSE 1
    END;
    v_new_rank := CASE NEW.status
      WHEN 'fully_refunded' THEN 4
      WHEN 'refunded' THEN 4
      WHEN 'partially_refunded' THEN 3
      WHEN 'refund_initiated' THEN 2
      WHEN 'captured' THEN 2
      ELSE 1
    END;

    IF v_old_rank >= 2 AND v_new_rank < v_old_rank THEN
      RAISE EXCEPTION 'payments.status cannot regress monotonically from % to % (payment %)',
        OLD.status, NEW.status, OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'payments_status_monotonic';
    END IF;

    -- Prevent decreasing refunded_amount_subunits once captured
    IF v_old_rank >= 2 AND COALESCE(NEW.refunded_amount_subunits, 0) < COALESCE(OLD.refunded_amount_subunits, 0) THEN
      RAISE EXCEPTION 'payments.refunded_amount_subunits cannot decrease from % to % (payment %)',
        OLD.refunded_amount_subunits, NEW.refunded_amount_subunits, OLD.id
        USING ERRCODE = '23514', CONSTRAINT = 'payments_refunded_monotonic';
    END IF;
  END IF;

  -- Enforce normalized cross-order gateway_payment_id uniqueness across payments
  IF NEW.provider IS NOT NULL AND NEW.gateway_payment_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('gateway_payment:' || NEW.provider || ':' || NEW.gateway_payment_id));

    SELECT p.order_number INTO v_other_order
    FROM public.payments p
    WHERE LOWER(trim(p.provider)) = NEW.provider
      AND NULLIF(trim(p.gateway_payment_id), '') = NEW.gateway_payment_id
      AND (TG_OP = 'INSERT' OR p.id <> NEW.id)
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'Duplicate (provider, gateway_payment_id) (%, %) already owned by order %',
        NEW.provider, NEW.gateway_payment_id, COALESCE(v_other_order, '<unknown>')
        USING ERRCODE = '23505', CONSTRAINT = 'payments_provider_gateway_payment_unique_guard';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payments_state_and_owner_guard ON public.payments;
CREATE TRIGGER trg_payments_state_and_owner_guard
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_state_and_owner_guard();

-- Harden upsert_payment_ledger with canonical lock, cross-order rejection, and full monotonic guard
CREATE OR REPLACE FUNCTION public.upsert_payment_ledger(
  p_order_id uuid,
  p_order_number text,
  p_provider text,
  p_gateway_order_id text DEFAULT NULL,
  p_gateway_payment_id text DEFAULT NULL,
  p_webhook_event_id text DEFAULT NULL,
  p_amount_subunits integer DEFAULT 0,
  p_currency text DEFAULT 'INR',
  p_status text DEFAULT 'initiated',
  p_attempt_number integer DEFAULT NULL,
  p_failure_code text DEFAULT NULL,
  p_failure_reason text DEFAULT NULL,
  p_refunded_amount_subunits integer DEFAULT NULL,
  p_refund_status text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  payment_id uuid,
  status text,
  attempt_number integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id uuid := p_order_id;
  v_order_number text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_gw_order_id text := NULLIF(trim(COALESCE(p_gateway_order_id, '')), '');
  v_gw_payment_id text := NULLIF(trim(COALESCE(p_gateway_payment_id, '')), '');
  v_existing public.payments%ROWTYPE;
  v_next_attempt integer;
  v_status text := LOWER(trim(COALESCE(p_status, 'initiated')));
  v_effective_status text;
  v_old_rank integer;
  v_new_rank integer;
  v_refunded integer;
  v_refund_status text;
  v_captured_at timestamptz;
  v_failed_at timestamptz;
  v_refunded_at timestamptz;
  v_verified_at timestamptz;
  v_out_id uuid;
  v_out_status text;
  v_out_attempt integer;
BEGIN
  IF v_order_id IS NULL AND v_order_number IS NOT NULL THEN
    SELECT o.id, o.order_number INTO v_order_id, v_order_number
    FROM public.orders o
    WHERE o.order_number = v_order_number
    LIMIT 1;
  ELSIF v_order_id IS NOT NULL AND v_order_number IS NULL THEN
    SELECT o.order_number INTO v_order_number
    FROM public.orders o
    WHERE o.id = v_order_id
    LIMIT 1;
  END IF;

  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND_FOR_PAYMENT';
  END IF;

  IF v_gw_payment_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('gateway_payment:' || v_provider || ':' || v_gw_payment_id));

    SELECT * INTO v_existing
    FROM public.payments
    WHERE LOWER(trim(provider)) = v_provider
      AND NULLIF(trim(gateway_payment_id), '') = v_gw_payment_id
    FOR UPDATE;

    -- Block cross-order gateway_payment_id collision explicitly
    IF FOUND AND v_existing.order_id IS DISTINCT FROM v_order_id THEN
      RAISE EXCEPTION 'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT: (%, %) belongs to order %',
        v_provider, v_gw_payment_id, COALESCE(v_existing.order_number, v_existing.order_id::text)
        USING ERRCODE = '23505';
    END IF;
  END IF;

  IF NOT FOUND AND v_gw_order_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.payments
    WHERE order_id = v_order_id
      AND LOWER(trim(provider)) = v_provider
      AND gateway_order_id = v_gw_order_id
      AND (gateway_payment_id IS NULL OR NULLIF(trim(gateway_payment_id), '') = v_gw_payment_id)
    ORDER BY attempt_number DESC, created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF FOUND THEN
    v_old_rank := CASE v_existing.status
      WHEN 'fully_refunded' THEN 4
      WHEN 'refunded' THEN 4
      WHEN 'partially_refunded' THEN 3
      WHEN 'refund_initiated' THEN 2
      WHEN 'captured' THEN 2
      ELSE 1
    END;
    v_new_rank := CASE v_status
      WHEN 'fully_refunded' THEN 4
      WHEN 'refunded' THEN 4
      WHEN 'partially_refunded' THEN 3
      WHEN 'refund_initiated' THEN 2
      WHEN 'captured' THEN 2
      ELSE 1
    END;

    -- Out-of-order pre-capture/failed event after capture/refund: return existing row unchanged
    IF v_old_rank >= 2 AND v_new_rank = 1 THEN
      payment_id := v_existing.id;
      status := v_existing.status;
      attempt_number := v_existing.attempt_number;
      RETURN NEXT;
      RETURN;
    END IF;

    -- Preserve monotonic high-water status (e.g. duplicate capture after partial/full refund)
    v_effective_status := CASE
      WHEN v_old_rank > v_new_rank THEN v_existing.status
      ELSE v_status
    END;

    v_refunded := GREATEST(
      COALESCE(v_existing.refunded_amount_subunits, 0),
      COALESCE(p_refunded_amount_subunits, v_existing.refunded_amount_subunits, 0)
    );
    IF v_refunded > GREATEST(COALESCE(p_amount_subunits, 0), v_existing.amount_subunits) THEN
      v_refunded := GREATEST(COALESCE(p_amount_subunits, 0), v_existing.amount_subunits);
    END IF;

    v_refund_status := COALESCE(
      CASE
        WHEN v_existing.refund_status = 'fully_refunded' AND p_refund_status IN ('partially_refunded', 'initiated', 'none')
          THEN 'fully_refunded'
        ELSE p_refund_status
      END,
      CASE
        WHEN v_refunded >= GREATEST(COALESCE(p_amount_subunits, 0), v_existing.amount_subunits)
             AND GREATEST(COALESCE(p_amount_subunits, 0), v_existing.amount_subunits) > 0
          THEN 'fully_refunded'
        WHEN v_refunded > 0 THEN 'partially_refunded'
        ELSE v_existing.refund_status
      END
    );

    v_captured_at := CASE
      WHEN v_effective_status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        THEN COALESCE(v_existing.captured_at, now())
      ELSE v_existing.captured_at
    END;
    v_verified_at := CASE
      WHEN v_effective_status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        THEN COALESCE(v_existing.verified_at, now())
      ELSE v_existing.verified_at
    END;
    v_failed_at := CASE
      WHEN v_effective_status IN ('failed', 'cancelled')
        THEN COALESCE(v_existing.failed_at, now())
      ELSE v_existing.failed_at
    END;
    v_refunded_at := CASE
      WHEN v_effective_status IN ('partially_refunded', 'fully_refunded', 'refunded') OR v_refunded > 0
        THEN COALESCE(v_existing.refunded_at, now())
      ELSE v_existing.refunded_at
    END;

    UPDATE public.payments AS p
    SET
      order_number = COALESCE(v_order_number, p.order_number),
      gateway_order_id = COALESCE(v_gw_order_id, p.gateway_order_id),
      gateway_payment_id = COALESCE(p.gateway_payment_id, v_gw_payment_id),
      webhook_event_id = COALESCE(p_webhook_event_id, p.webhook_event_id),
      amount_subunits = CASE WHEN COALESCE(p_amount_subunits, 0) > 0 THEN p_amount_subunits ELSE p.amount_subunits END,
      currency = COALESCE(UPPER(trim(p_currency)), p.currency),
      status = v_effective_status,
      failure_code = COALESCE(p_failure_code, p.failure_code),
      failure_reason = COALESCE(p_failure_reason, p.failure_reason),
      refunded_amount_subunits = v_refunded,
      refund_status = v_refund_status,
      captured_at = v_captured_at,
      verified_at = v_verified_at,
      failed_at = v_failed_at,
      refunded_at = v_refunded_at,
      raw_meta = COALESCE(p.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE p.id = v_existing.id
    RETURNING p.id, p.status, p.attempt_number
    INTO v_out_id, v_out_status, v_out_attempt;

    payment_id := v_out_id;
    status := v_out_status;
    attempt_number := v_out_attempt;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT COALESCE(MAX(p.attempt_number), 0) + 1 INTO v_next_attempt
  FROM public.payments p
  WHERE p.order_id = v_order_id;

  v_refunded := GREATEST(0, COALESCE(p_refunded_amount_subunits, 0));
  IF v_refunded > GREATEST(0, COALESCE(p_amount_subunits, 0)) THEN
    v_refunded := GREATEST(0, COALESCE(p_amount_subunits, 0));
  END IF;

  v_refund_status := COALESCE(
    p_refund_status,
    CASE
      WHEN v_refunded >= GREATEST(0, COALESCE(p_amount_subunits, 0)) AND COALESCE(p_amount_subunits, 0) > 0 THEN 'fully_refunded'
      WHEN v_refunded > 0 THEN 'partially_refunded'
      ELSE 'none'
    END
  );

  INSERT INTO public.payments (
    order_id,
    order_number,
    provider,
    gateway_order_id,
    gateway_payment_id,
    webhook_event_id,
    amount_subunits,
    currency,
    status,
    attempt_number,
    failure_code,
    failure_reason,
    refunded_amount_subunits,
    refund_status,
    captured_at,
    verified_at,
    failed_at,
    refunded_at,
    raw_meta
  )
  VALUES (
    v_order_id,
    v_order_number,
    v_provider,
    v_gw_order_id,
    v_gw_payment_id,
    p_webhook_event_id,
    GREATEST(0, COALESCE(p_amount_subunits, 0)),
    COALESCE(UPPER(trim(p_currency)), 'INR'),
    v_status,
    COALESCE(p_attempt_number, v_next_attempt),
    p_failure_code,
    p_failure_reason,
    v_refunded,
    v_refund_status,
    CASE WHEN v_status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded') THEN now() ELSE NULL END,
    CASE WHEN v_status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded') THEN now() ELSE NULL END,
    CASE WHEN v_status IN ('failed', 'cancelled') THEN now() ELSE NULL END,
    CASE WHEN v_status IN ('partially_refunded', 'fully_refunded', 'refunded') OR v_refunded > 0 THEN now() ELSE NULL END,
    COALESCE(p_raw_meta, '{}'::jsonb)
  )
  RETURNING id, public.payments.status, public.payments.attempt_number
  INTO v_out_id, v_out_status, v_out_attempt;

  payment_id := v_out_id;
  status := v_out_status;
  attempt_number := v_out_attempt;
  RETURN NEXT;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Authoritative atomic payment webhook transition RPC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_webhook_payment_transition_atomic(
  p_order_number text,
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_action text,
  p_gateway_order_id text DEFAULT NULL,
  p_gateway_payment_id text DEFAULT NULL,
  p_amount_subunits bigint DEFAULT 0,
  p_currency text DEFAULT 'INR',
  p_failure_code text DEFAULT NULL,
  p_failure_reason text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  applied boolean,
  order_id uuid,
  order_number text,
  payment_status text,
  order_status text,
  fulfillment_status text,
  gateway_payment_id text,
  payment_id uuid,
  payment_ledger_status text,
  conflict_order_number text,
  reconciliation_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_number text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_action text := LOWER(trim(COALESCE(p_action, '')));
  v_gw_order_id text := NULLIF(trim(COALESCE(p_gateway_order_id, '')), '');
  v_gw_payment_id text := NULLIF(trim(COALESCE(p_gateway_payment_id, '')), '');
  v_currency text := UPPER(trim(COALESCE(NULLIF(p_currency, ''), 'INR')));
  v_amount integer := GREATEST(0, LEAST(COALESCE(p_amount_subunits, 0), 2147483647))::integer;
  v_order public.orders%ROWTYPE;
  v_other_order text;
  v_existing_gw_payment text;
  v_rec_id uuid;
  v_pay_rec record;
  v_next_fulfillment text;
  v_order_status text;
BEGIN
  IF v_order_number IS NULL OR v_provider = '' OR v_action NOT IN ('captured', 'authorized', 'failed') THEN
    RETURN QUERY SELECT
      false, 'INVALID_WEBHOOK_TRANSITION_ARGS'::text, false,
      NULL::uuid, v_order_number, NULL::text, NULL::text, NULL::text,
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- Canonical lock order: L2 order lock -> L3 orders FOR UPDATE -> L5 gateway_payment lock
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || v_order_number));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = v_order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, false,
      NULL::uuid, v_order_number, NULL::text, NULL::text, NULL::text,
      NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  v_order_status := COALESCE(
    NULLIF(trim(COALESCE(v_order.payload->>'status', '')), ''),
    CASE
      WHEN v_order.payment_status IN ('paid', 'partially_refunded', 'refunded') THEN 'confirmed_live'
      ELSE 'pending_payment'
    END
  );

  -- Provider consistency check
  IF v_order.payment_provider IS NOT NULL
     AND LOWER(trim(v_order.payment_provider)) <> ''
     AND LOWER(trim(v_order.payment_provider)) NOT IN ('cod', 'bank_transfer')
     AND LOWER(trim(v_order.payment_provider)) <> v_provider THEN
    RETURN QUERY SELECT
      false, 'PROVIDER_MISMATCH'::text, false,
      v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
      v_order.gateway_payment_id, NULL::uuid, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- Cross-order gateway_payment_id ownership check across BOTH payments and orders
  IF v_gw_payment_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('gateway_payment:' || v_provider || ':' || v_gw_payment_id));

    SELECT p.order_number INTO v_other_order
    FROM public.payments p
    WHERE LOWER(trim(p.provider)) = v_provider
      AND NULLIF(trim(p.gateway_payment_id), '') = v_gw_payment_id
      AND p.order_id IS DISTINCT FROM v_order.id
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT o2.order_number INTO v_other_order
      FROM public.orders o2
      WHERE o2.id <> v_order.id
        AND LOWER(trim(COALESCE(o2.payment_provider, ''))) = v_provider
        AND NULLIF(trim(COALESCE(o2.gateway_payment_id, '')), '') = v_gw_payment_id
      LIMIT 1;
    END IF;

    IF v_other_order IS NOT NULL THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key,
        record_type,
        status,
        order_number,
        related_order_number,
        provider,
        currency,
        minor_units,
        details
      )
      VALUES (
        'cross_order_payment:' || v_provider || ':' || v_gw_payment_id || ':' || v_order.order_number,
        'cross_order_payment_conflict',
        'open',
        v_order.order_number,
        v_other_order,
        v_provider,
        v_currency,
        v_amount,
        jsonb_build_object(
          'event_id', v_event_id,
          'event_type', p_event_type,
          'action', v_action,
          'gateway_payment_id', v_gw_payment_id,
          'gateway_order_id', v_gw_order_id,
          'owning_order_number', v_other_order,
          'target_order_number', v_order.order_number
        )
      )
      ON CONFLICT (dedup_key) DO UPDATE
        SET details = public.financial_reconciliation_records.details || EXCLUDED.details,
            updated_at = now()
      RETURNING id INTO v_rec_id;

      RETURN QUERY SELECT
        false, 'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT'::text, false,
        v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
        v_order.gateway_payment_id, NULL::uuid, NULL::text, v_other_order, v_rec_id;
      RETURN;
    END IF;
  END IF;

  v_existing_gw_payment := NULLIF(trim(COALESCE(v_order.gateway_payment_id, '')), '');

  -- -------------------------------------------------------------------------
  -- ACTION: CAPTURED
  -- -------------------------------------------------------------------------
  IF v_action = 'captured' THEN
    IF v_order.payment_status IN ('paid', 'partially_refunded', 'refunded') THEN
      -- Reject conflicting gateway_payment_id on an already-paid/refunded order
      IF v_existing_gw_payment IS NOT NULL
         AND v_gw_payment_id IS NOT NULL
         AND v_existing_gw_payment <> v_gw_payment_id THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key,
          record_type,
          status,
          order_number,
          provider,
          currency,
          minor_units,
          details
        )
        VALUES (
          'payment_id_conflict:' || v_provider || ':' || v_order.order_number || ':' || v_gw_payment_id,
          'webhook_payment_identifier_conflict',
          'open',
          v_order.order_number,
          v_provider,
          v_currency,
          v_amount,
          jsonb_build_object(
            'event_id', v_event_id,
            'event_type', p_event_type,
            'action', v_action,
            'existing_gateway_payment_id', v_existing_gw_payment,
            'incoming_gateway_payment_id', v_gw_payment_id,
            'existing_payment_status', v_order.payment_status
          )
        )
        ON CONFLICT (dedup_key) DO UPDATE
          SET details = public.financial_reconciliation_records.details || EXCLUDED.details,
              updated_at = now()
        RETURNING id INTO v_rec_id;

        RETURN QUERY SELECT
          false, 'CONFLICTING_GATEWAY_PAYMENT_ID'::text, false,
          v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
          v_order.gateway_payment_id, NULL::uuid, NULL::text, NULL::text, v_rec_id;
        RETURN;
      END IF;

      -- Idempotent duplicate capture (or capture arriving after refund): ensure ledger row monotonically
      SELECT * INTO v_pay_rec
      FROM public.upsert_payment_ledger(
        v_order.id,
        v_order.order_number,
        v_provider,
        COALESCE(v_gw_order_id, v_order.gateway_order_id),
        COALESCE(v_existing_gw_payment, v_gw_payment_id),
        NULLIF(v_event_id, ''),
        v_amount,
        v_currency,
        'captured',
        NULL,
        NULL,
        NULL,
        NULL,
        NULL,
        COALESCE(p_raw_meta, '{}'::jsonb)
      );

      -- Backfill missing gateway_payment_id on order if previously null
      IF v_existing_gw_payment IS NULL AND v_gw_payment_id IS NOT NULL THEN
        UPDATE public.orders AS o
        SET gateway_payment_id = v_gw_payment_id,
            transaction_ref = COALESCE(o.transaction_ref, v_gw_payment_id),
            payload = CASE
              WHEN o.payload IS NOT NULL THEN o.payload || jsonb_build_object('gatewayPaymentId', v_gw_payment_id)
              ELSE o.payload
            END,
            updated_at = now()
        WHERE o.id = v_order.id
        RETURNING o.* INTO v_order;
      END IF;

      RETURN QUERY SELECT
        true,
        CASE WHEN v_order.payment_status IN ('partially_refunded', 'refunded')
          THEN 'OUT_OF_ORDER_IGNORED'::text
          ELSE 'ALREADY_APPLIED'::text
        END,
        false,
        v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
        v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    -- Transition pending / failed / abandoned order -> confirmed_live + paid atomically
    v_next_fulfillment := CASE
      WHEN COALESCE(v_order.fulfillment_status, 'pending') = 'pending' THEN 'confirmed'
      ELSE v_order.fulfillment_status
    END;

    UPDATE public.orders AS o
    SET
      payment_status = 'paid',
      payment_provider = v_provider,
      gateway_order_id = COALESCE(v_gw_order_id, o.gateway_order_id),
      gateway_payment_id = COALESCE(v_gw_payment_id, o.gateway_payment_id),
      transaction_ref = COALESCE(v_gw_payment_id, o.transaction_ref),
      fulfillment_status = v_next_fulfillment,
      payload = CASE
        WHEN o.payload IS NOT NULL THEN o.payload || jsonb_build_object(
          'status', 'confirmed_live',
          'paymentStatus', 'paid',
          'fulfillmentStatus', v_next_fulfillment,
          'gatewayOrderId', COALESCE(v_gw_order_id, o.gateway_order_id),
          'gatewayPaymentId', COALESCE(v_gw_payment_id, o.gateway_payment_id)
        )
        ELSE o.payload
      END,
      updated_at = now()
    WHERE o.id = v_order.id
    RETURNING o.* INTO v_order;

    v_order_status := 'confirmed_live';

    SELECT * INTO v_pay_rec
    FROM public.upsert_payment_ledger(
      v_order.id,
      v_order.order_number,
      v_provider,
      COALESCE(v_gw_order_id, v_order.gateway_order_id),
      COALESCE(v_gw_payment_id, v_order.gateway_payment_id),
      NULLIF(v_event_id, ''),
      v_amount,
      v_currency,
      'captured',
      NULL,
      NULL,
      NULL,
      NULL,
      NULL,
      COALESCE(p_raw_meta, '{}'::jsonb)
    );

    RETURN QUERY SELECT
      true, 'APPLIED'::text, true,
      v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
      v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- -------------------------------------------------------------------------
  -- ACTION: AUTHORIZED
  -- -------------------------------------------------------------------------
  IF v_action = 'authorized' THEN
    IF v_order.payment_status IN ('paid', 'partially_refunded', 'refunded') THEN
      IF v_existing_gw_payment IS NOT NULL
         AND v_gw_payment_id IS NOT NULL
         AND v_existing_gw_payment <> v_gw_payment_id THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key,
          record_type,
          status,
          order_number,
          provider,
          currency,
          minor_units,
          details
        )
        VALUES (
          'payment_id_conflict:' || v_provider || ':' || v_order.order_number || ':' || v_gw_payment_id,
          'webhook_payment_identifier_conflict',
          'open',
          v_order.order_number,
          v_provider,
          v_currency,
          v_amount,
          jsonb_build_object(
            'event_id', v_event_id,
            'event_type', p_event_type,
            'action', v_action,
            'existing_gateway_payment_id', v_existing_gw_payment,
            'incoming_gateway_payment_id', v_gw_payment_id,
            'existing_payment_status', v_order.payment_status
          )
        )
        ON CONFLICT (dedup_key) DO UPDATE
          SET details = public.financial_reconciliation_records.details || EXCLUDED.details,
              updated_at = now()
        RETURNING id INTO v_rec_id;

        RETURN QUERY SELECT
          false, 'CONFLICTING_GATEWAY_PAYMENT_ID'::text, false,
          v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
          v_order.gateway_payment_id, NULL::uuid, NULL::text, NULL::text, v_rec_id;
        RETURN;
      END IF;

      -- Out-of-order authorization arriving after capture/refund: preserve authoritative state
      RETURN QUERY SELECT
        true, 'OUT_OF_ORDER_IGNORED'::text, false,
        v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
        v_order.gateway_payment_id, NULL::uuid, 'captured'::text, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    SELECT * INTO v_pay_rec
    FROM public.upsert_payment_ledger(
      v_order.id,
      v_order.order_number,
      v_provider,
      COALESCE(v_gw_order_id, v_order.gateway_order_id),
      v_gw_payment_id,
      NULLIF(v_event_id, ''),
      v_amount,
      v_currency,
      'authorized',
      NULL,
      NULL,
      NULL,
      NULL,
      NULL,
      COALESCE(p_raw_meta, '{}'::jsonb)
    );

    RETURN QUERY SELECT
      true,
      CASE WHEN v_pay_rec.status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        THEN 'OUT_OF_ORDER_IGNORED'::text
        ELSE 'APPLIED'::text
      END,
      (v_pay_rec.status = 'authorized'),
      v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
      v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- -------------------------------------------------------------------------
  -- ACTION: FAILED
  -- -------------------------------------------------------------------------
  IF v_order.payment_status IN ('paid', 'partially_refunded', 'refunded') THEN
    -- Out-of-order failure after capture/refund: NEVER downgrade order or captured payment.
    -- Record audit trail if the failed payment ID differs from the captured payment ID.
    IF v_existing_gw_payment IS NOT NULL
       AND v_gw_payment_id IS NOT NULL
       AND v_existing_gw_payment <> v_gw_payment_id THEN
      SELECT upl.payment_id, upl.status INTO v_pay_rec
      FROM public.upsert_payment_ledger(
        v_order.id,
        v_order.order_number,
        v_provider,
        COALESCE(v_gw_order_id, v_order.gateway_order_id),
        v_gw_payment_id,
        NULLIF(v_event_id, ''),
        v_amount,
        v_currency,
        'failed',
        NULL,
        p_failure_code,
        p_failure_reason,
        NULL,
        NULL,
        COALESCE(p_raw_meta, '{}'::jsonb)
      ) upl;

      RETURN QUERY SELECT
        true, 'OUT_OF_ORDER_IGNORED'::text, false,
        v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
        v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      true, 'OUT_OF_ORDER_IGNORED'::text, false,
      v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
      v_order.gateway_payment_id, NULL::uuid, 'captured'::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_pay_rec
  FROM public.upsert_payment_ledger(
    v_order.id,
    v_order.order_number,
    v_provider,
    COALESCE(v_gw_order_id, v_order.gateway_order_id),
    v_gw_payment_id,
    NULLIF(v_event_id, ''),
    v_amount,
    v_currency,
    'failed',
    NULL,
    p_failure_code,
    p_failure_reason,
    NULL,
    NULL,
    COALESCE(p_raw_meta, '{}'::jsonb)
  );

  IF v_order.payment_status = 'failed' THEN
    RETURN QUERY SELECT
      true, 'ALREADY_FAILED'::text, false,
      v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
      v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  UPDATE public.orders AS o
  SET
    payment_status = 'failed',
    payload = CASE
      WHEN o.payload IS NOT NULL THEN o.payload || jsonb_build_object('paymentStatus', 'failed')
      ELSE o.payload
    END,
    updated_at = now()
  WHERE o.id = v_order.id
  RETURNING o.* INTO v_order;

  RETURN QUERY SELECT
    true, 'APPLIED'::text, true,
    v_order.id, v_order.order_number, v_order.payment_status, v_order_status, v_order.fulfillment_status,
    v_order.gateway_payment_id, v_pay_rec.payment_id, v_pay_rec.status, NULL::text, NULL::uuid;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Monotonic dispute state guard & atomic dispute webhook transition RPC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payment_disputes_state_and_owner_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.provider IS NOT NULL THEN
    NEW.provider := LOWER(trim(NEW.provider));
  END IF;
  IF NEW.provider_dispute_id IS NOT NULL THEN
    NEW.provider_dispute_id := trim(NEW.provider_dispute_id);
  END IF;
  IF NEW.status IS NOT NULL THEN
    NEW.status := LOWER(trim(NEW.status));
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.order_number IS NOT NULL
       AND NEW.order_number IS NOT NULL
       AND trim(NEW.order_number) <> trim(OLD.order_number) THEN
      RAISE EXCEPTION 'payment_disputes.order_number is immutable once assigned (dispute %, old %, new %)',
        OLD.provider_dispute_id, OLD.order_number, NEW.order_number
        USING ERRCODE = '23505', CONSTRAINT = 'payment_disputes_order_immutable';
    END IF;

    -- Prevent terminal dispute status from regressing back to open / under_review
    IF OLD.status IN ('won', 'lost', 'closed') AND NEW.status IN ('open', 'under_review') THEN
      RAISE EXCEPTION 'payment_disputes.status cannot regress from terminal % to % (dispute %)',
        OLD.status, NEW.status, OLD.provider_dispute_id
        USING ERRCODE = '23514', CONSTRAINT = 'payment_disputes_status_monotonic';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_disputes_state_and_owner_guard ON public.payment_disputes;
CREATE TRIGGER trg_payment_disputes_state_and_owner_guard
  BEFORE INSERT OR UPDATE ON public.payment_disputes
  FOR EACH ROW EXECUTE FUNCTION public.payment_disputes_state_and_owner_guard();

CREATE OR REPLACE FUNCTION public.apply_webhook_dispute_transition_atomic(
  p_order_number text,
  p_provider text,
  p_provider_dispute_id text,
  p_gateway_payment_id text DEFAULT NULL,
  p_amount_subunits bigint DEFAULT 0,
  p_currency text DEFAULT 'INR',
  p_reason_code text DEFAULT NULL,
  p_status text DEFAULT 'open',
  p_evidence_due_at timestamptz DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  applied boolean,
  dispute_id uuid,
  dispute_status text,
  conflict_order_number text,
  reconciliation_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_number text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_provider_dispute_id text := NULLIF(trim(COALESCE(p_provider_dispute_id, '')), '');
  v_gw_payment_id text := NULLIF(trim(COALESCE(p_gateway_payment_id, '')), '');
  v_status text := LOWER(trim(COALESCE(p_status, 'open')));
  v_currency text := UPPER(trim(COALESCE(NULLIF(p_currency, ''), 'INR')));
  v_amount bigint := GREATEST(0, COALESCE(p_amount_subunits, 0));
  v_order public.orders%ROWTYPE;
  v_existing public.payment_disputes%ROWTYPE;
  v_rec_id uuid;
  v_dispute_id uuid;
  v_old_rank integer;
  v_new_rank integer;
BEGIN
  IF v_order_number IS NULL OR v_provider = '' OR v_provider_dispute_id IS NULL
     OR v_status NOT IN ('open', 'under_review', 'won', 'lost', 'closed') THEN
    RETURN QUERY SELECT
      false, 'INVALID_DISPUTE_TRANSITION_ARGS'::text, false,
      NULL::uuid, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || v_order_number));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = v_order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, false,
      NULL::uuid, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('payment_dispute:' || v_provider || ':' || v_provider_dispute_id));

  SELECT d.* INTO v_existing
  FROM public.payment_disputes d
  WHERE LOWER(trim(d.provider)) = v_provider
    AND trim(d.provider_dispute_id) = v_provider_dispute_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.order_number IS NOT NULL AND trim(v_existing.order_number) <> v_order.order_number THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key,
        record_type,
        status,
        order_number,
        related_order_number,
        provider,
        currency,
        minor_units,
        details
      )
      VALUES (
        'cross_order_dispute:' || v_provider || ':' || v_provider_dispute_id || ':' || v_order.order_number,
        'webhook_dispute_conflict',
        'open',
        v_order.order_number,
        v_existing.order_number,
        v_provider,
        v_currency,
        v_amount,
        jsonb_build_object(
          'provider_dispute_id', v_provider_dispute_id,
          'owning_order_number', v_existing.order_number,
          'target_order_number', v_order.order_number,
          'incoming_status', v_status
        )
      )
      ON CONFLICT (dedup_key) DO UPDATE
        SET details = public.financial_reconciliation_records.details || EXCLUDED.details,
            updated_at = now()
      RETURNING id INTO v_rec_id;

      RETURN QUERY SELECT
        false, 'CROSS_ORDER_DISPUTE_CONFLICT'::text, false,
        v_existing.id, v_existing.status, v_existing.order_number, v_rec_id;
      RETURN;
    END IF;

    v_old_rank := CASE v_existing.status
      WHEN 'won' THEN 3
      WHEN 'lost' THEN 3
      WHEN 'closed' THEN 3
      WHEN 'under_review' THEN 2
      ELSE 1
    END;
    v_new_rank := CASE v_status
      WHEN 'won' THEN 3
      WHEN 'lost' THEN 3
      WHEN 'closed' THEN 3
      WHEN 'under_review' THEN 2
      ELSE 1
    END;

    IF v_old_rank > v_new_rank THEN
      RETURN QUERY SELECT
        true, 'OUT_OF_ORDER_IGNORED'::text, false,
        v_existing.id, v_existing.status, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    IF v_existing.status = v_status THEN
      RETURN QUERY SELECT
        true, 'ALREADY_APPLIED'::text, false,
        v_existing.id, v_existing.status, NULL::text, NULL::uuid;
      RETURN;
    END IF;

    UPDATE public.payment_disputes AS d
    SET
      order_id = COALESCE(d.order_id, v_order.id),
      order_number = COALESCE(d.order_number, v_order.order_number),
      gateway_payment_id = COALESCE(v_gw_payment_id, d.gateway_payment_id),
      amount_subunits = CASE WHEN v_amount > 0 THEN v_amount ELSE d.amount_subunits END,
      currency = COALESCE(v_currency, d.currency),
      reason_code = COALESCE(p_reason_code, d.reason_code),
      status = v_status,
      evidence_due_at = COALESCE(p_evidence_due_at, d.evidence_due_at),
      raw_meta = COALESCE(d.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE d.id = v_existing.id
    RETURNING d.id INTO v_dispute_id;
  ELSE
    INSERT INTO public.payment_disputes (
      order_id,
      order_number,
      provider,
      provider_dispute_id,
      gateway_payment_id,
      amount_subunits,
      currency,
      reason_code,
      status,
      evidence_due_at,
      raw_meta
    )
    VALUES (
      v_order.id,
      v_order.order_number,
      v_provider,
      v_provider_dispute_id,
      v_gw_payment_id,
      v_amount,
      v_currency,
      p_reason_code,
      v_status,
      p_evidence_due_at,
      COALESCE(p_raw_meta, '{}'::jsonb)
    )
    RETURNING id INTO v_dispute_id;
  END IF;

  UPDATE public.orders AS o
  SET dispute_status = v_status,
      updated_at = now()
  WHERE o.id = v_order.id;

  UPDATE public.payments AS p
  SET dispute_status = v_status,
      updated_at = now()
  WHERE p.order_id = v_order.id
    AND LOWER(trim(p.provider)) = v_provider
    AND (v_gw_payment_id IS NULL OR NULLIF(trim(p.gateway_payment_id), '') = v_gw_payment_id);

  RETURN QUERY SELECT
    true, 'APPLIED'::text, true,
    v_dispute_id, v_status, NULL::text, NULL::uuid;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Strict service_role-only execution grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.begin_webhook_processing(text, text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_webhook_processing(text, text, text, jsonb, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.complete_webhook_processing(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_processing(text, text, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fail_webhook_processing(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_webhook_processing(text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.defer_webhook_processing(text, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_webhook_processing(text, text, text, timestamptz, text) TO service_role;

REVOKE ALL ON FUNCTION public.quarantine_webhook_processing(text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quarantine_webhook_processing(text, text, text, text, text, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_payment_ledger(uuid, text, text, text, text, text, integer, text, text, integer, text, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_payment_ledger(uuid, text, text, text, text, text, integer, text, text, integer, text, text, integer, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.apply_webhook_payment_transition_atomic(text, text, text, text, text, text, text, bigint, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_webhook_payment_transition_atomic(text, text, text, text, text, text, text, bigint, text, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.apply_webhook_dispute_transition_atomic(text, text, text, text, bigint, text, text, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_webhook_dispute_transition_atomic(text, text, text, text, bigint, text, text, text, timestamptz, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.payments_state_and_owner_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.payment_disputes_state_and_owner_guard() FROM PUBLIC, anon, authenticated;
