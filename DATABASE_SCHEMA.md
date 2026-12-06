# MK Traders — Database Schema & Row Level Security (Supabase PostgreSQL)

All relational schema definitions, atomic RPCs, and security policies live in forward-only versioned SQL migrations under `/supabase/migrations/`:

1. `0001_initial_marketplace_schema.sql` — Core tables, indexes, constraints, and `updated_at` triggers.
2. `0002_row_level_security.sql` — Strict Row Level Security (RLS) policies and RBAC helper functions (`has_role()`, `is_admin()`, `is_super_admin()`).
3. `0003_phase_c_order_idempotency_and_cod.sql` — Order idempotency keys and COD tracking columns.
4. `0004_phase_d_customer_account_and_bulk_enquiries.sql` — Customer accounts, saved addresses, and wholesale/export enquiries.
5. `0005_phase_e_rbac_rls_hardening.sql` — RBAC and RLS hardening, last-`super_admin` protection.
6. `0006_security_persistence_and_rate_limits.sql` — Persisted `rate_limits` + `check_rate_limit` RPC, `revoked_admin_sessions`, `processed_webhooks`, `pending_payment_sessions`, `idempotent_orders`, and `customer_carts`.
7. `0007_admin_analytics_inventory_orders_seo.sql` — Admin analytics foundations, inventory movements, order events/notes/refunds, SEO fields.
8. `0008_storefront_wishlist_restock_reviews.sql` — `customer_wishlists`, `back_in_stock_subscriptions`, and `product_reviews` with RLS.
9. `0009_official_business_settings.sql` — Official M.K. Traders business identity, GSTIN, IEC, Udyam MSME, contact phone, and email defaults.
10. `0010_p0_p1_orders_payments_inventory_images_analytics.sql` — Atomic `create_order_atomic` (advisory-lock idempotency + row-locked stock deduction), unified `adjust_inventory_atomic`, `reserve_stock_atomic` / `commit_stock_reservation` / `release_stock_reservation`, `approve_return_restock_atomic`, `upsert_payment_ledger`, two-phase webhook RPCs (`begin_webhook_processing` / `complete_webhook_processing` / `fail_webhook_processing`), and `sync_product_images_atomic`.
11. `0011_showroom_location_settings.sql` — Adds `showroom_label`, `showroom_latitude`, and `showroom_longitude` to `public.business_settings`.
12. `0012_email_outbox.sql` — Adds `public.email_outbox` (strict `service_role`-only RLS) and atomic `public.claim_due_email_outbox(p_limit)` (`FOR UPDATE SKIP LOCKED`) for reliable transactional email delivery with retries and `event_key` deduplication.
13. `0013_analytics_ist_boundaries.sql` — Replaces `public.get_admin_analytics(p_from, p_to, p_granularity)` with strict `Asia/Kolkata` (IST) day/week/month bucketing, accurate partial/full refund net revenue accounting, and exact alignment with the Worker/UI analytics contract.
14. `0014_international_multicurrency_payments.sql` — Forward-only international multi-currency extension: adds `base_amount_inr`, `base_amount_subunits`, `presentment_currency`, `presentment_amount_subunits`, `fx_rate_used`, `fx_rate_source`, `fx_rate_timestamp`, `settlement_currency`, `payment_provider`, `billing_address`, `bank_transfer_proof_key`, `bank_transfer_reference`, `dispute_status` on `public.orders`; multi-currency columns on `public.payments` and `public.order_refunds` (`idempotency_key` unique index scoped per `(order_number, idempotency_key)`); creates `public.payment_disputes` with strict `service_role`-only RLS; updates `get_admin_analytics` with mixed-currency-safe `byCurrency` breakdown.
15. `0015_remediate_schema_and_analytics.sql` — Forward-only convergence migration: ensures `orders.request_hash`, `orders.refunded_inr`, `orders.gateway_order_id`, `orders.gateway_payment_id`, `orders.transaction_ref` and their partial indexes exist; updates `payments_provider_check` to include `'paypal'`; enforces unique partial indexes on `order_refunds(order_number, idempotency_key)` and `order_refunds(provider, gateway_refund_id)`; adds `business_settings.gateway_prefs jsonb` for persisted gateway toggles; replaces 29-argument `create_order_atomic` matching exact `orders`/`order_items` columns; and replaces `get_admin_analytics` with exact `order_items` snapshot joins and refund-netted multi-currency `byCurrency` accounting (`net_subunits`, `gross_subunits`, `refunded_subunits`, `revenue_inr`).
16. `0016_web_push_notifications.sql` — Forward-only Web Push schema: creates `public.push_subscriptions` (multi-device per `user_id` + `role_scope` `'customer' | 'admin'`, strict owner + `is_admin()` RLS) and `public.push_notification_outbox` (`service_role`-only, `event_key` deduplication, retry tracking) with atomic `public.claim_due_push_outbox(p_limit)` (`FOR UPDATE SKIP LOCKED`).
17. `0017_remediate_refunds_returns_webhooks_push.sql` — Forward-only remediation migration: adds `order_refunds` `'unknown'` outcome state, `error_message`, `raw_meta`, `updated_at`, and unique partial indexes + `reserve_order_refund_atomic` and `finalize_order_refund_atomic`; adds `order_return_restocks` for item-level partial/full return QC tracking and idempotent `approve_return_restock_atomic(..., p_items jsonb)`; extends `processed_webhooks` with `'unresolved'` deferral + `defer_webhook_processing` for delayed replay; and creates `push_notification_deliveries` (`uq_push_deliveries_outbox_sub`) for per-device Web Push delivery deduplication.
18. `0018_push_preferences_and_events.sql` — Forward-only Web Push preferences migration: creates `public.push_notification_preferences` (`PRIMARY KEY (user_id, role_scope)`) and adds `last_used_at` tracking on `public.push_subscriptions`.
19. `0019_remediate_audit_f1_f19.sql` — Forward-only audit remediation: enforces terminal-state guards in `finalize_order_refund_atomic`, introduces advisory-locked `record_webhook_refund_atomic` for failed/unmatched refund webhooks, enforces shipped/delivered/failed_delivery/returned state + non-negative quantity + unambiguous variant checks in `approve_return_restock_atomic`, adds stale max-attempt terminal recovery (with `sent_at` on `partial`) to `claim_due_push_outbox`, introduces advisory-locked `upsert_push_subscription_atomic` to atomically transfer browser push endpoint ownership across accounts/scopes on subscribe, revokes direct `authenticated` table privileges on `push_subscriptions` and `push_notification_preferences` (strict `service_role`-only access via Worker APIs), and cleans legacy invalid rows before enforcing the HTTPS endpoint CHECK constraint on `push_subscriptions`.

