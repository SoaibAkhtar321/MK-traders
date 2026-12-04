-- =============================================================================
-- MK TRADERS — Migration 0015: Schema Convergence, PayPal Constraint,
-- Fixed `create_order_atomic`, Fixed `get_admin_analytics`, & Gateway Prefs
-- =============================================================================
-- Forward-only idempotent convergence migration safe for BOTH:
--   1. Fresh databases applying 0001 -> 0015 sequentially.
--   2. Existing databases that already ran 0001 -> 0013/0014.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ORDERS & PAYMENTS SCHEMA CONVERGENCE
-- -----------------------------------------------------------------------------

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS request_hash text,
  ADD COLUMN IF NOT EXISTS refunded_inr integer NOT NULL DEFAULT 0 CHECK (refunded_inr >= 0),
  ADD COLUMN IF NOT EXISTS gateway_order_id text,
  ADD COLUMN IF NOT EXISTS gateway_payment_id text,
  ADD COLUMN IF NOT EXISTS transaction_ref text;

CREATE INDEX IF NOT EXISTS idx_orders_gateway_order_id
  ON public.orders(gateway_order_id)
  WHERE gateway_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_gateway_payment_id
  ON public.orders(gateway_payment_id)
  WHERE gateway_payment_id IS NOT NULL;

-- Include PayPal alongside Razorpay, Stripe, Cashfree, Bank Transfer, COD, and Sandbox
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_provider_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_provider_check
  CHECK (provider IN ('razorpay', 'paypal', 'stripe', 'cashfree', 'bank_transfer', 'cod', 'sandbox'));

-- -----------------------------------------------------------------------------
-- 2. ORDER REFUNDS IDEMPOTENCY & DEDUPLICATION INDEXES
-- -----------------------------------------------------------------------------

ALTER TABLE public.order_refunds
  ADD COLUMN IF NOT EXISTS refund_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS refund_amount_subunits bigint,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

