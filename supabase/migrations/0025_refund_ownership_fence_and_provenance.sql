-- 0025: Refund ownership fence + provenance (Phase 1: F1/F2).
-- Principle: act only on positive evidence. Unknown ownership is fenced and flagged,
-- NEVER automatically corrected. This migration performs NO amount/status updates,
-- deletes nothing, and edits no historical migration.
--
-- Meaning of columns:
--   orders.refund_backfill_evaluated_at  = FENCE: 0024 backfill must not touch this order.
--                                          It is NOT a claim that the amount is correct.
--   orders.refund_amount_provenance      = who last changed refunded_inr (best evidence only).
--   'runtime_verified' and 'review_resolved' are RESERVED for future approved writers;
--   the trigger rejects attempts to assign them.
--
-- LIMITATIONS (documented, not hidden):
--   * A trigger can DETECT a stale/unknown writer (e.g. Worker updateAuthoritativeOrder, A5);
--     it cannot PREVENT it. Prevention is a separate approved phase.
--   * Without the mk_ops.pre0024_orders snapshot, 0023-era overwrites that left no
--     reconciliation record cannot be detected retroactively.
--   * 0024 re-adds financial_reconciliation_records_record_type_check with its OLD type list.
--     Rerunning 0024 after 0025 while rows of the new types exist will fail loudly at that
--     ADD CONSTRAINT (aborting 0024's transaction; no data change). It is not a silent overwrite.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS refund_amount_provenance text,
  ADD COLUMN IF NOT EXISTS refund_provenance_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_refund_amount_provenance_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_refund_amount_provenance_check
      CHECK (refund_amount_provenance IS NULL OR refund_amount_provenance IN
        ('unknown','runtime_corroborated','runtime_verified','backfill_applied','fence_unverified','review_resolved'));
  END IF;
END $$;

-- New reconciliation record types (superset of the 0024 list).
DO $$
DECLARE v_con record;
BEGIN
  FOR v_con IN
    SELECT conname FROM pg_constraint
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
      'ownership_uncertain_refund_total','refund_total_decreased_review','backfill_automatic_increase_review'));
END $$;

-- Trigger function. SECURITY DEFINER because it must write reconciliation evidence even when the
-- updating role (e.g. service_role via PostgREST) has no INSERT right on that table; fixed
-- search_path; EXECUTE revoked from everyone (triggers fire without EXECUTE privilege).
CREATE OR REPLACE FUNCTION public.orders_refund_ownership_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_amount_changed boolean := NEW.refunded_inr IS DISTINCT FROM OLD.refunded_inr;
  v_status_moved boolean;
  v_corroborated boolean := false;
