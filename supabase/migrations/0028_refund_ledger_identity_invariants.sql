-- 0028: Refund/ledger identity invariants (Phase 4: F6 tiny-positive ledger ownership + A2 cross-table identity).
-- Principle (same as 0025): act only on positive evidence. Existing inconsistent rows are
-- RECORDED for review, never corrected, never deleted. Historical migrations 0001-0027 are untouched.
--
-- What this migration enforces in the database (previously enforced only inside RPC bodies):
--   1. order_refunds.order_number / provider_refund_ledger.order_number reference orders(order_number)
--      (ON DELETE RESTRICT: financial history blocks deletion of its order). Added NOT VALID so legacy
--      orphans do not abort the migration; validated only if no orphan exists.
--   2. One (provider, gateway_refund_id) belongs to exactly ONE order across BOTH refund tables.
--      Serialised with a transaction-scoped advisory lock on the gateway key, so concurrent
--      transactions for different orders (which hold different per-order locks) cannot both win.
--      Same-order rows in both tables stay legal (the RPCs deliberately link them).
--   3. provider_refund_ledger identity + amount are immutable; status only moves
--      pending/unknown -> processed/failed|unknown; processed/failed are terminal.
--   4. payments.order_number must equal orders.order_number for payments.order_id
--      (the refund RPCs read payments by order_number; a mismatch makes them read the wrong payment).
--
-- NOT changed (documented, see Phase 4 report): record_webhook_refund_atomic body, Worker code,
-- stock_reservations (no FK: reservation-before-order ordering not verified), payments integer columns.
-- LIMITATION: a violation raised by these triggers aborts the calling transaction (SQLSTATE 23505/23503/23514);
-- on retry the RPC pre-checks (0026) classify the conflict and write the reconciliation record.

-- ---------------------------------------------------------------------------
-- 0. New reconciliation record types (superset of 0027 list)
-- ---------------------------------------------------------------------------
DO $$
DECLARE v_con record;
BEGIN
  FOR v_con IN SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.financial_reconciliation_records'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%record_type%'
  LOOP EXECUTE format('ALTER TABLE public.financial_reconciliation_records DROP CONSTRAINT IF EXISTS %I', v_con.conname); END LOOP;
  ALTER TABLE public.financial_reconciliation_records
    ADD CONSTRAINT financial_reconciliation_records_record_type_check CHECK (record_type IN (
      'backfill_legacy_refund_discrepancy','backfill_over_refund_discrepancy','backfill_0022_payload_mismatch',
      'backfill_refund_total_increased','backfill_status_inconsistency','ambiguous_refund_pair','linked_refund_pair',
      'cross_order_refund_conflict','tiny_positive_zero_inr_refund','tiny_positive_refund_recorded','over_refund_blocked',
      'stale_refund_unmatched','fx_rounding_residual',
      'ownership_uncertain_refund_total','refund_total_decreased_review','backfill_automatic_increase_review',
      'duplicate_gateway_refund_review',
      'orphan_refund_row','cross_order_gateway_refund_existing','payment_order_identity_mismatch'));
END $$;

-- ---------------------------------------------------------------------------
-- 1. Evidence scan of EXISTING violations (record only; no data is altered)
-- ---------------------------------------------------------------------------
INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, provider, gateway_refund_id, refund_id, currency, minor_units, details)
SELECT 'orphan_0028:order_refunds:' || r.id, 'orphan_refund_row', 'open', r.order_number, r.provider, r.gateway_refund_id, r.id,
  r.refund_currency, r.refund_amount_subunits,
  jsonb_build_object('table', 'order_refunds', 'row_id', r.id, 'status', r.status, 'amount_inr', r.amount_inr,
    'note', 'No orders row has this order_number. Row preserved; FK added NOT VALID.')
FROM public.order_refunds r
WHERE NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number = r.order_number)
ON CONFLICT (dedup_key) DO NOTHING;

INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, provider, gateway_refund_id, currency, minor_units, details)
SELECT 'orphan_0028:provider_refund_ledger:' || l.id, 'orphan_refund_row', 'open', l.order_number, l.provider, l.gateway_refund_id,
  l.currency, l.minor_units,
  jsonb_build_object('table', 'provider_refund_ledger', 'row_id', l.id, 'status', l.status, 'amount_inr', l.amount_inr,
    'note', 'No orders row has this order_number. Row preserved; FK added NOT VALID.')
FROM public.provider_refund_ledger l
WHERE NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number = l.order_number)
ON CONFLICT (dedup_key) DO NOTHING;

INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, related_order_number, provider, gateway_refund_id, refund_id, currency, minor_units, details)
SELECT 'xorder_0028:' || l.provider || ':' || l.gateway_refund_id || ':' || l.id, 'cross_order_gateway_refund_existing', 'open',
  r.order_number, l.order_number, l.provider, l.gateway_refund_id, r.id, l.currency, l.minor_units,
  jsonb_build_object('order_refunds_id', r.id, 'provider_refund_ledger_id', l.id,
    'note', 'Same gateway refund id recorded for two different orders across the two refund tables. Both rows preserved.')
FROM public.provider_refund_ledger l
JOIN public.order_refunds r
  ON r.provider = l.provider AND r.gateway_refund_id = l.gateway_refund_id
 AND r.order_number <> l.order_number AND r.status <> 'merged'