UPDATE public.order_refunds
SET refund_amount_subunits = COALESCE(refund_amount_subunits, ROUND(COALESCE(amount_inr, 0) * 100)::bigint)
WHERE refund_amount_subunits IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_idempotency_key_unique
  ON public.order_refunds(order_number, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_refunds_provider_gateway_refund_unique
  ON public.order_refunds(provider, gateway_refund_id)
  WHERE gateway_refund_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 3. PERSISTENT GATEWAY SETTINGS COLUMN IN BUSINESS SETTINGS
-- -----------------------------------------------------------------------------

ALTER TABLE public.business_settings
  ADD COLUMN IF NOT EXISTS gateway_prefs jsonb NOT NULL DEFAULT '{}'::jsonb;

-- -----------------------------------------------------------------------------
-- 4. FIXED `create_order_atomic` MATCHING EXACT TABLE COLUMNS & SNAPSHOTS
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_order_atomic(
  p_idempotency_key text,
  p_request_hash text,
  p_order_number text,
  p_user_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_company_name text,
  p_gstin text,
  p_delivery_address text,
  p_delivery_instructions text,
  p_payment_method text,
  p_payment_provider text,
  p_payment_status text,
  p_fulfillment_status text,
  p_shipping_method text,
  p_shipping_label text,
  p_promo_code text,
  p_subtotal_inr integer,
  p_discount_inr integer,
  p_shipping_inr integer,
  p_total_inr integer,
  p_gateway_order_id text,
  p_gateway_payment_id text,
  p_transaction_ref text,
  p_guest_access_token_hash text,
  p_payload jsonb,
  p_items jsonb,
  p_inventory_mode text default 'none'
)
RETURNS TABLE (
  order_id uuid,
  order_number text,
  was_duplicate boolean,
  conflict boolean,
  existing_request_hash text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_id uuid;
  v_existing_number text;
  v_existing_hash text;
  v_order_id uuid;
  v_item record;
  v_prod_stock integer;
  v_prod_reserved integer;
  v_prod_in_stock boolean;
  v_prod_payload jsonb;
  v_var_stock integer;
  v_var_reserved integer;
  v_has_variant boolean;
  v_var_next integer;
  v_prod_next integer;
  v_free integer;
  v_mode text := lower(trim(coalesce(p_inventory_mode, 'none')));
  v_elem jsonb;
  v_qty integer;
  v_unit_price integer;
  v_line_total integer;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_delivery_addr_json jsonb;
  v_tax_inr numeric(12, 2) := greatest(coalesce((v_payload->>'taxINR')::numeric, 0), 0);
  v_currency text := upper(coalesce(nullif(trim(v_payload->>'currency'), ''), 'INR'));
  v_catalog_currency text := upper(coalesce(nullif(trim(v_payload->>'catalogCurrency'), ''), 'INR'));
  v_payment_currency text := upper(coalesce(nullif(trim(v_payload->>'paymentCurrency'), ''), v_currency));
  v_provider_currency text := upper(coalesce(nullif(trim(v_payload->>'providerCurrency'), ''), v_payment_currency));
  v_provider_subunits bigint := coalesce(
    nullif((v_payload->>'providerAmountSubunits')::bigint, 0),
    round(greatest(coalesce(p_total_inr, 0), 0)::numeric * 100)::bigint
  );
  v_settlement_currency text := upper(coalesce(nullif(trim(v_payload->>'settlementCurrency'), ''), 'INR'));
  v_settlement_subunits bigint := coalesce(
    nullif((v_payload->>'settlementAmountSubunits')::bigint, 0),
    round(greatest(coalesce(p_total_inr, 0), 0)::numeric * 100)::bigint
  );
  v_fx_rate numeric(18, 8) := greatest(coalesce((v_payload->>'fxRate')::numeric, 1), 0.000001);
  v_fx_source text := coalesce(nullif(trim(v_payload->>'fxRateSource'), ''), 'catalog-base');
  v_fx_ts timestamptz := coalesce(
    nullif(trim(v_payload->>'fxRateTimestamp'), '')::timestamptz,
    now()
  );
BEGIN
  -- 1. Serialize concurrent requests sharing the same idempotency_key
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('order_idem:' || trim(p_idempotency_key)));

    SELECT o.id, o.order_number, coalesce(o.request_hash, io.request_hash)
    INTO v_existing_id, v_existing_number, v_existing_hash
    FROM public.orders o
    LEFT JOIN public.idempotent_orders io ON io.idempotency_key = o.idempotency_key
    WHERE o.idempotency_key = trim(p_idempotency_key)
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      IF p_request_hash IS NOT NULL
         AND v_existing_hash IS NOT NULL
         AND v_existing_hash <> p_request_hash THEN
        order_id := v_existing_id;
        order_number := v_existing_number;
        was_duplicate := false;
        conflict := true;
        existing_request_hash := v_existing_hash;
        RETURN NEXT;
        RETURN;
      END IF;

      order_id := v_existing_id;
      order_number := v_existing_number;
      was_duplicate := true;
      conflict := false;
      existing_request_hash := v_existing_hash;
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- Also deduplicate by order_number if already inserted (e.g. webhook + verify race)
  SELECT o.id, o.order_number, o.request_hash
  INTO v_existing_id, v_existing_number, v_existing_hash
  FROM public.orders o
  WHERE o.order_number = p_order_number
  LIMIT 1;

  IF v_existing_id IS NOT NULL THEN
    order_id := v_existing_id;
    order_number := v_existing_number;
    was_duplicate := true;
    conflict := false;
    existing_request_hash := v_existing_hash;
    RETURN NEXT;
    RETURN;
  END IF;

  -- 2. Atomic row-locked inventory deduction for COD / bank_transfer orders inside same transaction
  IF v_mode IN ('deduct', 'deduct_now') THEN
    PERFORM public.release_expired_stock_reservations();

    FOR v_item IN
      SELECT
        coalesce(elem->>'productId', elem->>'product_id') AS pid,
        nullif(coalesce(elem->>'variantId', elem->>'variant_id', ''), '') AS vid,
        max(nullif(coalesce(elem->>'sku', ''), '')) AS sku,
        sum(greatest(coalesce((elem->>'quantity')::integer, 0), 0))::integer AS qty
      FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) AS elem
      WHERE coalesce(elem->>'productId', elem->>'product_id') IS NOT NULL
      GROUP BY 1, 2
      ORDER BY 1 ASC, 2 ASC NULLS FIRST
    LOOP
      IF v_item.qty <= 0 THEN
        CONTINUE;
      END IF;

      SELECT p.stock_quantity, p.reserved_quantity, p.in_stock, p.payload
      INTO v_prod_stock, v_prod_reserved, v_prod_in_stock, v_prod_payload
      FROM public.products p
      WHERE p.id = v_item.pid
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PRODUCT_NOT_FOUND:%', v_item.pid;
      END IF;

      IF NOT coalesce(v_prod_in_stock, true) THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK:%', v_item.pid;
      END IF;

      v_has_variant := false;
      IF v_item.vid IS NOT NULL THEN
        SELECT i.quantity_available, i.reserved_qty
        INTO v_var_stock, v_var_reserved
        FROM public.inventory i
        WHERE i.variant_id = v_item.vid
        FOR UPDATE;
        IF FOUND THEN
          v_has_variant := true;
        END IF;
      END IF;

      IF v_has_variant THEN
        v_free := v_var_stock - coalesce(v_var_reserved, 0);
        IF v_free < v_item.qty THEN
          RAISE EXCEPTION 'INSUFFICIENT_STOCK:%:%', v_item.pid, v_item.vid;
        END IF;

        v_var_next := v_var_stock - v_item.qty;
        UPDATE public.inventory
        SET
          quantity_available = v_var_next,
          sold_qty = sold_qty + v_item.qty,
          updated_at = now()
        WHERE variant_id = v_item.vid;

        SELECT coalesce(sum(i.quantity_available), 0)
        INTO v_prod_next
        FROM public.inventory i
        WHERE i.product_id = v_item.pid;

        UPDATE public.products
        SET
          stock_quantity = v_prod_next,
          in_stock = (v_prod_next > 0),
          sold_quantity = sold_quantity + v_item.qty,
          payload = jsonb_set(
            jsonb_set(coalesce(v_prod_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
            '{inStock}',
            to_jsonb(v_prod_next > 0),
            true
          ),
          updated_at = now()
        WHERE id = v_item.pid;

        INSERT INTO public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        VALUES (
          v_item.pid, v_item.vid, v_item.sku, -v_item.qty, v_var_stock, v_var_next,
          'Order placed — atomic inventory deduction', p_order_number, p_user_id, 'system', 'sale'
        );
      ELSIF v_prod_stock IS NOT NULL THEN
        v_free := v_prod_stock - coalesce(v_prod_reserved, 0);
        IF v_free < v_item.qty THEN
          RAISE EXCEPTION 'INSUFFICIENT_STOCK:%', v_item.pid;
        END IF;

        v_prod_next := v_prod_stock - v_item.qty;
        UPDATE public.products
        SET
          stock_quantity = v_prod_next,
          in_stock = (v_prod_next > 0),
          sold_quantity = sold_quantity + v_item.qty,
          payload = jsonb_set(
            jsonb_set(coalesce(v_prod_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
            '{inStock}',
            to_jsonb(v_prod_next > 0),
            true
          ),
          updated_at = now()
        WHERE id = v_item.pid;

        INSERT INTO public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        VALUES (
          v_item.pid, v_item.vid, v_item.sku, -v_item.qty, v_prod_stock, v_prod_next,
          'Order placed — atomic inventory deduction', p_order_number, p_user_id, 'system', 'sale'
        );
      END IF;
    END LOOP;
  END IF;

  -- Preserve structured address when present in payload, otherwise convert string to jsonb
  IF jsonb_typeof(v_payload->'customer') = 'object' THEN
    v_delivery_addr_json := jsonb_strip_nulls(
      jsonb_build_object(
        'summary', coalesce(nullif(trim(p_delivery_address), ''), 'Address on file'),
        'houseBuilding', v_payload->'customer'->>'houseBuilding',
        'streetArea', v_payload->'customer'->>'streetArea',
        'landmark', v_payload->'customer'->>'landmark',
        'city', v_payload->'customer'->>'city',
        'state', v_payload->'customer'->>'state',
        'postalCode', v_payload->'customer'->>'postalCode',
        'countryName', v_payload->'customer'->>'countryName'
      )
    );
  ELSE
    v_delivery_addr_json := to_jsonb(coalesce(nullif(trim(p_delivery_address), ''), 'Address on file'));
  END IF;

  -- 3. Insert authoritative order header matching exact public.orders schema (0001 + 0010 + 0014 + 0015)
  INSERT INTO public.orders (
    order_number,
    user_id,
    is_guest,
    customer_name,
    customer_email,
    customer_phone,
    company_name,
    gstin,
    delivery_address,
    delivery_instructions,
    currency,
    catalog_currency,
    payment_currency,
    provider_currency,
    provider_amount_subunits,
    settlement_currency,
    settlement_amount_subunits,
    fx_rate,
    fx_rate_source,
    fx_rate_timestamp,
    billing_address,
    payment_method,
    payment_label,
    payment_provider,
    payment_status,
    fulfillment_status,
    shipping_method,
    shipping_label,
    promo_code,
    subtotal_inr,
    discount_inr,
    shipping_inr,
    tax_inr,
    total_inr,
    gateway_order_id,
    gateway_payment_id,
    transaction_ref,
    idempotency_key,
    request_hash,
    guest_access_token_hash,
    payload,
    created_at,
    updated_at
  )
  VALUES (
    p_order_number,
    p_user_id,
    (p_user_id IS NULL),
    coalesce(nullif(trim(p_customer_name), ''), 'Customer'),
    coalesce(p_customer_email, ''),
    coalesce(nullif(trim(p_customer_phone), ''), 'N/A'),
    p_company_name,
    p_gstin,
    v_delivery_addr_json,
    p_delivery_instructions,
    v_currency,
    v_catalog_currency,
    v_payment_currency,
    v_provider_currency,
    v_provider_subunits,
    v_settlement_currency,
    v_settlement_subunits,
    v_fx_rate,
    v_fx_source,
    v_fx_ts,
    CASE WHEN jsonb_typeof(v_payload->'billingAddress') = 'object' THEN v_payload->'billingAddress' ELSE NULL END,
    coalesce(nullif(trim(p_payment_method), ''), 'cod'),
    coalesce(nullif(trim(v_payload->>'paymentLabel'), ''), coalesce(nullif(trim(p_payment_method), ''), 'cod')),
    coalesce(nullif(trim(p_payment_provider), ''), coalesce(nullif(trim(p_payment_method), ''), 'cod')),
    coalesce(nullif(trim(p_payment_status), ''), 'pending'),
    coalesce(nullif(trim(p_fulfillment_status), ''), 'pending'),
    coalesce(nullif(trim(p_shipping_method), ''), 'domestic_standard'),
    coalesce(p_shipping_label, ''),
    p_promo_code,
    greatest(coalesce(p_subtotal_inr, 0), 0),
    greatest(coalesce(p_discount_inr, 0), 0),
    greatest(coalesce(p_shipping_inr, 0), 0),
    v_tax_inr,
    greatest(coalesce(p_total_inr, 0), 0),
    p_gateway_order_id,
    p_gateway_payment_id,
    p_transaction_ref,
    nullif(trim(coalesce(p_idempotency_key, '')), ''),
    p_request_hash,
    p_guest_access_token_hash,
    v_payload,
    now(),
    now()
  )
  RETURNING id INTO v_order_id;

  -- 4. Insert all normalized order items into exact snapshot + compatibility columns
  FOR v_elem IN SELECT * FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
  LOOP
    v_qty := greatest(coalesce((v_elem->>'quantity')::integer, 1), 1);
    v_unit_price := greatest(
      coalesce(
        (v_elem->>'unitPriceINR')::integer,
        (v_elem->>'unit_price_inr')::integer,
        0
      ),
      0
    );
    v_line_total := greatest(
      coalesce(
        (v_elem->>'lineTotalINR')::integer,
        (v_elem->>'line_total_inr')::integer,
        v_unit_price * v_qty
      ),
      0
    );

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
      line_total_inr_snapshot,
      sku,
      attributes_snapshot
    )
    VALUES (
      v_order_id,
      nullif(coalesce(v_elem->>'productId', v_elem->>'product_id', ''), ''),
      coalesce(v_elem->>'variantId', v_elem->>'variant_id', 'default'),
      coalesce(nullif(coalesce(v_elem->>'sku', ''), ''), coalesce(v_elem->>'variantId', v_elem->>'variant_id', 'SKU')),
      coalesce(v_elem->>'productName', v_elem->>'product_name', 'Product'),
      coalesce(v_elem->>'variantLabel', v_elem->>'variant_label', 'Standard'),
      coalesce(v_elem->>'sellingUnit', v_elem->>'selling_unit', 'per piece'),
      nullif(coalesce(v_elem->>'selectedSize', v_elem->>'selected_size', ''), ''),
      nullif(coalesce(v_elem->>'selectedColor', v_elem->>'selected_color', ''), ''),
      v_unit_price,
      v_qty,
      v_line_total,
      nullif(coalesce(v_elem->>'sku', ''), ''),
      coalesce(v_elem->'attributesSnapshot', v_elem->'attributes_snapshot', '{}'::jsonb)
    );
  END LOOP;

  -- 5. Record idempotency key with payload hash in idempotent_orders
  IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
    INSERT INTO public.idempotent_orders (idempotency_key, order_number, order_id, request_hash, created_at)
    VALUES (trim(p_idempotency_key), p_order_number, v_order_id, p_request_hash, now())
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  order_id := v_order_id;
  order_number := p_order_number;
  was_duplicate := false;
  conflict := false;
  existing_request_hash := p_request_hash;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.create_order_atomic(
  text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, integer, integer, integer, integer, text, text, text, text, jsonb, jsonb, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_atomic(
  text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, integer, integer, integer, integer, text, text, text, text, jsonb, jsonb, text
) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. FIXED `get_admin_analytics` USING EXACT `order_items` SNAPSHOT COLUMNS
--    & REFUND-NETTED MULTI-CURRENCY `byCurrency` BREAKDOWN
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_admin_analytics(
  p_from timestamptz DEFAULT now() - interval '30 days',
  p_to timestamptz DEFAULT now(),
  p_granularity text DEFAULT 'day'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from timestamptz := COALESCE(p_from, now() - interval '30 days');
  v_to timestamptz := COALESCE(p_to, now());
  v_span interval;
  v_prev_from timestamptz;
  v_gran text := CASE
    WHEN lower(COALESCE(p_granularity, 'day')) IN ('day', 'week', 'month')
      THEN lower(p_granularity)
    ELSE 'day'
  END;

  v_kpis jsonb;
  v_prev_kpis jsonb;
  v_series jsonb;
  v_by_category jsonb;
  v_top_products jsonb;
  v_by_status jsonb;
  v_by_payment jsonb;
  v_by_currency jsonb;
  v_low_stock jsonb;
BEGIN
  IF v_from > v_to THEN
    v_span := v_from - v_to;
    v_prev_from := v_to;
    v_to := v_from;
    v_from := v_prev_from;
  END IF;

  v_span := GREATEST(interval '1 day', v_to - v_from);
  v_prev_from := v_from - v_span;

  -- 1. Current period KPIs (authoritative INR base / settlement reporting)
  WITH scoped AS (
    SELECT
      o.id,
      o.total_inr,
      COALESCE(o.refunded_inr, 0) AS refunded_inr,
      COALESCE(o.fulfillment_status, 'pending') AS fulfillment_status,
      COALESCE(o.payment_status, 'pending') AS payment_status,
      COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') AS provider,
      (
        COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
        AND COALESCE(o.payment_status, 'pending') <> 'refunded'
        AND (
          COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
          OR (
            COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
            AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
          )
        )
      ) AS is_qualified,
      GREATEST(0, COALESCE(o.total_inr, 0) - COALESCE(o.refunded_inr, 0)) AS net_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
  ),
  new_cust AS (
    SELECT COUNT(*)::int AS cnt
    FROM public.profiles p
    WHERE p.created_at >= v_from AND p.created_at <= v_to
  )
  SELECT jsonb_build_object(
    'revenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric, 2),
    'ordersCount', COUNT(*) FILTER (WHERE is_qualified),
    'aovINR', CASE
      WHEN COUNT(*) FILTER (WHERE is_qualified) > 0
        THEN ROUND((COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric / COUNT(*) FILTER (WHERE is_qualified)), 2)
      ELSE 0
    END,
    'newCustomers', (SELECT cnt FROM new_cust),
    'refundsCount', COUNT(*) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0),
    'refundsINR', ROUND(COALESCE(SUM(
      CASE
        WHEN payment_status = 'refunded' THEN GREATEST(refunded_inr, total_inr)
        ELSE refunded_inr
      END
    ) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0), 0)::numeric, 2),
    'codOrders', COUNT(*) FILTER (WHERE is_qualified AND provider = 'cod'),
    'codRevenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified AND provider = 'cod'), 0)::numeric, 2),
    'prepaidOrders', COUNT(*) FILTER (WHERE is_qualified AND provider <> 'cod'),
    'prepaidRevenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified AND provider <> 'cod'), 0)::numeric, 2)
  ) INTO v_kpis
  FROM scoped;

  -- 2. Previous period KPIs
  WITH prev_scoped AS (
    SELECT
      o.total_inr,
      COALESCE(o.refunded_inr, 0) AS refunded_inr,
      COALESCE(o.payment_status, 'pending') AS payment_status,
      (
        COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
        AND COALESCE(o.payment_status, 'pending') <> 'refunded'
        AND (
          COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
          OR (
            COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
            AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
          )
        )
      ) AS is_qualified,
      GREATEST(0, COALESCE(o.total_inr, 0) - COALESCE(o.refunded_inr, 0)) AS net_inr
    FROM public.orders o
    WHERE o.created_at >= v_prev_from AND o.created_at < v_from
  ),
  prev_cust AS (
    SELECT COUNT(*)::int AS cnt
    FROM public.profiles p
    WHERE p.created_at >= v_prev_from AND p.created_at < v_from
  )
  SELECT jsonb_build_object(
    'revenueINR', ROUND(COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric, 2),
    'ordersCount', COUNT(*) FILTER (WHERE is_qualified),
    'aovINR', CASE
      WHEN COUNT(*) FILTER (WHERE is_qualified) > 0
        THEN ROUND((COALESCE(SUM(net_inr) FILTER (WHERE is_qualified), 0)::numeric / COUNT(*) FILTER (WHERE is_qualified)), 2)
      ELSE 0
    END,
    'newCustomers', (SELECT cnt FROM prev_cust),
    'refundsINR', ROUND(COALESCE(SUM(
      CASE
        WHEN payment_status = 'refunded' THEN GREATEST(refunded_inr, total_inr)
        ELSE refunded_inr
      END
    ) FILTER (WHERE payment_status IN ('refunded', 'partially_refunded') OR refunded_inr > 0), 0)::numeric, 2)
  ) INTO v_prev_kpis
  FROM prev_scoped;

  -- 3. Revenue & Qualified Order Series bucketed strictly in Asia/Kolkata (IST)
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.bucket_date), '[]'::jsonb) INTO v_series
  FROM (
    SELECT
      to_char(date_trunc(v_gran, o.created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS bucket_date,
      ROUND(COALESCE(SUM(GREATEST(0, COALESCE(o.total_inr, 0) - COALESCE(o.refunded_inr, 0))), 0)::numeric, 2) AS revenue_inr,
      COUNT(*)::int AS orders_count
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1
  ) t;

  -- 4. Revenue by Category (joined via products -> categories; never references nonexistent columns)
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_category
  FROM (
    SELECT
      COALESCE(NULLIF(p.category_slug, ''), 'general') AS category_slug,
      COALESCE(NULLIF(c.name, ''), initcap(replace(COALESCE(NULLIF(p.category_slug, ''), 'general'), '-', ' '))) AS category_name,
      ROUND(COALESCE(SUM(oi.line_total_inr_snapshot), 0)::numeric, 2) AS revenue_inr,
      COALESCE(SUM(oi.quantity), 0)::int AS units_sold
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    LEFT JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.categories c ON c.slug = p.category_slug
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1, 2
  ) t;

  -- 5. Top 10 Products by Revenue (using exact snapshot columns)
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_top_products
  FROM (
    SELECT
      COALESCE(NULLIF(oi.product_id, ''), NULLIF(oi.sku_snapshot, ''), NULLIF(oi.sku, ''), 'unknown') AS product_id,
      COALESCE(NULLIF(oi.product_name_snapshot, ''), oi.product_id, 'Product') AS product_name,
      ROUND(COALESCE(SUM(oi.line_total_inr_snapshot), 0)::numeric, 2) AS revenue_inr,
      COALESCE(SUM(oi.quantity), 0)::int AS units_sold
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1, 2
    ORDER BY revenue_inr DESC, units_sold DESC
    LIMIT 10
  ) t;

  -- 6. Orders by Fulfillment Status
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.count DESC), '[]'::jsonb) INTO v_by_status
  FROM (
    SELECT
      COALESCE(o.fulfillment_status, 'pending') AS status,
      COUNT(*)::int AS count,
      ROUND(COALESCE(SUM(o.total_inr), 0)::numeric, 2) AS total_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
    GROUP BY 1
  ) t;

  -- 7. Qualified Revenue by Payment Method / Provider (INR reporting base)
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_payment
  FROM (
    SELECT
      COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') AS method,
      COUNT(*)::int AS orders_count,
      ROUND(COALESCE(SUM(GREATEST(0, COALESCE(o.total_inr, 0) - COALESCE(o.refunded_inr, 0))), 0)::numeric, 2) AS revenue_inr
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
    GROUP BY 1
  ) t;

  -- 8. Qualified Net Revenue by Original Payment Currency (deducts partial refunds cleanly)
  WITH currency_orders AS (
    SELECT
      UPPER(COALESCE(NULLIF(o.provider_currency, ''), NULLIF(o.payment_currency, ''), NULLIF(o.currency, ''), 'INR')) AS currency,
      COALESCE(o.provider_amount_subunits, ROUND(COALESCE(o.total_inr, 0) * 100)::bigint) AS gross_sub,
      GREATEST(0, COALESCE(o.total_inr, 0) - COALESCE(o.refunded_inr, 0)) AS net_inr,
      COALESCE(
        (
          SELECT SUM(COALESCE(r.refund_amount_subunits, 0))::bigint
          FROM public.order_refunds r
          WHERE r.order_number = o.order_number
            AND r.status = 'processed'
        ),
        CASE
          WHEN COALESCE(o.refunded_inr, 0) > 0 AND COALESCE(o.total_inr, 0) > 0
            THEN ROUND(
              COALESCE(o.provider_amount_subunits, ROUND(COALESCE(o.total_inr, 0) * 100)::bigint)
              * LEAST(1::numeric, COALESCE(o.refunded_inr, 0)::numeric / o.total_inr::numeric)
            )::bigint
          ELSE 0::bigint
        END
      ) AS refunded_sub
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at <= v_to
      AND COALESCE(o.fulfillment_status, 'pending') <> 'cancelled'
      AND COALESCE(o.payment_status, 'pending') <> 'refunded'
      AND (
        COALESCE(o.payment_status, 'pending') IN ('paid', 'partially_refunded')
        OR (
          COALESCE(NULLIF(o.payment_provider, ''), NULLIF(o.payment_method, ''), 'cod') = 'cod'
          AND COALESCE(o.fulfillment_status, 'pending') = 'delivered'
        )
      )
  )
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_currency
  FROM (
    SELECT
      currency,
      COUNT(*)::int AS orders_count,
      GREATEST(0, COALESCE(SUM(gross_sub), 0) - COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0))::bigint AS net_subunits,
      GREATEST(0, COALESCE(SUM(gross_sub), 0) - COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0))::bigint AS gross_subunits,
      COALESCE(SUM(LEAST(gross_sub, refunded_sub)), 0)::bigint AS refunded_subunits,
      ROUND(COALESCE(SUM(net_inr), 0)::numeric, 2) AS revenue_inr
    FROM currency_orders
    GROUP BY currency
  ) t;

  -- 9. Low-Stock Alerts
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_low_stock
  FROM (
    SELECT
      p.id AS product_id,
      p.name,
      p.category_slug,
      COALESCE(p.stock_quantity, 0)::int AS stock_quantity,
      COALESCE(p.low_stock_threshold, 10)::int AS low_stock_threshold,
      COALESCE(p.availability, 'in_stock') AS availability
    FROM public.products p
    WHERE COALESCE(p.status, 'published') <> 'archived'
      AND (
        p.availability = 'out_of_stock'
        OR (p.stock_quantity IS NOT NULL AND p.stock_quantity <= COALESCE(p.low_stock_threshold, 10))
      )
    ORDER BY COALESCE(p.stock_quantity, 0) ASC, p.updated_at DESC
    LIMIT 20
  ) t;

  RETURN jsonb_build_object(
    'timezone', 'Asia/Kolkata',
    'granularity', v_gran,
    'from', v_from,
    'to', v_to,
    'kpis', v_kpis,
    'previousKpis', v_prev_kpis,
    'series', v_series,
    'byCategory', v_by_category,
    'topProducts', v_top_products,
    'byStatus', v_by_status,
    'byPaymentMethod', v_by_payment,
    'byCurrency', v_by_currency,
    'lowStock', v_low_stock
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text) TO service_role;
