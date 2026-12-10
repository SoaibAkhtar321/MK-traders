-- Migration 0032
-- Grant only the table privileges required by the application.
-- Existing RLS policies remain unchanged.
-- No additional privileges are granted to anon.

-- Customer addresses
GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.addresses TO service_role;

-- Audit logs
GRANT SELECT
ON TABLE public.audit_logs TO service_role;

-- Back-in-stock subscriptions
GRANT INSERT, UPDATE
ON TABLE public.back_in_stock_subscriptions TO service_role;

-- Bulk enquiries
GRANT SELECT, INSERT, UPDATE
ON TABLE public.bulk_enquiries TO service_role;

-- Business settings
GRANT SELECT, INSERT, UPDATE
ON TABLE public.business_settings TO service_role;

-- Customer carts
GRANT SELECT, INSERT, UPDATE
ON TABLE public.carts TO service_role;

GRANT SELECT, INSERT, DELETE
ON TABLE public.cart_items TO service_role;

-- Categories
GRANT SELECT, INSERT, UPDATE
ON TABLE public.categories TO service_role;

-- Customer wishlists
GRANT SELECT, INSERT, DELETE
ON TABLE public.customer_wishlists TO service_role;

-- Inventory
GRANT INSERT, UPDATE
ON TABLE public.inventory TO service_role;

-- Order records
GRANT SELECT
ON TABLE public.order_events TO service_role;

GRANT SELECT, INSERT
ON TABLE public.order_notes TO service_role;

GRANT SELECT, UPDATE
ON TABLE public.order_refunds TO service_role;

GRANT SELECT, UPDATE
ON TABLE public.orders TO service_role;

-- Payments
GRANT SELECT
ON TABLE public.payments TO service_role;

-- Webhook records
GRANT SELECT
ON TABLE public.processed_webhooks TO service_role;

-- Product catalog and media
GRANT SELECT
ON TABLE public.product_images TO service_role;

GRANT INSERT, DELETE
ON TABLE public.product_media TO service_role;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.product_reviews TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.products TO service_role;

-- Customer profiles
GRANT SELECT, INSERT, UPDATE
ON TABLE public.profiles TO authenticated;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.profiles TO service_role;

-- Inventory history
GRANT SELECT
ON TABLE public.stock_movements TO service_role;

-- User roles
GRANT SELECT
ON TABLE public.user_roles TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.user_roles TO service_role;
