-- =============================================================================
-- MK TRADERS — Migration 0024: Remediate Non-Destructive Backfill,
--              Over-Refund Balance Math, Cumulative Provider-Currency Tiny
--              Refund Ledger, Exact Webhook Order Matching & Lifecycle Fixes
-- =============================================================================
-- Forward-only, idempotent migration (preserves migrations 0001–0023 untouched):
--   1. Non-destructive Step A backfill (`status = 'merged'` +
--      `superseded_by_refund_id` instead of deleting rows) keeping webhook
--      idempotency keys intact, plus rerun-safe evaluation markers
--      (`orders.refund_backfill_evaluated_at`), explicit audit rows on automatic
--      increases (`backfill_refund_total_increased`), and status inconsistency
--      detection (`backfill_status_inconsistency`).
--   2. Durable `public.provider_refund_ledger` table (RLS + service_role only)
--      recording tiny-positive non-INR refunds (`amount_inr = 0`) cumulatively
--      by exact minor units & currency without fabricating INR values, with
--      per-(provider, gateway_refund_id) idempotency & strict cumulative cap.
--   3. Authoritative balance formula:
--        GREATEST(processed_subunits, legacy_floor_subunits) + inflight_subunits
--      applied consistently across `reserve_order_refund_atomic`,
--      `finalize_order_refund_atomic`, and `record_webhook_refund_atomic`.
--   4. Release losing cross-order refund reservations (`status = 'failed'`) and
--      unify cross-order dedup_key (`cross_order:...`).
--   5. Exact provider-specific JSON field matching in
--      `extract_webhook_order_identifiers` + `resolve_unresolved_webhook_event_atomic`
--      (removing all `position()` substring checks).
--   6. Preserve `last_error` in `defer_webhook_processing` when
--      `review_required = true`, and clear stale `quarantine_reason` in
--      `complete_webhook_processing`.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. SCHEMA EXTENSIONS & DURABLE PROVIDER-CURRENCY REFUND LEDGER
-- -----------------------------------------------------------------------------

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS refund_backfill_evaluated_at timestamptz;

