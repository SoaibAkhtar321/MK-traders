-- ============================================================================
-- MK TRADERS — MIGRATION 0037: ORDER, INVENTORY & PAYMENT RELIABILITY HARDENING
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Strictly forward-only on top of migrations 0001–0036 (no historical edits).
--   * Preserves all existing RPC signatures and return schemas.
--   * Remediates:
--     1. Non-negative stock & reserved-quantity database CHECK constraints.
--     2. Database-backed atomic idempotency for online checkout (/api/payments/create-order)
--        so retries & concurrent requests across Worker isolates produce at most 1 order
--        and 1 Razorpay gateway order, rejecting payload-hash mismatches (409).
--     3. Safe stock reservation lifecycle:
--        - `release_expired_stock_reservations()` NEVER releases reservations whose order
--          is paid/refunded OR is an un-reconciled pending online payment.
--        - `bind_stock_reservation_gateway_order()` allows atomic stock reservation BEFORE
--          creating a Razorpay order, then binding the gateway order ID cleanly.
--        - `commit_stock_reservation()` syncs `availability = 'out_of_stock'` on zero stock
--          and safely recovers late captures even if a reservation was previously expired,
--          logging `late_capture_oversell_review` if stock would otherwise go negative.
--        - `create_order_atomic()` syncs `availability = 'out_of_stock'` on zero stock.
--     4. Duplicate distinct captured payment tracking (`record_duplicate_captured_payment_atomic`)
--        recording both gateway payment IDs, never fulfilling twice, and tracking refund/
--        reconciliation status in `financial_reconciliation_records`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. EXTEND financial_reconciliation_records.record_type CHECK (strict superset of 0031)
-- ----------------------------------------------------------------------------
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
      'cross_order_payment_conflict','webhook_out_of_order_conflict','webhook_dispute_conflict',
      'duplicate_captured_payment','late_capture_oversell_review'));
END $$;

-- ----------------------------------------------------------------------------
-- 2. NON-NEGATIVE INVENTORY DATABASE CONSTRAINTS (defense-in-depth against oversell)
-- ----------------------------------------------------------------------------
UPDATE public.products
SET stock_quantity = 0
WHERE stock_quantity IS NOT NULL AND stock_quantity < 0;

UPDATE public.products
SET reserved_quantity = 0
WHERE reserved_quantity IS NOT NULL AND reserved_quantity < 0;

