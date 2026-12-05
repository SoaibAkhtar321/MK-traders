-- =============================================================================
-- MK TRADERS — Migration 0017: Durable Refund Lifecycle, Partial/Idempotent
-- Return Inspection, Unresolved Webhook Deferral, & Per-Device Push Deliveries
-- =============================================================================
-- Forward-only idempotent migration safe for BOTH:
--   1. Fresh installations applying 0001 -> 0017 sequentially.
--   2. Existing installations upgrading from 0014/0015/0016 -> 0017.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.touch_remediation_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. DURABLE REFUND TRANSACTION LIFECYCLE (`public.order_refunds`)
-- -----------------------------------------------------------------------------

ALTER TABLE public.order_refunds
  ADD COLUMN IF NOT EXISTS refund_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS refund_amount_subunits bigint,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS error_message text,
  ADD COLUMN IF NOT EXISTS raw_meta jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE public.order_refunds
SET
  refund_amount_subunits = COALESCE(refund_amount_subunits, ROUND(COALESCE(amount_inr, 0) * 100)::bigint),
  refund_currency = UPPER(COALESCE(NULLIF(trim(refund_currency), ''), 'INR')),
  updated_at = COALESCE(updated_at, created_at, now())
WHERE refund_amount_subunits IS NULL
   OR refund_currency IS NULL
   OR refund_currency <> UPPER(refund_currency);

-- Drop any legacy status check constraint on order_refunds cleanly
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
  CHECK (status IN ('pending', 'processed', 'failed', 'unknown'));

