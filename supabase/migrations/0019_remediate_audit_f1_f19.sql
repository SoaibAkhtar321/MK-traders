-- =============================================================================
-- MK TRADERS — Migration 0019: Consolidated Audit Remediation (F5, F9, F11, F12, F15, F16)
-- =============================================================================
-- Strictly forward-only, idempotent migration (preserves migrations 0001–0018 unchanged):
--   1. F5:  Protect terminal refund states ('processed', 'failed') inside
--           `public.finalize_order_refund_atomic` so stale/late calls cannot
--           downgrade processed refunds or mutate failed attempts.
--   2. F11/F12: Introduce `public.record_webhook_refund_atomic` using the shared
--           order refund advisory lock + row lock (`orders FOR UPDATE`) to
--           serialize concurrent processed & failed refund webhooks cleanly.
--   3. F9:  Harden `public.approve_return_restock_atomic` to reject cancelled,
--           unshipped, or failed-payment orders, reject negative quantities, and
--           remove unsafe arbitrary-variant `LIMIT 1` fallbacks.
--   4. F15: Fix `public.claim_due_push_outbox` stale-claim recovery so rows with
--           `attempt_count >= max_attempts` transition cleanly to terminal
--           'partial' or 'failed' instead of staying orphaned in 'pending'.
--   5. F16: Lock `public.push_subscriptions` and `public.push_notification_preferences`
--           exclusively to `service_role` (revoking direct PostgREST `authenticated`
--           table grants that bypassed Worker SSRF/rate-limit checks) and enforce
--           a defense-in-depth HTTPS endpoint CHECK constraint.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. F5: TERMINAL-STATE PROTECTED `finalize_order_refund_atomic`
-- -----------------------------------------------------------------------------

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

  -- Recompute current processed totals helper for terminal-state guard responses
  SELECT
    COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
    COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
  INTO v_processed_sub, v_processed_inr
  FROM public.order_refunds r
  WHERE r.order_number = v_order.order_number
    AND r.status = 'processed';

  -- F5 Terminal-State Protection:
  -- - 'processed' is terminal and MUST NEVER downgrade to 'failed' or 'unknown'.
  -- - 'failed' is terminal and MUST NEVER be mutated to 'processed' or 'unknown'.
  IF v_refund.status = 'processed' THEN
    IF v_next_status <> 'processed' THEN
      RETURN QUERY SELECT
        false,
        v_refund.status,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    -- Idempotent 'processed' -> 'processed' metadata/gateway_refund_id backfill
    UPDATE public.order_refunds r
    SET
      gateway_refund_id = COALESCE(r.gateway_refund_id, v_gw_refund_id),
      raw_meta = COALESCE(r.raw_meta, '{}'::jsonb) || COALESCE(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    WHERE r.id = v_refund.id;

    RETURN QUERY SELECT
      true,
      'processed'::text,
      v_processed_sub,
      COALESCE(v_order.refunded_inr, 0),
      v_order.payment_status;
    RETURN;
  END IF;

  IF v_refund.status = 'failed' THEN
    IF v_next_status <> 'failed' THEN
      RETURN QUERY SELECT
        false,
        v_refund.status,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      true,
      'failed'::text,
      v_processed_sub,
      COALESCE(v_order.refunded_inr, 0),
      v_order.payment_status;
    RETURN;
  END IF;

  -- Only 'pending' or 'unknown' rows may transition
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
-- 2. F11 & F12: ATOMIC, CONCURRENCY-SAFE WEBHOOK REFUND RECORDER
-- -----------------------------------------------------------------------------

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
  v_found boolean := false;
  v_provider text := LOWER(COALESCE(NULLIF(trim(p_provider), ''), 'razorpay'));
  v_gw_refund_id text := NULLIF(trim(COALESCE(p_gateway_refund_id, '')), '');
  v_target_status text := LOWER(trim(COALESCE(p_status, '')));
  v_currency text := UPPER(COALESCE(NULLIF(trim(p_refund_currency), ''), 'INR'));
  v_subunits bigint := GREATEST(COALESCE(p_refund_amount_subunits, 0), 0);
  v_amount_inr numeric(12, 2) := ROUND(GREATEST(COALESCE(p_amount_inr, 0), 0)::numeric, 2);
  v_reason text := left(COALESCE(NULLIF(trim(p_reason), ''), 'Gateway webhook refund (' || v_provider || ')'), 500);
  v_idem_key text;
  v_inserted_id uuid;
  v_order_total_sub bigint;
  v_processed_sub bigint := 0;
  v_processed_inr numeric := 0;
  v_next_refunded_inr integer;
  v_next_payment_status text;
BEGIN
  IF v_target_status NOT IN ('processed', 'failed') THEN
    RAISE EXCEPTION 'INVALID_WEBHOOK_REFUND_STATUS:%', v_target_status;
  END IF;

  IF v_gw_refund_id IS NULL THEN
    RETURN QUERY SELECT false, 'MISSING_GATEWAY_REFUND_ID'::text, NULL::uuid, NULL::text, false, 0::bigint, 0, NULL::text;
    RETURN;
  END IF;

  -- Share the exact same advisory lock key as reserve_order_refund_atomic & finalize_order_refund_atomic
  PERFORM pg_advisory_xact_lock(hashtext('order_refund:' || COALESCE(trim(p_order_number), '')));

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'ORDER_NOT_FOUND'::text, NULL::uuid, NULL::text, false, 0::bigint, 0, NULL::text;
    RETURN;
  END IF;

  -- Match 1: Exact (provider, gateway_refund_id)
  SELECT r.* INTO v_refund
  FROM public.order_refunds r
  WHERE r.provider = v_provider
    AND r.gateway_refund_id = v_gw_refund_id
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

  -- Match 3: Oldest unlinked pending/unknown refund on this order matching provider, currency, and exact subunits
  IF NOT v_found AND v_subunits > 0 THEN
    SELECT r.* INTO v_refund
    FROM public.order_refunds r
    WHERE r.order_number = v_order.order_number
      AND r.provider = v_provider
      AND r.gateway_refund_id IS NULL
      AND r.status IN ('pending', 'unknown')
      AND UPPER(COALESCE(r.refund_currency, 'INR')) = v_currency
      AND COALESCE(r.refund_amount_subunits, 0) = v_subunits
    ORDER BY r.created_at ASC
    LIMIT 1
    FOR UPDATE;
    v_found := FOUND;
  END IF;

  IF v_found THEN
    -- Terminal-state guard (F5): never downgrade 'processed' to 'failed' or mutate 'failed' to 'processed'
    IF (v_refund.status = 'processed' AND v_target_status <> 'processed')
       OR (v_refund.status = 'failed' AND v_target_status <> 'failed') THEN
      SELECT
        COALESCE(SUM(COALESCE(r.refund_amount_subunits, 0)), 0)::bigint,
        COALESCE(SUM(COALESCE(r.amount_inr, 0)), 0)::numeric
      INTO v_processed_sub, v_processed_inr
      FROM public.order_refunds r
      WHERE r.order_number = v_order.order_number
        AND r.status = 'processed';

      RETURN QUERY SELECT
        false,
        'TERMINAL_STATE_CONFLICT'::text,
        v_refund.id,
        v_refund.status,
        true,
        v_processed_sub,
        COALESCE(v_order.refunded_inr, 0),
        v_order.payment_status;
      RETURN;
    END IF;

    UPDATE public.order_refunds r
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

    v_inserted_id := v_refund.id;
  ELSE
    -- Truly unmatched dashboard/webhook refund: insert atomically with conflict safety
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
      SELECT r.id INTO v_inserted_id
      FROM public.order_refunds r
      WHERE r.provider = v_provider
        AND r.gateway_refund_id = v_gw_refund_id
      LIMIT 1;
      v_found := true;
    END IF;
  END IF;

  -- Recompute authoritative order refunded totals strictly from 'processed' rows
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
    CASE WHEN v_found THEN 'UPDATED'::text ELSE 'CREATED'::text END,
    v_inserted_id,
    v_target_status,
    v_found,
    v_processed_sub,
    v_next_refunded_inr,
    v_next_payment_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. F9: RETURN-RESTOCK ORDER STATE & VARIANT SAFETY (`approve_return_restock_atomic`)
-- -----------------------------------------------------------------------------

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
  v_matching_variant_count integer := 0;
  v_remaining_qty integer;
  v_processed_items integer := 0;
  v_total_restocked_delta integer := 0;
  v_total_damaged_delta integer := 0;
  v_total_remaining integer := 0;
  v_item_found boolean;
  v_reason text := COALESCE(NULLIF(trim(p_reason), ''), 'Return inspected and approved');
  v_role text := COALESCE(NULLIF(trim(p_actor_role), ''), 'admin');
  v_fulfillment text;
  v_payment text;
BEGIN
  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.order_number = trim(p_order_number)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  -- F9: Enforce order fulfillment & payment state before allowing return restocking.
  -- Cancelled orders (already restocked on cancellation) and unshipped orders MUST NOT be restocked via returns.
  v_fulfillment := LOWER(COALESCE(trim(v_order.fulfillment_status), ''));
  v_payment := LOWER(COALESCE(trim(v_order.payment_status), ''));

  IF v_fulfillment = 'cancelled'
     OR v_fulfillment NOT IN ('shipped', 'delivered', 'failed_delivery', 'returned') THEN
    RAISE EXCEPTION 'RETURN_INVALID_ORDER_STATE:%', COALESCE(NULLIF(v_fulfillment, ''), 'unknown');
  END IF;

  IF v_payment = 'failed' THEN
    RAISE EXCEPTION 'RETURN_INVALID_ORDER_STATE:payment_failed';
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
            THEN COALESCE((elem->>'restockedQty')::integer, (elem->>'restocked_qty')::integer, 0)
          WHEN LOWER(COALESCE(elem->>'condition', v_cond)) = 'damaged' THEN 0
          ELSE COALESCE((elem->>'quantity')::integer, 0)
        END AS req_restock,
        CASE
          WHEN (elem ? 'damagedQty') OR (elem ? 'damaged_qty')
            THEN COALESCE((elem->>'damagedQty')::integer, (elem->>'damaged_qty')::integer, 0)
          WHEN LOWER(COALESCE(elem->>'condition', v_cond)) = 'damaged'
            THEN COALESCE((elem->>'quantity')::integer, 0)
          ELSE 0
        END AS req_damaged
      FROM jsonb_array_elements(p_items) AS elem
      ORDER BY 1 ASC, 2 ASC
    LOOP
      v_restocked_add := COALESCE(v_req.req_restock, 0);
      v_damaged_add := COALESCE(v_req.req_damaged, 0);

      IF v_restocked_add < 0 OR v_damaged_add < 0 THEN
        RAISE EXCEPTION 'RETURN_INVALID_QTY:%', COALESCE(v_req.pid, '');
      END IF;

      IF v_restocked_add + v_damaged_add <= 0 THEN
        CONTINUE;
      END IF;

      v_item_found := false;
      IF v_req.norm_vid <> '' THEN
        -- Strict exact variant match when caller specified a variantId (never silently restock a different variant)
        SELECT rr.* INTO v_existing_row
        FROM public.order_return_restocks rr
        WHERE rr.order_number = v_order.order_number
          AND rr.product_id = v_req.pid
          AND rr.variant_id = v_req.norm_vid
        FOR UPDATE;
        v_item_found := FOUND;
      ELSE
        -- When variantId is omitted, allow matching ONLY if the order contains a single unambiguous row for this product_id
        SELECT COUNT(*)::integer INTO v_matching_variant_count
        FROM public.order_return_restocks rr
        WHERE rr.order_number = v_order.order_number
          AND rr.product_id = v_req.pid;

        IF v_matching_variant_count > 1 THEN
          RAISE EXCEPTION 'RETURN_VARIANT_REQUIRED:%', COALESCE(v_req.pid, '');
        ELSIF v_matching_variant_count = 1 THEN
          SELECT rr.* INTO v_existing_row
          FROM public.order_return_restocks rr
          WHERE rr.order_number = v_order.order_number
            AND rr.product_id = v_req.pid
          FOR UPDATE;
          v_item_found := FOUND;
        END IF;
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
-- 4. F15: PUSH OUTBOX MAX-ATTEMPT STALE RECOVERY (`claim_due_push_outbox`)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_due_push_outbox(
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  event_key text,
  audience text,
  target_user_id uuid,
  order_number text,
  event_type text,
  title text,
  body text,
  target_url text,
  tag text,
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
  -- Step 1 (F15): Transition stale 'processing' or orphaned 'pending' rows that have
  -- exhausted max_attempts directly to terminal 'partial' (if >=1 device succeeded) or 'failed'.
  UPDATE public.push_notification_outbox
  SET status = CASE WHEN delivered_count > 0 THEN 'partial' ELSE 'failed' END,
      sent_at = CASE WHEN delivered_count > 0 THEN COALESCE(sent_at, now()) ELSE sent_at END,
      last_error = COALESCE(
        NULLIF(last_error, ''),
        'Exceeded maximum push delivery attempts after stale worker claim.'
      ),
      updated_at = now()
  WHERE (
      (status = 'processing' AND updated_at < now() - interval '10 minutes')
      OR status = 'pending'
    )
    AND attempt_count >= max_attempts;

  -- Step 2: Requeue stale 'processing' rows that still have remaining retry budget
  UPDATE public.push_notification_outbox
  SET status = 'pending',
      next_retry_at = now(),
      updated_at = now()
  WHERE status = 'processing'
    AND updated_at < now() - interval '10 minutes'
    AND attempt_count < max_attempts;

  -- Step 3: Atomically claim due pending rows
  RETURN QUERY
  WITH due AS (
    SELECT p.id
    FROM public.push_notification_outbox p
    WHERE p.status = 'pending'
      AND p.next_retry_at <= now()
      AND p.attempt_count < p.max_attempts
    ORDER BY p.next_retry_at ASC, p.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.push_notification_outbox target
  SET status = 'processing',
      attempt_count = target.attempt_count + 1,
      updated_at = now()
  FROM due
  WHERE target.id = due.id
  RETURNING
    target.id,
    target.event_key,
    target.audience,
    target.target_user_id,
    target.order_number,
    target.event_type,
    target.title,
    target.body,
    target.target_url,
    target.tag,
    target.attempt_count,
    target.max_attempts;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. F8 & F16: PUSH SUBSCRIPTION PERMISSION HARDENING + ATOMIC OWNERSHIP TRANSFER
-- -----------------------------------------------------------------------------
-- All browser push subscription and preference operations flow exclusively through
-- authenticated Cloudflare Worker API routes (enforcing vendor SSRF allowlists,
-- rate limits, AAL2 admin MFA checks, and key projection). Direct PostgREST table
-- grants to `authenticated` are revoked while RLS remains enabled (deny-by-default).

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_select_own ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_insert_own ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_update_own ON public.push_subscriptions;
DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;

REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;

-- Safe upgrade hygiene (0018 -> 0019): remove any legacy malformed non-HTTPS endpoints
-- before adding the validated CHECK constraint so existing DB upgrades never fail.
DELETE FROM public.push_subscriptions
WHERE endpoint IS NULL
   OR endpoint NOT LIKE 'https://%'
   OR char_length(endpoint) NOT BETWEEN 20 AND 2048;

-- Safe upgrade hygiene (F8): if legacy data contains multiple active user accounts
-- claiming the exact same browser endpoint, keep only the most recently updated user_id
-- active (preserving both customer & admin scopes if owned by that same user_id).
WITH endpoint_latest_owner AS (
  SELECT DISTINCT ON (endpoint)
    endpoint,
    user_id AS keep_user_id
  FROM public.push_subscriptions
  WHERE is_active = true
  ORDER BY endpoint, updated_at DESC, created_at DESC, id DESC
)
UPDATE public.push_subscriptions ps
SET is_active = false,
    last_error = COALESCE(NULLIF(ps.last_error, ''), 'Deactivated during cross-account endpoint cleanup'),
    updated_at = now()
FROM endpoint_latest_owner elo
WHERE ps.endpoint = elo.endpoint
  AND ps.is_active = true
  AND ps.user_id <> elo.keep_user_id;

ALTER TABLE public.push_subscriptions
  DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_https_check;
ALTER TABLE public.push_subscriptions
  ADD CONSTRAINT push_subscriptions_endpoint_https_check
  CHECK (endpoint LIKE 'https://%' AND char_length(endpoint) BETWEEN 20 AND 2048);

-- Atomic cross-account endpoint ownership transfer + subscription upsert (F8):
-- Serializes concurrent subscribe calls for the same browser endpoint with a
-- transaction-scoped advisory lock, deactivates ALL active rows belonging to any
-- other user_id (across both customer and admin scopes), and upserts the caller's row.
CREATE OR REPLACE FUNCTION public.upsert_push_subscription_atomic(
  p_user_id uuid,
  p_role_scope text,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text DEFAULT NULL,
  p_device_label text DEFAULT 'Browser Device'
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  role_scope text,
  endpoint text,
  p256dh text,
  auth text,
  user_agent text,
  device_label text,
  is_active boolean,
  last_success_at timestamptz,
  last_used_at timestamptz,
  last_error text,
  failure_count integer,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope text := LOWER(TRIM(COALESCE(p_role_scope, '')));
  v_endpoint text := TRIM(COALESCE(p_endpoint, ''));
  v_p256dh text := TRIM(COALESCE(p_p256dh, ''));
  v_auth text := TRIM(COALESCE(p_auth, ''));
  v_label text := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_device_label, '')), ''), 'Browser Device'), 80);
  v_ua text := NULLIF(LEFT(TRIM(COALESCE(p_user_agent, '')), 512), '');
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'PUSH_USER_ID_REQUIRED';
  END IF;
  IF v_scope NOT IN ('customer', 'admin') THEN
    RAISE EXCEPTION 'INVALID_PUSH_ROLE_SCOPE:%', v_scope;
  END IF;
  IF v_endpoint NOT LIKE 'https://%' OR char_length(v_endpoint) NOT BETWEEN 20 AND 2048 THEN
    RAISE EXCEPTION 'INVALID_PUSH_ENDPOINT';
  END IF;
  IF v_p256dh = '' OR v_auth = '' THEN
    RAISE EXCEPTION 'INVALID_PUSH_KEYS';
  END IF;

  -- Serialize ownership transfers on the same browser push endpoint
  PERFORM pg_advisory_xact_lock(hashtext('push_endpoint:' || v_endpoint));

  -- Atomically revoke/deactivate any other account currently holding this endpoint
  -- across BOTH customer and admin scopes so Account A can never receive pushes on
  -- a device now subscribed by Account B.
  UPDATE public.push_subscriptions ps
  SET is_active = false,
      last_error = 'Endpoint transferred to another account',
      updated_at = now()
  WHERE ps.endpoint = v_endpoint
    AND ps.user_id <> p_user_id
    AND ps.is_active = true;

  RETURN QUERY
  INSERT INTO public.push_subscriptions AS target (
    user_id,
    role_scope,
    endpoint,
    p256dh,
    auth,
    user_agent,
    device_label,
    is_active,
    failure_count,
    last_error,
    last_used_at,
    created_at,
    updated_at
  )
  VALUES (
    p_user_id,
    v_scope,
    v_endpoint,
    v_p256dh,
    v_auth,
    v_ua,
    v_label,
    true,
    0,
    NULL,
    now(),
    now(),
    now()
  )
  ON CONFLICT (user_id, role_scope, endpoint)
  DO UPDATE SET
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = EXCLUDED.user_agent,
    device_label = EXCLUDED.device_label,
    is_active = true,
    failure_count = 0,
    last_error = NULL,
    last_used_at = now(),
    updated_at = now()
  RETURNING
    target.id,
    target.user_id,
    target.role_scope,
    target.endpoint,
    target.p256dh,
    target.auth,
    target.user_agent,
    target.device_label,
    target.is_active,
    target.last_success_at,
    target.last_used_at,
    target.last_error,
    target.failure_count,
    target.created_at,
    target.updated_at;
END;
$$;

ALTER TABLE public.push_notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_preferences_select_own ON public.push_notification_preferences;
DROP POLICY IF EXISTS push_preferences_insert_own ON public.push_notification_preferences;
DROP POLICY IF EXISTS push_preferences_update_own ON public.push_notification_preferences;
DROP POLICY IF EXISTS push_preferences_delete_own ON public.push_notification_preferences;

REVOKE ALL ON TABLE public.push_notification_preferences FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.push_notification_preferences TO service_role;

-- -----------------------------------------------------------------------------
-- 6. STRICT EXECUTE PERMISSIONS FOR ALL NEW / UPDATED RPCs
-- -----------------------------------------------------------------------------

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

REVOKE ALL ON FUNCTION public.approve_return_restock_atomic(
  text, text, text, uuid, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_return_restock_atomic(
  text, text, text, uuid, text, jsonb
) TO service_role;

REVOKE ALL ON FUNCTION public.claim_due_push_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_push_outbox(integer) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_push_subscription_atomic(
  uuid, text, text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_push_subscription_atomic(
  uuid, text, text, text, text, text, text
) TO service_role;
