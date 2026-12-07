-- 0030: Complete gateway refund-ID collision remediation (Phase 8).
--
-- Builds forward-only on Phases 1–7 (migrations 0001–0029 untouched).
-- Preserves all existing RPC signatures, return schemas, canonical accounting
-- (0026 `refund_effective_consumed_sub`), held-reservation lifecycle (0027/0029),
-- and cross-table identity invariants (0028).
--
-- Defects remediated at the database layer:
--   1. Held-reservation bypass protection:
--      - Direct calls to `finalize_order_refund_atomic` or `record_webhook_refund_atomic`
--        can NO LONGER auto-release (`failed`) or mutate a held reservation
--        (`status = 'unknown'`, `raw_meta->>'heldForReview' = 'true'`).
--      - Only `resolve_held_refund_reservation` (authenticated admin lifecycle, Phase 6)
--        may resolve a held reservation, signaled safely via transaction-local GUC
--        `mk.resolving_held_refund = 'on'` (reset immediately after delegation).
--      - `record_webhook_refund_atomic` Match 3 excludes held reservations.
--   2. Canonical Level 5 advisory locking & cross-table `unique_violation` classification:
--      - Both `finalize_order_refund_atomic` and `record_webhook_refund_atomic` acquire
--        `pg_advisory_xact_lock(hashtext('gateway_refund:' || v_provider || ':' || v_gw_refund_id))`
--        using normalized `LOWER(trim(provider))` and `trim(gateway_refund_id)` BEFORE
--        global ownership checks (canonical lock order L2 -> L3 -> L4 -> L5; zero deadlocks).
--      - All `EXCEPTION WHEN unique_violation` fallbacks (including `INSERT` into
--        `order_refunds` and `provider_refund_ledger`) inspect BOTH `order_refunds` AND
--        `provider_refund_ledger`, preventing cross-order `provider_refund_ledger`
--        collisions from aborting unhandled or being misclassified as same-order duplicates.
--   3. Gateway refund-ID immutability & mismatch protection:
--      - `refund_gateway_id_ownership_guard()` normalizes `provider` / `gateway_refund_id`,
--        blocks reassigning an already-attached `order_refunds.gateway_refund_id` to a
--        different non-null ID (except when retiring as `status = 'merged'`), and enforces
--        single-order / single-non-merged-row ownership across BOTH tables.
--      - `finalize_order_refund_atomic` and `record_webhook_refund_atomic` NEVER silently
--        overwrite an existing `gateway_refund_id` or return `UNCHANGED` on mismatch:
--        they hold non-terminal reservations, record durable `gateway_refund_id_mismatch_review`
--        evidence, and return `ok = false, code = 'GATEWAY_REFUND_ID_MISMATCH'`.
--   4. Ambiguous multi-reservation webhook attribution protection:
--      - When `record_webhook_refund_atomic` Match 3 finds >1 unlinked non-held
--        `pending`/`unknown` reservation with matching provider/currency/subunits on the
--        same order, it refuses to guess, records durable `ambiguous_webhook_refund_match`
--        evidence with candidate IDs, and returns `AMBIGUOUS_REFUND_RESERVATION_MATCH`.
--   5. Same-order `provider_refund_ledger` consistency & duplicate ledger consumption:
--      - Validates status and `(currency, minor_units)` agreement whenever an `order_refunds`
--        operation links to a `(provider, gateway_refund_id)` already recorded in
--        `provider_refund_ledger` on the same order, blocking silent ledger distortion
--        (`GATEWAY_REFUND_LEDGER_CONFLICT` / `GATEWAY_REFUND_AMOUNT_MISMATCH`).
--      - Deduplication between `order_refunds` and `provider_refund_ledger` uses normalized
--        provider/gateway_refund_id matching and ignores retired/failed rows so a failed
--        reservation can never shadow a settled `provider_refund_ledger` entry.

-- ---------------------------------------------------------------------------
-- 1. Extend financial_reconciliation_records.record_type CHECK (strict superset of 0028)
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
      'held_reservation_conflict_review','gateway_refund_reference_mismatch'));
END $$;

-- ---------------------------------------------------------------------------
-- 2. Harden cross-table gateway refund ownership & immutability trigger (0028 -> 0030)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refund_gateway_id_ownership_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_other_order text;
  v_old_gw text;
BEGIN
  IF NEW.provider IS NOT NULL THEN
    NEW.provider := LOWER(trim(NEW.provider));
  END IF;
  IF NEW.gateway_refund_id IS NOT NULL THEN
    NEW.gateway_refund_id := NULLIF(trim(NEW.gateway_refund_id), '');
  END IF;

  -- Prevent silently replacing or clearing an already-assigned gateway_refund_id
  -- on order_refunds (retiring a duplicate via status = 'merged' remains legal).
  IF TG_TABLE_NAME = 'order_refunds' AND TG_OP = 'UPDATE' THEN
    v_old_gw := NULLIF(trim(COALESCE(OLD.gateway_refund_id, '')), '');
    IF v_old_gw IS NOT NULL
       AND NEW.status <> 'merged'
       AND NEW.gateway_refund_id IS DISTINCT FROM v_old_gw THEN
      RAISE EXCEPTION 'order_refunds.gateway_refund_id is immutable once assigned (row %, existing %, attempted %)',
        OLD.id, v_old_gw, COALESCE(NEW.gateway_refund_id, '<NULL>')
        USING ERRCODE = '23514', CONSTRAINT = 'order_refunds_gateway_id_immutable';
    END IF;
  END IF;

  IF NEW.gateway_refund_id IS NULL OR NEW.provider IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'order_refunds' AND NEW.status = 'merged' THEN
    RETURN NEW; -- retired link rows do not own a gateway id (matches partial unique index)
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gateway_refund:' || NEW.provider || ':' || NEW.gateway_refund_id));

  IF TG_TABLE_NAME = 'order_refunds' THEN
    -- Block duplicate non-merged order_refunds rows (same-order or cross-order) even across case/whitespace variants
    SELECT r.order_number INTO v_other_order
    FROM public.order_refunds r
    WHERE LOWER(trim(r.provider)) = NEW.provider
      AND trim(r.gateway_refund_id) = NEW.gateway_refund_id
      AND r.status <> 'merged'
      AND r.id IS DISTINCT FROM NEW.id
    LIMIT 1;

    IF v_other_order IS NOT NULL THEN
      IF v_other_order <> NEW.order_number THEN
        RAISE EXCEPTION 'gateway refund id % / % already belongs to order % (attempted order %)',
          NEW.provider, NEW.gateway_refund_id, v_other_order, NEW.order_number
          USING ERRCODE = '23505', CONSTRAINT = 'refund_gateway_id_single_owner';
      ELSE
        RAISE EXCEPTION 'duplicate gateway refund id % / % on order %',
          NEW.provider, NEW.gateway_refund_id, NEW.order_number
          USING ERRCODE = '23505', CONSTRAINT = 'idx_order_refunds_provider_gateway_refund_unique';
      END IF;
    END IF;

    SELECT l.order_number INTO v_other_order
    FROM public.provider_refund_ledger l
    WHERE LOWER(trim(l.provider)) = NEW.provider
      AND trim(l.gateway_refund_id) = NEW.gateway_refund_id
      AND l.order_number <> NEW.order_number
    LIMIT 1;
  ELSE
    -- provider_refund_ledger: block cross-order ownership across both tables
    SELECT l.order_number INTO v_other_order
    FROM public.provider_refund_ledger l
    WHERE LOWER(trim(l.provider)) = NEW.provider
      AND trim(l.gateway_refund_id) = NEW.gateway_refund_id
      AND l.order_number <> NEW.order_number
      AND l.id IS DISTINCT FROM NEW.id
    LIMIT 1;

    IF v_other_order IS NULL THEN
      SELECT r.order_number INTO v_other_order
      FROM public.order_refunds r
      WHERE LOWER(trim(r.provider)) = NEW.provider
        AND trim(r.gateway_refund_id) = NEW.gateway_refund_id
        AND r.status <> 'merged'
        AND r.order_number <> NEW.order_number
      LIMIT 1;
    END IF;
  END IF;

  IF v_other_order IS NOT NULL THEN
    RAISE EXCEPTION 'gateway refund id % / % already belongs to order % (attempted order %)',
      NEW.provider, NEW.gateway_refund_id, v_other_order, NEW.order_number
      USING ERRCODE = '23505', CONSTRAINT = 'refund_gateway_id_single_owner';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.refund_gateway_id_ownership_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_order_refunds_gateway_owner ON public.order_refunds;
