-- =============================================================================
-- MK TRADERS — Migration 0013: IST (Asia/Kolkata) Analytics RPC & Contract Fix
-- =============================================================================
-- Forward-only migration replacing `public.get_admin_analytics` so:
-- 1. All day / week / month series bucketing uses `Asia/Kolkata` timezone
--    (`date_trunc(v_gran, o.created_at AT TIME ZONE 'Asia/Kolkata')`) instead of UTC.
-- 2. Partial refunds (`partially_refunded`) deduct `refunded_inr` from net revenue
--    and count toward `refundsINR` / `refundsCount`; full refunds (`refunded`) are
--    excluded from qualified revenue.
-- 3. Returned JSON matches the exact contract consumed by `worker/modules/analytics.ts`
--    and `AdminAnalyticsTab.tsx` (`kpis`, `previousKpis`, `series`, `byCategory`,
--    `topProducts`, `byStatus`, `byPaymentMethod`, `lowStock`), with `timezone: 'Asia/Kolkata'`.
-- =============================================================================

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

  -- 1. Current period KPIs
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

  -- 2. Previous period KPIs (same window duration immediately before p_from)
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

  -- 4. Revenue by Category (from normalized order_items joined to qualified orders)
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

  -- 7. Qualified Revenue by Payment Method / Provider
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

  -- 8. Low-Stock Alerts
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
    'lowStock', v_low_stock
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_analytics(timestamptz, timestamptz, text) TO service_role;