UPDATE public.inventory
SET reserved_qty = 0
WHERE reserved_qty IS NOT NULL AND reserved_qty < 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'products_stock_quantity_non_negative'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_stock_quantity_non_negative
      CHECK (stock_quantity IS NULL OR stock_quantity >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'products_reserved_quantity_non_negative'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_reserved_quantity_non_negative
      CHECK (reserved_quantity >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inventory'::regclass
      AND conname = 'inventory_reserved_qty_non_negative'
  ) THEN
    ALTER TABLE public.inventory
      ADD CONSTRAINT inventory_reserved_qty_non_negative
      CHECK (reserved_qty >= 0);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. DATABASE-BACKED ONLINE CHECKOUT IDEMPOTENCY TABLE & ATOMIC RPCS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.checkout_payment_idempotency (
  idempotency_key text PRIMARY KEY,
  request_hash text NOT NULL,
  order_number text,
  gateway_order_id text,
  provider text,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed')),
  response_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 hours')
);

CREATE INDEX IF NOT EXISTS idx_checkout_payment_idempotency_expires
  ON public.checkout_payment_idempotency(expires_at);

CREATE INDEX IF NOT EXISTS idx_checkout_payment_idempotency_order
  ON public.checkout_payment_idempotency(order_number)
  WHERE order_number IS NOT NULL;

ALTER TABLE public.checkout_payment_idempotency ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.checkout_payment_idempotency FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.checkout_payment_idempotency TO service_role;

CREATE OR REPLACE FUNCTION public.claim_checkout_idempotency_atomic(
  p_idempotency_key text,
  p_request_hash text,
  p_provider text DEFAULT NULL,
  p_ttl_minutes integer DEFAULT 120
)
RETURNS TABLE (
  outcome text,
  order_number text,
  gateway_order_id text,
  response_payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := trim(COALESCE(p_idempotency_key, ''));
  v_hash text := trim(COALESCE(p_request_hash, ''));
  v_provider text := NULLIF(LOWER(trim(COALESCE(p_provider, ''))), '');
  v_ttl integer := GREATEST(5, LEAST(COALESCE(p_ttl_minutes, 120), 1440));
  v_existing public.checkout_payment_idempotency%ROWTYPE;
BEGIN
  IF v_key = '' OR v_hash = '' THEN
    outcome := 'invalid';
    order_number := NULL;
    gateway_order_id := NULL;
    response_payload := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('checkout_idemp:' || v_key));

  SELECT c.* INTO v_existing
  FROM public.checkout_payment_idempotency c
  WHERE c.idempotency_key = v_key
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.checkout_payment_idempotency (
      idempotency_key,
      request_hash,
      provider,
      status,
      created_at,
      updated_at,
      expires_at
    )
    VALUES (
      v_key,
      v_hash,
      v_provider,
      'in_progress',
      now(),
      now(),
      now() + make_interval(mins => v_ttl)
    );

    outcome := 'claimed';
    order_number := NULL;
    gateway_order_id := NULL;
    response_payload := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Reject reusing an active idempotency key with a different cart / amount / currency / method
  IF v_existing.expires_at > now() AND v_existing.request_hash <> v_hash THEN
    outcome := 'conflict';
    order_number := v_existing.order_number;
    gateway_order_id := v_existing.gateway_order_id;
    response_payload := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_existing.status = 'completed' AND v_existing.expires_at > now() AND v_existing.response_payload IS NOT NULL THEN
    outcome := 'replay';
    order_number := v_existing.order_number;
    gateway_order_id := v_existing.gateway_order_id;
    response_payload := v_existing.response_payload;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_existing.status = 'in_progress' AND v_existing.updated_at > now() - interval '2 minutes' THEN
    outcome := 'in_progress';
    order_number := v_existing.order_number;
    gateway_order_id := v_existing.gateway_order_id;
    response_payload := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Re-claim expired, failed, or stale (>2m) in-progress key
  UPDATE public.checkout_payment_idempotency
  SET
    request_hash = v_hash,
    provider = COALESCE(v_provider, provider),
    status = 'in_progress',
    order_number = NULL,
    gateway_order_id = NULL,
    response_payload = NULL,
    updated_at = now(),
    expires_at = now() + make_interval(mins => v_ttl)
  WHERE idempotency_key = v_key;

  outcome := 'claimed';
  order_number := NULL;
  gateway_order_id := NULL;
  response_payload := NULL;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_checkout_idempotency_atomic(
  p_idempotency_key text,
  p_request_hash text,
  p_order_number text,
  p_gateway_order_id text,
  p_provider text,
  p_response_payload jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := trim(COALESCE(p_idempotency_key, ''));
  v_hash text := trim(COALESCE(p_request_hash, ''));
BEGIN
  IF v_key = '' OR v_hash = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('checkout_idemp:' || v_key));

  UPDATE public.checkout_payment_idempotency
  SET
    status = 'completed',
    order_number = NULLIF(trim(COALESCE(p_order_number, '')), ''),
    gateway_order_id = NULLIF(trim(COALESCE(p_gateway_order_id, '')), ''),
    provider = NULLIF(LOWER(trim(COALESCE(p_provider, ''))), ''),
    response_payload = p_response_payload,
    updated_at = now()
  WHERE idempotency_key = v_key
    AND request_hash = v_hash;

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_checkout_idempotency_atomic(
  p_idempotency_key text,
  p_request_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := trim(COALESCE(p_idempotency_key, ''));
  v_hash text := trim(COALESCE(p_request_hash, ''));
BEGIN
  IF v_key = '' OR v_hash = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('checkout_idemp:' || v_key));

  UPDATE public.checkout_payment_idempotency
  SET
    status = 'failed',
    updated_at = now()
  WHERE idempotency_key = v_key
    AND request_hash = v_hash
    AND status = 'in_progress';

  RETURN FOUND;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. SAFE STOCK RESERVATION LIFECYCLE (NEVER BLINDLY RELEASE UNRECONCILED/PAID ORDERS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bind_stock_reservation_gateway_order(
  p_order_number text,
  p_provisional_gateway_order_id text,
  p_gateway_order_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  IF NULLIF(trim(COALESCE(p_order_number, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_provisional_gateway_order_id, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p_gateway_order_id, '')), '') IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.stock_reservations
  SET
    gateway_order_id = trim(p_gateway_order_id),
    updated_at = now()
  WHERE order_number = trim(p_order_number)
    AND gateway_order_id = trim(p_provisional_gateway_order_id)
    AND status = 'reserved';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

-- NEVER blindly release an expired reservation when the associated order is already paid/refunded
-- OR is an un-reconciled pending online gateway order (payment_status = 'pending').
-- Gateway reconciliation (`reconcilePendingPayments`) MUST verify payment status with the gateway
-- first, confirm & commit if captured, or mark failed/abandoned and explicitly release if unpaid.
CREATE OR REPLACE FUNCTION public.release_expired_stock_reservations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rec record;
  v_released_count integer := 0;
  v_current_qty integer;
BEGIN
  FOR v_rec IN
    SELECT sr.*
    FROM public.stock_reservations sr
    WHERE sr.status = 'reserved'
      AND sr.expires_at < now()
      AND NOT EXISTS (
        SELECT 1
        FROM public.orders o
        WHERE o.order_number = sr.order_number
          AND (
            o.payment_status IN ('paid', 'partially_refunded', 'refunded')
            OR (
              o.payment_status = 'pending'
              AND LOWER(COALESCE(o.payment_provider, '')) IN ('razorpay', 'paypal', 'stripe', 'cashfree')
            )
          )
      )
    FOR UPDATE OF sr SKIP LOCKED
  LOOP
    IF v_rec.variant_id IS NOT NULL THEN
      UPDATE public.inventory
      SET reserved_qty = GREATEST(0, reserved_qty - v_rec.quantity),
          updated_at = now()
      WHERE variant_id = v_rec.variant_id
      RETURNING quantity_available INTO v_current_qty;
    END IF;

    UPDATE public.products
    SET reserved_quantity = GREATEST(0, reserved_quantity - v_rec.quantity),
        updated_at = now()
    WHERE id = v_rec.product_id
    RETURNING stock_quantity INTO v_current_qty;

    UPDATE public.stock_reservations
    SET status = 'expired',
        updated_at = now()
    WHERE id = v_rec.id;

    INSERT INTO public.stock_movements (
      product_id,
      variant_id,
      delta,
      previous_qty,
      new_qty,
      movement_type,
      reason,
      reference_id,
      actor_role
    )
    VALUES (
      v_rec.product_id,
      v_rec.variant_id,
      0,
      v_current_qty,
      v_current_qty,
      'reservation_expired',
      'Pending checkout reservation expired after order abandonment/failure — held stock released',
      v_rec.order_number,
      'system'
    );

    v_released_count := v_released_count + 1;
  END LOOP;

  RETURN v_released_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_stock_atomic(
  p_gateway_order_id text,
  p_order_number text,
  p_items jsonb,
  p_ttl_minutes integer DEFAULT 30
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item jsonb;
  v_product_id text;
  v_variant_id text;
  v_qty integer;
  v_available integer;
  v_reserved integer;
  v_track boolean;
  v_expires_at timestamptz := now() + make_interval(mins => GREATEST(5, LEAST(COALESCE(p_ttl_minutes, 30), 120)));
  v_count integer := 0;
BEGIN
  IF NULLIF(trim(COALESCE(p_gateway_order_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'GATEWAY_ORDER_ID_REQUIRED';
  END IF;

  -- Idempotency: if reservations already exist for this gateway_order_id, return count without double-reserving
  SELECT COUNT(*) INTO v_count
  FROM public.stock_reservations
  WHERE gateway_order_id = p_gateway_order_id
    AND status IN ('reserved', 'committed');

  IF v_count > 0 THEN
    RETURN v_count;
  END IF;

  -- Clean up ONLY safely-reconciled failed/abandoned expired reservations (never un-reconciled/paid online orders)
  PERFORM public.release_expired_stock_reservations();

  v_count := 0;

  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    v_product_id := COALESCE(v_item->>'productId', '');
    v_variant_id := split_part(COALESCE(v_item->>'variantId', ''), '__', 1);
    v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::integer, 1));

    IF v_product_id = '' THEN
      CONTINUE;
    END IF;

    IF v_variant_id <> '' THEN
      SELECT i.quantity_available, COALESCE(i.reserved_qty, 0), i.track_inventory
      INTO v_available, v_reserved, v_track
      FROM public.inventory i
      WHERE i.variant_id = v_variant_id
      FOR UPDATE;

      IF FOUND THEN
        IF v_track AND (v_available - v_reserved) < v_qty THEN
          RAISE EXCEPTION 'INSUFFICIENT_STOCK: Variant % has only % unreserved unit(s) available (requested %).',
            v_variant_id, GREATEST(0, v_available - v_reserved), v_qty;
        END IF;

        IF v_track THEN
          UPDATE public.inventory
          SET reserved_qty = reserved_qty + v_qty,
              updated_at = now()
          WHERE variant_id = v_variant_id;
        END IF;

        INSERT INTO public.stock_reservations (
          gateway_order_id, order_number, product_id, variant_id, quantity, status, expires_at
        )
        VALUES (
          p_gateway_order_id, p_order_number, v_product_id, v_variant_id, v_qty, 'reserved', v_expires_at
        );

        INSERT INTO public.stock_movements (
          product_id, variant_id, delta, previous_qty, new_qty,
          movement_type, reason, reference_id, actor_role
        )
        VALUES (
          v_product_id, v_variant_id, 0, v_available, v_available,
          'reservation', format('Checkout stock reserved (%s unit(s))', v_qty), p_order_number, 'system'
        );

        v_count := v_count + 1;
        CONTINUE;
      END IF;
    END IF;

    SELECT p.stock_quantity, COALESCE(p.reserved_quantity, 0)
    INTO v_available, v_reserved
    FROM public.products p
    WHERE p.id = v_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND: Product % does not exist.', v_product_id;
    END IF;

    IF v_available IS NOT NULL THEN
      IF (v_available - v_reserved) < v_qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % has only % unreserved unit(s) available (requested %).',
          v_product_id, GREATEST(0, v_available - v_reserved), v_qty;
      END IF;

      UPDATE public.products
      SET reserved_quantity = reserved_quantity + v_qty,
          updated_at = now()
      WHERE id = v_product_id;

      INSERT INTO public.stock_reservations (
        gateway_order_id, order_number, product_id, variant_id, quantity, status, expires_at
      )
      VALUES (
        p_gateway_order_id, p_order_number, v_product_id, NULLIF(v_variant_id, ''), v_qty, 'reserved', v_expires_at
      );

      INSERT INTO public.stock_movements (
        product_id, variant_id, delta, previous_qty, new_qty,
        movement_type, reason, reference_id, actor_role
      )
      VALUES (
        v_product_id, NULLIF(v_variant_id, ''), 0, v_available, v_available,
        'reservation', format('Checkout stock reserved (%s unit(s))', v_qty), p_order_number, 'system'
      );

      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$;

-- Commit stock reservation on payment capture.
-- Syncs `availability = 'out_of_stock'` on zero stock, prevents negative inventory, and
-- recovers safely if a late capture arrives after a reservation was previously expired/released.
CREATE OR REPLACE FUNCTION public.commit_stock_reservation(
  p_gateway_order_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rec record;
  v_committed integer := 0;
  v_already_committed integer := 0;
  v_prev_qty integer;
  v_new_qty integer;
  v_deduct_qty integer;
  v_is_late_recovery boolean := false;
BEGIN
  IF NULLIF(trim(COALESCE(p_gateway_order_id, '')), '') IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('stock_commit:' || trim(p_gateway_order_id)));

  -- Idempotency: if already committed, return 0 without double-deducting stock
  SELECT COUNT(*) INTO v_already_committed
  FROM public.stock_reservations
  WHERE gateway_order_id = trim(p_gateway_order_id)
    AND status = 'committed';

  IF v_already_committed > 0 THEN
    RETURN 0;
  END IF;

  -- Primary path: active 'reserved' rows
  FOR v_rec IN
    SELECT *
    FROM public.stock_reservations
    WHERE gateway_order_id = trim(p_gateway_order_id)
      AND status = 'reserved'
    FOR UPDATE
  LOOP
    IF v_rec.variant_id IS NOT NULL THEN
      SELECT quantity_available INTO v_prev_qty
      FROM public.inventory
      WHERE variant_id = v_rec.variant_id
      FOR UPDATE;

      IF FOUND THEN
        v_new_qty := GREATEST(0, v_prev_qty - v_rec.quantity);
        UPDATE public.inventory
        SET quantity_available = v_new_qty,
            reserved_qty = GREATEST(0, reserved_qty - v_rec.quantity),
            updated_at = now()
        WHERE variant_id = v_rec.variant_id;

        INSERT INTO public.stock_movements (
          product_id, variant_id, delta, previous_qty, new_qty,
          movement_type, reason, reference_id, actor_role
        )
        VALUES (
          v_rec.product_id, v_rec.variant_id, -(v_prev_qty - v_new_qty), v_prev_qty, v_new_qty,
          'sale', 'Order payment captured — reservation committed', v_rec.order_number, 'system'
        );

        UPDATE public.stock_reservations
        SET status = 'committed', updated_at = now()
        WHERE id = v_rec.id;

        v_committed := v_committed + 1;
        CONTINUE;
      END IF;
    END IF;

    SELECT stock_quantity INTO v_prev_qty
    FROM public.products
    WHERE id = v_rec.product_id
    FOR UPDATE;

    IF FOUND AND v_prev_qty IS NOT NULL THEN
      v_new_qty := GREATEST(0, v_prev_qty - v_rec.quantity);
      UPDATE public.products
      SET stock_quantity = v_new_qty,
          reserved_quantity = GREATEST(0, reserved_quantity - v_rec.quantity),
          in_stock = (v_new_qty > 0),
          availability = CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE availability END,
          payload = CASE
            WHEN payload IS NOT NULL THEN payload || jsonb_build_object(
              'stockQuantity', v_new_qty,
              'inStock', (v_new_qty > 0),
              'availability', CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE COALESCE(payload->>'availability', availability) END
            )
            ELSE payload
          END,
          updated_at = now()
      WHERE id = v_rec.product_id;

      INSERT INTO public.stock_movements (
        product_id, variant_id, delta, previous_qty, new_qty,
        movement_type, reason, reference_id, actor_role
      )
      VALUES (
        v_rec.product_id, v_rec.variant_id, -(v_prev_qty - v_new_qty), v_prev_qty, v_new_qty,
        'sale', 'Order payment captured — reservation committed', v_rec.order_number, 'system'
      );
    END IF;

    UPDATE public.stock_reservations
    SET status = 'committed', updated_at = now()
    WHERE id = v_rec.id;

    v_committed := v_committed + 1;
  END LOOP;

  IF v_committed > 0 THEN
    RETURN v_committed;
  END IF;

  -- Late-capture recovery path: if a reservation was previously expired/released before capture arrived,
  -- atomically deduct remaining stock (clamped at 0) and record reconciliation evidence if oversold.
  FOR v_rec IN
    SELECT *
    FROM public.stock_reservations
    WHERE gateway_order_id = trim(p_gateway_order_id)
      AND status IN ('expired', 'released')
    FOR UPDATE
  LOOP
    v_is_late_recovery := true;

    IF v_rec.variant_id IS NOT NULL THEN
      SELECT quantity_available INTO v_prev_qty
      FROM public.inventory
      WHERE variant_id = v_rec.variant_id
      FOR UPDATE;

      IF FOUND THEN
        v_deduct_qty := LEAST(v_prev_qty, v_rec.quantity);
        v_new_qty := GREATEST(0, v_prev_qty - v_rec.quantity);
        UPDATE public.inventory
        SET quantity_available = v_new_qty,
            updated_at = now()
        WHERE variant_id = v_rec.variant_id;

        INSERT INTO public.stock_movements (
          product_id, variant_id, delta, previous_qty, new_qty,
          movement_type, reason, reference_id, actor_role
        )
        VALUES (
          v_rec.product_id, v_rec.variant_id, -v_deduct_qty, v_prev_qty, v_new_qty,
          'sale', 'Late payment capture committed after reservation expiry', v_rec.order_number, 'system'
        );

        IF v_prev_qty < v_rec.quantity THEN
          INSERT INTO public.financial_reconciliation_records (
            dedup_key, record_type, status, order_number, details
          )
          VALUES (
            'late_capture_oversell:' || v_rec.order_number || ':' || v_rec.variant_id,
            'late_capture_oversell_review',
            'open',
            v_rec.order_number,
            jsonb_build_object(
              'gateway_order_id', trim(p_gateway_order_id),
              'product_id', v_rec.product_id,
              'variant_id', v_rec.variant_id,
              'requested_qty', v_rec.quantity,
              'available_at_late_capture', v_prev_qty,
              'shortfall_qty', v_rec.quantity - v_prev_qty
            )
          )
          ON CONFLICT (dedup_key) DO NOTHING;
        END IF;

        UPDATE public.stock_reservations
        SET status = 'committed', updated_at = now()
        WHERE id = v_rec.id;

        v_committed := v_committed + 1;
        CONTINUE;
      END IF;
    END IF;

    SELECT stock_quantity INTO v_prev_qty
    FROM public.products
    WHERE id = v_rec.product_id
    FOR UPDATE;

    IF FOUND AND v_prev_qty IS NOT NULL THEN
      v_deduct_qty := LEAST(v_prev_qty, v_rec.quantity);
      v_new_qty := GREATEST(0, v_prev_qty - v_rec.quantity);
      UPDATE public.products
      SET stock_quantity = v_new_qty,
          in_stock = (v_new_qty > 0),
          availability = CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE availability END,
          payload = CASE
            WHEN payload IS NOT NULL THEN payload || jsonb_build_object(
              'stockQuantity', v_new_qty,
              'inStock', (v_new_qty > 0),
              'availability', CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE COALESCE(payload->>'availability', availability) END
            )
            ELSE payload
          END,
          updated_at = now()
      WHERE id = v_rec.product_id;

      INSERT INTO public.stock_movements (
        product_id, variant_id, delta, previous_qty, new_qty,
        movement_type, reason, reference_id, actor_role
      )
      VALUES (
        v_rec.product_id, v_rec.variant_id, -v_deduct_qty, v_prev_qty, v_new_qty,
        'sale', 'Late payment capture committed after reservation expiry', v_rec.order_number, 'system'
      );

      IF v_prev_qty < v_rec.quantity THEN
        INSERT INTO public.financial_reconciliation_records (
          dedup_key, record_type, status, order_number, details
        )
        VALUES (
          'late_capture_oversell:' || v_rec.order_number || ':' || v_rec.product_id,
          'late_capture_oversell_review',
          'open',
          v_rec.order_number,
          jsonb_build_object(
            'gateway_order_id', trim(p_gateway_order_id),
            'product_id', v_rec.product_id,
            'variant_id', v_rec.variant_id,
            'requested_qty', v_rec.quantity,
            'available_at_late_capture', v_prev_qty,
            'shortfall_qty', v_rec.quantity - v_prev_qty
          )
        )
        ON CONFLICT (dedup_key) DO NOTHING;
      END IF;
    END IF;

    UPDATE public.stock_reservations
    SET status = 'committed', updated_at = now()
    WHERE id = v_rec.id;

    v_committed := v_committed + 1;
  END LOOP;

  RETURN v_committed;
END;
$$;

-- Sync availability = 'out_of_stock' in create_order_atomic (preserving exact 0015 signature)
CREATE OR REPLACE FUNCTION public.create_order_atomic(
  p_idempotency_key text,
  p_order_number text,
  p_user_id uuid,
  p_is_guest boolean,
  p_guest_token_hash text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_company_name text,
  p_gstin text,
  p_delivery_address jsonb,
  p_delivery_instructions text,
  p_currency text,
  p_shipping_method text,
  p_shipping_label text,
  p_payment_provider text,
  p_payment_status text,
  p_fulfillment_status text,
  p_subtotal_inr numeric,
  p_discount_inr numeric,
  p_promo_code text,
  p_shipping_inr numeric,
  p_tax_inr numeric,
  p_total_inr numeric,
  p_gateway_order_id text,
  p_gateway_payment_id text,
  p_payload jsonb,
  p_items jsonb,
  p_request_hash text DEFAULT NULL,
  p_inventory_mode text DEFAULT 'deduct'
)
RETURNS TABLE (
  order_id uuid,
  order_number text,
  was_duplicate boolean,
  existing_payload jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing_order_id uuid;
  v_existing_order_number text;
  v_existing_payload jsonb;
  v_existing_hash text;
  v_new_order_id uuid;
  v_item jsonb;
  v_product_id text;
  v_variant_id text;
  v_qty integer;
  v_avail integer;
  v_reserved integer;
  v_track boolean;
  v_new_qty integer;
  v_should_deduct boolean := COALESCE(LOWER(p_inventory_mode), 'deduct') = 'deduct';
BEGIN
  -- 1. Atomic idempotency check with payload-hash mismatch protection (409)
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('idemp:' || trim(p_idempotency_key)));

    SELECT io.order_id, io.order_number, io.request_hash, o.payload
      INTO v_existing_order_id, v_existing_order_number, v_existing_hash, v_existing_payload
    FROM public.idempotent_orders io
    LEFT JOIN public.orders o ON o.order_number = io.order_number
    WHERE io.idempotency_key = trim(p_idempotency_key)
    LIMIT 1;

    IF v_existing_order_number IS NOT NULL THEN
      IF p_request_hash IS NOT NULL
         AND v_existing_hash IS NOT NULL
         AND v_existing_hash <> p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Idempotency-Key was already used with different order contents.';
      END IF;

      order_id := v_existing_order_id;
      order_number := v_existing_order_number;
      was_duplicate := true;
      existing_payload := v_existing_payload;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- Clean up ONLY confirmed failed/abandoned expired reservations (never un-reconciled/paid online orders)
  PERFORM public.release_expired_stock_reservations();

  -- 2. Lock & deduct inventory atomically when inventory_mode = 'deduct'
  IF v_should_deduct THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
      v_product_id := COALESCE(v_item->>'productId', '');
      v_variant_id := split_part(COALESCE(v_item->>'variantId', ''), '__', 1);
      v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::integer, 1));

      IF v_variant_id <> '' THEN
        SELECT i.quantity_available, COALESCE(i.reserved_qty, 0), i.track_inventory
          INTO v_avail, v_reserved, v_track
        FROM public.inventory i
        WHERE i.variant_id = v_variant_id
        FOR UPDATE;

        IF FOUND AND v_track THEN
          IF (v_avail - v_reserved) < v_qty THEN
            RAISE EXCEPTION 'INSUFFICIENT_STOCK: Variant % has only % unreserved unit(s) available (requested %).',
              v_variant_id, GREATEST(0, v_avail - v_reserved), v_qty;
          END IF;

          v_new_qty := v_avail - v_qty;
          UPDATE public.inventory
          SET quantity_available = v_new_qty,
              updated_at = now()
          WHERE variant_id = v_variant_id;

          INSERT INTO public.stock_movements (
            product_id, variant_id, delta, previous_qty, new_qty,
            movement_type, reason, reference_id, actor_role
          )
          VALUES (
            NULLIF(v_product_id, ''), v_variant_id, -v_qty, v_avail, v_new_qty,
            'sale', 'Order placed — stock deducted atomically', p_order_number, 'system'
          );
          CONTINUE;
        END IF;
      END IF;

      IF v_product_id <> '' THEN
        SELECT p.stock_quantity, COALESCE(p.reserved_quantity, 0)
          INTO v_avail, v_reserved
        FROM public.products p
        WHERE p.id = v_product_id
        FOR UPDATE;

        IF FOUND AND v_avail IS NOT NULL THEN
          IF (v_avail - v_reserved) < v_qty THEN
            RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % has only % unreserved unit(s) available (requested %).',
              v_product_id, GREATEST(0, v_avail - v_reserved), v_qty;
          END IF;

          v_new_qty := v_avail - v_qty;
          UPDATE public.products
          SET stock_quantity = v_new_qty,
              in_stock = (v_new_qty > 0),
              availability = CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE availability END,
              payload = CASE
                WHEN payload IS NOT NULL THEN payload || jsonb_build_object(
                  'stockQuantity', v_new_qty,
                  'inStock', (v_new_qty > 0),
                  'availability', CASE WHEN v_new_qty = 0 THEN 'out_of_stock' ELSE COALESCE(payload->>'availability', availability) END
                )
                ELSE payload
              END,
              updated_at = now()
          WHERE id = v_product_id;

          INSERT INTO public.stock_movements (
            product_id, variant_id, delta, previous_qty, new_qty,
            movement_type, reason, reference_id, actor_role
          )
          VALUES (
            v_product_id, NULLIF(v_variant_id, ''), -v_qty, v_avail, v_new_qty,
            'sale', 'Order placed — stock deducted atomically', p_order_number, 'system'
          );
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- 3. Insert authoritative order row
  INSERT INTO public.orders (
    order_number,
    user_id,
    is_guest,
    guest_access_token_hash,
    customer_name,
    customer_email,
    customer_phone,
    company_name,
    gstin,
    delivery_address,
    delivery_instructions,
    currency,
    shipping_method,
    shipping_label,
    subtotal_inr,
    discount_inr,
    promo_code,
    shipping_inr,
    tax_inr,
    total_inr,
    payment_status,
    fulfillment_status,
    payment_provider,
    gateway_order_id,
    gateway_payment_id,
    transaction_ref,
    payload
  )
  VALUES (
    p_order_number,
    p_user_id,
    COALESCE(p_is_guest, true),
    p_guest_token_hash,
    COALESCE(p_customer_name, 'Customer'),
    COALESCE(p_customer_email, ''),
    COALESCE(p_customer_phone, 'N/A'),
    p_company_name,
    p_gstin,
    COALESCE(p_delivery_address, '{}'::jsonb),
    p_delivery_instructions,
    COALESCE(p_currency, 'INR'),
    COALESCE(p_shipping_method, 'domestic_standard'),
    COALESCE(p_shipping_label, ''),
    COALESCE(p_subtotal_inr, 0),
    COALESCE(p_discount_inr, 0),
    p_promo_code,
    p_shipping_inr,
    COALESCE(p_tax_inr, 0),
    COALESCE(p_total_inr, 0),
    COALESCE(p_payment_status, 'pending'),
    COALESCE(p_fulfillment_status, 'pending'),
    COALESCE(p_payment_provider, 'cod'),
    p_gateway_order_id,
    p_gateway_payment_id,
    p_gateway_payment_id,
    p_payload
  )
  RETURNING id INTO v_new_order_id;

  -- 4. Insert immutable order_items snapshots
  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    INSERT INTO public.order_items (
      order_id,
      product_id,
      variant_id,
      sku_snapshot,
      product_name_snapshot,
      variant_label_snapshot,
      selling_unit_snapshot,
      selected_size,
      selected_color,
      unit_price_inr_snapshot,
      quantity,
      line_total_inr_snapshot
    )
    VALUES (
      v_new_order_id,
      NULLIF(v_item->>'productId', ''),
      NULLIF(v_item->>'variantId', ''),
      COALESCE(v_item->>'sku', v_item->>'productId', 'SKU'),
      COALESCE(v_item->>'productName', 'Product'),
      COALESCE(v_item->>'variantLabel', 'Standard'),
      COALESCE(v_item->>'sellingUnit', 'unit'),
      NULLIF(v_item->>'selectedSize', ''),
      NULLIF(v_item->>'selectedColor', ''),
      COALESCE((v_item->>'unitPriceINR')::numeric, 0),
      GREATEST(1, COALESCE((v_item->>'quantity')::integer, 1)),
      COALESCE((v_item->>'lineTotalINR')::numeric,
        COALESCE((v_item->>'unitPriceINR')::numeric, 0) * GREATEST(1, COALESCE((v_item->>'quantity')::integer, 1)))
    );
  END LOOP;

  -- 5. Persist idempotency mapping with request_hash in the same atomic transaction
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    INSERT INTO public.idempotent_orders (idempotency_key, order_number, order_id, request_hash)
    VALUES (trim(p_idempotency_key), p_order_number, v_new_order_id, p_request_hash)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  order_id := v_new_order_id;
  order_number := p_order_number;
  was_duplicate := false;
  existing_payload := p_payload;
  RETURN NEXT;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. DUPLICATE DISTINCT CAPTURED PAYMENT RECORDING & RECONCILIATION RPC
--    Records a second distinct captured gateway_payment_id for an already-paid
--    order WITHOUT modifying the order's primary payment/fulfillment or deducting
--    stock twice, and persists durable reconciliation tracking for refund handling.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_duplicate_captured_payment_atomic(
  p_order_number text,
  p_provider text,
  p_duplicate_gateway_payment_id text,
  p_gateway_order_id text DEFAULT NULL,
  p_amount_subunits integer DEFAULT 0,
  p_currency text DEFAULT 'INR',
  p_source text DEFAULT 'verify',
  p_refund_status text DEFAULT 'manual_reconciliation_required',
  p_gateway_refund_id text DEFAULT NULL,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  ok boolean,
  code text,
  payment_id uuid,
  reconciliation_id uuid,
  primary_gateway_payment_id text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_number text := NULLIF(trim(COALESCE(p_order_number, '')), '');
  v_provider text := LOWER(trim(COALESCE(p_provider, '')));
  v_dup_payment_id text := NULLIF(trim(COALESCE(p_duplicate_gateway_payment_id, '')), '');
  v_gw_order_id text := NULLIF(trim(COALESCE(p_gateway_order_id, '')), '');
  v_currency text := UPPER(trim(COALESCE(NULLIF(p_currency, ''), 'INR')));
  v_order public.orders%ROWTYPE;
  v_other_order text;
  v_pay_rec record;
  v_rec_id uuid;
BEGIN
  IF v_order_number IS NULL OR v_provider = '' OR v_dup_payment_id IS NULL THEN
    RETURN QUERY SELECT false, 'INVALID_DUPLICATE_PAYMENT_ARGS'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || v_order_number));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = v_order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gateway_payment:' || v_provider || ':' || v_dup_payment_id));

  SELECT p.order_number INTO v_other_order
  FROM public.payments p
  WHERE LOWER(trim(p.provider)) = v_provider
    AND NULLIF(trim(p.gateway_payment_id), '') = v_dup_payment_id
    AND p.order_id IS DISTINCT FROM v_order.id
  LIMIT 1;

  IF FOUND THEN
    RETURN QUERY SELECT false, 'CROSS_ORDER_GATEWAY_PAYMENT_CONFLICT'::text, NULL::uuid, NULL::uuid, v_order.gateway_payment_id;
    RETURN;
  END IF;

  -- Persist the extra distinct captured payment in `public.payments` without touching `public.orders`
  SELECT * INTO v_pay_rec
  FROM public.upsert_payment_ledger(
    v_order.id,
    v_order.order_number,
    v_provider,
    COALESCE(v_gw_order_id, v_order.gateway_order_id),
    v_dup_payment_id,
    NULL,
    GREATEST(0, COALESCE(p_amount_subunits, 0)),
    v_currency,
    'captured',
    NULL,
    NULL,
    NULL,
    CASE WHEN LOWER(COALESCE(p_refund_status, '')) = 'processed' THEN GREATEST(0, COALESCE(p_amount_subunits, 0)) ELSE 0 END,
    CASE
      WHEN LOWER(COALESCE(p_refund_status, '')) = 'processed' THEN 'fully_refunded'
      WHEN LOWER(COALESCE(p_refund_status, '')) = 'pending' THEN 'initiated'
      ELSE 'none'
    END,
    jsonb_build_object(
      'duplicateCaptured', true,
      'primaryGatewayPaymentId', v_order.gateway_payment_id,
      'duplicateRefundStatus', COALESCE(p_refund_status, 'manual_reconciliation_required'),
      'duplicateGatewayRefundId', p_gateway_refund_id,
      'detectedVia', COALESCE(p_source, 'verify'),
      'detectedAt', now()
    ) || COALESCE(p_details, '{}'::jsonb)
  );

  INSERT INTO public.financial_reconciliation_records (
    dedup_key,
    record_type,
    status,
    order_number,
    provider,
    gateway_refund_id,
    currency,
    minor_units,
    details
  )
  VALUES (
    'duplicate_captured_payment:' || v_provider || ':' || v_order.order_number || ':' || v_dup_payment_id,
    'duplicate_captured_payment',
    CASE WHEN LOWER(COALESCE(p_refund_status, '')) = 'processed' THEN 'resolved' ELSE 'open' END,
    v_order.order_number,
    v_provider,
    NULLIF(trim(COALESCE(p_gateway_refund_id, '')), ''),
    v_currency,
    GREATEST(0, COALESCE(p_amount_subunits, 0)),
    jsonb_build_object(
      'primaryGatewayPaymentId', v_order.gateway_payment_id,
      'duplicateGatewayPaymentId', v_dup_payment_id,
      'gatewayOrderId', COALESCE(v_gw_order_id, v_order.gateway_order_id),
      'refundStatus', COALESCE(p_refund_status, 'manual_reconciliation_required'),
      'gatewayRefundId', NULLIF(trim(COALESCE(p_gateway_refund_id, '')), ''),
      'source', COALESCE(p_source, 'verify'),
      'recordedAt', now()
    ) || COALESCE(p_details, '{}'::jsonb)
  )
  ON CONFLICT (dedup_key) DO UPDATE
    SET
      status = CASE
        WHEN LOWER(COALESCE(p_refund_status, '')) = 'processed' THEN 'resolved'
        ELSE public.financial_reconciliation_records.status
      END,
      gateway_refund_id = COALESCE(EXCLUDED.gateway_refund_id, public.financial_reconciliation_records.gateway_refund_id),
      details = public.financial_reconciliation_records.details || EXCLUDED.details,
      updated_at = now()
  RETURNING id INTO v_rec_id;

  RETURN QUERY SELECT true, 'RECORDED'::text, v_pay_rec.payment_id, v_rec_id, v_order.gateway_payment_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. LOCK DOWN ALL NEW / UPDATED SECURITY DEFINER FUNCTIONS TO service_role ONLY
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.claim_checkout_idempotency_atomic(text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_checkout_idempotency_atomic(text, text, text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.complete_checkout_idempotency_atomic(text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_checkout_idempotency_atomic(text, text, text, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.fail_checkout_idempotency_atomic(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_checkout_idempotency_atomic(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.bind_stock_reservation_gateway_order(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_stock_reservation_gateway_order(text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.release_expired_stock_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_stock_reservations() TO service_role;

REVOKE ALL ON FUNCTION public.reserve_stock_atomic(text, text, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_stock_atomic(text, text, jsonb, integer) TO service_role;

REVOKE ALL ON FUNCTION public.commit_stock_reservation(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_stock_reservation(text) TO service_role;

REVOKE ALL ON FUNCTION public.create_order_atomic(
  text, text, uuid, boolean, text, text, text, text, text, text,
  jsonb, text, text, text, text, text, text, text, numeric, numeric,
  text, numeric, numeric, numeric, text, text, jsonb, jsonb, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(
  text, text, uuid, boolean, text, text, text, text, text, text,
  jsonb, text, text, text, text, text, text, text, numeric, numeric,
  text, numeric, numeric, numeric, text, text, jsonb, jsonb, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.record_duplicate_captured_payment_atomic(
  text, text, text, text, integer, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_duplicate_captured_payment_atomic(
  text, text, text, text, integer, text, text, text, text, jsonb
) TO service_role;