CREATE TRIGGER trg_order_refunds_gateway_owner
  BEFORE INSERT OR UPDATE OF provider, gateway_refund_id, order_number, status ON public.order_refunds
  FOR EACH ROW EXECUTE FUNCTION public.refund_gateway_id_ownership_guard();

DROP TRIGGER IF EXISTS trg_provider_refund_ledger_gateway_owner ON public.provider_refund_ledger;
CREATE TRIGGER trg_provider_refund_ledger_gateway_owner
  BEFORE INSERT OR UPDATE OF provider, gateway_refund_id, order_number ON public.provider_refund_ledger
  FOR EACH ROW EXECUTE FUNCTION public.refund_gateway_id_ownership_guard();

-- ---------------------------------------------------------------------------
-- 3. Extend hold_refund_reservation_for_review to cover Phase 8 collision types
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hold_refund_reservation_for_review(
  p_refund_id uuid, p_code text, p_owning_order text, p_owning_id uuid, p_source text, p_meta jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE
  r public.order_refunds%ROWTYPE;
  v_gw text;
  v_prov text;
  v_held boolean;
  v_rec_type text;
  v_dedup_key text;
BEGIN
  SELECT * INTO r FROM public.order_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  v_gw := NULLIF(trim(COALESCE(p_meta->>'claimedGatewayRefundId', r.gateway_refund_id, '')), '');
  v_prov := LOWER(COALESCE(NULLIF(trim(r.provider), ''), 'razorpay'));
  v_held := r.status IN ('pending', 'unknown');

  IF v_held THEN
    UPDATE public.order_refunds x SET
      status = 'unknown',
      error_message = left(
        p_code || ': gateway refund ID ' || COALESCE(v_gw, '') ||
        CASE
          WHEN p_code = 'GATEWAY_REFUND_ID_MISMATCH'
            THEN ' conflicts with existing gateway refund ID ' || COALESCE(x.gateway_refund_id, '?') || '; reservation HELD for review'
          WHEN p_code IN ('GATEWAY_REFUND_LEDGER_CONFLICT', 'GATEWAY_REFUND_AMOUNT_MISMATCH')
            THEN ' contradicts provider_refund_ledger on order ' || COALESCE(p_owning_order, x.order_number) || '; reservation HELD for review'
          ELSE ' already owned by order ' || COALESCE(p_owning_order, '?') || '; reservation HELD for review'
        END,
        500
      ),
      raw_meta = COALESCE(x.raw_meta, '{}'::jsonb) || COALESCE(p_meta, '{}'::jsonb) || jsonb_build_object(
        'conflictCode', p_code,
        'owningOrderNumber', p_owning_order,
        'owningRefundId', p_owning_id,
        'heldForReview', true,
        'heldAt', COALESCE(x.raw_meta->>'heldAt', now()::text),
        'lastConflictAt', now()
      ),
      updated_at = now()
    WHERE x.id = r.id;
  END IF;

  IF p_code = 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT' THEN
    v_rec_type := 'cross_order_refund_conflict';
    v_dedup_key := 'cross_order:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number;
  ELSIF p_code = 'GATEWAY_REFUND_ID_MISMATCH' THEN
    v_rec_type := 'gateway_refund_id_mismatch_review';
    v_dedup_key := 'gw_mismatch:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number || ':' || r.id::text;
  ELSIF p_code IN ('GATEWAY_REFUND_LEDGER_CONFLICT', 'GATEWAY_REFUND_AMOUNT_MISMATCH') THEN
    v_rec_type := 'gateway_refund_reference_mismatch';
    v_dedup_key := 'gw_ref_mismatch:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number || ':' || r.id::text;
  ELSE
    v_rec_type := 'duplicate_gateway_refund_review';
    v_dedup_key := 'dup_gw:' || v_prov || ':' || COALESCE(v_gw, '') || ':' || r.order_number || ':' || r.id::text;
  END IF;

  INSERT INTO public.financial_reconciliation_records (
    dedup_key, record_type, status, order_number, related_order_number, provider,
    gateway_refund_id, refund_id, currency, minor_units, details)
  VALUES (
    v_dedup_key,
    v_rec_type,
    'open',
    r.order_number,
    p_owning_order,
    v_prov,
    v_gw,
    r.id,
    UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), 'INR')),
    r.refund_amount_subunits,
    COALESCE(p_meta, '{}'::jsonb) || jsonb_build_object(
      'source', p_source,
      'conflictCode', p_code,
      'owningOrderNumber', p_owning_order,
      'owningRefundId', p_owning_id,
      'reservationHeld', v_held,
      'reservationReleased', false,
      'priorStatus', r.status
    )
  )
  ON CONFLICT (dedup_key) DO NOTHING;
END $f$;