DROP TRIGGER IF EXISTS trg_order_refunds_updated_at ON public.order_refunds;
CREATE TRIGGER trg_order_refunds_updated_at
  BEFORE UPDATE ON public.order_refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_remediation_updated_at();

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_idempotency_key_unique
  ON public.order_refunds(order_number, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_provider_gateway_refund_unique
  ON public.order_refunds(provider, gateway_refund_id)
  WHERE gateway_refund_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_order_refunds_pending_unknown
  ON public.order_refunds(status, updated_at DESC)
  WHERE status IN ('pending', 'unknown');

-- Step 1 of durable refund: lock order FOR UPDATE, verify balance & currency,
-- enforce idempotency, and atomically reserve subunits via a 'pending' row.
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

  IF v_req_currency <> v_order_currency THEN
    RETURN QUERY SELECT
      false, 'REFUND_CURRENCY_MISMATCH'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, 0::bigint, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  -- Check idempotency replay before reserving additional balance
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

  -- Authoritative sum across processed, in-flight pending, and unresolved unknown refunds
  SELECT COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint
  INTO v_reserved_sub
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status IN ('processed', 'pending', 'unknown');

  IF v_reserved_sub = 0 AND COALESCE(v_order.refunded_inr, 0) > 0 AND COALESCE(v_order.total_inr, 0) > 0 THEN
    v_legacy_sub := LEAST(
      v_order_total_sub,
      ROUND((v_order.refunded_inr::numeric / v_order.total_inr::numeric) * v_order_total_sub)::bigint
    );
  END IF;

  v_effective_reserved := GREATEST(v_reserved_sub, v_legacy_sub);

  IF v_order.payment_status = 'refunded' OR (v_order_total_sub > 0 AND v_effective_reserved >= v_order_total_sub) THEN
    RETURN QUERY SELECT
      false, 'ALREADY_REFUNDED'::text, false, NULL::uuid, NULL::text, NULL::text,
      v_order_currency, 0::bigint, 0::numeric, v_effective_reserved, v_order_total_sub, v_order.payment_status;
    RETURN;
  END IF;

  IF COALESCE(p_refund_amount_subunits, 0) <= 0
     OR v_amount_inr <= 0
     OR (v_effective_reserved + p_refund_amount_subunits) > v_order_total_sub THEN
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
  RETURNING public.order_refunds.id INTO v_inserted_id;

  RETURN QUERY SELECT
    true, 'RESERVED'::text, false, v_inserted_id, 'pending'::text, NULL::text,
    v_req_currency, p_refund_amount_subunits, v_amount_inr,
    v_effective_reserved, v_order_total_sub, v_order.payment_status;
END;
$$;

-- Step 2 of durable refund: finalize reserved row ('processed' | 'failed' | 'unknown')
-- and recompute authoritative orders.refunded_inr + payment_status ONLY from processed refunds.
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
  status text,
  cumulative_refunded_subunits bigint,
  cumulative_refunded_inr integer,
  order_payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_refund public.order_refunds%ROWTYPE;
  v_next_status text := LOWER(trim(COALESCE(p_status, '')));
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_processed_inr numeric := 0;
  v_next_refunded_inr integer;
  v_next_payment_status text;
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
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
    RETURN QUERY SELECT false, NULL::text, 0::bigint, 0, NULL::text;
    RETURN;
  END IF;

  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.id = p_refund_id
    AND r.order_number = v_order.order_number
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, 0::bigint, COALESCE(v_order.refunded_inr, 0), v_order.payment_status;
    RETURN;
  END IF;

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

  v_order_total_sub := COALESCE(
    NULLIF(v_order.provider_amount_subunits, 0),
    ROUND(COALESCE(v_order.total_inr, 0) * 100)::bigint
  );

  SELECT
    COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  v_next_refunded_inr := LEAST(
    GREATEST(COALESCE(v_order.total_inr, 0), 0),
    GREATEST(0, ROUND(v_processed_inr)::integer)
  );

  IF v_processed_sub <= 0 THEN
    v_next_refunded_inr := COALESCE(v_order.refunded_inr, 0);
    v_next_payment_status := COALESCE(v_order.payment_status, 'paid');
  ELSIF (v_order_total_sub > 0 AND v_processed_sub >= v_order_total_sub)
     OR (COALESCE(v_order.total_inr, 0) > 0 AND v_next_refunded_inr >= v_order.total_inr) THEN
    v_next_payment_status := 'refunded';
  ELSE
    v_next_payment_status := 'partially_refunded';
  END IF;

  UPDATE public.orders o
  SET
    refunded_inr = v_next_refunded_inr,
    payment_status = v_next_payment_status,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN QUERY SELECT
    true,
    v_next_status,
    v_processed_sub,
    v_next_refunded_inr,
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. IDEMPOTENT & PARTIAL RETURN INSPECTION (`public.order_return_restocks`)
-- -----------------------------------------------------------------------------

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS return_restock_processed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS return_condition text;

CREATE TABLE IF NOT EXISTS public.order_return_restocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_number text NOT NULL,
  product_id text NOT NULL,
  variant_id text NOT NULL DEFAULT '',
  ordered_qty integer NOT NULL CHECK (ordered_qty >= 1),
  restocked_qty integer NOT NULL DEFAULT 0 CHECK (restocked_qty >= 0),
  damaged_qty integer NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  last_condition text CHECK (last_condition IN ('restockable', 'damaged')),
  last_reason text,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_order_return_restocks_bounds CHECK (restocked_qty + damaged_qty <= ordered_qty),
  CONSTRAINT uq_order_return_restocks_item UNIQUE (order_number, product_id, variant_id)
);

DROP TRIGGER IF EXISTS trg_order_return_restocks_updated_at ON public.order_return_restocks;
CREATE TRIGGER trg_order_return_restocks_updated_at
  BEFORE UPDATE ON public.order_return_restocks
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_remediation_updated_at();

CREATE INDEX IF NOT EXISTS idx_order_return_restocks_order_number
  ON public.order_return_restocks(order_number);

ALTER TABLE public.order_return_restocks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_return_restocks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.order_return_restocks TO service_role;

-- Backfill existing returned orders into return_restock_processed when appropriate
UPDATE public.orders
SET return_restock_processed = true
WHERE fulfillment_status = 'returned'
  AND return_restock_processed = false
  AND EXISTS (
    SELECT 1
    FROM public.stock_movements sm
    WHERE sm.reference_id = public.orders.order_number
      AND sm.movement_type IN ('return_restocked', 'damaged')
  );

