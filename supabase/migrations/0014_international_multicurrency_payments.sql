-- =============================================================================
-- MK TRADERS — Migration 0014: International Multi-Currency Payments & Disputes
-- =============================================================================
-- Forward-only additive migration. Never modifies applied migrations 0001-0013.
-- Adds:
--   1. Explicit multi-currency columns on `public.orders`:
--      catalog_currency, payment_currency, provider_currency,
--      provider_amount_subunits, settlement_currency, settlement_amount_subunits,
--      fx_rate, fx_rate_source, fx_rate_timestamp, billing_address,
--      export_incoterms, payment_proof_key, payment_proof_uploaded_at,
--      payment_verified_by, payment_verified_at, dispute_status.
--   2. Multi-currency & 3DS/card-network columns on `public.payments` +
--      PayPal provider support.
--   3. Multi-currency refund columns & idempotency key on `public.order_refunds`.
--   4. Dedicated `public.payment_disputes` table with strict RLS.
--   5. Updated `public.get_admin_analytics` returning per-currency revenue
--      breakdown (`byCurrency`) so mixed currencies are never summed blindly
--      while preserving INR reporting totals.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ORDERS MULTI-CURRENCY, BILLING, SWIFT PROOF & DISPUTE COLUMNS
-- -----------------------------------------------------------------------------

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS catalog_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS payment_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS provider_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS provider_amount_subunits bigint,
  ADD COLUMN IF NOT EXISTS settlement_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS settlement_amount_subunits bigint,
  ADD COLUMN IF NOT EXISTS fx_rate numeric(18, 8) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS fx_rate_source text NOT NULL DEFAULT 'catalog-base',
  ADD COLUMN IF NOT EXISTS fx_rate_timestamp timestamptz,
  ADD COLUMN IF NOT EXISTS billing_address jsonb,
  ADD COLUMN IF NOT EXISTS export_incoterms text,
  ADD COLUMN IF NOT EXISTS payment_proof_key text,
  ADD COLUMN IF NOT EXISTS payment_proof_uploaded_at timestamptz,
  ADD COLUMN IF NOT EXISTS payment_verified_by uuid,
  ADD COLUMN IF NOT EXISTS payment_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispute_status text NOT NULL DEFAULT 'none';

-- Backfill legacy rows safely (idempotent)
UPDATE public.orders
SET
  catalog_currency = COALESCE(NULLIF(catalog_currency, ''), 'INR'),
  payment_currency = COALESCE(NULLIF(payment_currency, ''), NULLIF(currency, ''), 'INR'),
  provider_currency = COALESCE(NULLIF(provider_currency, ''), NULLIF(currency, ''), 'INR'),
  provider_amount_subunits = COALESCE(provider_amount_subunits, ROUND(COALESCE(total_inr, 0) * 100)::bigint),
  settlement_currency = COALESCE(NULLIF(settlement_currency, ''), 'INR'),
  settlement_amount_subunits = COALESCE(settlement_amount_subunits, ROUND(COALESCE(total_inr, 0) * 100)::bigint)
WHERE provider_amount_subunits IS NULL OR settlement_amount_subunits IS NULL;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_dispute_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_dispute_status_check CHECK (
    dispute_status IN ('none', 'open', 'under_review', 'won', 'lost', 'closed')
  );

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_fx_rate_positive_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_fx_rate_positive_check CHECK (fx_rate > 0);

