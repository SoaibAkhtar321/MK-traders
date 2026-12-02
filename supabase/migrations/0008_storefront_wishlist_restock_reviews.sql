-- =============================================================================
-- MK Traders — Migration 0008
-- Storefront Persistence: Customer Wishlists, Back-in-Stock Notifications,
-- and Verified-Purchaser Product Reviews with Moderation
-- =============================================================================

-- 1. Persisted customer wishlists (logged-in users)
CREATE TABLE IF NOT EXISTS public.customer_wishlists (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_wishlists_user_created
  ON public.customer_wishlists (user_id, created_at DESC);

ALTER TABLE public.customer_wishlists ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own wishlist" ON public.customer_wishlists;
CREATE POLICY "Users manage own wishlist"
  ON public.customer_wishlists
  FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Service role full access to customer_wishlists" ON public.customer_wishlists;
CREATE POLICY "Service role full access to customer_wishlists"
  ON public.customer_wishlists
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 2. Back-in-stock notification subscriptions (rate-limited public signup)
CREATE TABLE IF NOT EXISTS public.back_in_stock_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id TEXT NOT NULL,
  variant_id TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'notified', 'cancelled')),
  notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, email)
);

CREATE INDEX IF NOT EXISTS idx_restock_subs_product_status
  ON public.back_in_stock_subscriptions (product_id, status);

ALTER TABLE public.back_in_stock_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access to back_in_stock_subscriptions" ON public.back_in_stock_subscriptions;
CREATE POLICY "Service role full access to back_in_stock_subscriptions"
  ON public.back_in_stock_subscriptions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. Product reviews — verified purchasers only, moderated by admins
CREATE TABLE IF NOT EXISTS public.product_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  order_number TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  verified_purchase BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  moderation_note TEXT,
  moderated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  moderated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_product_reviews_product_status
  ON public.product_reviews (product_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_product_reviews_status_created
  ON public.product_reviews (status, created_at DESC);

ALTER TABLE public.product_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read approved product reviews" ON public.product_reviews;
CREATE POLICY "Public read approved product reviews"
  ON public.product_reviews
  FOR SELECT
  TO anon, authenticated
  USING (status = 'approved');

DROP POLICY IF EXISTS "Users read own product reviews" ON public.product_reviews;
CREATE POLICY "Users read own product reviews"
  ON public.product_reviews
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Service role full access to product_reviews" ON public.product_reviews;
CREATE POLICY "Service role full access to product_reviews"
  ON public.product_reviews
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