## Monetary & Security Conventions

- Monetary columns use `numeric(12, 2)` or exact integer minor-unit subunits (`amount_subunits`, `presentment_amount_subunits`) respecting ISO 4217 decimal exponents (`0`, `2`, `3`) to prevent floating-point drift on INR and foreign-currency totals, GST, volume discounts, and refunds.
- Guest order access tokens are never stored in plaintext: `orders.guest_access_token_hash` stores a SHA-256 hex digest.
- All privileged RPCs (`check_rate_limit`, `create_order_atomic`, `adjust_inventory_atomic`, `reserve_stock_atomic`, `commit_stock_reservation`, `release_stock_reservation`, `approve_return_restock_atomic`, `reserve_order_refund_atomic`, `finalize_order_refund_atomic`, `record_webhook_refund_atomic`, `begin_webhook_processing`, `complete_webhook_processing`, `defer_webhook_processing`, `fail_webhook_processing`, `upsert_payment_ledger`, `sync_product_images_atomic`, `claim_due_email_outbox`, `claim_due_push_outbox`, `upsert_push_subscription_atomic`, `get_admin_analytics`) revoke execution from `PUBLIC`, `anon`, and `authenticated` and grant `EXECUTE` strictly to `service_role`.

## Row Level Security (RLS) Highlights

- **Public Storefront Reads**: Anonymous and authenticated shoppers can read only `published` products, active categories, approved reviews, active banners, and public business settings.
- **Customer Isolation**: `profiles`, `addresses`, `customer_wishlists`, `customer_carts`, and customer `orders` enforce `user_id = auth.uid()`.
- **Guest Order Privacy**: Guest orders are never directly readable by `anon`; lookups go through Worker `/api/orders/:orderNumber` or `POST /api/orders/lookup` with constant-time SHA-256 token verification.
- **Internal Operational & API-Mediated Tables**: `rate_limits`, `revoked_admin_sessions`, `processed_webhooks`, `pending_payment_sessions`, `idempotent_orders`, `email_outbox`, `push_subscriptions`, `push_notification_preferences`, `push_notification_outbox`, `push_notification_deliveries`, `order_return_restocks`, `payment_disputes`, and `audit_logs` have RLS enabled with zero direct `anon`/`authenticated` access (accessible only via `service_role` Worker endpoints with SSRF, role-scope, and endpoint validation).

## Applying Migrations

Apply migrations `0001` through `0019` in exact numerical order against your Supabase PostgreSQL instance (`supabase db push` or SQL Editor), then promote your first Super Admin account:

```sql
SELECT public.bootstrap_first_super_admin('<YOUR_AUTH_EMAIL>');
```

There is no standalone `supabase/seed.sql` file; default storefront catalog seed definitions live in `src/data/products.ts` and `src/data/categories.ts`.