CREATE INDEX IF NOT EXISTS idx_orders_payment_currency_created
  ON public.orders(payment_currency, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_dispute_status
  ON public.orders(dispute_status)
  WHERE dispute_status <> 'none';

-- -----------------------------------------------------------------------------
-- 2. PAYMENTS LEDGER MULTI-CURRENCY, 3DS & PAYPAL SUPPORT
-- -----------------------------------------------------------------------------

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS provider_currency text,
  ADD COLUMN IF NOT EXISTS settlement_currency text NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS settlement_amount_subunits bigint,
  ADD COLUMN IF NOT EXISTS payment_method_detail text,
  ADD COLUMN IF NOT EXISTS card_network text,
  ADD COLUMN IF NOT EXISTS three_ds_status text,
  ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS dispute_status text NOT NULL DEFAULT 'none';

UPDATE public.payments
SET provider_currency = COALESCE(NULLIF(provider_currency, ''), NULLIF(currency, ''), 'INR')
WHERE provider_currency IS NULL;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_reconciliation_status_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_reconciliation_status_check CHECK (
    reconciliation_status IN ('pending', 'matched', 'manual_verified', 'discrepancy', 'disputed')
  );

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_dispute_status_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_dispute_status_check CHECK (
    dispute_status IN ('none', 'open', 'under_review', 'won', 'lost', 'closed')
  );

-- -----------------------------------------------------------------------------
-- 3. ORDER REFUNDS MULTI-CURRENCY & IDEMPOTENCY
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

-- -----------------------------------------------------------------------------
-- 4. PAYMENT DISPUTES / CHARGEBACKS TABLE (STRICT RLS)
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payment_disputes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  order_number text,
  provider text NOT NULL,
  provider_dispute_id text NOT NULL,
  gateway_payment_id text,
  amount_subunits bigint NOT NULL DEFAULT 0 CHECK (amount_subunits >= 0),
  currency text NOT NULL DEFAULT 'INR',
  reason_code text,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'under_review', 'won', 'lost', 'closed')),
  evidence_due_at timestamptz,
  raw_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_disputes_provider_id_unique
  ON public.payment_disputes(provider, provider_dispute_id);

CREATE INDEX IF NOT EXISTS idx_payment_disputes_order_number
  ON public.payment_disputes(order_number)
  WHERE order_number IS NOT NULL;

ALTER TABLE public.payment_disputes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_disputes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.payment_disputes TO service_role;

-- -----------------------------------------------------------------------------
-- 5. MIXED-CURRENCY SAFE ANALYTICS RPC (`get_admin_analytics`)
-- -----------------------------------------------------------------------------
-- Keeps authoritative INR reporting KPIs (catalog/settlement INR base) AND adds
-- `byCurrency` grouping net revenue & order counts in each original payment
-- currency so mixed foreign currencies are never summed as equivalent.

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

  -- 4. Revenue by Category
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_category
  FROM (
    SELECT
      COALESCE(NULLIF(p.category_slug, ''), lower(regexp_replace(COALESCE(oi.category_name, 'general'), '[^a-zA-Z0-9]+', '-', 'g'))) AS category_slug,
      COALESCE(NULLIF(oi.category_name, ''), p.category_slug, 'General') AS category_name,
      ROUND(COALESCE(SUM(oi.line_total_inr), 0)::numeric, 2) AS revenue_inr,
      COALESCE(SUM(oi.quantity), 0)::int AS units_sold
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    LEFT JOIN public.products p ON p.id = oi.product_id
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

  -- 5. Top 10 Products by Revenue
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_top_products
  FROM (
    SELECT
      COALESCE(oi.product_id, oi.sku, 'unknown') AS product_id,
      COALESCE(NULLIF(oi.product_name, ''), oi.product_id, 'Product') AS product_name,
      ROUND(COALESCE(SUM(oi.line_total_inr), 0)::numeric, 2) AS revenue_inr,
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

  -- 8. Qualified Revenue by Original Payment Currency (never mixes foreign currencies together)
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.revenue_inr DESC), '[]'::jsonb) INTO v_by_currency
  FROM (
    SELECT
      UPPER(COALESCE(NULLIF(o.payment_currency, ''), NULLIF(o.currency, ''), 'INR')) AS currency,
      COUNT(*)::int AS orders_count,
      COALESCE(SUM(COALESCE(o.provider_amount_subunits, ROUND(COALESCE(o.total_inr, 0) * 100)::bigint)), 0)::bigint AS gross_subunits,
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