BEGIN
  v_status_moved := NEW.payment_status IS DISTINCT FROM OLD.payment_status
    AND (NEW.payment_status IN ('partially_refunded','refunded') OR OLD.payment_status IN ('partially_refunded','refunded'));
  IF NOT v_amount_changed AND NOT v_status_moved THEN
    RETURN NEW;
  END IF;

  IF NEW.refund_amount_provenance IS DISTINCT FROM OLD.refund_amount_provenance
     AND NEW.refund_amount_provenance IN ('runtime_verified','review_resolved') THEN
    RAISE EXCEPTION 'refund provenance % is reserved for a future approved writer', NEW.refund_amount_provenance
      USING ERRCODE = '42501';
  END IF;

  IF NEW.refund_backfill_evaluated_at IS NULL THEN
    NEW.refund_backfill_evaluated_at := now();
  END IF;

  -- Writer explicitly declared provenance in this statement (e.g. a migration backfill): respect it.
  IF NEW.refund_amount_provenance IS DISTINCT FROM OLD.refund_amount_provenance THEN
    NEW.refund_provenance_at := COALESCE(NEW.refund_provenance_at, now());
  ELSIF v_amount_changed THEN
    -- Corroboration = a refund row for this order was written in THIS transaction (updated_at = now()).
    -- Consistent with runtime activity, NOT proof of ownership.
    SELECT EXISTS (SELECT 1 FROM public.order_refunds r WHERE r.order_number = NEW.order_number AND r.updated_at = now())
        OR EXISTS (SELECT 1 FROM public.provider_refund_ledger l WHERE l.order_number = NEW.order_number AND l.updated_at = now())
      INTO v_corroborated;
    NEW.refund_amount_provenance := CASE WHEN v_corroborated THEN 'runtime_corroborated' ELSE 'unknown' END;
    NEW.refund_provenance_at := now();
  ELSIF NEW.refund_amount_provenance IS NULL THEN
    NEW.refund_amount_provenance := 'unknown';
    NEW.refund_provenance_at := now();
  END IF;

  IF v_amount_changed AND NEW.refunded_inr < OLD.refunded_inr THEN
    INSERT INTO public.financial_reconciliation_records
      (dedup_key, record_type, status, order_number, expected_inr, observed_inr, details)
    VALUES (
      'decrease_review:' || NEW.order_number || ':' || txid_current() || ':' || OLD.refunded_inr || ':' || NEW.refunded_inr,
      'refund_total_decreased_review', 'open', NEW.order_number, OLD.refunded_inr, NEW.refunded_inr,
      jsonb_build_object(
        'order_id', NEW.id, 'order_number', NEW.order_number,
        'old_refunded_inr', OLD.refunded_inr, 'new_refunded_inr', NEW.refunded_inr,
        'old_payment_status', OLD.payment_status, 'new_payment_status', NEW.payment_status,
        'new_provenance', NEW.refund_amount_provenance, 'old_provenance', OLD.refund_amount_provenance,
        'db_user', current_user, 'session_user', session_user, 'txid', txid_current(),
        'note', 'Detected only; amount was NOT altered by the trigger. Possible stale writer (A5) or manual correction.'))
    ON CONFLICT (dedup_key) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.orders_refund_ownership_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_orders_refund_ownership_guard ON public.orders;
CREATE TRIGGER trg_orders_refund_ownership_guard
  BEFORE UPDATE OF refunded_inr, payment_status, refund_amount_provenance ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_refund_ownership_guard();

-- One-time fence/evaluation for existing refund-bearing orders lacking provenance (fenced by 0024 or not).
-- Legacy case refunded_inr > 0 with NO refund rows is treated as UNCERTAIN ownership (amount preserved). No amount/status writes.
DROP TABLE IF EXISTS _r25_fence;
CREATE TEMP TABLE _r25_fence AS
WITH led AS (
  SELECT o.id, o.order_number,
    COALESCE((SELECT sum(r.amount_inr) FROM public.order_refunds r
              WHERE r.order_number = o.order_number AND r.status = 'processed'), 0)
    + COALESCE((SELECT sum(l.amount_inr) FROM public.provider_refund_ledger l
              WHERE l.order_number = o.order_number AND l.status = 'processed'), 0) AS ledger_inr,
    (EXISTS (SELECT 1 FROM public.order_refunds r WHERE r.order_number = o.order_number)
     OR EXISTS (SELECT 1 FROM public.provider_refund_ledger l WHERE l.order_number = o.order_number)) AS has_rows
  FROM public.orders o
  WHERE o.refund_backfill_evaluated_at IS NULL OR o.refund_amount_provenance IS NULL
)
SELECT o.id, o.order_number, o.refunded_inr, o.payment_status, o.total_inr, led.ledger_inr, led.has_rows,
  (o.refunded_inr > o.total_inr) AS over_refund,
  (o.refunded_inr <> led.ledger_inr) AS ledger_disagrees,
  (o.refunded_inr > 0 AND NOT led.has_rows) AS legacy_no_ledger,
  ((o.payment_status = 'refunded' AND o.refunded_inr < o.total_inr)
   OR (o.payment_status = 'partially_refunded' AND (o.refunded_inr = 0 OR o.refunded_inr >= o.total_inr))
   OR (o.payment_status IN ('pending','paid','sandbox_paid','failed','abandoned') AND o.refunded_inr > 0)) AS status_contradiction
FROM public.orders o JOIN led ON led.id = o.id
WHERE o.refunded_inr > 0 OR o.payment_status IN ('partially_refunded','refunded') OR led.has_rows;

INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, expected_inr, observed_inr, details)
SELECT 'fence_0025_uncertain:' || f.order_number, 'ownership_uncertain_refund_total', 'open', f.order_number,
  f.ledger_inr, f.refunded_inr,
  jsonb_build_object('order_id', f.id, 'orders_refunded_inr', f.refunded_inr, 'ledger_processed_inr', f.ledger_inr,
    'payment_status', f.payment_status, 'total_inr', f.total_inr, 'has_refund_rows', f.has_rows,
    'over_refund', f.over_refund, 'legacy_no_ledger', f.legacy_no_ledger, 'ledger_disagrees', f.ledger_disagrees, 'status_contradiction', f.status_contradiction,
    'note', 'Fenced by 0025 without correction. Higher amount is NOT assumed correct.')
FROM _r25_fence f
WHERE f.over_refund OR f.ledger_disagrees OR f.status_contradiction
ON CONFLICT (dedup_key) DO NOTHING;

UPDATE public.orders o
SET refund_backfill_evaluated_at = COALESCE(o.refund_backfill_evaluated_at, now()),
    refund_amount_provenance = 'fence_unverified', refund_provenance_at = now()
FROM _r25_fence f WHERE f.id = o.id AND o.refund_amount_provenance IS NULL;

-- (Orders already fenced by 0024 are evaluated above too; the fence is never re-stamped, only provenance is filled.)
-- Databases already at 0024: flag automatic increases for human review (never reverted).
-- One canonical key per order across the record path and the optional snapshot path.
DROP TABLE IF EXISTS _r25_review;
CREATE TEMP TABLE _r25_review AS
SELECT fr.order_number, jsonb_build_object('source_records', jsonb_agg(jsonb_build_object(
         'record_id', fr.id, 'record_type', fr.record_type, 'dedup_key', fr.dedup_key,
         'expected_inr', fr.expected_inr, 'observed_inr', fr.observed_inr)), 'evidence', 'reconciliation_records') AS ev
FROM public.financial_reconciliation_records fr
WHERE fr.record_type IN ('backfill_0022_payload_mismatch','backfill_refund_total_increased') AND fr.order_number IS NOT NULL
GROUP BY fr.order_number;

DO $$
BEGIN
  IF to_regclass('mk_ops.pre0024_orders') IS NOT NULL THEN
    EXECUTE $q$
      INSERT INTO _r25_review (order_number, ev)
      SELECT o.order_number, jsonb_build_object('evidence','snapshot','snapshot_refunded_inr', s.refunded_inr,
               'snapshot_payment_status', s.payment_status, 'current_refunded_inr', o.refunded_inr,
               'current_payment_status', o.payment_status)
      FROM mk_ops.pre0024_orders s JOIN public.orders o ON o.order_number = s.order_number
      WHERE (s.refunded_inr, s.payment_status) IS DISTINCT FROM (o.refunded_inr, o.payment_status)
        AND NOT EXISTS (SELECT 1 FROM _r25_review r WHERE r.order_number = o.order_number)
    $q$;
    -- orders found by both paths: attach snapshot evidence to the same single record
    EXECUTE $q$
      UPDATE _r25_review r SET ev = r.ev || jsonb_build_object('snapshot_refunded_inr', s.refunded_inr,
               'snapshot_payment_status', s.payment_status, 'current_refunded_inr', o.refunded_inr,
               'evidence_conflict', s.refunded_inr IS DISTINCT FROM
                 (SELECT min(fr.observed_inr) FROM public.financial_reconciliation_records fr
                  WHERE fr.order_number = s.order_number
                    AND fr.record_type IN ('backfill_0022_payload_mismatch','backfill_refund_total_increased')))
      FROM mk_ops.pre0024_orders s JOIN public.orders o ON o.order_number = s.order_number
      WHERE s.order_number = r.order_number AND r.ev ->> 'evidence' = 'reconciliation_records'
    $q$;
  END IF;
END $$;

INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, details)
SELECT 'review_0024_increase:' || r.order_number, 'backfill_automatic_increase_review', 'open', r.order_number,
  r.ev || jsonb_build_object('note', 'Automatic increase by 0023/0024 backfill; NOT reverted. Review manually. Without a pre-0024 snapshot some 0023 overwrites cannot be detected.')
FROM _r25_review r
ON CONFLICT (dedup_key) DO NOTHING;

DROP TABLE IF EXISTS _r25_fence;
DROP TABLE IF EXISTS _r25_review;