DROP FUNCTION IF EXISTS public.approve_return_restock_atomic(text, text, text, uuid, text);
DROP FUNCTION IF EXISTS public.approve_return_restock_atomic(text, text, text, uuid, text, jsonb);

CREATE OR REPLACE FUNCTION public.approve_return_restock_atomic(
  p_order_number text,
  p_condition text DEFAULT 'restockable',
  p_reason text DEFAULT 'Return inspected and approved',
  p_actor_user_id uuid DEFAULT NULL,
  p_actor_role text DEFAULT 'admin',
  p_items jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_cond text := CASE
    WHEN LOWER(trim(COALESCE(p_condition, 'restockable'))) = 'damaged' THEN 'damaged'
    ELSE 'restockable'
  END;
  v_item record;
  v_req record;
  v_req_count integer := 0;
  v_restocked_add integer;
  v_damaged_add integer;
  v_existing_row public.order_return_restocks%ROWTYPE;
  v_remaining_qty integer;
  v_processed_items integer := 0;
  v_total_restocked_delta integer := 0;
  v_total_damaged_delta integer := 0;
  v_total_remaining integer := 0;
  v_item_found boolean;
  v_reason text := COALESCE(NULLIF(trim(p_reason), ''), 'Return inspected and approved');
  v_role text := COALESCE(NULLIF(trim(p_actor_role), ''), 'admin');
BEGIN
  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF COALESCE(v_order.return_restock_processed, false) THEN
    RAISE EXCEPTION 'RETURN_ALREADY_PROCESSED';
  END IF;

  -- Seed normalized item ledger rows if not yet initialized for this order
  FOR v_item IN
    SELECT
      oi.product_id,
      COALESCE(NULLIF(split_part(COALESCE(oi.variant_id, ''), '__', 1), ''), '') AS norm_vid,
      NULLIF(split_part(COALESCE(oi.variant_id, ''), '__', 1), '') AS raw_vid,
      max(COALESCE(NULLIF(oi.sku_snapshot, ''), oi.sku)) AS sku,
      sum(GREATEST(oi.quantity, 1))::integer AS ordered_qty
    FROM public.order_items oi
    WHERE oi.order_id = v_order.id
      AND oi.product_id IS NOT NULL
    GROUP BY oi.product_id, COALESCE(NULLIF(split_part(COALESCE(oi.variant_id, ''), '__', 1), ''), ''), NULLIF(split_part(COALESCE(oi.variant_id, ''), '__', 1), '')
    ORDER BY oi.product_id ASC, 2 ASC
  LOOP
    INSERT INTO public.order_return_restocks (
      order_id,
      order_number,
      product_id,
      variant_id,
      ordered_qty,
      restocked_qty,
      damaged_qty,
      created_at,
      updated_at
    )
    VALUES (
      v_order.id,
      v_order.order_number,
      v_item.product_id,
      v_item.norm_vid,
      v_item.ordered_qty,
      0,
      0,
      now(),
      now()
    )
    ON CONFLICT (order_number, product_id, variant_id) DO NOTHING;
  END LOOP;

  -- Check if caller supplied specific partial item quantities (`p_items`)
  IF p_items IS NOT NULL AND jsonb_typeof(p_items) = 'array' THEN
    v_req_count := jsonb_array_length(p_items);
  END IF;

  IF v_req_count > 0 THEN
    FOR v_req IN
      SELECT
        COALESCE(elem->>'productId', elem->>'product_id') AS pid,
        COALESCE(NULLIF(split_part(COALESCE(elem->>'variantId', elem->>'variant_id', ''), '__', 1), ''), '') AS norm_vid,
        NULLIF(split_part(COALESCE(elem->>'variantId', elem->>'variant_id', ''), '__', 1), '') AS raw_vid,
        CASE
          WHEN (elem ? 'restockedQty') OR (elem ? 'restocked_qty')
            THEN GREATEST(COALESCE((elem->>'restockedQty')::integer, (elem->>'restocked_qty')::integer, 0), 0)
          WHEN LOWER(COALESCE(elem->>'condition', v_cond)) = 'damaged' THEN 0
          ELSE GREATEST(COALESCE((elem->>'quantity')::integer, 0), 0)
        END AS req_restock,
        CASE
          WHEN (elem ? 'damagedQty') OR (elem ? 'damaged_qty')
            THEN GREATEST(COALESCE((elem->>'damagedQty')::integer, (elem->>'damaged_qty')::integer, 0), 0)
          WHEN LOWER(COALESCE(elem->>'condition', v_cond)) = 'damaged'
            THEN GREATEST(COALESCE((elem->>'quantity')::integer, 0), 0)
          ELSE 0
        END AS req_damaged
      FROM jsonb_array_elements(p_items) AS elem
      ORDER BY 1 ASC, 2 ASC
    LOOP
      v_restocked_add := COALESCE(v_req.req_restock, 0);
      v_damaged_add := COALESCE(v_req.req_damaged, 0);
      IF v_restocked_add + v_damaged_add <= 0 THEN
        CONTINUE;
      END IF;

      SELECT rr.* INTO v_existing_row
      FROM public.order_return_restocks rr
      WHERE rr.order_number = v_order.order_number
        AND rr.product_id = v_req.pid
        AND rr.variant_id = v_req.norm_vid
      FOR UPDATE;

      v_item_found := FOUND;
      IF NOT v_item_found THEN
        -- Retry matching single-variant / default variant fallback on that product_id
        SELECT rr.* INTO v_existing_row
        FROM public.order_return_restocks rr
        WHERE rr.order_number = v_order.order_number
          AND rr.product_id = v_req.pid
        ORDER BY rr.variant_id ASC
        LIMIT 1
        FOR UPDATE;
        v_item_found := FOUND;
      END IF;

      IF NOT v_item_found THEN
        RAISE EXCEPTION 'RETURN_ITEM_NOT_IN_ORDER:%', COALESCE(v_req.pid, '');
      END IF;

      v_remaining_qty := v_existing_row.ordered_qty - v_existing_row.restocked_qty - v_existing_row.damaged_qty;
      IF (v_restocked_add + v_damaged_add) > v_remaining_qty THEN
        RAISE EXCEPTION 'RETURN_QTY_EXCEEDS_REMAINING:%:%', v_existing_row.product_id, v_remaining_qty;
      END IF;

      IF v_restocked_add > 0 THEN
        PERFORM public.adjust_inventory_atomic(
          p_product_id => v_existing_row.product_id,
          p_variant_id => NULLIF(v_existing_row.variant_id, ''),
          p_sku => NULL,
          p_delta => v_restocked_add,
          p_reason => v_reason,
          p_reference_id => v_order.order_number,
          p_actor_user_id => p_actor_user_id,
          p_actor_role => v_role,
          p_movement_type => 'return_restocked'
        );
      END IF;

      IF v_damaged_add > 0 THEN
        IF NULLIF(v_existing_row.variant_id, '') IS NOT NULL THEN
          UPDATE public.inventory
          SET damaged_qty = damaged_qty + v_damaged_add,
              returned_qty = returned_qty + v_damaged_add,
              updated_at = now()
          WHERE variant_id = v_existing_row.variant_id;
        END IF;

        UPDATE public.products
        SET damaged_quantity = damaged_quantity + v_damaged_add,
            returned_quantity = returned_quantity + v_damaged_add,
            updated_at = now()
        WHERE id = v_existing_row.product_id;

        INSERT INTO public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        VALUES (
          v_existing_row.product_id,
          NULLIF(v_existing_row.variant_id, ''),
          NULL,
          0,
          NULL,
          NULL,
          v_reason,
          v_order.order_number,
          p_actor_user_id,
          v_role,
          'damaged'
        );
      END IF;

      UPDATE public.order_return_restocks rr
      SET
        restocked_qty = rr.restocked_qty + v_restocked_add,
        damaged_qty = rr.damaged_qty + v_damaged_add,
        last_condition = CASE WHEN v_damaged_add > 0 AND v_restocked_add = 0 THEN 'damaged' ELSE 'restockable' END,
        last_reason = v_reason,
        actor_user_id = COALESCE(p_actor_user_id, rr.actor_user_id),
        updated_at = now()
      WHERE rr.id = v_existing_row.id;

      v_processed_items := v_processed_items + 1;
      v_total_restocked_delta := v_total_restocked_delta + v_restocked_add;
      v_total_damaged_delta := v_total_damaged_delta + v_damaged_add;
    END LOOP;
  ELSE
    -- Full remaining return approval using uniform condition
    FOR v_existing_row IN
      SELECT rr.*
      FROM public.order_return_restocks rr
      WHERE rr.order_number = v_order.order_number
      ORDER BY rr.product_id ASC, rr.variant_id ASC
      FOR UPDATE
    LOOP
      v_remaining_qty := v_existing_row.ordered_qty - v_existing_row.restocked_qty - v_existing_row.damaged_qty;
      IF v_remaining_qty <= 0 THEN
        CONTINUE;
      END IF;

      IF v_cond = 'damaged' THEN
        IF NULLIF(v_existing_row.variant_id, '') IS NOT NULL THEN
          UPDATE public.inventory
          SET damaged_qty = damaged_qty + v_remaining_qty,
              returned_qty = returned_qty + v_remaining_qty,
              updated_at = now()
          WHERE variant_id = v_existing_row.variant_id;
        END IF;

        UPDATE public.products
        SET damaged_quantity = damaged_quantity + v_remaining_qty,
            returned_quantity = returned_quantity + v_remaining_qty,
            updated_at = now()
        WHERE id = v_existing_row.product_id;

        INSERT INTO public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        VALUES (
          v_existing_row.product_id,
          NULLIF(v_existing_row.variant_id, ''),
          NULL,
          0,
          NULL,
          NULL,
          v_reason,
          v_order.order_number,
          p_actor_user_id,
          v_role,
          'damaged'
        );

        UPDATE public.order_return_restocks rr
        SET
          damaged_qty = rr.damaged_qty + v_remaining_qty,
          last_condition = 'damaged',
          last_reason = v_reason,
          actor_user_id = COALESCE(p_actor_user_id, rr.actor_user_id),
          updated_at = now()
        WHERE rr.id = v_existing_row.id;

        v_total_damaged_delta := v_total_damaged_delta + v_remaining_qty;
      ELSE
        PERFORM public.adjust_inventory_atomic(
          p_product_id => v_existing_row.product_id,
          p_variant_id => NULLIF(v_existing_row.variant_id, ''),
          p_sku => NULL,
          p_delta => v_remaining_qty,
          p_reason => v_reason,
          p_reference_id => v_order.order_number,
          p_actor_user_id => p_actor_user_id,
          p_actor_role => v_role,
          p_movement_type => 'return_restocked'
        );

        UPDATE public.order_return_restocks rr
        SET
          restocked_qty = rr.restocked_qty + v_remaining_qty,
          last_condition = 'restockable',
          last_reason = v_reason,
          actor_user_id = COALESCE(p_actor_user_id, rr.actor_user_id),
          updated_at = now()
        WHERE rr.id = v_existing_row.id;

        v_total_restocked_delta := v_total_restocked_delta + v_remaining_qty;
      END IF;

      v_processed_items := v_processed_items + 1;
    END LOOP;
  END IF;

  IF v_processed_items = 0 THEN
    RAISE EXCEPTION 'RETURN_ALREADY_PROCESSED';
  END IF;

  SELECT COALESCE(SUM(GREATEST(0, rr.ordered_qty - rr.restocked_qty - rr.damaged_qty)), 0)::integer
  INTO v_total_remaining
  FROM public.order_return_restocks rr
  WHERE rr.order_number = v_order.order_number;

  UPDATE public.orders o
  SET
    fulfillment_status = 'returned',
    return_restock_processed = (v_total_remaining = 0),
    return_condition = v_cond,
    updated_at = now()
  WHERE o.id = v_order.id;

  RETURN jsonb_build_object(
    'ok', true,
    'processedItems', v_processed_items,
    'restockedUnits', v_total_restocked_delta,
    'damagedUnits', v_total_damaged_delta,
    'remainingQty', v_total_remaining,
    'fullyProcessed', (v_total_remaining = 0)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. UNRESOLVED WEBHOOK DEFERRAL & SAFE RECLAIM (`public.processed_webhooks`)
-- -----------------------------------------------------------------------------

ALTER TABLE public.processed_webhooks
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS order_number text;

ALTER TABLE public.processed_webhooks DROP CONSTRAINT IF EXISTS processed_webhooks_status_check;
ALTER TABLE public.processed_webhooks
  ADD CONSTRAINT processed_webhooks_status_check
  CHECK (status IN ('processing', 'processed', 'failed', 'unresolved'));

CREATE INDEX IF NOT EXISTS idx_processed_webhooks_unresolved_retry
  ON public.processed_webhooks(status, next_retry_at)
  WHERE status IN ('unresolved', 'failed');

CREATE OR REPLACE FUNCTION public.begin_webhook_processing(
  p_provider text,
  p_event_id text,
  p_event_type text DEFAULT NULL,
  p_payload jsonb DEFAULT NULL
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
  v_provider text := LOWER(trim(p_provider));
  v_event_id text := trim(p_event_id);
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

  IF v_existing.status = 'processing' AND v_existing.updated_at > now() - interval '5 minutes' THEN
    outcome := 'in_progress';
    attempt_count := v_existing.attempt_count;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Retry previously failed, unresolved, or stale processing event
  UPDATE public.processed_webhooks pw
  SET
    status = 'processing',
    event_type = COALESCE(p_event_type, pw.event_type),
    attempt_count = v_existing.attempt_count + 1,
    last_error = NULL,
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

CREATE OR REPLACE FUNCTION public.complete_webhook_processing(
  p_provider text,
  p_event_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.processed_webhooks pw
  SET
    status = 'processed',
    last_error = NULL,
    next_retry_at = NULL,
    processed_at = now(),
    resolved_at = COALESCE(pw.resolved_at, now()),
    updated_at = now()
  WHERE pw.provider = LOWER(trim(p_provider))
    AND pw.event_id = trim(p_event_id);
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
    next_retry_at = COALESCE(p_next_retry_at, now() + interval '5 minutes'),
    order_number = COALESCE(NULLIF(trim(p_order_number), ''), pw.order_number),
    processed_at = NULL,
    updated_at = now()
  WHERE pw.provider = LOWER(trim(p_provider))
    AND pw.event_id = trim(p_event_id)
    AND pw.status <> 'processed';
  RETURN FOUND;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. PER-DEVICE WEB PUSH DELIVERY TRACKING (`public.push_notification_deliveries`)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id uuid NOT NULL REFERENCES public.push_notification_outbox(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.push_subscriptions(id) ON DELETE SET NULL,
  endpoint text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'expired')),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_push_deliveries_outbox_sub UNIQUE (outbox_id, subscription_id)
);

DROP TRIGGER IF EXISTS trg_push_deliveries_updated_at ON public.push_notification_deliveries;
CREATE TRIGGER trg_push_deliveries_updated_at
  BEFORE UPDATE ON public.push_notification_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_remediation_updated_at();

CREATE INDEX IF NOT EXISTS idx_push_deliveries_outbox_status
  ON public.push_notification_deliveries(outbox_id, status);

ALTER TABLE public.push_notification_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.push_notification_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.push_notification_deliveries TO service_role;

-- -----------------------------------------------------------------------------
-- 5. STRICT EXECUTE PERMISSIONS FOR ALL NEW / UPDATED RPCs
-- -----------------------------------------------------------------------------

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

REVOKE ALL ON FUNCTION public.approve_return_restock_atomic(
  text, text, text, uuid, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_return_restock_atomic(
  text, text, text, uuid, text, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.begin_webhook_processing(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_webhook_processing(text, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.complete_webhook_processing(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_webhook_processing(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.defer_webhook_processing(
  text, text, text, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_webhook_processing(
  text, text, text, timestamptz, text
) TO service_role;
