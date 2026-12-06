# MK Traders — Production Readiness & Verification Status

This document records **verified codebase implementation**, **test suites**, and **external credentials/manual verification steps** required before serving live production traffic.

---

## 1. Implemented in Codebase

### Database Migrations (`supabase/migrations/`)
Apply strictly in numerical order `0001` through `0019` (all forward-only):
1. `0001_initial_marketplace_schema.sql` — Core tables, indexes, constraints, triggers.
2. `0002_row_level_security.sql` — RLS policies and role helper functions (`has_role`, `is_admin`, `is_super_admin`).
3. `0003_phase_c_order_idempotency_and_cod.sql` — Order idempotency and COD tracking.
4. `0004_phase_d_customer_account_and_bulk_enquiries.sql` — Customer accounts and trade enquiries.
5. `0005_phase_e_rbac_rls_hardening.sql` — RBAC and RLS hardening.
6. `0006_security_persistence_and_rate_limits.sql` — Persisted rate limits, webhook deduplication, sessions, carts.
7. `0007_admin_analytics_inventory_orders_seo.sql` — Admin analytics, inventory movements, SEO fields.
8. `0008_storefront_wishlist_restock_reviews.sql` — Wishlists, restock alerts, verified product reviews.
9. `0009_official_business_settings.sql` — Verified M.K. Traders GSTIN, IEC, Udyam MSME, address, phone `+91 80573 84418`, email `mktrader8057@gmail.com`.
10. `0010_p0_p1_orders_payments_inventory_images_analytics.sql` — Atomic order creation with advisory-lock idempotency, unified `adjust_inventory_atomic`, `reserve_stock_atomic` / `commit_stock_reservation` / `release_stock_reservation`, `approve_return_restock_atomic`, `upsert_payment_ledger`, two-phase webhook RPCs (`begin_webhook_processing` / `complete_webhook_processing` / `fail_webhook_processing`), and `sync_product_images_atomic`.
11. `0011_showroom_location_settings.sql` — Adds `showroom_label`, `showroom_latitude` (`28.9055750`), and `showroom_longitude` (`79.0057781`) columns to `public.business_settings`.
12. `0012_email_outbox.sql` — Adds persistent `public.email_outbox` (`service_role`-only RLS) and atomic `claim_due_email_outbox` RPC for transactional email retry & deduplication.
13. `0013_analytics_ist_boundaries.sql` — Replaces `public.get_admin_analytics` with strict `Asia/Kolkata` (IST) day/week/month bucketing, accurate partial/full refund net revenue accounting, and exact alignment with the Worker/UI payload contract.
14. `0014_international_multicurrency_payments.sql` — Multi-currency order/payment/refund columns (`catalog_currency`, `payment_currency`, `provider_currency`, `fx_rate`, `billing_address`, `payment_proof_key`, `dispute_status`), `public.payment_disputes` with strict RLS, PayPal support, and per-currency analytics breakdown (`byCurrency`).
15. `0015_remediate_schema_and_analytics.sql` — Schema convergence, `payments_provider_check` (with PayPal), `order_refunds` idempotency indexes, converged `create_order_atomic` & `get_admin_analytics`, and `gateway_preferences`.
16. `0016_web_push_notifications.sql` — `public.push_subscriptions` and deduplicated retryable `public.push_notification_outbox` with `claim_due_push_outbox` locked to `service_role`.
17. `0017_remediate_refunds_returns_webhooks_push.sql` — Durable 3-phase refund lifecycle (`reserve_order_refund_atomic`, `finalize_order_refund_atomic`), multi-item idempotent return restocking (`order_return_restocks`, updated `approve_return_restock_atomic`), `processed_webhooks` `'unresolved'` status & `defer_webhook_processing` for transient replay safety, and `push_notification_deliveries` per-device dedupe.
18. `0018_push_preferences_and_events.sql` — Per-user/per-scope `public.push_notification_preferences` and `push_subscriptions.last_used_at` tracking.
19. `0019_remediate_audit_f1_f19.sql` — Forward-only audit hardening: refund terminal-state guard in `finalize_order_refund_atomic`, advisory-locked `record_webhook_refund_atomic` for failed/unmatched refund webhooks, strict return-restock order state & variant guards in `approve_return_restock_atomic`, `claim_due_push_outbox` max-attempt terminal recovery (`sent_at` on `partial`), advisory-locked `upsert_push_subscription_atomic` for atomic cross-account endpoint ownership transfer, and `service_role`-only table privileges + legacy row cleanup + HTTPS endpoint CHECK constraint on `push_subscriptions` / `push_notification_preferences`.