REVOKE ALL ON FUNCTION public.hold_refund_reservation_for_review(uuid, text, text, uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Harden finalize_order_refund_atomic (exact signature & return type preserved)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic(
  p_refund_id uuid,
  p_order_number text,
  p_status text,
  p_gateway_refund_id text DEFAULT NULL::text,
  p_error_message text DEFAULT NULL::text,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(
  ok boolean,
  code text,
  status text,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
  v_pr_same public.provider_refund_ledger%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_currency text;
  v_refund_currency text;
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
  v_eff_sub bigint;
  v_provider text;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_existing_gw_id text;
  v_conflict_code text;
  v_owning_order text;
  v_owning_id uuid;
  v_is_held boolean := false;
BEGIN
  IF v_next_status NOT IN ('processed', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'INVALID_REFUND_FINALIZE_STATUS:%', v_next_status;
  END IF;

  -- Level 2 lock: per-order refund mutex
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  -- Level 3 lock: authoritative order row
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

  -- Level 4 lock: target order_refunds row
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

  v_provider := LOWER(COALESCE(NULLIF(trim(v_refund.provider), ''), 'razorpay'));
  v_refund_currency := UPPER(COALESCE(NULLIF(trim(v_refund.refund_currency), ''), v_order_currency));
  v_existing_gw_id := NULLIF(trim(COALESCE(v_refund.gateway_refund_id, '')), '');
  v_is_held := (
    v_refund.status = 'unknown'
    AND COALESCE(v_refund.raw_meta->>'heldForReview', 'false') = 'true'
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

  -- Phase 8 Guard 1: Protect HELD reservations from direct auto-release or mutation.
  -- Only `resolve_held_refund_reservation()` sets `mk.resolving_held_refund = 'on'`.
  IF v_is_held AND COALESCE(current_setting('mk.resolving_held_refund', true), 'off') <> 'on' THEN
    INSERT INTO public.financial_reconciliation_records (
      dedup_key, record_type, status, order_number, provider,
      gateway_refund_id, refund_id, currency, minor_units, details
    )
    VALUES (
      'held_bypass:' || v_refund.id::text || ':' || v_next_status || ':' || COALESCE(v_gw_refund_id, 'none'),
      'held_reservation_conflict_review',
      'open',
      v_order.order_number,
      v_provider,
      COALESCE(v_gw_refund_id, v_existing_gw_id),
      v_refund.id,
      v_refund_currency,
      v_refund.refund_amount_subunits,
      jsonb_build_object(
        'source', 'finalize_order_refund_atomic',
        'attemptedStatus', v_next_status,
        'attemptedGatewayRefundId', v_gw_refund_id,
        'existingGatewayRefundId', v_existing_gw_id,
        'reservationHeld', true,
        'reservationReleased', false
      )
    )
    ON CONFLICT (dedup_key) DO NOTHING;

    RETURN QUERY SELECT
      false,
      'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION'::text,
      'unknown'::text,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- Phase 8 Guard 2: Never silently overwrite or ignore a mismatched gateway_refund_id
  IF v_existing_gw_id IS NOT NULL AND v_gw_refund_id IS NOT NULL AND v_existing_gw_id <> v_gw_refund_id THEN
    PERFORM public.hold_refund_reservation_for_review(
      v_refund.id,
      'GATEWAY_REFUND_ID_MISMATCH',
      v_order.order_number,
      v_refund.id,
      'finalize_order_refund_atomic',
      jsonb_build_object(
        'claimedGatewayRefundId', v_gw_refund_id,
        'existingGatewayRefundId', v_existing_gw_id,
        'targetStatus', v_next_status
      )
    );
    RETURN QUERY SELECT
      false,
      'GATEWAY_REFUND_ID_MISMATCH'::text,
      CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_refund.status END,
      v_pre_processed_sub,
      v_prev_refunded_inr,
      v_order.payment_status;
    RETURN;
  END IF;

  -- Phase 8 Guard 3: Level 5 advisory lock + cross-table ownership & ledger consistency pre-check
  IF v_gw_refund_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('gateway_refund:' || v_provider || ':' || v_gw_refund_id));

    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE LOWER(trim(r.provider)) = v_provider
      AND trim(r.gateway_refund_id) = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;

    IF FOUND THEN
      v_owning_order := v_gw_conflict.order_number;
      v_owning_id := v_gw_conflict.id;
      v_conflict_code := CASE
        WHEN v_gw_conflict.order_number <> v_order.order_number THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
    ELSE
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE LOWER(trim(pl.provider)) = v_provider
        AND trim(pl.gateway_refund_id) = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;

      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
        v_conflict_code := 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text;
      ELSE
        -- Same-order provider_refund_ledger consistency validation
        SELECT pl.* INTO v_pr_same
        FROM public.provider_refund_ledger pl
        WHERE LOWER(trim(pl.provider)) = v_provider
          AND trim(pl.gateway_refund_id) = v_gw_refund_id
          AND pl.order_number = v_order.order_number
        LIMIT 1;

        IF FOUND THEN
          IF (v_pr_same.status = 'failed' AND v_next_status = 'processed')
             OR (v_pr_same.status = 'processed' AND v_next_status = 'failed') THEN
            v_owning_order := v_pr_same.order_number;
            v_owning_id := v_pr_same.id;
            v_conflict_code := 'GATEWAY_REFUND_LEDGER_CONFLICT'::text;
          ELSIF UPPER(trim(v_pr_same.currency)) <> v_refund_currency
             OR COALESCE(v_pr_same.minor_units, 0) <> COALESCE(v_refund.refund_amount_subunits, 0) THEN
            v_owning_order := v_pr_same.order_number;
            v_owning_id := v_pr_same.id;
            v_conflict_code := 'GATEWAY_REFUND_AMOUNT_MISMATCH'::text;
          END IF;
        END IF;
      END IF;
    END IF;

    IF v_conflict_code IS NOT NULL THEN
      PERFORM public.hold_refund_reservation_for_review(
        v_refund.id,
        v_conflict_code,
        v_owning_order,
        v_owning_id,
        'finalize_order_refund_atomic',
        jsonb_build_object(
          'claimedGatewayRefundId', v_gw_refund_id,
          'targetStatus', v_next_status
        )
      );
      RETURN QUERY SELECT
        false,
        v_conflict_code,
        CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_conflict_code END,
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

    IF v_gw_refund_id IS NOT NULL AND v_existing_gw_id IS NULL THEN
      BEGIN
        UPDATE public.order_refunds r
        SET
          gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
          raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
          updated_at = now()
        WHERE r.id = v_refund.id;
      EXCEPTION WHEN unique_violation THEN
        v_owning_order := NULL;
        v_owning_id := NULL;
        SELECT r.* INTO v_gw_conflict
        FROM public.order_refunds r
        WHERE LOWER(trim(r.provider)) = v_provider
          AND trim(r.gateway_refund_id) = v_gw_refund_id
          AND r.id <> v_refund.id
          AND r.status <> 'merged'
        LIMIT 1;
        IF FOUND THEN
          v_owning_order := v_gw_conflict.order_number;
          v_owning_id := v_gw_conflict.id;
        ELSE
          SELECT pl.* INTO v_pr_conflict
          FROM public.provider_refund_ledger pl
          WHERE LOWER(trim(pl.provider)) = v_provider
            AND trim(pl.gateway_refund_id) = v_gw_refund_id
            AND pl.order_number <> v_order.order_number
          LIMIT 1;
          IF FOUND THEN
            v_owning_order := v_pr_conflict.order_number;
            v_owning_id := v_pr_conflict.id;
          END IF;
        END IF;

        v_conflict_code := CASE
          WHEN v_owning_order IS NOT NULL AND v_owning_order <> v_order.order_number
            THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
          ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
        END;

        PERFORM public.hold_refund_reservation_for_review(
          v_refund.id,
          v_conflict_code,
          v_owning_order,
          v_owning_id,
          'finalize_order_refund_atomic_processed_unique_violation',
          jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_next_status)
        );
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
      gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
      error_message = CASE
        WHEN v_next_status = 'processed' THEN NULL
        ELSE left(COALESCE(p_error_message, r.error_message), 500)
      END,
      raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE r.id = v_refund.id;
  EXCEPTION WHEN unique_violation THEN
    v_owning_order := NULL;
    v_owning_id := NULL;
    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE LOWER(trim(r.provider)) = v_provider
      AND trim(r.gateway_refund_id) = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;
    IF FOUND THEN
      v_owning_order := v_gw_conflict.order_number;
      v_owning_id := v_gw_conflict.id;
    ELSE
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE LOWER(trim(pl.provider)) = v_provider
        AND trim(pl.gateway_refund_id) = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;
      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
      END IF;
    END IF;

    v_conflict_code := CASE
      WHEN v_owning_order IS NOT NULL AND v_owning_order <> v_order.order_number
        THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
      ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
    END;

    PERFORM public.hold_refund_reservation_for_review(
      v_refund.id,
      v_conflict_code,
      v_owning_order,
      v_owning_id,
      'finalize_order_refund_atomic_unique_violation',
      jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_next_status)
    );
    RETURN QUERY SELECT
      false,
      v_conflict_code,
      CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_conflict_code END,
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
      WHERE LOWER(trim(r.provider)) = LOWER(trim(pl.provider))
        AND trim(r.gateway_refund_id) = trim(pl.gateway_refund_id)
        AND r.status IN ('processed', 'pending', 'unknown')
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

  v_eff_sub := public.refund_effective_consumed_sub(v_next_refunded_inr, v_total_inr, v_order_total_sub, v_post_processed_sub + v_pr_post_sub);

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_eff_sub >= v_order_total_sub)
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
    v_eff_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$function$;

REVOKE ALL ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Harden record_webhook_refund_atomic (exact signature & return type preserved)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic(
  p_order_number text,
  p_provider text,
  p_gateway_refund_id text,
  p_status text,
  p_refund_currency text,
  p_refund_amount_subunits bigint,
  p_amount_inr numeric,
  p_refund_record_id uuid DEFAULT NULL::uuid,
  p_reason text DEFAULT NULL::text,
  p_error_message text DEFAULT NULL::text,
  p_raw_meta jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(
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
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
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
  v_eff_sub bigint;
  v_candidate_count integer := 0;
  v_candidate_ids uuid[] := '{}';
  v_existing_gw_id text;
BEGIN
  IF v_target_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'INVALID_WEBHOOK_REFUND_STATUS:%', v_target_status;
  END IF;

  IF v_gw_refund_id IS NULL THEN
    RETURN QUERY SELECT false, 'MISSING_GATEWAY_REFUND_ID'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Level 2 lock: per-order refund mutex
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  -- Level 3 lock: authoritative order row
  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::text, false, 0::bigint, 0::numeric, NULL::text;
    RETURN;
  END IF;

  -- Level 5 lock: global gateway refund ID mutex (normalized provider + gateway_refund_id)
  -- Acquired after L2/L3 for v_order; only v_order rows are locked afterward so zero deadlock cycle.
  PERFORM pg_advisory_xact_lock(hashtext('gateway_refund:' || v_provider || ':' || v_gw_refund_id));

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
      WHERE LOWER(trim(r.provider)) = LOWER(trim(pl.provider))
        AND trim(r.gateway_refund_id) = trim(pl.gateway_refund_id)
        AND r.status IN ('processed', 'pending', 'unknown')
    );

  v_pre_processed_sub := v_pre_processed_sub + v_pr_pre_processed_sub;
  v_pre_inflight_sub := v_pre_inflight_sub + v_pr_pre_inflight_sub;

  IF COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 AND v_order_total_sub > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_used_sub := public.refund_effective_consumed_sub(
    v_order.refunded_inr, v_order.total_inr, v_order_total_sub, v_pre_processed_sub
  ) + v_pre_inflight_sub;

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

  -- Global (provider, gateway_refund_id) ownership check across both ledgers under L5 lock
  SELECT r.id, r.order_number, r.status
  INTO v_conflict_id, v_conflict_order, v_conflict_status
  FROM public.order_refunds r
  WHERE LOWER(trim(r.provider)) = v_provider
    AND trim(r.gateway_refund_id) = v_gw_refund_id
    AND r.status <> 'merged'
  LIMIT 1;

  IF v_conflict_order IS NULL THEN
    SELECT pl.id, pl.order_number, pl.status
    INTO v_conflict_id, v_conflict_order, v_conflict_status
    FROM public.provider_refund_ledger pl
    WHERE LOWER(trim(pl.provider)) = v_provider
      AND trim(pl.gateway_refund_id) = v_gw_refund_id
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
  WHERE LOWER(trim(r.provider)) = v_provider
    AND trim(r.gateway_refund_id) = v_gw_refund_id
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

  -- Match 3: Unambiguous single unlinked non-held pending/unknown reservation matching
  -- provider, currency, and exact subunits. If >1 match exists, refuse to guess!
  IF NOT v_found AND v_subunits > 0 THEN
    SELECT COUNT(*)::integer, COALESCE(array_agg(r.id ORDER BY r.created_at ASC), '{}'::uuid[])
    INTO v_candidate_count, v_candidate_ids
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND LOWER(trim(r.provider)) = v_provider
      AND r.gateway_refund_id IS NULL
      AND r.status IN ('pending', 'unknown')
      AND COALESCE(r.raw_meta->>'heldForReview', 'false') <> 'true'
      AND UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_currency
      AND COALESCE(r.refund_amount_subunits, 0) = v_subunits;

    IF v_candidate_count = 1 THEN
      SELECT r.* INTO v_refund
      FROM public.order_refunds r
      WHERE r.id = v_candidate_ids[1]
        AND r.order_number = v_order.order_number
        AND r.status <> 'merged'
      FOR UPDATE;
      v_found := FOUND;
    ELSIF v_candidate_count > 1 THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, currency, minor_units, details
      )
      VALUES (
        'ambiguous_wh_refund:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number,
        'ambiguous_webhook_refund_match',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_currency,
        v_subunits,
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'targetStatus', v_target_status,
          'candidateCount', v_candidate_count,
          'candidateRefundIds', to_jsonb(v_candidate_ids)
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        'AMBIGUOUS_REFUND_RESERVATION_MATCH'::text,
        NULL::uuid,
        NULL::text,
        false,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;
  END IF;

  IF v_found THEN
    v_existing_gw_id := NULLIF(trim(COALESCE(v_refund.gateway_refund_id, '')), '');

    -- Phase 8 Guard: Never mutate or release a HELD reservation via webhook
    IF v_refund.status = 'unknown' AND COALESCE(v_refund.raw_meta->>'heldForReview', 'false') = 'true' THEN
      INSERT INTO public.financial_reconciliation_records (
        dedup_key, record_type, status, order_number, provider,
        gateway_refund_id, refund_id, currency, minor_units, details
      )
      VALUES (
        'held_wh:' || v_provider || ':' || v_gw_refund_id || ':' || v_refund.id::text,
        'held_reservation_conflict_review',
        'open',
        v_order.order_number,
        v_provider,
        v_gw_refund_id,
        v_refund.id,
        v_currency,
        v_subunits,
        jsonb_build_object(
          'source', 'record_webhook_refund_atomic',
          'targetStatus', v_target_status,
          'existingGatewayRefundId', v_existing_gw_id,
          'reservationHeld', true,
          'reservationReleased', false
        )
      )
      ON CONFLICT (dedup_key) DO NOTHING;

      RETURN QUERY SELECT
        false,
        'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

    -- Phase 8 Guard: Never silently attribute a different gateway_refund_id to an already-tagged refund row
    IF v_existing_gw_id IS NOT NULL AND v_existing_gw_id <> v_gw_refund_id THEN
      PERFORM public.hold_refund_reservation_for_review(
        v_refund.id,
        'GATEWAY_REFUND_ID_MISMATCH',
        v_order.order_number,
        v_refund.id,
        'record_webhook_refund_atomic',
        jsonb_build_object(
          'claimedGatewayRefundId', v_gw_refund_id,
          'existingGatewayRefundId', v_existing_gw_id,
          'targetStatus', v_target_status
        )
      );
      RETURN QUERY SELECT
        false,
        'GATEWAY_REFUND_ID_MISMATCH'::text,
        v_refund.id,
        CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_refund.status END,
        true,
        v_pre_processed_sub,
        v_prev_refunded_inr,
        v_order.payment_status;
      RETURN;
    END IF;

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

    -- Validate against any same-order provider_refund_ledger entry for this gateway_refund_id
    SELECT pl.* INTO v_existing_pr
    FROM public.provider_refund_ledger pl
    WHERE LOWER(trim(pl.provider)) = v_provider
      AND trim(pl.gateway_refund_id) = v_gw_refund_id
      AND pl.order_number = v_order.order_number
    LIMIT 1;

    IF FOUND THEN
      IF (v_existing_pr.status = 'failed' AND v_target_status = 'processed')
         OR (v_existing_pr.status = 'processed' AND v_target_status = 'failed') THEN
        PERFORM public.hold_refund_reservation_for_review(
          v_refund.id,
          'GATEWAY_REFUND_LEDGER_CONFLICT',
          v_order.order_number,
          v_existing_pr.id,
          'record_webhook_refund_atomic',
          jsonb_build_object(
            'claimedGatewayRefundId', v_gw_refund_id,
            'targetStatus', v_target_status,
            'ledgerStatus', v_existing_pr.status
          )
        );
        RETURN QUERY SELECT
          false,
          'GATEWAY_REFUND_LEDGER_CONFLICT'::text,
          v_refund.id,
          CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_refund.status END,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;

      IF v_subunits > 0 AND (
           UPPER(trim(v_existing_pr.currency)) <> v_currency
           OR COALESCE(v_existing_pr.minor_units, 0) <> v_subunits
         ) THEN
        PERFORM public.hold_refund_reservation_for_review(
          v_refund.id,
          'GATEWAY_REFUND_AMOUNT_MISMATCH',
          v_order.order_number,
          v_existing_pr.id,
          'record_webhook_refund_atomic',
          jsonb_build_object(
            'claimedGatewayRefundId', v_gw_refund_id,
            'ledgerMinorUnits', v_existing_pr.minor_units,
            'webhookMinorUnits', v_subunits,
            'ledgerCurrency', v_existing_pr.currency,
            'webhookCurrency', v_currency
          )
        );
        RETURN QUERY SELECT
          false,
          'GATEWAY_REFUND_AMOUNT_MISMATCH'::text,
          v_refund.id,
          CASE WHEN v_refund.status IN ('pending', 'unknown') THEN 'unknown'::text ELSE v_refund.status END,
          true,
          v_pre_processed_sub,
          v_prev_refunded_inr,
          v_order.payment_status;
        RETURN;
      END IF;
    END IF;

    -- Prevent re-activating a non-in-flight row to processed if effective balance + subunits > total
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
      AND v_existing_gw_id IS NOT DISTINCT FROM v_gw_refund_id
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
      v_conflict_id := NULL;
      v_conflict_order := NULL;
      v_conflict_status := NULL;

      SELECT r.id, r.order_number, r.status
      INTO v_conflict_id, v_conflict_order, v_conflict_status
      FROM public.order_refunds r
      WHERE LOWER(trim(r.provider)) = v_provider
        AND trim(r.gateway_refund_id) = v_gw_refund_id
        AND r.id <> v_refund.id
        AND r.status <> 'merged'
      LIMIT 1;

      IF v_conflict_order IS NULL THEN
        SELECT pl.id, pl.order_number, pl.status
        INTO v_conflict_id, v_conflict_order, v_conflict_status
        FROM public.provider_refund_ledger pl
        WHERE LOWER(trim(pl.provider)) = v_provider
          AND trim(pl.gateway_refund_id) = v_gw_refund_id
          AND pl.order_number <> v_order.order_number
        LIMIT 1;
      END IF;

      IF v_conflict_order IS NOT NULL AND v_conflict_order <> v_order.order_number THEN
        PERFORM public.hold_refund_reservation_for_review(
          v_refund.id,
          'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
          v_conflict_order,
          v_conflict_id,
          'record_webhook_refund_atomic_unique_violation',
          jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_target_status)
        );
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

      PERFORM public.hold_refund_reservation_for_review(
        v_refund.id,
        'DUPLICATE_GATEWAY_REFUND_ID',
        COALESCE(v_conflict_order, v_order.order_number),
        v_conflict_id,
        'record_webhook_refund_atomic_unique_violation',
        jsonb_build_object('claimedGatewayRefundId', v_gw_refund_id, 'targetStatus', v_target_status)
      );
      RETURN QUERY SELECT
        false,
        'DUPLICATE_GATEWAY_REFUND_ID'::text,
        COALESCE(v_conflict_id, v_refund.id),
        COALESCE(v_conflict_status, v_refund.status),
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
    WHERE LOWER(trim(pl.provider)) = v_provider
      AND trim(pl.gateway_refund_id) = v_gw_refund_id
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

      IF v_subunits > 0 AND (
           UPPER(trim(v_existing_pr.currency)) <> v_currency
           OR COALESCE(v_existing_pr.minor_units, 0) <> v_subunits
         ) THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, provider,
          gateway_refund_id, currency, minor_units, details
        )
        VALUES (
          'gw_ref_mismatch:' || v_provider || ':' || v_gw_refund_id || ':' || v_order.order_number || ':' || v_existing_pr.id::text,
          'gateway_refund_reference_mismatch',
          'open',
          v_order.order_number,
          v_provider,
          v_gw_refund_id,
          v_currency,
          v_subunits,
          jsonb_build_object(
            'source', 'record_webhook_refund_atomic_pr_replay',
            'providerLedgerId', v_existing_pr.id,
            'ledgerMinorUnits', v_existing_pr.minor_units,
            'webhookMinorUnits', v_subunits,
            'ledgerCurrency', v_existing_pr.currency,
            'webhookCurrency', v_currency
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;

        RETURN QUERY SELECT
          false,
          'GATEWAY_REFUND_AMOUNT_MISMATCH'::text,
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
      ELSE
        -- Exact replay of an already-recorded same-order provider_refund_ledger entry:
        -- avoid duplicate ledger rows or false over-refund blocking.
        RETURN QUERY SELECT
          true,
          'UNCHANGED'::text,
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
    -- Persist in `provider_refund_ledger` (exact currency + minor units, amount_inr = 0)
    IF v_amount_inr <= 0 THEN
      BEGIN
        INSERT INTO public.provider_refund_ledger (
          order_number, provider, gateway_refund_id, currency, minor_units,
          amount_inr, status, source, raw_meta, created_at, updated_at
        )
        VALUES (
          v_order.order_number, v_provider, v_gw_refund_id, v_currency, v_subunits,
          0::numeric, v_target_status, 'webhook', COALESCE(p_raw_meta, '{}'::jsonb), now(), now()
        )
        ON CONFLICT (provider, gateway_refund_id) DO NOTHING
        RETURNING public.provider_refund_ledger.id INTO v_inserted_pr_id;
      EXCEPTION WHEN unique_violation THEN
        v_inserted_pr_id := NULL;
      END;

      IF v_inserted_pr_id IS NULL THEN
        SELECT pl.id, pl.order_number, pl.status
        INTO v_conflict_id, v_conflict_order, v_conflict_status
        FROM public.provider_refund_ledger pl
        WHERE LOWER(trim(pl.provider)) = v_provider
          AND trim(pl.gateway_refund_id) = v_gw_refund_id
        LIMIT 1;

        IF v_conflict_order IS NULL THEN
          SELECT r.id, r.order_number, r.status
          INTO v_conflict_id, v_conflict_order, v_conflict_status
          FROM public.order_refunds r
          WHERE LOWER(trim(r.provider)) = v_provider
            AND trim(r.gateway_refund_id) = v_gw_refund_id
            AND r.status <> 'merged'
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
              'source', 'record_webhook_refund_atomic_pr_conflict',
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

        v_inserted_pr_id := v_conflict_id;
      END IF;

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

    BEGIN
      INSERT INTO public.order_refunds (
        order_number, provider, gateway_refund_id, amount_inr, refund_currency,
        refund_amount_subunits, idempotency_key, reason, status, error_message,
        raw_meta, created_at, updated_at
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
    EXCEPTION WHEN unique_violation THEN
      v_inserted_id := NULL;
    END;

    IF v_inserted_id IS NULL THEN
      v_conflict_id := NULL;
      v_conflict_order := NULL;
      v_conflict_status := NULL;

      SELECT r.id, r.order_number, r.status
      INTO v_conflict_id, v_conflict_order, v_conflict_status
      FROM public.order_refunds r
      WHERE LOWER(trim(r.provider)) = v_provider
        AND trim(r.gateway_refund_id) = v_gw_refund_id
        AND r.status <> 'merged'
      LIMIT 1;

      IF v_conflict_order IS NULL THEN
        SELECT pl.id, pl.order_number, pl.status
        INTO v_conflict_id, v_conflict_order, v_conflict_status
        FROM public.provider_refund_ledger pl
        WHERE LOWER(trim(pl.provider)) = v_provider
          AND trim(pl.gateway_refund_id) = v_gw_refund_id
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
      WHERE LOWER(trim(r.provider)) = LOWER(trim(pl.provider))
        AND trim(r.gateway_refund_id) = trim(pl.gateway_refund_id)
        AND r.status IN ('processed', 'pending', 'unknown')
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

  v_eff_sub := public.refund_effective_consumed_sub(v_next_refunded_inr, v_total_inr, v_order_total_sub, v_post_processed_sub + v_pr_post_sub);

  IF v_order.payment_status = 'refunded' THEN
    v_next_payment_status := 'refunded';
  ELSIF v_post_processed_sub <= 0 AND v_pr_post_sub <= 0 AND v_next_refunded_inr <= 0 THEN
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_eff_sub >= v_order_total_sub)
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
    v_eff_sub,
    GREATEST(v_prev_refunded_inr, v_next_refunded_inr),
    v_next_payment_status;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Update resolve_held_refund_reservation (Phase 6 signature preserved verbatim)
--    - Sets transaction-local GUC `mk.resolving_held_refund = 'on'` around
--      delegation to `finalize_order_refund_atomic` (resetting safely to 'off').
--    - Normalizes provider comparisons in Step 7 & Level 5 lock key.
--    - Resolves Phase 8 held/mismatch reconciliation records in Step 9.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_held_refund_reservation(
  p_refund_id uuid,
  p_action text,
  p_notes text,
  p_actor_user_id uuid,
  p_gateway_refund_id text DEFAULT NULL,
  p_raw_meta jsonb DEFAULT '{}'::jsonb,
  p_idempotency_key text DEFAULT NULL
)
RETURNS TABLE(
  ok boolean,
  code text,
  refund_id uuid,
  order_number text,
  refund_status text,
  action text,
  gateway_refund_id text,
  idempotent_replay boolean,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr numeric,
  order_payment_status text,
  audit_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_actor_role text;
  v_action text := LOWER(trim(COALESCE(p_action, '')));
  v_notes text := trim(COALESCE(p_notes, ''));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_idem_key text := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_meta jsonb := COALESCE(p_raw_meta, '{}'::jsonb);

  v_order_number text;
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_prior_audit public.refund_reservation_resolution_audit%ROWTYPE;
  v_idem_other public.refund_reservation_resolution_audit%ROWTYPE;
  v_gw_conflict public.order_refunds%ROWTYPE;
  v_pr_conflict public.provider_refund_ledger%ROWTYPE;
  v_pr_same public.provider_refund_ledger%ROWTYPE;
  v_fin record;

  v_provider text;
  v_legacy_action text;
  v_conflict_code text;
  v_owning_order text;
  v_owning_id uuid;
  v_res jsonb;
  v_resolved_recon_ids uuid[] := '{}';
  v_audit_id uuid;

  v_order_currency text;
  v_order_total_sub bigint;
  v_total_inr numeric(12, 2);
  v_refunded_inr numeric(12, 2);
  v_processed_sub bigint := 0;
  v_pr_processed_sub bigint := 0;
  v_eff_sub bigint := 0;
BEGIN
  -- Step 1: Database-enforced admin authorization (fail closed before lookup)
  v_actor_role := public.resolve_authorized_refund_admin_role(p_actor_user_id);
  IF v_actor_role IS NULL THEN
    RETURN QUERY SELECT
      false, 'UNAUTHORIZED_ACTOR'::text, p_refund_id, NULL::text, NULL::text,
      NULLIF(v_action, ''), v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- Step 2: Strict input validation
  IF v_action NOT IN ('release', 'confirm_processed') THEN
    RETURN QUERY SELECT
      false, 'INVALID_ACTION'::text, p_refund_id, NULL::text, NULL::text,
      NULLIF(v_action, ''), v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_notes = '' THEN
    RETURN QUERY SELECT
      false, 'NOTES_REQUIRED'::text, p_refund_id, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_idem_key IS NOT NULL THEN
    IF length(v_idem_key) > 128 OR v_idem_key ~ '[[:cntrl:]]' THEN
      RETURN QUERY SELECT
        false, 'INVALID_IDEMPOTENCY_KEY'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  IF v_action = 'release' THEN
    IF v_gw_refund_id IS NOT NULL THEN
      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  ELSE
    IF v_gw_refund_id IS NULL THEN
      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_REQUIRED'::text, p_refund_id, NULL::text, NULL::text,
        v_action, NULL::text, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
    IF length(v_gw_refund_id) < 3 OR length(v_gw_refund_id) > 255
       OR v_gw_refund_id ~ '[[:space:][:cntrl:]]' THEN
      RETURN QUERY SELECT
        false, 'INVALID_GATEWAY_REFUND_ID'::text, p_refund_id, NULL::text, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  IF p_refund_id IS NULL THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, NULL::uuid, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- Step 3: Level 1 lock on idempotency_key (if provided) + cross-refund guard
  IF v_idem_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('refund_res_idem:' || v_idem_key));

    SELECT a.* INTO v_idem_other
    FROM public.refund_reservation_resolution_audit a
    WHERE a.idempotency_key = v_idem_key
      AND a.outcome = 'resolved'
      AND a.refund_id <> p_refund_id
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        false, 'IDEMPOTENCY_KEY_CONFLICT'::text, p_refund_id, v_idem_other.order_number, NULL::text,
        v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, v_idem_other.id;
      RETURN;
    END IF;
  END IF;

  -- Step 4: Unlocked order lookup -> canonical Level 2 -> Level 3 -> Level 4 locks
  SELECT r.order_number
  INTO v_order_number
  FROM public.order_refunds r
  WHERE r.id = p_refund_id;

  IF NOT FOUND OR v_order_number IS NULL THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, p_refund_id, NULL::text, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || v_order_number));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = v_order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'ORDER_NOT_FOUND'::text, p_refund_id, v_order_number, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      false, 'NOT_FOUND'::text, p_refund_id, v_order.order_number, NULL::text,
      v_action, v_gw_refund_id, false, 0::bigint, 0::numeric, v_order.payment_status, NULL::uuid;
    RETURN;
  END IF;

  v_provider := LOWER(COALESCE(NULLIF(trim(v_refund.provider), ''), 'razorpay'));

  v_order_currency := UPPER(
    COALESCE(
      NULLIF(trim(v_order.provider_currency), ''),
      NULLIF(trim(v_order.payment_currency), ''),
      NULLIF(trim(v_order.currency), ''),
      'INR'
    )
  );
  v_total_inr := ROUND(GREATEST(COALESCE(v_order.total_inr, 0), 0)::numeric, 2);
  v_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT COALESCE(SUM(
    CASE
      WHEN UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency
      THEN COALESCE(r.refund_amount_subunits, 0)
      ELSE 0
    END
  ), 0)::bigint
  INTO v_processed_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  SELECT COALESCE(SUM(pl.minor_units), 0)::bigint
  INTO v_pr_processed_sub
  FROM public.provider_refund_ledger pl
  WHERE pl.order_number = v_order.order_number
    AND pl.status = 'processed'
    AND UPPER(pl.currency) = v_order_currency
    AND NOT EXISTS (
      SELECT 1 FROM public.order_refunds r
      WHERE LOWER(trim(r.provider)) = LOWER(trim(pl.provider))
        AND trim(r.gateway_refund_id) = trim(pl.gateway_refund_id)
        AND r.status IN ('processed', 'pending', 'unknown')
    );

  v_eff_sub := public.refund_effective_consumed_sub(
    v_refunded_inr, v_total_inr, v_order_total_sub, v_processed_sub + v_pr_processed_sub
  );

  -- Step 5: Idempotent retry vs. conflicting retry detection
  SELECT a.* INTO v_prior_audit
  FROM public.refund_reservation_resolution_audit a
  WHERE a.refund_id = v_refund.id
    AND a.outcome = 'resolved'
  LIMIT 1;

  IF FOUND THEN
    IF v_prior_audit.action = v_action
       AND v_prior_audit.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
       AND v_prior_audit.idempotency_key IS NOT DISTINCT FROM v_idem_key THEN
      RETURN QUERY SELECT
        true, 'ALREADY_RESOLVED'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_prior_audit.action, v_refund.gateway_refund_id,
        true, v_eff_sub, v_refunded_inr, v_order.payment_status, v_prior_audit.id;
      RETURN;
    END IF;

    INSERT INTO public.refund_reservation_resolution_audit (
      refund_id, order_number, provider, idempotency_key, action,
      outcome, outcome_code, actor_user_id, actor_role,
      prior_status, new_status, gateway_refund_id, notes, raw_meta
    )
    VALUES (
      v_refund.id, v_order.order_number, v_provider,
      v_idem_key, v_action, 'rejected', 'RESOLUTION_CONFLICT',
      p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
      v_gw_refund_id, left(v_notes, 1000),
      v_meta || jsonb_build_object(
        'priorResolutionAuditId', v_prior_audit.id,
        'priorAction', v_prior_audit.action,
        'priorGatewayRefundId', v_prior_audit.gateway_refund_id,
        'priorIdempotencyKey', v_prior_audit.idempotency_key
      )
    )
    RETURNING id INTO v_audit_id;

    RETURN QUERY SELECT
      false, 'RESOLUTION_CONFLICT'::text, v_refund.id, v_order.order_number,
      v_refund.status, v_action, v_refund.gateway_refund_id,
      false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
    RETURN;
  END IF;

  -- Legacy 0027 resolution compatibility
  IF COALESCE(v_refund.raw_meta->>'heldForReview', 'false') = 'false'
     AND (v_refund.raw_meta ? 'resolution')
     AND v_refund.status IN ('failed', 'processed') THEN
    v_legacy_action := LOWER(trim(COALESCE(v_refund.raw_meta->'resolution'->>'action', '')));
    IF v_legacy_action IN ('release', 'confirm_processed') THEN
      IF v_legacy_action = v_action
         AND v_refund.gateway_refund_id IS NOT DISTINCT FROM v_gw_refund_id
         AND v_idem_key IS NULL THEN
        RETURN QUERY SELECT
          true, 'ALREADY_RESOLVED'::text, v_refund.id, v_order.order_number,
          v_refund.status, v_legacy_action, v_refund.gateway_refund_id,
          true, v_eff_sub, v_refunded_inr, v_order.payment_status, NULL::uuid;
        RETURN;
      END IF;

      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, v_provider,
        v_idem_key, v_action, 'rejected', 'RESOLUTION_CONFLICT',
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object(
          'legacyResolution', v_refund.raw_meta->'resolution',
          'priorGatewayRefundId', v_refund.gateway_refund_id
        )
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, 'RESOLUTION_CONFLICT'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;
  END IF;

  -- Step 6: Verify reservation is genuinely HELD for review
  IF v_refund.status <> 'unknown'
     OR COALESCE(v_refund.raw_meta->>'heldForReview', 'false') <> 'true' THEN
    RETURN QUERY SELECT
      false, 'NOT_HELD'::text, v_refund.id, v_order.order_number,
      v_refund.status, v_action, v_refund.gateway_refund_id,
      false, v_eff_sub, v_refunded_inr, v_order.payment_status, NULL::uuid;
    RETURN;
  END IF;

  -- Step 7: Gateway refund-ID ownership validation (confirm_processed)
  IF v_action = 'confirm_processed' THEN
    IF NULLIF(trim(COALESCE(v_refund.gateway_refund_id, '')), '') IS NOT NULL
       AND trim(v_refund.gateway_refund_id) <> v_gw_refund_id THEN
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, v_provider,
        v_idem_key, v_action, 'rejected', 'GATEWAY_REFUND_ID_MISMATCH',
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object('existingGatewayRefundId', v_refund.gateway_refund_id)
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, 'GATEWAY_REFUND_ID_MISMATCH'::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;

    -- Level 5 lock: canonical normalized key matching 0030 trigger/RPCs
    PERFORM pg_advisory_xact_lock(
      hashtext('gateway_refund:' || v_provider || ':' || v_gw_refund_id)
    );

    SELECT r.* INTO v_gw_conflict
    FROM public.order_refunds r
    WHERE LOWER(trim(r.provider)) = v_provider
      AND trim(r.gateway_refund_id) = v_gw_refund_id
      AND r.id <> v_refund.id
      AND r.status <> 'merged'
    LIMIT 1;

    IF FOUND THEN
      v_owning_order := v_gw_conflict.order_number;
      v_owning_id := v_gw_conflict.id;
      v_conflict_code := CASE
        WHEN v_gw_conflict.order_number <> v_order.order_number
          THEN 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text
        ELSE 'DUPLICATE_GATEWAY_REFUND_ID'::text
      END;
    ELSE
      SELECT pl.* INTO v_pr_conflict
      FROM public.provider_refund_ledger pl
      WHERE LOWER(trim(pl.provider)) = v_provider
        AND trim(pl.gateway_refund_id) = v_gw_refund_id
        AND pl.order_number <> v_order.order_number
      LIMIT 1;

      IF FOUND THEN
        v_owning_order := v_pr_conflict.order_number;
        v_owning_id := v_pr_conflict.id;
        v_conflict_code := 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT'::text;
      ELSE
        SELECT pl.* INTO v_pr_same
        FROM public.provider_refund_ledger pl
        WHERE LOWER(trim(pl.provider)) = v_provider
          AND trim(pl.gateway_refund_id) = v_gw_refund_id
          AND pl.order_number = v_order.order_number
          AND pl.status = 'failed'
        LIMIT 1;

        IF FOUND THEN
          v_owning_order := v_pr_same.order_number;
          v_owning_id := v_pr_same.id;
          v_conflict_code := 'GATEWAY_REFUND_FAILED_IN_LEDGER'::text;
        END IF;
      END IF;
    END IF;

    IF v_conflict_code IS NOT NULL THEN
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, v_provider,
        v_idem_key, v_action, 'rejected', v_conflict_code,
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object(
          'owningOrderNumber', v_owning_order,
          'owningRecordId', v_owning_id,
          'reservationHeld', true
        )
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, v_conflict_code, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;
  END IF;

  -- Step 8: Execute atomic resolution
  v_res := jsonb_build_object(
    'action', v_action,
    'actor', p_actor_user_id,
    'actorRole', v_actor_role,
    'idempotencyKey', v_idem_key,
    'notes', left(v_notes, 1000),
    'at', now()
  );

  IF v_action = 'release' THEN
    UPDATE public.order_refunds x
    SET
      status = 'failed',
      error_message = left('Released after review: ' || v_notes, 500),
      raw_meta = COALESCE(x.raw_meta, '{}'::jsonb) || v_meta
        || jsonb_build_object('heldForReview', false, 'resolution', v_res),
      updated_at = now()
    WHERE x.id = v_refund.id;

    SELECT r.* INTO v_refund FROM public.order_refunds r WHERE r.id = v_refund.id;
  ELSE
    -- Authorize finalize_order_refund_atomic for this held reservation within this transaction only
    PERFORM set_config('mk.resolving_held_refund', 'on', true);
    BEGIN
      SELECT * INTO v_fin
      FROM public.finalize_order_refund_atomic(
        v_refund.id,
        v_refund.order_number,
        'processed',
        v_gw_refund_id,
        NULL,
        v_meta || jsonb_build_object('heldForReview', false, 'resolution', v_res)
      );
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('mk.resolving_held_refund', 'off', true);
      RAISE;
    END;
    PERFORM set_config('mk.resolving_held_refund', 'off', true);

    IF NOT COALESCE(v_fin.ok, false) THEN
      INSERT INTO public.refund_reservation_resolution_audit (
        refund_id, order_number, provider, idempotency_key, action,
        outcome, outcome_code, actor_user_id, actor_role,
        prior_status, new_status, gateway_refund_id, notes, raw_meta
      )
      VALUES (
        v_refund.id, v_order.order_number, v_provider,
        v_idem_key, v_action, 'rejected', COALESCE(v_fin.code, 'FINALIZE_FAILED'),
        p_actor_user_id, v_actor_role, v_refund.status, v_refund.status,
        v_gw_refund_id, left(v_notes, 1000),
        v_meta || jsonb_build_object('finalizeCode', v_fin.code, 'finalizeStatus', v_fin.status)
      )
      RETURNING id INTO v_audit_id;

      RETURN QUERY SELECT
        false, COALESCE(v_fin.code, 'FINALIZE_FAILED')::text, v_refund.id, v_order.order_number,
        v_refund.status, v_action, v_refund.gateway_refund_id,
        false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
      RETURN;
    END IF;

    SELECT o.* INTO v_order FROM public.orders o WHERE o.id = v_order.id;
    SELECT r.* INTO v_refund FROM public.order_refunds r WHERE r.id = v_refund.id;
    v_eff_sub := COALESCE(v_fin.cumulative_refunded_subunits, v_eff_sub);
    v_refunded_inr := ROUND(GREATEST(COALESCE(v_order.refunded_inr, 0), 0)::numeric, 2);
  END IF;

  -- Step 9: Resolve matching open/acknowledged reconciliation records
  WITH resolved_recs AS (
    UPDATE public.financial_reconciliation_records fr
    SET
      status = 'resolved',
      resolved_at = now(),
      resolved_by = p_actor_user_id,
      resolution_notes = left(v_action || ' (' || v_actor_role || '): ' || v_notes, 1000),
      updated_at = now()
    WHERE fr.refund_id = v_refund.id
      AND fr.status IN ('open', 'acknowledged')
      AND fr.record_type IN (
        'cross_order_refund_conflict',
        'duplicate_gateway_refund_review',
        'gateway_refund_id_mismatch_review',
        'held_reservation_conflict_review',
        'gateway_refund_reference_mismatch'
      )
    RETURNING fr.id
  )
  SELECT COALESCE(array_agg(id ORDER BY id), '{}'::uuid[])
  INTO v_resolved_recon_ids
  FROM resolved_recs;

  -- Step 10: Append immutable audit record for completed resolution
  INSERT INTO public.refund_reservation_resolution_audit (
    refund_id, order_number, provider, idempotency_key, action,
    outcome, outcome_code, actor_user_id, actor_role,
    prior_status, new_status, gateway_refund_id, notes,
    reconciliation_record_ids, raw_meta
  )
  VALUES (
    v_refund.id, v_order.order_number, v_provider,
    v_idem_key, v_action, 'resolved', 'RESOLVED',
    p_actor_user_id, v_actor_role, 'unknown', v_refund.status,
    v_refund.gateway_refund_id, left(v_notes, 1000),
    v_resolved_recon_ids,
    v_meta || jsonb_build_object(
      'cumulativeRefundedSubunits', v_eff_sub,
      'cumulativeRefundedInr', v_refunded_inr,
      'orderPaymentStatus', v_order.payment_status
    )
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY SELECT
    true, 'RESOLVED'::text, v_refund.id, v_order.order_number,
    v_refund.status, v_action, v_refund.gateway_refund_id,
    false, v_eff_sub, v_refunded_inr, v_order.payment_status, v_audit_id;
END;
$f$;

REVOKE ALL ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_held_refund_reservation(uuid, text, text, uuid, text, jsonb, text)
  TO service_role;