ALTER TABLE public.order_refunds
  ADD COLUMN IF NOT EXISTS superseded_by_refund_id uuid REFERENCES public.order_refunds(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS superseded_at timestamptz;

-- Allow 'merged' as a non-destructive retired link status on order_refunds
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'order_refunds'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.order_refunds DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.order_refunds
  ADD CONSTRAINT order_refunds_status_check
  CHECK (status IN ('pending', 'processed', 'failed', 'unknown', 'merged'));

DROP INDEX IF EXISTS public.idx_order_refunds_provider_gateway_refund_unique;
CREATE UNIQUE INDEX idx_order_refunds_provider_gateway_refund_unique
  ON public.order_refunds(provider, gateway_refund_id)
  WHERE gateway_refund_id IS NOT NULL AND status <> 'merged';

-- Extend financial_reconciliation_records.record_type check constraint
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'financial_reconciliation_records'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%record_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.financial_reconciliation_records DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.financial_reconciliation_records
  ADD CONSTRAINT financial_reconciliation_records_record_type_check
  CHECK (
    record_type IN (
      'backfill_legacy_refund_discrepancy',
      'backfill_over_refund_discrepancy',
      'backfill_0022_payload_mismatch',
      'backfill_refund_total_increased',
      'backfill_status_inconsistency',
      'ambiguous_refund_pair',
      'linked_refund_pair',
      'cross_order_refund_conflict',
      'tiny_positive_zero_inr_refund',
      'tiny_positive_refund_recorded',
      'over_refund_blocked',
      'stale_refund_unmatched',
      'fx_rounding_residual'
    )
  );

-- Durable provider-currency ledger for tiny-positive non-INR refunds that round to 0.00 INR
CREATE TABLE IF NOT EXISTS public.provider_refund_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number text NOT NULL,
  provider text NOT NULL,
  gateway_refund_id text NOT NULL,
  currency text NOT NULL,
  minor_units bigint NOT NULL CHECK (minor_units > 0),
  amount_inr numeric(12, 2) NOT NULL DEFAULT 0 CHECK (amount_inr >= 0),
  status text NOT NULL DEFAULT 'processed' CHECK (status IN ('pending', 'processed', 'failed', 'unknown')),
  source text NOT NULL DEFAULT 'webhook',
  raw_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, gateway_refund_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_refund_ledger_order_status
  ON public.provider_refund_ledger(order_number, status, updated_at DESC);

DROP TRIGGER IF EXISTS trg_provider_refund_ledger_updated_at ON public.provider_refund_ledger;
CREATE TRIGGER trg_provider_refund_ledger_updated_at
  BEFORE UPDATE ON public.provider_refund_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_remediation_updated_at();

ALTER TABLE public.provider_refund_ledger ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.provider_refund_ledger FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.provider_refund_ledger TO service_role;

-- -----------------------------------------------------------------------------
-- 2. NON-DESTRUCTIVE, RERUN-SAFE, AUDITABLE BACKFILL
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
  v_increased_inr numeric(12, 2);
  v_next_pay_status text;
  v_w_raw_meta jsonb;
  v_w_gw_id text;
  v_u_id uuid;
  v_w_id uuid;
  v_already_evaluated boolean;
  v_dedup text;
  v_is_inconsistent_status boolean;
BEGIN
  -- Respect any order already evaluated in 0023 so manual admin corrections remain untouched
  UPDATE public.orders o
  SET refund_backfill_evaluated_at = COALESCE(o.refund_backfill_evaluated_at, now())
  WHERE o.refund_backfill_evaluated_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.financial_reconciliation_records fr
      WHERE fr.dedup_key IN (
        'backfill_0023_legacy:' || o.order_number,
        'backfill_0023_over_refund:' || o.order_number,
        'backfill_0023_0022_mismatch:' || o.order_number
      )
    );

  -- Step A: Link unambiguous 1:1 unlinked reservations <-> webhook rows NON-DESTRUCTIVELY
  -- (retire the duplicate webhook row with status = 'merged' & superseded_by_refund_id)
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
        AND status <> 'merged'
      FOR UPDATE;

      SELECT id INTO v_u_id
      FROM public.order_refunds
      WHERE id = v_pair.u_id
        AND status <> 'merged'
      FOR UPDATE;

      IF v_w_gw_id IS NOT NULL AND v_u_id IS NOT NULL THEN
        v_w_id := v_pair.w_id;

        -- Non-destructive link: retire webhook duplicate while keeping row + idempotency_key
        UPDATE public.order_refunds w
        SET
          status = 'merged',
          superseded_by_refund_id = v_u_id,
          superseded_at = now(),
          raw_meta = COALESCE(w.raw_meta, '{}'::jsonb)
            || jsonb_build_object(
                 'backfill_0024_merged_into', v_u_id,
                 'backfill_0024_merged_at', now()
               ),
          updated_at = now()
        WHERE w.id = v_w_id;

        UPDATE public.order_refunds u
        SET
          gateway_refund_id = COALESCE(u.gateway_refund_id, v_w_gw_id),
          status = 'processed',
          error_message = NULL,
          raw_meta = COALESCE(u.raw_meta, '{}'::jsonb)
            || COALESCE(v_w_raw_meta, '{}'::jsonb)
            || jsonb_build_object(
                 'backfill_0024_linked_from_webhook_row', v_w_id,
                 'backfill_0024_linked_at', now()
               ),
          updated_at = now()
        WHERE u.id = v_u_id;

        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, provider,
          gateway_refund_id, refund_id, currency, minor_units, details, resolved_at
        )
        VALUES (
          'backfill_0024_link:' || v_u_id::text || ':' || v_w_id::text,
          'linked_refund_pair',
          'resolved',
          v_pair.order_number,
          v_pair.norm_provider,
          v_w_gw_id,
          v_u_id,
          v_pair.norm_currency,
          v_pair.norm_subunits,
          jsonb_build_object(
            'source', 'migration_0024_backfill',
            'unlinkedRowId', v_u_id,
            'mergedWebhookRowId', v_w_id
          ),
          now()
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        currency, minor_units, details
      )
      VALUES (
        'backfill_0024_ambig:' || v_pair.order_number || ':' || v_pair.norm_provider || ':' || v_pair.norm_currency || ':' || v_pair.norm_subunits::text,
        'ambiguous_refund_pair',
        'open',
        v_pair.order_number,
        v_pair.norm_provider,
        v_pair.norm_currency,
        v_pair.norm_subunits,
        jsonb_build_object(
          'source', 'migration_0024_backfill',
          'unlinkedCount', v_pair.u_cnt,
          'webhookCount', v_pair.w_cnt
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END LOOP;

  -- Flag remaining unlinked active reservations sitting alongside webhook processed rows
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
      'backfill_0024_ambig_unmatched:' || v_ambig.unlinked_id::text,
      'ambiguous_refund_pair',
      'open',
      v_ambig.order_number,
      v_ambig.norm_provider,
      v_ambig.unlinked_id,
      v_ambig.norm_currency,
      v_ambig.norm_subunits,
      jsonb_build_object(
        'source', 'migration_0024_backfill',
        'reason', 'Active pending/unknown reservation could not be 1:1 linked to webhook refund row'
      )
    )
    ON CONFLICT (dedup_key) DO NOTHING;
  END LOOP;

  -- Step B: Reconcile unevaluated orders safely (including status inconsistency cases),
  -- log EVERY automatic increase, and stamp `refund_backfill_evaluated_at` so reruns NEVER
  -- overwrite manual admin corrections.
  FOR v_order IN
    SELECT o.*
    FROM public.orders o
    WHERE o.refund_backfill_evaluated_at IS NULL
      AND (
        COALESCE(o.refunded_inr, 0) > 0
        OR o.payment_status IN ('refunded', 'partially_refunded')
        OR (
          COALESCE(o.payload->>'refundedINR', '') ~ '^\d+(\.\d+)?$'
          AND (o.payload->>'refundedINR')::numeric > 0
        )
        OR EXISTS (
          SELECT 1 FROM public.order_refunds r
          WHERE r.order_number = o.order_number AND r.status = 'processed'
        )
      )
    FOR UPDATE
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM public.financial_reconciliation_records fr
      WHERE fr.dedup_key IN (
        'backfill_0023_legacy:' || v_order.order_number,
        'backfill_0023_over_refund:' || v_order.order_number,
        'backfill_0023_0022_mismatch:' || v_order.order_number,
        'backfill_0024_legacy:' || v_order.order_number,
        'backfill_0024_over_refund:' || v_order.order_number,
        'backfill_0024_0022_mismatch:' || v_order.order_number,
        'backfill_0024_increased:' || v_order.order_number,
        'backfill_0024_status_inconsistency:' || v_order.order_number
      )
    ) INTO v_already_evaluated;

    IF v_already_evaluated THEN
      UPDATE public.orders o
      SET refund_backfill_evaluated_at = now()
      WHERE o.id = v_order.id;
      CONTINUE;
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
    v_target_refunded_inr := v_cur_refunded_inr;

    IF v_payload_refunded_inr IS NOT NULL AND v_payload_refunded_inr > v_cur_refunded_inr THEN
      v_target_refunded_inr := GREATEST(
        v_cur_refunded_inr,
        LEAST(v_total_inr, GREATEST(v_payload_refunded_inr, v_sum_inr))
      );
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency,
        expected_inr, observed_inr, details
      )
      VALUES (
        'backfill_0024_0022_mismatch:' || v_order.order_number,
        'backfill_0022_payload_mismatch',
        'open',
        v_order.order_number,
        v_order_currency,
        v_payload_refunded_inr,
        v_cur_refunded_inr,
        jsonb_build_object(
          'source', 'migration_0024_backfill',
          'sumProcessedInr', v_sum_inr,
          'orderTotalInr', v_total_inr,
          'restoredRefundedInr', v_target_refunded_inr
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;

    IF (v_total_inr > 0 AND v_sum_inr > v_total_inr)
       OR (v_order_total_sub > 0 AND v_sum_sub > v_order_total_sub) THEN
      v_target_refunded_inr := GREATEST(v_target_refunded_inr, v_total_inr);
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency, minor_units,
        expected_inr, observed_inr, details
      )
      VALUES (
        'backfill_0024_over_refund:' || v_order.order_number,
        'backfill_over_refund_discrepancy',
        'open',
        v_order.order_number,
        v_order_currency,
        v_sum_sub,
        v_total_inr,
        v_sum_inr,
        jsonb_build_object(
          'source', 'migration_0024_backfill',
          'orderTotalSubunits', v_order_total_sub,
          'processedSubunits', v_sum_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    ELSIF v_target_refunded_inr > v_sum_inr THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency, minor_units,
        expected_inr, observed_inr, details
      )
      VALUES (
        'backfill_0024_legacy:' || v_order.order_number,
        'backfill_legacy_refund_discrepancy',
        'open',
        v_order.order_number,
        v_order_currency,
        v_sum_sub,
        v_target_refunded_inr,
        v_sum_inr,
        jsonb_build_object(
          'source', 'migration_0024_backfill',
          'reason', 'Existing orders.refunded_inr exceeds processed order_refunds sum; preserved non-lowering balance'
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    ELSIF v_sum_inr > v_target_refunded_inr THEN
      v_increased_inr := LEAST(v_total_inr, v_sum_inr);
      IF v_increased_inr > v_target_refunded_inr THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, currency, minor_units,
          expected_inr, observed_inr, details
        )
        VALUES (
          'backfill_0024_increased:' || v_order.order_number,
          'backfill_refund_total_increased',
          'open',
          v_order.order_number,
          v_order_currency,
          v_sum_sub,
          v_increased_inr,
          v_target_refunded_inr,
          jsonb_build_object(
            'source', 'migration_0024_backfill',
            'previousRefundedInr', v_target_refunded_inr,
            'updatedRefundedInr', v_increased_inr,
            'sumProcessedInr', v_sum_inr,
            'orderTotalInr', v_total_inr
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;
        v_target_refunded_inr := v_increased_inr;
      END IF;
    END IF;

    -- Explicit detection of payment_status vs refunded amount / ledger inconsistencies
    v_is_inconsistent_status := (
      (v_order.payment_status IN ('refunded', 'partially_refunded') AND v_sum_sub = 0 AND v_target_refunded_inr = 0)
      OR (
        v_order.payment_status = 'refunded'
        AND (
          (v_order_total_sub > 0 AND v_sum_sub < v_order_total_sub AND v_target_refunded_inr < v_total_inr)
          OR (v_order_total_sub <= 0 AND v_total_inr > 0 AND v_target_refunded_inr < v_total_inr)
        )
      )
    );

    IF v_is_inconsistent_status THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, currency, minor_units,
        expected_inr, observed_inr, details
      )
      VALUES (
        'backfill_0024_status_inconsistency:' || v_order.order_number,
        'backfill_status_inconsistency',
        'open',
        v_order.order_number,
        v_order_currency,
        v_sum_sub,
        v_total_inr,
        v_target_refunded_inr,
        jsonb_build_object(
          'source', 'migration_0024_backfill',
          'paymentStatus', v_order.payment_status,
          'orderTotalSubunits', v_order_total_sub,
          'sumProcessedSubunits', v_sum_sub,
          'refundedInr', v_target_refunded_inr
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;

    v_next_pay_status := CASE
      WHEN v_order.payment_status = 'refunded' THEN 'refunded'
      WHEN v_order_total_sub > 0 AND v_sum_sub >= v_order_total_sub THEN 'refunded'
      WHEN v_order_total_sub <= 0 AND v_total_inr > 0 AND v_target_refunded_inr >= v_total_inr THEN 'refunded'
      WHEN v_sum_sub <= 0 AND v_total_inr > 0 AND v_target_refunded_inr >= v_total_inr THEN 'refunded'
      WHEN v_sum_sub > 0 OR v_target_refunded_inr > 0 THEN 'partially_refunded'
      ELSE COALESCE(v_order.payment_status, 'paid')
    END;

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
      refund_backfill_evaluated_at = now(),
      updated_at = CASE
        WHEN v_target_refunded_inr IS DISTINCT FROM v_cur_refunded_inr
          OR v_next_pay_status IS DISTINCT FROM v_order.payment_status
          OR (v_target_refunded_inr > 0 AND v_payload_refunded_inr IS DISTINCT FROM v_target_refunded_inr)
        THEN now()
        ELSE o.updated_at
      END
    WHERE o.id = v_order.id;
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. EXACT PROVIDER-SPECIFIC WEBHOOK ORDER MATCHING & LIFECYCLE FIXES
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.extract_webhook_order_identifiers(
  p_provider text,
  p_payload jsonb
)
RETURNS TABLE (
  order_numbers text[],
  gateway_ids text[]
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_ord_raw text[] := ARRAY[]::text[];
  v_gw_raw text[] := ARRAY[]::text[];
  v_ord_clean text[] := ARRAY[]::text[];
  v_gw_clean text[] := ARRAY[]::text[];
  v_item text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RETURN QUERY SELECT ARRAY[]::text[], ARRAY[]::text[];
    RETURN;
  END IF;

  IF v_provider = 'razorpay' THEN
    v_ord_raw := ARRAY[
      p_payload->'payload'->'order'->'entity'->>'receipt',
      p_payload->'payload'->'payment'->'entity'->'notes'->>'order_number',
      p_payload->'payload'->'payment'->'entity'->'notes'->>'orderNumber',
      p_payload->'payload'->'refund'->'entity'->'notes'->>'order_number',
      p_payload->'payload'->'refund'->'entity'->'notes'->>'orderNumber'
    ];
    v_gw_raw := ARRAY[
      p_payload->'payload'->'order'->'entity'->>'id',
      p_payload->'payload'->'payment'->'entity'->>'order_id',
      p_payload->'payload'->'payment'->'entity'->>'id',
      p_payload->'payload'->'refund'->'entity'->>'id',
      p_payload->'payload'->'refund'->'entity'->>'payment_id',
      p_payload->'payload'->'dispute'->'entity'->>'id',
      p_payload->'payload'->'dispute'->'entity'->>'payment_id'
    ];
  ELSIF v_provider = 'stripe' THEN
    v_ord_raw := ARRAY[
      p_payload->'data'->'object'->'metadata'->>'order_number',
      p_payload->'data'->'object'->'metadata'->>'orderNumber'
    ];
    v_gw_raw := ARRAY[
      p_payload->'data'->'object'->>'id',
      p_payload->'data'->'object'->>'payment_intent'
    ];
  ELSIF v_provider = 'cashfree' THEN
    v_ord_raw := ARRAY[
      p_payload->'data'->'order'->'order_tags'->>'order_number',
      p_payload->'data'->'order'->'order_tags'->>'orderNumber'
    ];
    v_gw_raw := ARRAY[
      p_payload->'data'->'order'->>'order_id',
      p_payload->'data'->'payment'->>'cf_payment_id',
      p_payload->'data'->'refund'->>'order_id',
      p_payload->'data'->'refund'->>'cf_refund_id',
      p_payload->'data'->'refund'->>'refund_id'
    ];
  ELSIF v_provider = 'paypal' THEN
    v_ord_raw := ARRAY[
      p_payload->'resource'->>'custom_id',
      p_payload->'resource'->'disputed_transactions'->0->>'custom'
    ];
    v_gw_raw := ARRAY[
      p_payload->'resource'->>'id',
      p_payload->'resource'->>'order_id',
      p_payload->'resource'->'supplementary_data'->'related_ids'->>'order_id',
      p_payload->'resource'->'supplementary_data'->'related_ids'->>'capture_id',
      p_payload->'resource'->>'dispute_id',
      p_payload->'resource'->'disputed_transactions'->0->>'seller_transaction_id'
    ];
  END IF;

  FOREACH v_item IN ARRAY v_ord_raw LOOP
    v_item := NULLIF(trim(COALESCE(v_item, '')), '');
    IF v_item IS NOT NULL AND NOT (UPPER(v_item) = ANY(v_ord_clean)) THEN
      v_ord_clean := array_append(v_ord_clean, UPPER(v_item));
    END IF;
  END LOOP;

  FOREACH v_item IN ARRAY v_gw_raw LOOP
    v_item := NULLIF(trim(COALESCE(v_item, '')), '');
    IF v_item IS NOT NULL AND NOT (v_item = ANY(v_gw_clean)) THEN
      v_gw_clean := array_append(v_gw_clean, v_item);
    END IF;
  END LOOP;

  RETURN QUERY SELECT v_ord_clean, v_gw_clean;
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
    quarantine_reason = NULL,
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
  v_ext_order_nums text[];
  v_ext_gw_ids text[];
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

  -- Strictly validate supplied p_order_number using ONLY exact structured identifier fields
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

    SELECT ids.order_numbers, ids.gateway_ids
    INTO v_ext_order_nums, v_ext_gw_ids
    FROM public.extract_webhook_order_identifiers(v_provider, v_existing.payload) ids;

    -- If structured order_number field(s) are explicitly present in payload and disagree with target, reject
    IF cardinality(v_ext_order_nums) > 0
       AND NOT (UPPER(v_order.order_number) = ANY(v_ext_order_nums)) THEN
      RETURN QUERY SELECT
        false,
        'UNVERIFIED_ORDER_ASSOCIATION'::text,
        v_existing.status,
        v_existing.review_required,
        v_existing.resolved_action,
        v_existing.resolved_at;
      RETURN;
    END IF;

    v_verified := (
      (v_existing.order_number IS NOT NULL AND UPPER(trim(v_existing.order_number)) = UPPER(v_order_num))
      OR (UPPER(v_order.order_number) = ANY(v_ext_order_nums))
      OR (v_provider = 'cashfree' AND trim(v_order.order_number) = ANY(v_ext_gw_ids))
      OR (NULLIF(trim(v_order.gateway_order_id), '') IS NOT NULL AND trim(v_order.gateway_order_id) = ANY(v_ext_gw_ids))
      OR (NULLIF(trim(v_order.gateway_payment_id), '') IS NOT NULL AND trim(v_order.gateway_payment_id) = ANY(v_ext_gw_ids))
      OR EXISTS (
        SELECT 1 FROM public.payments p
        WHERE p.order_number = v_order.order_number
          AND (
            p.webhook_event_id = v_event_id
            OR (NULLIF(trim(p.gateway_order_id), '') IS NOT NULL AND trim(p.gateway_order_id) = ANY(v_ext_gw_ids))
            OR (NULLIF(trim(p.gateway_payment_id), '') IS NOT NULL AND trim(p.gateway_payment_id) = ANY(v_ext_gw_ids))
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.order_refunds r
        WHERE r.order_number = v_order.order_number
          AND r.status <> 'merged'
          AND NULLIF(trim(r.gateway_refund_id), '') IS NOT NULL
          AND trim(r.gateway_refund_id) = ANY(v_ext_gw_ids)
      )
      OR EXISTS (
        SELECT 1 FROM public.provider_refund_ledger pl
        WHERE pl.order_number = v_order.order_number
          AND NULLIF(trim(pl.gateway_refund_id), '') IS NOT NULL
          AND trim(pl.gateway_refund_id) = ANY(v_ext_gw_ids)
      )
      OR EXISTS (
        SELECT 1 FROM public.payment_disputes d
        WHERE d.order_number = v_order.order_number
          AND NULLIF(trim(d.provider_dispute_id), '') IS NOT NULL
          AND trim(d.provider_dispute_id) = ANY(v_ext_gw_ids)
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
-- 4. AUTHORITATIVE OVER-REFUND MATH, CROSS-ORDER RELEASE & CUMULATIVE TINY LEDGER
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
  v_processed_sub bigint := 0;
  v_inflight_sub bigint := 0;
  v_pr_processed_sub bigint := 0;
  v_pr_inflight_sub bigint := 0;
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
      AND r.status <> 'merged'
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

  -- Separate settled ('processed') vs in-flight ('pending', 'unknown') rows cleanly
  SELECT
    COALESCE(SUM(
      CASE
        WHEN r.status = 'processed'
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(
      CASE
        WHEN r.status IN ('pending', 'unknown')
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint
  INTO v_processed_sub, v_inflight_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown');

  -- Include non-duplicated cumulative tiny-positive provider refunds
  SELECT
    COALESCE(SUM(CASE WHEN pl.status = 'processed' AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint,
    COALESCE(SUM(CASE WHEN pl.status IN ('pending', 'unknown') AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint
  INTO v_pr_processed_sub, v_pr_inflight_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status IN ('processed', 'pending', 'unknown')
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_processed_sub := v_processed_sub + v_pr_processed_sub;
  v_inflight_sub := v_inflight_sub + v_pr_inflight_sub;

  IF COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 AND v_order_total_sub > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  -- Authoritative cumulative floor: never let small ledger rows mask higher legacy refunded_inr,
  -- and always count active in-flight reservations on top of settled balance.
  v_effective_reserved := GREATEST(v_processed_sub, v_legacy_sub) + v_inflight_sub;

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
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_post_processed_sub bigint := 0;
  v_post_processed_inr numeric := 0;
  v_pr_post_sub bigint := 0;
  v_delta_inr numeric := 0;
  v_residual_gap numeric := 0;
  v_next_refunded_inr numeric(12, 2);
  v_next_payment_status text;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_conflict_code text;
  v_owning_order text;
  v_owning_id uuid;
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
    AND r.status <> 'merged'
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

  -- Cross-order / duplicate gateway_refund_id pre-check across both ledgers
  IF v_gw_refund_id IS NOT NULL THEN
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE r.provider = v_refund.provider
      AND r.gateway_refund_id = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;

    IF FOUND THEN
      v_owning_order := v_gw_conflict.order_number;
      v_owning_id := v_gw_conflict.id;
    ELSE
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE pl.provider = v_refund.provider
        AND pl.gateway_refund_id = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;
      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
      END IF;
    END IF;

    IF v_owning_order IS NOT NULL THEN
      v_conflict_code := CASE
        WHEN v_owning_order <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
      IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
        -- Immediately release losing non-terminal reservation so balance is never stuck pending
        IF v_refund.status IN ('pending', 'unknown') THEN
          UPDATE public.order_refunds r
          SET
            status = 'failed',
            error_message = left(
              'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: Gateway refund ID ' || v_gw_refund_id || ' belongs to order ' || v_owning_order,
              500
            ),
            raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object(
              'conflictCode', 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
              'owningOrderNumber', v_owning_order,
              'owningRefundId', v_owning_id,
              'releasedAt', now()
            ),
            updated_at = now()
          WHERE r.id = v_refund.id;
        END IF;

        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, related_order_number,
          provider, gateway_refund_id, refund_id, currency, minor_units, details
        )
        VALUES (
          'cross_order:' || LOWER(COALESCE(v_refund.provider, 'razorpay')) || ':' || v_gw_refund_id || ':' || v_order.order_number,
          'cross_order_refund_conflict',
          'open',
          v_order.order_number,
          v_owning_order,
          LOWER(COALESCE(v_refund.provider, 'razorpay')),
          v_gw_refund_id,
          v_refund.id,
          UPPER(COALESCE(v_refund.refund_currency, v_order_currency)),
          v_refund.refund_amount_subunits,
          jsonb_build_object(
            'source', 'finalize_order_refund_atomic',
            'owningOrderNumber', v_owning_order,
            'owningRefundId', v_owning_id,
            'targetStatus', v_next_status,
            'reservationReleased', (v_refund.status IN ('pending', 'unknown'))
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
      RETURN QUERY SELECT
        false,
        v_conflict_code,
        CASE WHEN v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_refund.status IN ('pending', 'unknown') THEN 'failed'::text ELSE v_conflict_code END,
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
          AND r.status <> 'merged'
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
      AND r.status <> 'merged'
    LIMIT 1;
    v_conflict_code := CASE
      WHEN FOUND AND v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
      ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
    END;
    IF v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
      IF v_refund.status IN ('pending', 'unknown') THEN
        UPDATE public.order_refunds r
        SET
          status = 'failed',
          error_message = left(
            'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: Gateway refund ID ' || COALESCE(v_gw_refund_id, '') || ' belongs to order ' || v_gw_conflict.order_number,
            500
          ),
          raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb) || jsonb_build_object(
            'conflictCode', 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            'owningOrderNumber', v_gw_conflict.order_number,
            'owningRefundId', v_gw_conflict.id,
            'releasedAt', now()
          ),
          updated_at = now()
        WHERE r.id = v_refund.id;
      END IF;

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
          'owningRefundId', v_gw_conflict.id,
          'reservationReleased', (v_refund.status IN ('pending', 'unknown'))
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
    RETURN QUERY SELECT
      false,
      v_conflict_code,
      CASE WHEN v_conflict_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' AND v_refund.status IN ('pending', 'unknown') THEN 'failed'::text ELSE v_conflict_code END,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END;

  IF v_next_status IN ('processed', 'failed') THEN
    UPDATE public.financial_reconciliation_records fr
    SET
      status = 'resolved',
      resolved_at = COALESCE(fr.resolved_at, now()),
      resolution_notes = COALESCE(fr.resolution_notes, 'Resolved after refund finalization'),
      updated_at = now()
    WHERE fr.dedup_key = 'stale_refund:' || v_refund.id::text || ':' || v_order.order_number
      AND fr.status IN ('open', 'acknowledged');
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

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_post_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status = 'processed'
    AND UPPER(pl.currency) = v_order_currency
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  IF v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || (v_post_processed_sub + v_pr_post_sub)::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        LOWER(COALESCE(v_refund.provider, 'razorpay')),
        v_refund.id,
        v_order_currency,
        v_post_processed_sub + v_pr_post_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'finalize_order_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub)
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
    v_post_processed_sub + v_pr_post_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$$;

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
  v_existing_pr public.provider_refund_ledger%ROWTYPE;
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
  v_inserted_pr_id uuid;
  v_conflict_id uuid;
  v_conflict_order text;
  v_conflict_status text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_prev_refunded_inr numeric(12, 2);
  v_pre_processed_sub bigint := 0;
  v_pre_inflight_sub bigint := 0;
  v_pr_pre_processed_sub bigint := 0;
  v_pr_pre_inflight_sub bigint := 0;
  v_pre_processed_inr numeric := 0;
  v_legacy_sub bigint := 0;
  v_effective_used_sub bigint := 0;
  v_post_processed_sub bigint := 0;
  v_pr_post_sub bigint := 0;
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
        WHEN r.status = 'processed'
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(
      CASE
        WHEN r.status IN ('pending', 'unknown')
         AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
        THEN COALESCE(r.refund_amount_subunits, 0)
        ELSE 0
      END
    ), 0)::bigint,
    COALESCE(SUM(CASE WHEN r.status = 'processed' THEN COALESCE(r.amount_inr, 0) ELSE 0 END), 0)::numeric
  INTO v_pre_processed_sub, v_pre_inflight_sub, v_pre_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown');

  SELECT
    COALESCE(SUM(CASE WHEN pl.status = 'processed' AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint,
    COALESCE(SUM(CASE WHEN pl.status IN ('pending', 'unknown') AND UPPER(pl.currency) = v_order_currency THEN pl.minor_units ELSE 0 END), 0)::bigint
  INTO v_pr_pre_processed_sub, v_pr_pre_inflight_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status IN ('processed', 'pending', 'unknown')
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_pre_processed_sub := v_pre_processed_sub + v_pr_pre_processed_sub;
  v_pre_inflight_sub := v_pre_inflight_sub + v_pr_pre_inflight_sub;

  IF COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 AND v_order_total_sub > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_used_sub := GREATEST(v_pre_processed_sub, v_legacy_sub) + v_pre_inflight_sub;

  -- Validate refund currency matches authoritative order currency & captured payment currency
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

  -- Global (provider, gateway_refund_id) ownership check across both ledgers BEFORE locking rows
  SELECT r.id, r.order_number, r.status
  INTO v_conflict_id, v_conflict_order, v_conflict_status
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.status <> 'merged'
  LIMIT 1;

  IF v_conflict_order IS NULL THEN
    SELECT pl.id, pl.order_number, pl.status
    INTO v_conflict_id, v_conflict_order, v_conflict_status
    FROM public.provider_refund_ledger pl
    WHERE pl.provider = v_provider
      AND pl.gateway_refund_id = v_gw_refund_id
    LIMIT 1;
  END IF;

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
        'source', 'record_webhook_refund_atomic',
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

  -- Match 1: Exact (provider, gateway_refund_id) scoped to target order_number (excluding retired merged rows)
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
    AND r.order_number = v_order.order_number
    AND r.status <> 'merged'
  FOR UPDATE;
  v_found := FOUND;

  -- Match 2: Explicit internal refund_record_id from gateway notes/metadata
  IF NOT v_found AND p_refund_record_id IS NOT NULL THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.id = p_refund_record_id
      AND r.order_number = v_order.order_number
      AND r.status <> 'merged'
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  -- Match 3: Oldest unlinked pending/unknown refund matching provider, currency, exact subunits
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

    -- Prevent re-activating a failed row to processed if effective balance + subunits > total
    IF v_target_status = 'processed' AND v_refund.status <> 'processed' AND v_refund.status NOT IN ('pending', 'unknown')
       AND v_order_total_sub > 0 AND (v_effective_used_sub + v_subunits) > v_order_total_sub THEN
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
        ROUND((GREATEST(v_prev_refunded_inr, v_pre_processed_inr) + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'effectiveUsedSubunits', v_effective_used_sub,
          'processedSubunits', v_pre_processed_sub,
          'legacySubunits', v_legacy_sub,
          'inflightSubunits', v_pre_inflight_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_effective_used_sub >= v_order_total_sub THEN 'ALREADY_REFUNDED'::text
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
        AND r.status <> 'merged'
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

    IF v_target_status IN ('processed', 'failed') THEN
      UPDATE public.financial_reconciliation_records fr
      SET
        status = 'resolved',
        resolved_at = COALESCE(fr.resolved_at, now()),
        resolution_notes = COALESCE(fr.resolution_notes, 'Resolved by webhook refund match'),
        updated_at = now()
      WHERE fr.dedup_key = 'stale_refund:' || v_refund.id::text || ':' || v_order.order_number
        AND fr.status IN ('open', 'acknowledged');
    END IF;

    v_inserted_id := v_refund.id;
  ELSE
    -- Check exact replay in provider_refund_ledger on this order BEFORE cumulative cap check
    SELECT pl.* INTO v_existing_pr
    FROM public.provider_refund_ledger pl
    WHERE pl.provider = v_provider
      AND pl.gateway_refund_id = v_gw_refund_id
      AND pl.order_number = v_order.order_number
    FOR UPDATE;

    IF FOUND THEN
      IF (v_existing_pr.status = 'processed' AND v_target_status <> 'processed')
         OR (v_existing_pr.status = 'failed' AND v_target_status <> 'failed') THEN
        RETURN QUERY SELECT
          false,
          'TERMINAL_STATE_CONFLICT'::text,
          v_existing_pr.id,
          v_existing_pr.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      IF v_existing_pr.amount_inr <= 0 OR v_amount_inr <= 0 THEN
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
            'source', 'record_webhook_refund_atomic_replay',
            'targetStatus', v_target_status,
            'providerLedgerId', v_existing_pr.id
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          true,
          'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
          v_existing_pr.id,
          v_existing_pr.status,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;
    END IF;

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

    -- Over-refund protection BEFORE inserting any unmatched processed refund
    -- (enforces GREATEST(processed, legacy) + inflight + incoming <= order_total_subunits,
    --  INCLUDING tiny-positive non-INR refunds!)
    IF v_target_status = 'processed' AND (
      v_order.payment_status = 'refunded'
      OR (v_order_total_sub > 0 AND (v_effective_used_sub + v_subunits) > v_order_total_sub)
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
        ROUND((GREATEST(v_prev_refunded_inr, v_pre_processed_inr) + v_amount_inr)::numeric, 2),
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'effectiveUsedSubunits', v_effective_used_sub,
          'processedSubunits', v_pre_processed_sub,
          'legacySubunits', v_legacy_sub,
          'inflightSubunits', v_pre_inflight_sub,
          'incomingSubunits', v_subunits,
          'orderTotalSubunits', v_order_total_sub
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        CASE
          WHEN v_order.payment_status = 'refunded' OR (v_order_total_sub > 0 AND v_effective_used_sub >= v_order_total_sub)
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

    -- Tiny-positive non-INR refund within provider-currency cap:
    -- Durably persist in `provider_refund_ledger` (exact currency + minor units, amount_inr = 0)
    -- + open reconciliation record without fabricating INR.
    IF v_amount_inr <= 0 THEN
      INSERT INTO public.provider_refund_ledger (
        order_number,
        provider,
        gateway_refund_id,
        currency,
        minor_units,
        amount_inr,
        status,
        source,
        raw_meta,
        created_at,
        updated_at
      )
      VALUES (
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        0::numeric,
        v_target_status,
        'webhook',
        COALESCE(p_raw_meta, '{}'::jsonb),
        now(),
        now()
      )
      ON CONFLICT (provider, gateway_refund_id) DO NOTHING
      RETURNING public.provider_refund_ledger.id INTO v_inserted_pr_id;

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
          'targetStatus', v_target_status,
          'providerLedgerId', v_inserted_pr_id,
          'cumulativeProviderSubunits', v_pre_processed_sub + CASE WHEN v_target_status = 'processed' THEN v_subunits ELSE 0 END
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        true,
        'POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED'::text,
        v_inserted_pr_id,
        v_target_status,
        false,
        v_pre_processed_sub + CASE WHEN v_target_status = 'processed' THEN v_subunits ELSE 0 END,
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
        AND r.status <> 'merged'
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

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_post_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status = 'processed'
    AND UPPER(pl.currency) = v_order_currency
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE r.provider = pl.provider
        AND r.gateway_refund_id = pl.gateway_refund_id
        AND r.status <> 'merged'
    );

  v_delta_inr := GREATEST(0::numeric, ROUND((v_post_processed_inr - v_pre_processed_inr)::numeric, 2));
  IF v_post_processed_sub <= 0 AND v_post_processed_inr <= 0 THEN
    v_next_refunded_inr := v_prev_refunded_inr;
  ELSE
    v_next_refunded_inr := GREATEST(
      v_prev_refunded_inr,
      LEAST(v_total_inr, GREATEST(v_prev_refunded_inr + v_delta_inr, ROUND(v_post_processed_inr::numeric, 2)))
    );
  END IF;

  IF v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub AND v_total_inr > v_next_refunded_inr THEN
    v_residual_gap := ROUND((v_total_inr - v_next_refunded_inr)::numeric, 2);
    IF v_residual_gap <= 1.00 THEN
      v_next_refunded_inr := v_total_inr;
    ELSE
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        refund_id, currency, minor_units, expected_inr, observed_inr, details
      )
      VALUES (
        'fx_residual:' || v_order.order_number || ':' || (v_post_processed_sub + v_pr_post_sub)::text,
        'fx_rounding_residual',
        'open',
        v_order.order_number,
        v_provider,
        v_inserted_id,
        v_order_currency,
        v_post_processed_sub + v_pr_post_sub,
        v_total_inr,
        v_next_refunded_inr,
        jsonb_build_object('gapInr', v_residual_gap, 'source', 'record_webhook_refund_atomic')
      )
      ON CONFLICT (dedup_key) DO NOTHING;
    END IF;
  END IF;

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND (v_post_processed_sub + v_pr_post_sub) >= v_order_total_sub)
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
    v_post_processed_sub + v_pr_post_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. STRICT SERVICE-ROLE-ONLY EXECUTE PERMISSIONS FOR ALL 0024 FUNCTIONS
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.extract_webhook_order_identifiers(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extract_webhook_order_identifiers(text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.complete_webhook_processing(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_processing(text, text, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.defer_webhook_processing(text, text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_webhook_processing(text, text, text, timestamptz, text) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_unresolved_webhook_event_atomic(text, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_unresolved_webhook_event_atomic(text, text, text, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_order_refund_atomic(text, text, numeric, text, bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_order_refund_atomic(text, text, numeric, text, bigint, text, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb) TO service_role;
