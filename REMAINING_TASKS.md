# MK Traders — Production Readiness & Verification Status

This document records **verified codebase implementation**, **test suites**, and **external credentials/manual verification steps** required before serving live production traffic.

---

## 1. Implemented in Codebase

### Database Migrations (`supabase/migrations/`)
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

> Note: There is no standalone `supabase/seed.sql` file; initial catalog definitions live in `src/data/products.ts` and `src/data/categories.ts`.

### Storefront, Admin & Worker Architecture
- **Unified Single Cloudflare Worker**: `wrangler.jsonc` deploys via `"main": "worker/open-next-entry.ts"` with `@opennextjs/cloudflare`, `MEDIA_BUCKET`, `ASSETS`, `WORKER_SELF_REFERENCE`, and `triggers.crons: ["*/15 * * * *"]`. `src/app/api/[...path]/route.ts` bridges `/api/*` directly into `worker/index.ts` with Cloudflare runtime bindings via `getCloudflareContext({ async: true })`.
- **Server-Authoritative Checkout Pricing**: Both `POST /api/orders` and `POST /api/payments/create-order` price items exclusively via `validateAndPriceOrderItems` -> `loadAuthoritativeProducts`, failing closed (`503 CATALOG_UNAVAILABLE`) in production when Supabase is unavailable and never backfilling missing products from static catalogs.
- **Security & Error Hygiene**:
  - Persisted rate limiting (`worker/lib/rateLimit.ts`) trusts only validated `cf-connecting-ip` headers (ignoring spoofable `x-forwarded-for` / `x-real-ip`).
  - All Supabase database failures are inspected server-side (`inspectSupabaseError`) and return safe generic client messages with stable error codes — never raw PostgreSQL/PostgREST SQL errors.
  - Supabase Auth JWT + `public.user_roles` (`admin`/`super_admin`) + AAL2 MFA enforcement (`REQUIRE_ADMIN_MFA`), guest order privacy via SHA-256 hashed access tokens (`POST /api/orders/lookup` and `X-Order-Token` header).
- **Email Outbox & Cron**: Transactional order/payment/shipping/refund notifications persist to `email_outbox` (`event_key` deduplicated, exponential backoff retries, test-domain guard) and are flushed by `processEmailOutbox` alongside `reconcilePendingPayments` in `worker/index.ts` `scheduled()`.
- **SEO & Analytics**:
  - `get_admin_analytics` and `worker/modules/analytics.ts` bucket strictly in `Asia/Kolkata` (IST) and fail closed with 503 in production on DB error.
  - `src/app/sitemap.ts` uses real `updatedAt` timestamps (omitting fabricated `new Date()`), excludes `/llms.txt`, and `src/app/admin/layout.tsx` enforces `noindex, nofollow, nocache`.

---

## 2. Payment Provider Status

| Provider | Server Order Creation (`POST /api/payments/create-order`) | Server Verification (`POST /api/payments/verify`) | Webhook Handler (`POST /api/payments/webhook/:provider`) | Client Checkout UI (`src/views/PaymentPage.tsx`) | Production Default |
|---|---|---|---|---|---|
| **Razorpay** | Implemented (authoritative Supabase pricing, subunit `INR * 100`, `reserveStockForPendingPayment`, `upsertPaymentLedger`) | Implemented (HMAC-SHA256 `orderId\|paymentId`, commits reservation, updates order & ledger) | Implemented (`x-razorpay-signature` HMAC-SHA256, amount/currency validation, two-phase claim/complete/fail, partial/full refunds) | **Complete** (Razorpay Checkout JS modal + `/api/payments/verify`) | **Primary (`PAYMENT_PROVIDER=razorpay`)** |
| **Stripe** | Implemented (optional backend provider via env secrets) | Implemented (queries Stripe PaymentIntent API) | Implemented (`stripe-signature` verification, two-phase lifecycle) | Backend-only (no Stripe Elements UI in `PaymentPage.tsx`) | Optional |
| **Cashfree** | Implemented (optional backend provider via env secrets) | Implemented (queries Cashfree Orders API) | Implemented (`x-webhook-signature` + timestamp HMAC-SHA256) | Backend-only (no Cashfree drop-in SDK UI in `PaymentPage.tsx`) | Optional |

---

## 3. Automated Checks (Bun)

- `bun run typecheck` — TypeScript check across Next.js app & Worker.
- `bun run lint` — ESLint flat config (`eslint-config-next` + `typescript-eslint`).
- `bun run test:unit` — Vitest unit & local-worker tests (`tests/unit/*.test.{ts,tsx}`).
- `bun run test:integration` — Live staging Postgres/Supabase RPC integration tests (`tests/integration/supabase.test.ts`), gated on `SUPABASE_TEST_URL` and `SUPABASE_TEST_SERVICE_KEY`.
- `bun run build` — Production Next.js build.
- `bun run cf:build` — OpenNext Cloudflare Worker build.
- `bunx wrangler deploy --dry-run` — Cloudflare Worker bundle & binding verification.
- `bun run test:e2e` — Playwright smoke & `@axe-core/playwright` accessibility checks (`tests/e2e/smoke.spec.ts`).

---

## 4. External Setup & Manual Steps Before Live Launch

1. **Apply Migrations 0001–0013** in exact numerical order against staging, then production Supabase Postgres (verify with `SELECT count(*) FROM pg_proc WHERE proname = 'adjust_inventory_atomic'` returning `1`, and confirm `email_outbox` and IST `get_admin_analytics` exist).
2. **Bootstrap Super Admin**: Create owner account in Supabase Auth, enable TOTP MFA (AAL2), and run `SELECT public.bootstrap_first_super_admin('mktrader8057@gmail.com');`.
3. **Configure Production Secrets & Vars** (`bunx wrangler secret put <NAME> --env production`):
   - `SESSION_SECRET` (min 32 chars), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - `EMAIL_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`
4. **Provision Cloudflare R2 Bucket** (`mk-traders-media`), custom media domain (`R2_PUBLIC_BASE_URL` / `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`), register Razorpay webhook (`https://<domain>/api/payments/webhook/razorpay`), and verify Cron Trigger (`*/15 * * * *`) is enabled.
5. **Business Credentials When Available**: Populate confirmed FSSAI license number (`credentialsPlaceholders.fssai`) and bank beneficiary details (`bankTransferPlaceholders`) in `src/config/business.ts` if direct bank transfer is desired.
6. **Staging Verification**: Run `bun run test:integration` against staging Supabase, verify `/api/health` returns `200`, and run a ₹1 Razorpay test transaction + partial/full refund + webhook replay check.