> Note: There is no standalone `supabase/seed.sql` file; initial catalog definitions live in `src/data/products.ts` and `src/data/categories.ts`.

### Storefront, Admin & Worker Architecture
- **Unified Single Cloudflare Worker**: `wrangler.jsonc` deploys via `"main": "worker/open-next-entry.ts"` with `@opennextjs/cloudflare`, `MEDIA_BUCKET`, `ASSETS`, `WORKER_SELF_REFERENCE`, dev `crons: []`, and staging/prod `triggers.crons: ["*/15 * * * *"]`. In Cloudflare Workers, `worker/open-next-entry.ts` routes `/api/*` directly into `worker/index.ts` (when `API_WORKER_URL` is unset), while `src/app/api/[...path]/route.ts` handles local Next.js dev and validated external proxy origins.
- **Server-Authoritative Checkout Pricing & Multi-Currency**: Both `POST /api/orders` and `POST /api/payments/create-order` price items exclusively via `validateAndPriceOrderItems` -> `loadAuthoritativeProducts`, failing closed (`503 CATALOG_UNAVAILABLE`) in production when Supabase is unavailable, with server-authoritative FX conversion for non-INR export orders.
- **Durable Refunds, Returns & Webhook Replay**: Refunds enforce explicit client `Idempotency-Key` in production, send Razorpay `X-Refund-Idempotency` with HTTP `409` → `'unknown'` handling, reserve refundable balance atomically before calling the gateway, enforce terminal-state RPC guards (`finalize_order_refund_atomic`), and reconcile/handle failed & unmatched refund webhooks atomically (`record_webhook_refund_atomic`). Stripe (`±300s` + multi-`v1`) and Cashfree (`±300s`) webhook timestamps are verified. Return restocks enforce shipped/delivered/failed_delivery/returned order state, reject negative quantities, and require unambiguous variants.
- **Web Push Notifications (RFC 8291 + RFC 8292)**: `worker/lib/webPush.ts` implements VAPID JWT signing and AES-128-GCM payload encryption with strict vendor endpoint SSRF validation; `worker/modules/push.ts`, `public/sw.js`, and `src/components/PushNotificationsCard.tsx` manage multi-device subscriptions (persisted exclusively via `service_role` APIs), per-device delivery dedupe, stale max-attempt outbox recovery, admin role-revocation cleanup, and `ctx.waitUntil` outbox flushing.
- **Security & Error Hygiene**:
  - Persisted rate limiting (`worker/lib/rateLimit.ts`) trusts only validated `cf-connecting-ip` headers (ignoring spoofable `x-forwarded-for` / `x-real-ip`).
  - All Supabase database failures are inspected server-side (`inspectSupabaseError`) and return safe generic client messages with stable error codes — never raw PostgreSQL/PostgREST SQL errors.
  - Supabase Auth JWT + `public.user_roles` (`admin`/`super_admin`) + AAL2 MFA enforcement (`REQUIRE_ADMIN_MFA`), guest order privacy via SHA-256 hashed access tokens (`POST /api/orders/lookup` and `X-Order-Token` header), and fail-closed `gateway-settings` in production.
- **Email Outbox & Cron**: Transactional order/payment/shipping/refund notifications persist to `email_outbox` (`event_key` deduplicated, exponential backoff retries, test-domain guard) and are flushed by `processEmailOutbox` alongside `reconcilePendingPayments` and `processPushOutbox` in `worker/index.ts` `scheduled()`.
- **SEO & Analytics**:
  - `get_admin_analytics` and `worker/modules/analytics.ts` bucket strictly in `Asia/Kolkata` (IST), track multi-currency breakdown (`byCurrency`), and fail closed with 503 in production on DB error.
  - `src/app/sitemap.ts` uses real `updatedAt` timestamps (omitting fabricated `new Date()`), excludes `/llms.txt`, and `src/app/admin/layout.tsx` enforces `noindex, nofollow, nocache`.

---

## 2. Payment Provider & Notification Status

