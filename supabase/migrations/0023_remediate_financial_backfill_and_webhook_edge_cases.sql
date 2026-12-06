-- =============================================================================
-- MK TRADERS — Migration 0023: Remediate Financial Backfill, F3–F6 Edge Cases,
--              Over-Refund Guards & Auditable Reconciliation Records
-- =============================================================================
-- Forward-only, idempotent migration (preserves migrations 0001–0022 untouched):
--   1. F4: Create `public.financial_reconciliation_records` (strict service_role-only
--          RLS) and run an idempotent, non-lowering financial backfill that:
--            - Links unambiguous 1:1 unlinked refund reservations <-> webhook rows
--              without double-counting or deleting unlinked ambiguous rows
--            - Never lowers existing `orders.refunded_inr`
--            - Records open audit discrepancies for legacy/over-refund/0022 diffs
--            - Maintains consistent `payment_status` without lowering history
--            - Remains rerun-idempotent even after manual admin corrections
--   2. F5: Fix webhook lifecycle & admin resolution:
--            - `complete_webhook_processing`: leave `resolved_at` / `resolved_action`
--              NULL on normal completions; only populate on `'auto_replayed'` or
--              `'admin_retried'` (or manual `/resolve`).
--            - `begin_webhook_processing`, `fail_webhook_processing`,
--              `defer_webhook_processing`: never let gateway redelivery downgrade
--              or clear `review_required` / `quarantine_reason`; only explicit
--              admin retry (`p_allow_quarantined_retry = true`) re-claims.
--            - `resolve_unresolved_webhook_event_atomic`: validate any supplied
--              `p_order_number` against `orders`, `payments`, `order_refunds`,
--              `payment_disputes`, or payload evidence; fail closed on mismatch.
--   3. F3/F4/FX/Over-Refund: Harden `finalize_order_refund_atomic` and
--          `record_webhook_refund_atomic` with:
--            - `EXCEPTION WHEN unique_violation` handlers returning
--              `CROSS_ORDER_GATEWAY_REFUND_CONFLICT` / `DUPLICATE_GATEWAY_REFUND_ID`
--            - Durable `financial_reconciliation_records` entries on cross-order
--              conflicts, over-refund attempts, and tiny-positive zero-INR refunds
--            - Non-lowering additive legacy floor on `orders.refunded_inr`
--            - Minor-unit full-refund accuracy & FX rounding residual settlement
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. DURABLE RECONCILIATION TABLE (`public.financial_reconciliation_records`)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.financial_reconciliation_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key text NOT NULL UNIQUE,
  record_type text NOT NULL CHECK (
    record_type IN (
      'backfill_legacy_refund_discrepancy',
      'backfill_over_refund_discrepancy',
      'backfill_0022_payload_mismatch',
      'ambiguous_refund_pair',
      'linked_refund_pair',
      'cross_order_refund_conflict',
      'tiny_positive_zero_inr_refund',
      'over_refund_blocked',
      'fx_rounding_residual'
    )
  ),
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'acknowledged', 'resolved', 'dismissed')
  ),
  order_number text,
  related_order_number text,
  provider text,
  gateway_refund_id text,
  refund_id uuid,
  currency text,
  minor_units bigint,
  expected_inr numeric(12, 2),
  observed_inr numeric(12, 2),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  resolution_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fin_recon_status_created
  ON public.financial_reconciliation_records(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fin_recon_order_status
  ON public.financial_reconciliation_records(order_number, status);

DROP TRIGGER IF EXISTS trg_fin_recon_updated_at ON public.financial_reconciliation_records;
CREATE TRIGGER trg_fin_recon_updated_at
  BEFORE UPDATE ON public.financial_reconciliation_records
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_remediation_updated_at();

ALTER TABLE public.financial_reconciliation_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.financial_reconciliation_records FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.financial_reconciliation_records TO service_role;

-- -----------------------------------------------------------------------------
-- 2. F4: SAFE, NON-LOWERING, IDEMPOTENT FINANCIAL BACKFILL
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  v_pair record;
  v_ambig record;
  v_order public.orders%ROWTYPE;
  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_cur_refunded_inr numeric(12, 2);
  v_payload_refunded_inr numeric(12, 2);
  v_sum_inr numeric;
  v_sum_sub bigint;
  v_target_refunded_inr numeric(12, 2);
  v_next_pay_status text;
  v_w_raw_meta jsonb;
  v_w_gw_id text;
  v_u_id uuid;
  v_w_id uuid;
  v_already_evaluated boolean;
  v_dedup text;
BEGIN
  -- Step A: Link unambiguous 1:1 unlinked non-webhook refund rows <-> webhook rows
  FOR v_pair IN
    WITH order_base AS (
      SELECT
        o.order_number,
        UPPER(COALESCE(
          NULLIF(trim(o.provider_currency), ''),
          NULLIF(trim(o.payment_currency), ''),
          NULLIF(trim(o.currency), ''),
          'INR'
        )) AS ord_cur
      FROM public.orders o
    ),
    unlinked_rows AS (
      SELECT
        r.id,
        r.order_number,
        LOWER(COALESCE(NULLIF(trim(r.provider), ''), 'razorpay')) AS norm_provider,
        UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), ob.ord_cur, 'INR')) AS norm_currency,
        COALESCE(r.refund_amount_subunits, ROUND(COALESCE(r.amount_inr, 0) * 100)::bigint) AS norm_subunits
      FROM public.order_refunds r
      LEFT JOIN order_base ob ON ob.order_number = r.order_number
      WHERE r.gateway_refund_id IS NULL
        AND COALESCE(r.idempotency_key, '') NOT LIKE 'webhook:%'
        AND r.status IN ('pending', 'unknown', 'processed')
    ),
    webhook_rows AS (
      SELECT
        r.id,
        r.order_number,
        LOWER(COALESCE(NULLIF(trim(r.provider), ''), 'razorpay')) AS norm_provider,
        UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), ob.ord_cur, 'INR')) AS norm_currency,
        COALESCE(r.refund_amount_subunits, ROUND(COALESCE(r.amount_inr, 0) * 100)::bigint) AS norm_subunits,
        r.gateway_refund_id
      FROM public.order_refunds r
      LEFT JOIN order_base ob ON ob.order_number = r.order_number
      WHERE r.gateway_refund_id IS NOT NULL
        AND r.idempotency_key LIKE 'webhook:%'
        AND r.status = 'processed'
    ),
    u_groups AS (
      SELECT order_number, norm_provider, norm_currency, norm_subunits,
             COUNT(*) AS u_cnt, MIN(id::text)::uuid AS u_id
      FROM unlinked_rows
      GROUP BY 1, 2, 3, 4
    ),
    w_groups AS (
      SELECT order_number, norm_provider, norm_currency, norm_subunits,
             COUNT(*) AS w_cnt, MIN(id::text)::uuid AS w_id
      FROM webhook_rows
      GROUP BY 1, 2, 3, 4
    )
    SELECT
      ug.order_number,
      ug.norm_provider,
      ug.norm_currency,
      ug.norm_subunits,
      ug.u_cnt,
      wg.w_cnt,
      ug.u_id,
      wg.w_id
    FROM u_groups ug
    JOIN w_groups wg
      ON wg.order_number = ug.order_number
     AND wg.norm_provider = ug.norm_provider
     AND wg.norm_currency = ug.norm_currency
     AND wg.norm_subunits = ug.norm_subunits
  LOOP
    IF v_pair.u_cnt = 1 AND v_pair.w_cnt = 1 THEN
      SELECT gateway_refund_id, raw_meta
      INTO v_w_gw_id, v_w_raw_meta
      FROM public.order_refunds
      WHERE id = v_pair.w_id
      FOR UPDATE;

      SELECT id INTO v_u_id
      FROM public.order_refunds
      WHERE id = v_pair.u_id
      FOR UPDATE;

      IF v_w_gw_id IS NOT NULL AND v_u_id IS NOT NULL THEN
        v_w_id := v_pair.w_id;
        DELETE FROM public.order_refunds WHERE id = v_w_id;

        UPDATE public.order_refunds u
        SET
          gateway_refund_id = COALESCE(u.gateway_refund_id, v_w_gw_id),
          status = 'processed',
          error_message = NULL,
          raw_meta = COALESCE(u.raw_meta, '{}'::jsonb)
            || COALESCE(v_w_raw_meta, '{}'::jsonb)
            || jsonb_build_object(
                 'backfill_0023_linked_from_webhook_row', v_w_id,
                 'backfill_0023_linked_at', now()
               ),
          updated_at = now()
        WHERE u.id = v_u_id;

        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, provider,
          gateway_refund_id, refund_id, currency, minor_units, details, resolved_at
        )
        VALUES (
          'backfill_0023_link:' || v_u_id::text || ':' || v_w_id::text,
          'linked_refund_pair',
          'resolved',
          v_pair.order_number,
          v_pair.norm_provider,
          v_w_gw_id,
          v_u_id,
          v_pair.norm_currency,
          v_pair.norm_subunits,
          jsonb_build_object(
            'source', 'migration_0023_backfill',
            'unlinkedRowId', v_u_id,
            'removedWebhookRowId', v_w_id
          ),
          now()
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
    ELSE
      -- Ambiguous multi-match (u_cnt > 1 or w_cnt > 1): keep rows intact and log for manual review
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        currency, minor_units, details
      )
      VALUES (
        'backfill_0023_ambig:' || v_pair.order_number || ':' || v_pair.norm_provider || ':' || v_pair.norm_currency || ':' || v_pair.norm_subunits::text,
        'ambiguous_refund_pair',
        'open',
        v_pair.order_number,
        v_pair.norm_provider,
        v_pair.norm_currency,
        v_pair.norm_subunits,
        jsonb_build_object(
          'source', 'migration_0023_backfill',
          'unlinkedCount', v_pair.u_cnt,
          'webhookCount', v_pair.w_cnt
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END LOOP;

  -- Flag remaining unlinked active reservations that sit alongside unlinked/different-amount webhook processed rows
  FOR v_ambig IN
    SELECT DISTINCT
      u.order_number,
      LOWER(COALESCE(NULLIF(trim(u.provider), ''), 'razorpay')) AS norm_provider,
      UPPER(COALESCE(NULLIF(trim(u.refund_currency), ''), 'INR')) AS norm_currency,
      COALESCE(u.refund_amount_subunits, 0)::bigint AS norm_subunits,
      u.id AS unlinked_id
    FROM public.order_refunds u
    WHERE u.gateway_refund_id IS NULL
      AND COALESCE(u.idempotency_key, '') NOT LIKE 'webhook:%'
      AND u.status IN ('pending', 'unknown')
      AND EXISTS (
        SELECT 1
        FROM public.order_refunds w
        WHERE w.order_number = u.order_number
          AND LOWER(COALESCE(NULLIF(trim(w.provider), ''), 'razorpay')) = LOWER(COALESCE(NULLIF(trim(u.provider), ''), 'razorpay'))
          AND w.idempotency_key LIKE 'webhook:%'
          AND w.status = 'processed'
      )
  LOOP
    INSERT INTO public.financial_reconciliation_records (
      dedup_key, record_type, status, order_number, provider,
      refund_id, currency, minor_units, details
    )
    VALUES (
      'backfill_0023_ambig_unmatched:' || v_ambig.unlinked_id::text,
      'ambiguous_refund_pair',
      'open',
      v_ambig.order_number,
      v_ambig.norm_provider,
      v_ambig.unlinked_id,
      v_ambig.norm_currency,
      v_ambig.norm_subunits,
      jsonb_build_object(
        'source', 'migration_0023_backfill',
        'reason', 'Active pending/unknown reservation could not be 1:1 linked to webhook refund row'
      )
    )
    ON CONFLICT (dedup_key) DO NOTHING;
  END LOOP;

  -- Step B: Reconcile order totals & payment_status safely (NEVER lower orders.refunded_inr,
  --         and remain strictly idempotent across reruns and manual admin corrections).
  FOR v_order IN
    SELECT o.*
    FROM public.orders o
    WHERE COALESCE(o.refunded_inr, 0) > 0
       OR (
         COALESCE(o.payload->>'refundedINR', '') ~ '^\d+(\.\d+)?$'
         AND (o.payload->>'refundedINR')::numeric > 0
       )
       OR EXISTS (
         SELECT 1 FROM public.order_refunds r
         WHERE r.order_number = o.order_number AND r.status = 'processed'
       )
    FOR UPDATE
  LOOP
    -- Check whether 0023 already evaluated & recorded a discrepancy/guard for this order;
    -- if so, respect any manual admin edits performed since the first run.
    SELECT EXISTS (
      SELECT 1
      FROM public.financial_reconciliation_records fr
      WHERE fr.dedup_key IN (
        'backfill_0023_legacy:' || v_order.order_number,
        'backfill_0023_over_refund:' || v_order.order_number,
        'backfill_0023_0022_mismatch:' || v_order.order_number
      )
    ) INTO v_already_evaluated;

    v_order_currency := UPPER(
      COALESCE(
        NULLIF(trim(v_order.provider_currency), ''),
        NULLIF(trim(v_order.payment_currency), ''),
        NULLIF(trim(v_order.currency), ''),
        'INR'
      )
    );
    v_order_total_sub := COALESCE(
      NULLIF(v_order.provider_amount_subunits, 0),
      ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
    );
    v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
    v_cur_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
    v_payload_refunded_inr := CASE
      WHEN COALESCE(v_order.payload->>'refundedINR', '') ~ '^\d+(\.\d+)?$'
        THEN ROUND(GREATEST((v_order.payload->>'refundedINR')::numeric, 0), 2)
      ELSE NULL
    END;

    SELECT
      COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric,
      COALESCE(SUM(
        CASE
          WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
          THEN COALESCE(r.refund_amount_subunits, 0)
          ELSE 0
        END
      ), 0)::bigint
    INTO v_sum_inr, v_sum_sub
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.status = 'processed';

    v_sum_inr := ROUND(GREATEST(COALESCE(v_sum_inr, 0), 0)::numeric, 2);

    IF v_already_evaluated THEN
      CONTINUE;
    END IF;

    v_target_refunded_inr := v_cur_refunded_inr;

    -- Detect cases where migration 0022 or an earlier sync left orders.refunded_inr lower than payload->>'refundedINR'
    IF v_payload_refunded_inr IS NOT NULL AND v_payload_refunded_inr > v_cur_refunded_inr THEN
      v_target_refunded_inr := GREATEST(
        v_cur_refunded_inr,
        LEAST(v_total_inr, GREATEST(v_payload_refunded_inr, v_sum_inr))
      );
      v_dedup := 'backfill_0023_0022_mismatch:' || v_order.order_number;
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency,
        expected_inr, observed_inr, details
      )
      VALUES (
        v_dedup,
        'backfill_0022_payload_mismatch',
        'open',
        v_order.order_number,
        v_order_currency,
        v_payload_refunded_inr,
        v_cur_refunded_inr,
        jsonb_build_object(
          'source', 'migration_0023_backfill',
          'sumProcessedInr', v_sum_inr,
          'orderTotalInr', v_total_inr,
          'restoredRefundedInr', v_target_refunded_inr
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;

    -- Detect over-refunded orders in processed order_refunds rows
    IF (v_total_inr > 0 AND v_sum_inr > v_total_inr)
       OR (v_order_total_sub > 0 AND v_sum_sub > v_order_total_sub) THEN
      v_target_refunded_inr := GREATEST(v_target_refunded_inr, v_total_inr);
      v_dedup := 'backfill_0023_over_refund:' || v_order.order_number;
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency, minor_units,
        expected_inr, observed_inr, details
      )
      VALUES (
        v_dedup,
        'backfill_over_refund_discrepancy',
        'open',
        v_order.order_number,
        v_order_currency,
        v_sum_sub,
        v_total_inr,
        v_sum_inr,
        jsonb_build_object(
          'source', 'migration_0023_backfill',
          'orderTotalSubunits', v_order_total_sub,
          'processedSubunits', v_sum_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    ELSIF v_target_refunded_inr > v_sum_inr THEN
      -- Existing orders.refunded_inr is higher than ledgered order_refunds (e.g. legacy pre-0007 refund):
      -- preserve without lowering and open an auditable reconciliation record.
      v_dedup := 'backfill_0023_legacy:' || v_order.order_number;
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency, minor_units,
        expected_inr, observed_inr, details
      )
      VALUES (
        v_dedup,
        'backfill_legacy_refund_discrepancy',
        'open',
        v_order.order_number,
        v_order_currency,
        v_sum_sub,
        v_target_refunded_inr,
        v_sum_inr,
        jsonb_build_object(
          'source', 'migration_0023_backfill',
          'reason', 'Existing orders.refunded_inr exceeds processed order_refunds sum; preserved non-lowering balance'
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    ELSIF v_sum_inr > v_target_refunded_inr THEN
      v_target_refunded_inr := LEAST(v_total_inr, v_sum_inr);
    END IF;

    -- Consistent payment_status without ever lowering 'refunded'
    v_next_pay_status := CASE
      WHEN v_order.payment_status = 'refunded' THEN 'refunded'
      WHEN v_order_total_sub > 0 AND v_sum_sub >= v_order_total_sub THEN 'refunded'
      WHEN v_order_total_sub <= 0 AND v_total_inr > 0 AND v_target_refunded_inr >= v_total_inr THEN 'refunded'
      WHEN v_sum_sub <= 0 AND v_total_inr > 0 AND v_target_refunded_inr >= v_total_inr THEN 'refunded'
      WHEN v_sum_sub > 0 OR v_target_refunded_inr > 0 THEN 'partially_refunded'
      ELSE COALESCE(v_order.payment_status, 'paid')
    END;

    IF v_target_refunded_inr IS DISTINCT FROM v_cur_refunded_inr
       OR v_next_pay_status IS DISTINCT FROM v_order.payment_status
       OR (v_target_refunded_inr > 0 AND v_payload_refunded_inr IS DISTINCT FROM v_target_refunded_inr) THEN
      UPDATE public.orders o
      SET
        refunded_inr = GREATEST(v_cur_refunded_inr, v_target_refunded_inr),
        payment_status = v_next_pay_status,
        payload = CASE
          WHEN v_target_refunded_inr > 0 OR o.payload ? 'refundedINR'
            THEN jsonb_set(
              jsonb_set(
                COALESCE(o.payload, '{}'::jsonb),
                '{refundedINR}',
                to_jsonb(GREATEST(v_cur_refunded_inr, v_target_refunded_inr)),
                true
              ),
              '{paymentStatus}',
              to_jsonb(v_next_pay_status),
              true
            )
          ELSE o.payload
        END,
        updated_at = now()
      WHERE o.id = v_order.id;
    END IF;
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. F5: WEBHOOK PROCESSING LIFECYCLE, QUARANTINE PROTECTION & RESOLVE CHECKS
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.begin_webhook_processing(text, text, text, jsonb);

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
SET search_path = public
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_existing public.processed_webhooks%ROWTYPE;
BEGIN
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
      started_at,
      processed_at,
      next_retry_at,
      resolved_at,
      updated_at
    )
    VALUES (
      v_provider,
      v_event_id,
      p_event_type,
      'processing',
      1,
      p_payload,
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

  IF v_existing.status = 'processed' THEN
    outcome := 'duplicate';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- F5-B: Gateway redelivery of an already quarantined webhook MUST NOT downgrade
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
    event_type = COALESCE(p_event_type, pw.event_type),
    attempt_count = v_existing.attempt_count + 1,
    last_error = CASE WHEN pw.review_required THEN pw.last_error ELSE NULL END,
    next_retry_at = NULL,
    payload = COALESCE(p_payload, pw.payload),
    started_at = now(),
    updated_at = now()
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
  RETURNING pw.attempt_count INTO attempt_count;

  outcome := 'claimed';
  RETURN NEXT;
END;
$$;

DROP FUNCTION IF EXISTS public.complete_webhook_processing(text, text);

CREATE OR REPLACE FUNCTION public.complete_webhook_processing(
  p_provider text,
  p_event_id text,
  p_resolved_action text DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_action text := CASE
    WHEN LOWER(trim(COALESCE(p_resolved_action, ''))) IN ('auto_replayed', 'admin_retried')
      THEN LOWER(trim(p_resolved_action))
    ELSE NULL
  END;
BEGIN
  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    review_required = false,
    last_error = NULL,
    next_retry_at = NULL,
    processed_at = now(),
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
  WHERE pw.provider = LOWER(trim(COALESCE(p_provider, '')))
    AND pw.event_id = trim(COALESCE(p_event_id, ''));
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
SET search_path = public
AS $$
BEGIN
  UPDATE public.processed_webhooks pw
  SET
    status = CASE WHEN pw.review_required THEN 'unresolved' ELSE 'failed' END,
    next_retry_at = CASE WHEN pw.review_required THEN NULL ELSE pw.next_retry_at END,
    last_error = left(COALESCE(NULLIF(trim(p_error), ''), pw.last_error, 'Processing error'), 1000),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = LOWER(trim(COALESCE(p_provider, '')))
    AND pw.event_id = trim(COALESCE(p_event_id, ''));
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
SET search_path = public
AS $$
BEGIN
  UPDATE public.processed_webhooks pw
  SET
    status = 'unresolved',
    last_error = left(COALESCE(p_error, 'Target order not found yet for webhook event'), 1000),
    next_retry_at = CASE
      WHEN pw.review_required THEN NULL
      ELSE COALESCE(p_next_retry_at, now() + interval '5 minutes')
    END,
    order_number = COALESCE(NULLIF(trim(p_order_number), ''), pw.order_number),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = LOWER(trim(COALESCE(p_provider, '')))
    AND pw.event_id = trim(COALESCE(p_event_id, ''))
    AND pw.status <> 'processed';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_unresolved_webhook_event_atomic(
  p_provider text,
  p_event_id text,
  p_action text,
  p_actor_user_id uuid DEFAULT NULL,
  p_resolution_notes text DEFAULT NULL,
  p_order_number text DEFAULT NULL
)
RETURNS TABLE (
  ok boolean,
  code text,
  status text,
  review_required boolean,
  resolved_action text,
  resolved_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_event_id text := trim(COALESCE(p_event_id, ''));
  v_action text := LOWER(trim(COALESCE(p_action, '')));
  v_notes text := left(NULLIF(trim(COALESCE(p_resolution_notes, '')), ''), 1000);
  v_order_num text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_existing public.processed_webhooks%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_payload_text text;
  v_verified boolean := false;
  v_now timestamptz := now();
BEGIN
  IF v_action NOT IN ('mark_resolved', 'dismiss') THEN
    RETURN QUERY SELECT false, 'INVALID_RESOLUTION_ACTION'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_provider = '' OR v_event_id = '' THEN
    RETURN QUERY SELECT false, 'WEBHOOK_NOT_FOUND'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  SELECT pw.* INTO v_existing
  FROM public.processed_webhooks pw
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'WEBHOOK_NOT_FOUND'::text, NULL::text, false, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;

  IF v_existing.status = 'processed' THEN
    RETURN QUERY SELECT
      false,
      'ALREADY_RESOLVED'::text,
      v_existing.status,
      v_existing.review_required,
      v_existing.resolved_action,
      v_existing.resolved_at;
    RETURN;
  END IF;

  IF v_existing.status = 'processing' AND v_existing.updated_at > now() - interval '5 minutes' THEN
    RETURN QUERY SELECT
      false,
      'WEBHOOK_IN_PROGRESS'::text,
      v_existing.status,
      v_existing.review_required,
      v_existing.resolved_action,
      v_existing.resolved_at;
    RETURN;
  END IF;

  -- F5-C: Strictly validate supplied p_order_number before associating it with the webhook
  IF v_order_num IS NOT NULL THEN
    IF v_existing.order_number IS NOT NULL AND UPPER(trim(v_existing.order_number)) <> UPPER(v_order_num) THEN
      RETURN QUERY SELECT
        false,
        'ORDER_ASSOCIATION_MISMATCH'::text,
        v_existing.status,
        v_existing.review_required,
        v_existing.resolved_action,
        v_existing.resolved_at;
      RETURN;
    END IF;

    SELECT o.* INTO v_order
    FROM public.orders o
    WHERE o.order_number = v_order_num;

    IF NOT FOUND THEN
      RETURN QUERY SELECT
        false,
        'ORDER_NOT_FOUND'::text,
        v_existing.status,
        v_existing.review_required,
        v_existing.resolved_action,
        v_existing.resolved_at;
      RETURN;
    END IF;

    IF COALESCE(v_existing.quarantine_reason, '') <> 'WEBHOOK_PROVIDER_MISMATCH'
       AND NULLIF(trim(v_order.payment_provider), '') IS NOT NULL
       AND LOWER(trim(v_order.payment_provider)) <> v_provider THEN
      RETURN QUERY SELECT
        false,
        'ORDER_ASSOCIATION_MISMATCH'::text,
        v_existing.status,
        v_existing.review_required,
        v_existing.resolved_action,
        v_existing.resolved_at;
      RETURN;
    END IF;

    v_payload_text := COALESCE(v_existing.payload::text, '');

    v_verified := (
      (v_existing.order_number IS NOT NULL AND UPPER(trim(v_existing.order_number)) = UPPER(v_order_num))
      OR (v_payload_text <> '' AND position(v_order.order_number IN v_payload_text) > 0)
      OR (NULLIF(trim(v_order.gateway_order_id), '') IS NOT NULL AND v_payload_text <> '' AND position(trim(v_order.gateway_order_id) IN v_payload_text) > 0)
      OR (NULLIF(trim(v_order.gateway_payment_id), '') IS NOT NULL AND v_payload_text <> '' AND position(trim(v_order.gateway_payment_id) IN v_payload_text) > 0)
      OR EXISTS (
        SELECT 1 FROM public.payments p
        WHERE p.order_number = v_order.order_number
          AND (
            p.webhook_event_id = v_event_id
            OR (v_payload_text <> '' AND NULLIF(trim(p.gateway_order_id), '') IS NOT NULL AND position(trim(p.gateway_order_id) IN v_payload_text) > 0)
            OR (v_payload_text <> '' AND NULLIF(trim(p.gateway_payment_id), '') IS NOT NULL AND position(trim(p.gateway_payment_id) IN v_payload_text) > 0)
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.order_refunds r
        WHERE r.order_number = v_order.order_number
          AND v_payload_text <> ''
          AND NULLIF(trim(r.gateway_refund_id), '') IS NOT NULL
          AND position(trim(r.gateway_refund_id) IN v_payload_text) > 0
      )
      OR EXISTS (
        SELECT 1 FROM public.payment_disputes d
        WHERE d.order_number = v_order.order_number
          AND v_payload_text <> ''
          AND NULLIF(trim(d.provider_dispute_id), '') IS NOT NULL
          AND position(trim(d.provider_dispute_id) IN v_payload_text) > 0
      )
    );

    IF NOT v_verified THEN
      RETURN QUERY SELECT
        false,
        'UNVERIFIED_ORDER_ASSOCIATION'::text,
        v_existing.status,
        v_existing.review_required,
        v_existing.resolved_action,
        v_existing.resolved_at;
      RETURN;
    END IF;
  END IF;

  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    review_required = false,
    next_retry_at = NULL,
    processed_at = COALESCE(pw.processed_at, v_now),
    resolved_at = v_now,
    resolved_by = COALESCE(p_actor_user_id, pw.resolved_by),
    resolved_action = v_action,
    resolution_notes = COALESCE(v_notes, pw.resolution_notes),
    order_number = COALESCE(v_order_num, pw.order_number),
    updated_at = v_now
  WHERE pw.provider = v_provider
    AND pw.event_id = v_event_id;

  RETURN QUERY SELECT
    true,
    'RESOLVED'::text,
    'processed'::text,
    false,
    v_action,
    v_now;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. F3, F4, FX RESIDUAL & OVER-REFUND HARDENING IN REFUND RPCS
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_order_refund_atomic(
  p_order_number text,
  p_provider text,
  p_amount_inr numeric,
  p_refund_currency text,
  p_refund_amount_subunits bigint,
  p_idempotency_key text DEFAULT NULL,
  p_reason text DEFAULT '',
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  ok boolean,
  code text,
  was_duplicate boolean,
  refund_id uuid,
  status text,
  gateway_refund_id text,
  refund_currency text,
  refund_amount_subunits bigint,
  amount_inr numeric,
  already_reserved_subunits bigint,
  order_total_subunits bigint,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_existing public.order_refunds%ROWTYPE;
  v_idem text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_req_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_order_currency text;
  v_captured_currency text;
  v_order_total_sub bigint;
  v_reserved_sub bigint := 0;
  v_legacy_sub bigint := 0;
  v_effective_reserved bigint := 0;
  v_inserted_id uuid;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_reason text := left(COALESCE(trim(p_reason), ''), 500);
  v_amount_inr numeric(12, 2) := ROUND(GREATEST(COALESCE(p_amount_inr, 0), 0)::numeric, 2);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_req_currency, 0::bigint, 0::numeric, 0::bigint, 0::bigint, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT UPPER(NULLIF(trim(p.currency), ''))
  INTO v_captured_currency
  FROM public.payments p
  WHERE p.order_number = v_order.order_number
    AND p.status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
  ORDER BY p.captured_at DESC NULLS LAST, p.updated_at DESC NULLS LAST, p.created_at DESC NULLS LAST
  LIMIT 1;

  IF v_req_currency <> v_order_currency
     OR (v_captured_currency IS NOT NULL AND v_req_currency <> v_captured_currency) THEN
    RETURN QUERY SELECT
      false, 'REFUND_CURRENCY_MISMATCH'::text, false, NULL::uuid, NULL::text, NULL::text,
      COALESCE(v_captured_currency, v_order_currency), 0::bigint, 0::numeric, 0::bigint, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT r.* INTO v_existing
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.idempotency_key = v_idem
    FOR UPDATE;

    IF FOUND THEN
      IF COALESCE(v_existing.refund_amount_subunits, 0) <> COALESCE(p_refund_amount_subunits, 0)
         OR UPPER(COALESCE(v_existing.refund_currency, v_order_currency)) <> v_req_currency THEN
        RETURN QUERY SELECT
          false, 'IDEMPOTENCY_CONFLICT'::text, false, v_existing.id, v_existing.status,
          v_existing.gateway_refund_id, UPPER(COALESCE(v_existing.refund_currency, v_order_currency)),
          COALESCE(v_existing.refund_amount_subunits, 0::bigint), COALESCE(v_existing.amount_inr, 0::numeric),
          0::bigint, v_order_total_sub, v_order.payment_status;
        RETURN;
      END IF;

      RETURN QUERY SELECT
        true, 'IDEMPOTENT_REPLAY'::text, true, v_existing.id, v_existing.status,
        v_existing.gateway_refund_id, UPPER(COALESCE(v_existing.refund_currency, v_order_currency)),
        COALESCE(v_existing.refund_amount_subunits, 0::bigint), COALESCE(v_existing.amount_inr, 0::numeric),
        0::bigint, v_order_total_sub, v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  SELECT COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint
  INTO v_reserved_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown')
    AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency;

  IF v_reserved_sub = 0 AND COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_reserved := GREATEST(v_reserved_sub, v_legacy_sub);

  IF v_order.payment_status = 'refunded'
     OR (v_order_total_sub > 0 AND v_effective_reserved >= v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'ALREADY_REFUNDED'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF COALESCE(p_refund_amount_subunits, 0) <= 0
     OR v_amount_inr <= 0
     OR (v_order_total_sub > 0 AND (v_effective_reserved + p_refund_amount_subunits) > v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'EXCEEDS_REFUNDABLE_BALANCE'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  INSERT INTO public.order_refunds (
    order_number,
    provider,
    gateway_refund_id,
    amount_inr,
    refund_currency,
    refund_amount_subunits,
    idempotency_key,
    reason,
    status,
    actor_user_id,
    raw_meta,
    created_at,
    updated_at
  )
  VALUES (
    v_order.order_number,
    v_provider,
    NULL,
    v_amount_inr,
    v_req_currency,
    p_refund_amount_subunits,
    v_idem,
    v_reason,
    'pending',
    p_actor_user_id,
    jsonb_build_object('reservedAt', now()),
    now(),
    now()
  )
  RETURNING id INTO v_inserted_id;

  RETURN QUERY SELECT
    true, 'RESERVED'::text, false, v_inserted_id, 'pending'::text, NULL::text,
    v_req_currency, p_refund_amount_subunits, v_amount_inr,
    v_effective_reserved + p_refund_amount_subunits, v_order_total_sub, v_order.payment_status;
END;
$$;

DROP FUNCTION IF EXISTS public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
);

CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic(
  p_refund_id uuid,
  p_order_number text,
  p_status text,
  p_gateway_refund_id text DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  status text,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_post_processed_sub bigint := 0;
  v_post_processed_inr numeric := 0;
  v_delta_inr numeric := 0;
  v_residual_gap numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_conflict_code text;
BEGIN
  IF v_next_status NOT IN ('processed', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'INVALID_REFUND_FINALIZE_STATUS:%', v_next_status;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::text, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_prev_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false,
      'REFUND_NOT_FOUND'::text,
      NULL::text,
      0::bigint,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_pre_processed_sub, v_pre_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- F3: Pre-check cross-order/duplicate gateway_refund_id ownership
  IF v_gw_refund_id IS NOT NULL THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
    LIMIT 1;

    IF FOUND THEN
      v_conflict_code := CASE
        WHEN v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
      IF v_gw_conflict.order_number <> v_order.order_number THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_gw_conflict.order_number,
          LOWER(COALESCE(v_refund.provider, 'razorpay')),
          v_gw_refund_id,
          v_refund.id,
          UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
          v_refund.refund_amount_subunits,
          jsonb_build_object(
            'source', 'finalize_order_refund_atomic',
            'owningOrderNumber', v_gw_conflict.order_number,
            'owningRefundId', v_gw_conflict.id,
            'targetStatus', v_next_status
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
      RETURN QUERY SELECT
        false,
        v_conflict_code,
        v_conflict_code,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  IF v_refund.status = 'processed' THEN
    IF v_next_status <> 'processed' THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.status,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    IF v_gw_refund_id IS NOT NULL AND v_refund.gateway_refund_id IS NULL THEN
      BEGIN
        UPDATE public.order_refunds r
        SET
          gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
          raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
          updated_at = now()
        WHERE r.id = v_refund.id;
      EXCEPTION WHEN unique_violation THEN
        SELECT r.* INTO v_gw_conflict
        FROM public.order_refunds r
        WHERE r.provider = v_refund.provider
          AND r.gateway_refund_id = v_gw_refund_id
          AND r.id <> v_refund.id
        LIMIT 1;
        v_conflict_code := CASE
          WHEN FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
          ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
        END;
        IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
          INSERT INTO public.financial_reconciliation_records (
            dedup_key, record_type, status, order_number, related_order_number,
            provider, gateway_refund_id, refund_id, currency, minor_units, details
          )
          VALUES (
            'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
            'cross_order_refund_conflict',
            'open',
            v_order.order_number,
            v_gw_conflict.order_number,
            LOWER(COALESCE(v_refund.provider, 'razorpay')),
            v_gw_refund_id,
            v_refund.id,
            UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
            v_refund.refund_amount_subunits,
            jsonb_build_object(
              'source', 'finalize_order_refund_atomic_unique_violation',
              'owningOrderNumber', v_gw_conflict.order_number,
              'owningRefundId', v_gw_conflict.id
            )
          )
          ON CONFLICT (dedup_key) DO NOTHING;
        END IF;
        RETURN QUERY SELECT
          false,
          v_conflict_code,
          v_conflict_code,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END;
    ELSE
      UPDATE public.order_refunds r
      SET
        raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
        updated_at = now()
      WHERE r.id = v_refund.id;
    END IF;

    RETURN QUERY SELECT
      true,
      'UNCHANGED'::text,
      'processed'::text,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  IF v_refund.status = 'failed' THEN
    IF v_next_status <> 'failed' THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.status,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      true,
      'UNCHANGED'::text,
      'failed'::text,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  BEGIN
    UPDATE public.order_refunds r
    SET
      status = v_next_status,
      gateway_refund_id = COALESCE(v_gw_refund_id, r.gateway_refund_id),
      error_message = CASE
        WHEN v_next_status = 'processed' THEN NULL
        ELSE left(COALESCE(p_error_message, r.error_message), 500)
      END,
      raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE r.id = v_refund.id;
  EXCEPTION WHEN unique_violation THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
    LIMIT 1;
    v_conflict_code := CASE
      WHEN FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
      ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
    END;
    IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, related_order_number,
        provider, gateway_refund_id, refund_id, currency, minor_units, details
      )
      VALUES (
        'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'cross_order_refund_conflict',
        'open',
        v_order.order_number,
        v_gw_conflict.order_number,
        LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_gw_refund_id,
        v_refund.id,
        UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
        v_refund.refund_amount_subunits,
        jsonb_build_object(
          'source', 'finalize_order_refund_atomic_unique_violation',
          'owningOrderNumber', v_gw_conflict.order_number,
          'owningRefundId', v_gw_conflict.id
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
    RETURN QUERY SELECT
      false,
      v_conflict_code,
      v_conflict_code,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_post_processed_sub, v_post_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- Non-lowering additive legacy-floor logic: preserves existing higher legacy refunded_inr
  -- while crediting new processed refund amounts.
  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  -- When 100% of gateway minor units are refunded, absorb minor FX rounding residuals (<= 1.00 INR)
  -- or flag larger anomalies explicitly.
  IF v_order_total_sub > 0 AND v_post_processed_sub >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || v_post_processed_sub::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_refund.id,
        v_order_currency,
        v_post_processed_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'finalize_order_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  -- Payment status: when order_total_sub > 0 require full minor units to mark 'refunded'
  -- and never downgrade an already 'refunded' status.
  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_post_processed_sub >= v_order_total_sub)
     OR (v_order_total_sub <= 0 AND v_total_inr > 0 AND v_next_refunded_inr >= v_total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders o
  SET
    refunded_inr = GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    payment_status = v_next_payment_status,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN QUERY SELECT
    true,
    'FINALIZED'::text,
    v_next_status,
    v_post_processed_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$$;

DROP FUNCTION IF EXISTS public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
);

CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic(
  p_order_number text,
  p_provider text,
  p_gateway_refund_id text,
  p_status text,
  p_refund_currency text,
  p_refund_amount_subunits bigint,
  p_amount_inr numeric,
  p_refund_record_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  refund_id uuid,
  status text,
  was_existing boolean,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_found boolean := false;
  v_was_already_target boolean := false;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_target_status text := LOWER(trim(COALESCE(p_status, '')));
  v_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_order_currency text;
  v_captured_currency text;
  v_subunits bigint := COALESCE(p_refund_amount_subunits, 0);
  v_amount_inr numeric(12, 2) := ROUND(COALESCE(p_amount_inr, 0)::numeric, 2);
  v_reason text := left(COALESCE(NULLIF(trim(p_reason), ''), 'Gateway webhook refund (' || v_provider || ')'), 500);
  v_idem_key text;
  v_inserted_id uuid;
  v_conflict_id uuid;
  v_conflict_order text;
  v_conflict_status text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_post_processed_sub bigint := 0;
  v_post_processed_inr numeric := 0;
  v_delta_inr numeric := 0;
  v_residual_gap numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
BEGIN
  IF v_target_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'INVALID_WEBHOOK_REFUND_STATUS:%', v_target_status;
  END IF;

  IF v_gw_refund_id IS NULL THEN
    RETURN QUERY SELECT false, 'MISSING_GATEWAY_REFUND_ID'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_prev_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_pre_processed_sub, v_pre_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- F7: Validate refund currency matches authoritative order currency & captured payment currency
  SELECT UPPER(NULLIF(trim(p.currency), ''))
  INTO v_captured_currency
  FROM public.payments p
  WHERE p.order_number = v_order.order_number
    AND p.status IN ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
  ORDER BY p.captured_at DESC NULLS LAST, p.updated_at DESC NULLS LAST, p.created_at DESC NULLS LAST
  LIMIT 1;

  IF v_currency <> v_order_currency
     OR (v_captured_currency IS NOT NULL AND v_currency <> v_captured_currency) THEN
    RETURN QUERY SELECT
      false,
      'REFUND_CURRENCY_MISMATCH'::text,
      NULL::uuid,
      NULL::text,
      false,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- F3: Global (provider, gateway_refund_id) ownership check BEFORE matching/locking rows
  SELECT r.* INTO v_gw_conflict
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
  LIMIT 1;

  IF FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN
    INSERT INTO public.financial_reconciliation_records (
      dedup_key, record_type, status, order_number, related_order_number,
      provider, gateway_refund_id, refund_id, currency, minor_units, details
    )
    VALUES (
      'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
      'cross_order_refund_conflict',
      'open',
      v_order.order_number,
      v_gw_conflict.order_number,
      v_provider,
      v_gw_refund_id,
      v_gw_conflict.id,
      v_currency,
      v_subunits,
      jsonb_build_object(
        'source', 'record_webhook_refund_atomic',
        'owningOrderNumber', v_gw_conflict.order_number
      )
    )
    ON CONFLICT (dedup_key) DO NOTHING;

    RETURN QUERY SELECT
      false,
      'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
      v_gw_conflict.id,
      v_gw_conflict.status,
      true,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- Match 1: Exact (provider, gateway_refund_id) scoped strictly to target order_number
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;
  v_found := FOUND;

  -- Match 2: Explicit internal refund_record_id from gateway notes/metadata
  IF NOT v_found AND p_refund_record_id IS NOT NULL THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.id = p_refund_record_id
      AND r.order_number = v_order.order_number
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  -- Match 3: Oldest unlinked pending/unknown refund on this order matching provider,
  -- currency, and exact positive gateway subunits
  IF NOT v_found AND v_subunits > 0 THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.provider = v_provider
      AND r.gateway_refund_id IS NULL
      AND r.status IN ('pending', 'unknown')
      AND UPPER(COALESCE(r.refund_currency, v_order_currency)) = v_currency
      AND COALESCE(r.refund_amount_subunits, 0) = v_subunits
    ORDER BY r.created_at ASC
    LIMIT 1
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  IF v_found THEN
    IF (v_refund.status = 'processed' AND v_target_status <> 'processed')
       OR (v_refund.status = 'failed' AND v_target_status <> 'failed') THEN
      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    IF v_target_status = 'processed' AND v_subunits <= 0 THEN
      RETURN QUERY SELECT
        true,
        'INVALID_ZERO_AMOUNT_IGNORED'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Prevent re-activating a failed row to processed if that would exceed remaining refundable subunits
    IF v_target_status = 'processed' AND v_refund.status <> 'processed' AND v_refund.status NOT IN ('pending', 'unknown')
       AND v_order_total_sub > 0 AND (v_pre_processed_sub + v_subunits) > v_order_total_sub THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'over_refund:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'over_refund_blocked',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_refund.id,
        v_currency,
        v_subunits,
        v_total_inr,
        ROUND((v_pre_processed_inr + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'processedSubunits', v_pre_processed_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_pre_processed_sub >= v_order_total_sub THEN 'ALREADY_REFUNDED'::text
          ELSE 'EXCEEDS_REFUNDABLE_BALANCE'::text
        END,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    v_was_already_target := (
      v_refund.status = v_target_status
      AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
    );

    BEGIN
      UPDATE public.order_refunds AS r
      SET
        status = v_target_status,
        gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
        error_message = CASE
          WHEN v_target_status = 'processed' THEN NULL
          ELSE left(COALESCE(NULLIF(trim(p_error_message), ''), r.error_message, 'Gateway refund failed'), 500)
        END,
        raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
        updated_at = now()
      WHERE r.id = v_refund.id;
    EXCEPTION WHEN unique_violation THEN
      SELECT r.* INTO v_gw_conflict
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
        AND r.id <> v_refund.id
      LIMIT 1;

      IF FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_gw_conflict.order_number,
          v_provider,
          v_gw_refund_id,
          v_gw_conflict.id,
          v_currency,
          v_subunits,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_unique_violation',
            'owningOrderNumber', v_gw_conflict.order_number
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          false,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
          v_gw_conflict.id,
          v_gw_conflict.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      RETURN QUERY SELECT
        false,
        'DUPLICATE_GATEWAY_REFUND_ID'::text,
        COALESCE(v_gw_conflict.id, v_refund.id),
        COALESCE(v_gw_conflict.status, v_refund.status),
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END;

    v_inserted_id := v_refund.id;
  ELSE
    IF v_subunits <= 0 THEN
      RETURN QUERY SELECT
        true,
        CASE
          WHEN v_target_status = 'failed' THEN 'UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED'::text
          ELSE 'UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED'::text
        END,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Over-refund protection BEFORE inserting any unmatched processed row (including post-full-refund
    -- webhooks, even tiny-positive amounts once the order is already fully refunded).
    IF v_target_status = 'processed' AND (
      v_order.payment_status = 'refunded'
      OR (v_order_total_sub > 0 AND (v_pre_processed_sub + v_subunits) > v_order_total_sub)
    ) THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'over_refund:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'over_refund_blocked',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        v_total_inr,
        ROUND((v_pre_processed_inr + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'processedSubunits', v_pre_processed_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_order.payment_status = 'refunded' OR (v_order_total_sub > 0 AND v_pre_processed_sub >= v_order_total_sub)
            THEN 'ALREADY_REFUNDED'::text
          ELSE 'EXCEEDS_REFUNDABLE_BALANCE'::text
        END,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Tiny-positive non-INR refund rounding to 0.00 INR: persist durable reconciliation item
    -- preserving exact original minor units & currency (no ₹0.01/₹1 fabrication).
    IF v_amount_inr <= 0 THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'tiny_positive:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'tiny_positive_zero_inr_refund',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        0::numeric,
        0::numeric,
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'targetStatus', v_target_status
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        true,
        'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    v_idem_key := 'webhook:' || v_provider || ':' || v_gw_refund_id;

    INSERT INTO public.order_refunds (
      order_number,
      provider,
      gateway_refund_id,
      amount_inr,
      refund_currency,
      refund_amount_subunits,
      idempotency_key,
      reason,
      status,
      error_message,
      raw_meta,
      created_at,
      updated_at
    )
    VALUES (
      v_order.order_number,
      v_provider,
      v_gw_refund_id,
      v_amount_inr,
      v_currency,
      v_subunits,
      v_idem_key,
      v_reason,
      v_target_status,
      CASE
        WHEN v_target_status = 'failed' THEN left(COALESCE(NULLIF(trim(p_error_message), ''), 'Gateway refund failed'), 500)
        ELSE NULL
      END,
      COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object('source', 'webhook'),
      now(),
      now()
    )
    ON CONFLICT DO NOTHING
    RETURNING public.order_refunds.id INTO v_inserted_id;

    IF v_inserted_id IS NULL THEN
      SELECT r.id, r.order_number, r.status
      INTO v_conflict_id, v_conflict_order, v_conflict_status
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
      LIMIT 1;

      IF v_conflict_order IS NOT NULL AND v_conflict_order <> v_order.order_number THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_conflict_order,
          v_provider,
          v_gw_refund_id,
          v_conflict_id,
          v_currency,
          v_subunits,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_insert_conflict',
            'owningOrderNumber', v_conflict_order
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          false,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text,
          v_conflict_id,
          v_conflict_status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      v_inserted_id := v_conflict_id;
      v_found := true;
      v_was_already_target := true;
    END IF;
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_post_processed_sub, v_post_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  IF v_order_total_sub > 0 AND v_post_processed_sub >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || v_post_processed_sub::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        v_provider,
        v_inserted_id,
        v_order_currency,
        v_post_processed_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'record_webhook_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_post_processed_sub >= v_order_total_sub)
     OR (v_order_total_sub <= 0 AND v_total_inr > 0 AND v_next_refunded_inr >= v_total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders AS o
  SET
    refunded_inr = GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    payment_status = v_next_payment_status,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN QUERY SELECT
    true,
    CASE
      WHEN v_was_already_target THEN 'UNCHANGED'::text
      WHEN v_found THEN 'UPDATED'::text
      ELSE 'CREATED'::text
    END,
    v_inserted_id,
    v_target_status,
    v_found,
    v_post_processed_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. STRICT SERVICE-ROLE-ONLY EXECUTE PERMISSIONS FOR ALL 0023 RPCS
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.begin_webhook_processing(
  text, text, text, jsonb, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_webhook_processing(
  text, text, text, jsonb, boolean
) TO service_role;

REVOKE ALL ON FUNCTION public.complete_webhook_processing(
  text, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_processing(
  text, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.fail_webhook_processing(
  text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_webhook_processing(
  text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.defer_webhook_processing(
  text, text, text, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_webhook_processing(
  text, text, text, timestamptz, text
) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_unresolved_webhook_event_atomic(
  text, text, text, uuid, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_unresolved_webhook_event_atomic(
  text, text, text, uuid, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_order_refund_atomic(
  text, text, numeric, text, bigint, text, text, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_order_refund_atomic(
  text, text, numeric, text, bigint, text, text, uuid
) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(
  uuid, text, text, text, text, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(
  text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb
) TO service_role;