ON CONFLICT (dedup_key) DO NOTHING;

INSERT INTO public.financial_reconciliation_records
  (dedup_key, record_type, status, order_number, provider, details)
SELECT 'payid_0028:' || p.id, 'payment_order_identity_mismatch', 'open', o.order_number, p.provider,
  jsonb_build_object('payment_id', p.id, 'payment_order_id', p.order_id, 'payments_order_number', p.order_number,
    'orders_order_number', o.order_number,
    'note', 'payments.order_number differs from orders.order_number for payments.order_id. Row preserved.')
FROM public.payments p
JOIN public.orders o ON o.id = p.order_id
WHERE p.order_number IS DISTINCT FROM o.order_number
ON CONFLICT (dedup_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Foreign keys to orders(order_number) (NOT VALID, validated only when clean)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_refunds_order_number_fkey') THEN
    ALTER TABLE public.order_refunds ADD CONSTRAINT order_refunds_order_number_fkey
      FOREIGN KEY (order_number) REFERENCES public.orders(order_number) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'provider_refund_ledger_order_number_fkey') THEN
    ALTER TABLE public.provider_refund_ledger ADD CONSTRAINT provider_refund_ledger_order_number_fkey
      FOREIGN KEY (order_number) REFERENCES public.orders(order_number) ON DELETE RESTRICT NOT VALID;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_refunds r WHERE NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number = r.order_number)) THEN
    ALTER TABLE public.order_refunds VALIDATE CONSTRAINT order_refunds_order_number_fkey;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.provider_refund_ledger l WHERE NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.order_number = l.order_number)) THEN
    ALTER TABLE public.provider_refund_ledger VALIDATE CONSTRAINT provider_refund_ledger_order_number_fkey;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Cross-table gateway refund ownership guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refund_gateway_id_ownership_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_other_order text;
BEGIN
  IF NEW.gateway_refund_id IS NULL OR NEW.provider IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'order_refunds' AND NEW.status = 'merged' THEN
    RETURN NEW; -- retired link rows do not own a gateway id (matches the partial unique index)
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gateway_refund:' || NEW.provider || ':' || NEW.gateway_refund_id));

  IF TG_TABLE_NAME = 'order_refunds' THEN
    SELECT l.order_number INTO v_other_order FROM public.provider_refund_ledger l
    WHERE l.provider = NEW.provider AND l.gateway_refund_id = NEW.gateway_refund_id
      AND l.order_number <> NEW.order_number LIMIT 1;
  ELSE
    -- Same-table check is REQUIRED here: the Worker/RPC inserts into this table with
    -- ON CONFLICT DO NOTHING, which would otherwise silently swallow a cross-order unique conflict
    -- (reproduced with two concurrent sessions) and report success for the losing order.
    SELECT l.order_number INTO v_other_order FROM public.provider_refund_ledger l
    WHERE l.provider = NEW.provider AND l.gateway_refund_id = NEW.gateway_refund_id
      AND l.order_number <> NEW.order_number AND l.id IS DISTINCT FROM NEW.id LIMIT 1;
    IF v_other_order IS NULL THEN
      SELECT r.order_number INTO v_other_order FROM public.order_refunds r
      WHERE r.provider = NEW.provider AND r.gateway_refund_id = NEW.gateway_refund_id
        AND r.status <> 'merged' AND r.order_number <> NEW.order_number LIMIT 1;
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
-- 4. provider_refund_ledger immutability / status lifecycle
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.provider_refund_ledger_immutability_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.order_number IS DISTINCT FROM OLD.order_number
     OR NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.gateway_refund_id IS DISTINCT FROM OLD.gateway_refund_id
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.minor_units IS DISTINCT FROM OLD.minor_units
     OR NEW.amount_inr IS DISTINCT FROM OLD.amount_inr THEN
    RAISE EXCEPTION 'provider_refund_ledger identity and amount are immutable (row %)', OLD.id
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'provider_refund_ledger status % is terminal (row %)', OLD.status, OLD.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.provider_refund_ledger_immutability_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_provider_refund_ledger_immutable ON public.provider_refund_ledger;
CREATE TRIGGER trg_provider_refund_ledger_immutable
  BEFORE UPDATE ON public.provider_refund_ledger
  FOR EACH ROW EXECUTE FUNCTION public.provider_refund_ledger_immutability_guard();

-- ---------------------------------------------------------------------------
-- 5. payments.order_id <-> payments.order_number consistency
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payments_order_identity_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_order_number text;
BEGIN
  SELECT o.order_number INTO v_order_number FROM public.orders o WHERE o.id = NEW.order_id;
  IF v_order_number IS NULL THEN
    RETURN NEW; -- FK payments_order_id_fkey reports a missing order
  END IF;
  IF NEW.order_number IS NULL THEN
    NEW.order_number := v_order_number; -- deterministic: derived from the FK target
  ELSIF NEW.order_number <> v_order_number THEN
    RAISE EXCEPTION 'payments.order_number % does not match order % (%)', NEW.order_number, NEW.order_id, v_order_number
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.payments_order_identity_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_payments_order_identity ON public.payments;
CREATE TRIGGER trg_payments_order_identity
  BEFORE INSERT OR UPDATE OF order_id, order_number ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_order_identity_guard();