| Capability / Provider | Server Order / Delivery Creation | Server Verification / Handling | Webhook Handler (`POST /api/payments/webhook/:provider`) | Client UI (`src/views/PaymentPage.tsx` / Account / Admin) | Status |
|---|---|---|---|---|---|
| **Razorpay** | Implemented (authoritative Supabase pricing, subunit `INR * 100` or supported multi-currency, `reserveStockForPendingPayment`, `upsertPaymentLedger`) | Implemented (HMAC-SHA256 `orderId\|paymentId`, commits reservation, updates order & ledger) | Implemented (`x-razorpay-signature` HMAC-SHA256, amount/currency validation, two-phase claim/complete/fail/defer, partial/full refunds, disputes) | **Complete** (Razorpay Checkout JS modal + `/api/payments/verify`) | **Primary (`PAYMENT_PROVIDER=razorpay`)** |
| **PayPal (Orders v2)** | Implemented (OAuth2 + Orders v2 creation, non-INR international currencies, durable stock reservation) | Implemented (Orders v2 capture + status validation + currency/amount check) | Implemented (`paypal-transmission-sig` certificate verification, captures, refunds, disputes) | **Complete** (PayPal checkout launch/capture in `PaymentPage.tsx`) | Optional International |
| **Stripe** | Implemented (gated behind `STRIPE_INDIA_ELIGIBLE=true`) | Implemented (queries Stripe PaymentIntent API) | Implemented (`stripe-signature` verification, two-phase lifecycle) | Backend-only (no Stripe Elements UI in `PaymentPage.tsx`) | Optional |
| **Cashfree** | Implemented (optional backend provider via env secrets) | Implemented (queries Cashfree Orders API) | Implemented (`x-webhook-signature` + timestamp HMAC-SHA256) | Backend-only (no Cashfree drop-in SDK UI in `PaymentPage.tsx`) | Optional |
| **Web Push** | Implemented (`push_subscriptions`, `push_notification_outbox`, VAPID P-256 + AES-128-GCM, `ctx.waitUntil` + Cron) | Implemented (SSR/SSRF vendor allowlist, fail-closed auth, role-revocation cleanup, per-device dedupe) | N/A | **Complete** (`PushNotificationsCard.tsx` in Account & Admin, `/sw.js` push & click handlers) | Ready (needs VAPID keys) |

---

## 3. Automated Checks (Bun — `bun.lock`)

- `bun run typecheck` — TypeScript check across Next.js app & Worker.
- `bun run lint` — ESLint flat config (`eslint-config-next` + `typescript-eslint`).
- `bun run test:unit` — Vitest unit & local-worker tests (`tests/unit/*.test.{ts,tsx}`).
- `bun run test:integration` — Live staging Postgres/Supabase RPC integration tests (`tests/integration/supabase.test.ts`), gated on `SUPABASE_TEST_URL` and `SUPABASE_TEST_SERVICE_KEY` (when unset, validates migration SQL statically).
- `bun run build` — Production Next.js build.
- `bun run cf:build` — OpenNext Cloudflare Worker build.
- `bunx wrangler deploy --env="" --dry-run && bunx wrangler deploy --env staging --dry-run && bunx wrangler deploy --env production --dry-run` — Cloudflare Worker bundle & binding verification.
- `bun run test:e2e` — Playwright smoke & `@axe-core/playwright` accessibility checks (`tests/e2e/smoke.spec.ts`).

---

## 4. External Setup & Manual Steps Before Live Launch

1. **Apply Migrations `0001`–`0019`** in exact numerical order against staging, then production Supabase Postgres (verify `adjust_inventory_atomic`, `reserve_order_refund_atomic`, `finalize_order_refund_atomic`, `record_webhook_refund_atomic`, `approve_return_restock_atomic`, `order_return_restocks`, `push_subscriptions`, `push_notification_preferences`, `push_notification_deliveries`, `claim_due_push_outbox`, `upsert_push_subscription_atomic`, `email_outbox`, and `get_admin_analytics` exist cleanly).
2. **Bootstrap Super Admin**: Create owner account in Supabase Auth, enable TOTP MFA (AAL2), and run `SELECT public.bootstrap_first_super_admin('mktrader8057@gmail.com');`.
3. **Configure Production Secrets & Vars** (`bunx wrangler secret put <NAME> --env production`):
   - `SESSION_SECRET` (min 32 chars), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (and `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `FX_RATE_API_URL`/`FX_RATES_JSON` if international multi-currency checkout is enabled)
   - `EMAIL_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (for Web Push notifications)
4. **Provision Cloudflare R2 Bucket** (`mk-traders-media`), custom media domain (`R2_PUBLIC_BASE_URL` / `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`), register Razorpay webhook (`https://<domain>/api/payments/webhook/razorpay`) and PayPal webhook if active, and verify Cron Trigger (`*/15 * * * *`) is enabled.
5. **Business Credentials When Available**: Populate confirmed FSSAI license number (`credentialsPlaceholders.fssai`) and bank beneficiary details (`bankTransferPlaceholders`) in `src/config/business.ts` if direct bank transfer is desired.
6. **Staging Verification**: Run `bun run test:integration` against staging Supabase with `SUPABASE_TEST_URL` & `SUPABASE_TEST_SERVICE_KEY`, verify `/api/health` returns `200`, and run a ₹1 Razorpay test transaction + partial/full refund + webhook replay + Web Push delivery test.
