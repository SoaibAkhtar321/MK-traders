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
10. `0010_p0_p1_orders_payments_inventory_images_analytics.sql` — Atomic order creation with advisory-lock idempotency, unified `adjust_inventory_atomic` RPC, payment-based `get_admin_analytics`, payment ledger (`upsert_payment_ledger`), webhook lifecycle (`claim/complete/fail`), and `sync_product_images_atomic`. Explicit `DROP FUNCTION IF EXISTS` statements precede replaced signatures.
11. `0011_showroom_location_settings.sql` — Adds `showroom_label`, `showroom_latitude` (`28.9055750`), and `showroom_longitude` (`79.0057781`) columns to `public.business_settings`.

> Note: There is no standalone `supabase/seed.sql` file; initial catalog definitions live in `src/data/products.ts` and `src/data/categories.ts`.

### Storefront, Admin & Worker Features
- **Security & Auth**: Persisted rate limiting (`worker/lib/rateLimit.ts`), Turnstile verification on signup/enquiries/guest checkout, Supabase Auth JWT + `public.user_roles` (`admin`/`super_admin`) + AAL2 MFA enforcement (`REQUIRE_ADMIN_MFA`), guest order privacy via SHA-256 hashed access tokens (`POST /api/orders/lookup` and `X-Order-Token` header).
- **Inventory & Media**: Unified `adjust_inventory_atomic` RPC with `manual_adjustment` / order stock tracking; multi-image persistence via `sync_product_images_atomic`, primary image toggle, last-image guard, and R2 orphaned object deletion (`worker/modules/r2.ts`).
- **Category Attributes & Units**: `src/config/categoryAttributes.ts` wired across Admin product editor, `ProductDetailPage`, `CartDrawer`/`CartPage`, `CheckoutPage`, `TrackOrderPage`, order confirmation/invoices, and validated server-side in `worker/modules/products.ts`.
- **Contact & Showroom Consistency**: Single source of truth in `BusinessSettings` defaulting to `+91 80573 84418` (`tel:+918057384418` and `https://wa.me/918057384418` "Chat on WhatsApp" buttons across Contact, Product/Bulk Enquiries, Footer, Policies, Order Emails, `llms.txt`, `llms-full.txt`, and `Organization`/`LocalBusiness` JSON-LD). Showroom map section (`#visit-showroom`) with lazy Google Maps embed (`28.9055750, 79.0057781`), directions link, and `GeoCoordinates` + `hasMap` schema.
- **Launch Hygiene**:
  - Demo promo codes (`DEMO10`, `WELCOME5`) are disabled in production unless `ENABLE_DEMO_PROMOS=true` (Worker) and `NEXT_PUBLIC_ENABLE_DEMO_PROMOS=true` (client) are explicitly set.
  - Direct Bank Transfer option & placeholder bank credentials remain hidden and rejected (`503 BANK_TRANSFER_UNAVAILABLE`) while `BUSINESS_CONFIG.bankTransferPlaceholders` contains `[Insert ...]` strings.
  - Bracketed `[Insert ...]` strings are filtered from `ProductDetailPage` specification tables and removed from public policy copy.
  - Manual dispatch tracking in `worker/modules/shipping.ts` persists courier name & tracking numbers without fabricating events.

---

## 2. Payment Provider Code-Trace Status

| Provider | Server Order Creation (`POST /api/payments/create-order`) | Server Verification (`POST /api/payments/verify`) | Webhook Handler (`POST /api/payments/webhook/:provider`) | Client Checkout UI (`src/views/PaymentPage.tsx`) | Live API Test Status |
|---|---|---|---|---|---|
| **Razorpay** | Implemented (`https://api.razorpay.com/v1/orders`, Basic Auth, subunit `INR * 100`, `reserveStockForPendingPayment`, `upsertPaymentLedger`) | Implemented (HMAC-SHA256 `orderId\|paymentId` with `RAZORPAY_KEY_SECRET`, commits reservation, updates order & ledger) | Implemented (`x-razorpay-signature` HMAC-SHA256 check with `RAZORPAY_WEBHOOK_SECRET`, amount/currency validation, two-phase webhook claim/complete/fail) | **Implemented** (loads `checkout.razorpay.com/v1/checkout.js`, opens Razorpay Checkout modal, calls `/api/payments/verify`) | **Not run locally** (no live/test Razorpay credentials in sandbox) |
| **Stripe** | Implemented (`https://api.stripe.com/v1/payment_intents`, INR subunits, `reserveStockForPendingPayment`, `upsertPaymentLedger`) | Implemented (queries Stripe PaymentIntent API, verifies `status === 'succeeded'`, amount, currency) | Implemented (`stripe-signature` timestamp + HMAC-SHA256 verification with `STRIPE_WEBHOOK_SECRET`, two-phase webhook lifecycle) | Partial (`PaymentPage.tsx` does not embed Stripe Elements Card UI; relies on redirect/external completion or verify call) | **Not run locally** (no Stripe keys in sandbox) |
| **Cashfree** | Implemented (`api.cashfree.com` / `sandbox.cashfree.com`, creates `payment_session_id`) | Implemented (queries Cashfree Orders API, verifies `order_status === 'PAID'`) | Implemented (`x-webhook-signature` + timestamp HMAC-SHA256 verification with `CASHFREE_WEBHOOK_SECRET`) | Partial (`PaymentPage.tsx` does not embed Cashfree JS SDK drop-in modal; relies on verify call) | **Not run locally** (no Cashfree keys in sandbox) |

---

## 3. Automated Checks

- `npm run typecheck` — TypeScript check across Next.js app & Worker.
- `npm run lint` — ESLint flat config (`eslint-config-next` + `typescript-eslint`).
- `npm test` — Vitest unit tests (`tests/unit/*.test.{ts,tsx}`).
- `npm run test:integration` — Postgres/Supabase RPC integration tests (`tests/integration/supabase.test.ts`), gated on `SUPABASE_TEST_URL` and `SUPABASE_TEST_SERVICE_KEY`.
- `npx playwright test` — Playwright smoke & `@axe-core/playwright` accessibility checks (`tests/e2e/smoke.spec.ts`).

---

## 4. External Setup & Manual Steps Before Live Launch

1. **Apply Migrations 0001–0011** in exact numerical order against the production Supabase Postgres database (verify with `SELECT count(*) FROM pg_proc WHERE proname = 'adjust_inventory_atomic'` returning `1`).
2. **Bootstrap Super Admin**: Create owner account in Supabase Auth, enable TOTP MFA (AAL2), and run `SELECT public.bootstrap_first_super_admin('mktrader8057@gmail.com');`.
3. **Configure Production Secrets & Vars** (`wrangler secret put` / Cloudflare dashboard):
   - `SESSION_SECRET` (min 32 chars), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (and/or Stripe/Cashfree keys)
   - `EMAIL_API_KEY`, `EMAIL_FROM`, `CRON_SECRET`
4. **Provision Cloudflare R2 Bucket** (`mk-traders-media`), custom media domain (`R2_PUBLIC_BASE_URL` / `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`), and register gateway webhook URLs (`https://<domain>/api/payments/webhook/razorpay`).
5. **Business Credentials When Available**: Populate confirmed FSSAI license number (`credentialsPlaceholders.fssai`) and bank beneficiary details (`bankTransferPlaceholders`) in `src/config/business.ts` if direct bank transfer is desired.
6. **Live E2E Sanity Check**: Verify `/api/health` returns `200`, run `SUPABASE_TEST_URL` integration suite, and execute a ₹1 Razorpay test transaction + refund.
