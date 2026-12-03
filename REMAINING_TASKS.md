# MK Traders — Production Readiness & Launch Checklist (Parts 1–7)

This checklist separates **completed codebase implementation across Parts 1–7** from **external credentials, third-party dashboard setup, and business sign-off** required before serving live production traffic.

---

## A. Completed & Verified in Codebase (Parts 1–7)

- [x] **Part 1 — Security Hardening & Persistence**:
  - Persisted rate limiting (`worker/lib/rateLimit.ts`, `supabase/migrations/0006_security_persistence_and_rate_limits.sql`) returning `429` with `Retry-After` and `RATE_LIMITED`, plus progressive lockout on failed admin logins.
  - Cloudflare Turnstile verification (`worker/lib/turnstile.ts`, `TurnstileWidget.tsx`) enforced on signup, forgot-password, enquiry forms, and guest checkout (fail-closed in production).
  - Shared `ADMIN_PASSCODE` and first-run setup flow completely removed; admin authentication requires a verified Supabase JWT + `public.user_roles` (`admin` / `super_admin`) + AAL2 MFA enforcement in production, with `no-store` cache headers on `/api/admin/*`.
  - All critical state persisted in Supabase tables (`revoked_admin_sessions`, `processed_webhooks`, `pending_payment_sessions`, `idempotent_orders`, `customer_carts`), removing in-memory production fallbacks.
  - Startup env validation (`worker/lib/env.ts`, `SESSION_SECRET >= 32` chars in production) surfaced via `/api/health` without leaking secrets.
  - Security headers in `next.config.ts` (strict CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `frame-ancestors 'none'`), strict CORS on `/api/*`, JSON body size validation, R2 MIME/magic-byte upload validation, and sanitized error responses.
- [x] **Part 2 — Complete Admin Panel (`/admin/*`)**:
  - SQL-computed Revenue & Analytics Dashboard (`GET /api/admin/analytics`, `AdminAnalyticsTab.tsx`) in `Asia/Kolkata` timezone with date presets, period-over-period KPIs, SVG/CSS charts, category/product breakdowns, and server-generated CSV exports (`worker/lib/csv.ts`).
  - Inventory Control (`AdminInventoryTab.tsx`, `0007_admin_analytics_inventory_orders_seo.sql`): atomic stock decrements/restocks, stock movement audit trail, expired reservation hold release, configurable low-stock alerts, and bulk CSV import with validation preview.
  - Products & Categories (`AdminPage.tsx`, `AdminCategoriesTab.tsx`): live Supabase catalog authority (static catalog limited to dev seed `supabase/seed.sql`), bulk CSV import/export, product duplication, bulk Draft/Published/Archived status actions, full SEO editor (meta title, description, canonical, OG image, FAQs, image alt text) with live Google snippet preview.
  - Orders & Customers (`AdminOrdersTab.tsx`, `AdminCustomersTab.tsx`): order timeline, internal notes, live gateway refunds, in-app printable GST Tax Invoice (with verified GSTIN & IEC) and Packing Slip, bulk order status updates, and server-paginated customer directory + CSV export.
  - Verified Reviews Moderation (`AdminReviewsTab.tsx`).
- [x] **Part 3 — Live Payment Gateways & Reconciliation**:
  - Razorpay, Stripe, and Cashfree server-side verification, persisted webhook idempotency (`processed_webhooks`), gateway refund endpoints, automated reconciliation (`reconcilePendingPayments` + Cloudflare Workers `scheduled()` cron every 15 minutes in `wrangler.api.jsonc`), and Admin Payment Setup Checklist (`AdminPaymentsTab.tsx`).
- [x] **Part 4 — Storefront Features**:
  - Account-synced Wishlist (`customer_wishlists`), Recently Viewed products strip, interactive Back-in-Stock email/phone alerts (`back_in_stock_subscriptions`), Verified-Purchaser Product Reviews (`product_reviews`), Product FAQ accordions, and responsive multi-category filtering/search (`ShopPage`, `CategoryPage`, `ProductDetailPage`).
- [x] **Parts 5 & 6 — Technical SEO, Schema.org JSON-LD, AEO & GEO**:
  - Server-rendered canonicals, OpenGraph, and Twitter metadata using per-product/category `canonicalUrl` and `ogImage` overrides.
  - Truthful Schema.org JSON-LD (`Organization`, `WebSite`, `Product` with real verified reviews only, `CollectionPage`, `BreadcrumbList`, `FAQPage`) pulling live business settings from Supabase and strictly stripping placeholder strings.
  - Dynamic `/sitemap.xml`, AI-crawler-aware `/robots.txt`, and live catalog `/llms.txt` & `/llms-full.txt` endpoints.
- [x] **Part 7 — Official Business Registration & Launch Readiness**:
  - Verified M.K. Traders credentials (`GSTIN: 09AEOPH3299C2Z8`, `IEC: AEOPH3299C`, `Udyam: UDYAM-UP-63-0020123`, Registered Address in Lalpur Kalan, Tehsil Tanda, Rampur, UP 244927, Phone/WhatsApp `+91 80573 84418`, Email `mktrader8057@gmail.com`) embedded across storefront Footer, About, Contact, Tax Invoices, Schema JSON-LD, `llms.txt`, and migration `0009_official_business_settings.sql`.

---

## B. External Credentials & Setup Required Before Production Launch

### 1. Supabase Database Migrations & Super Admin Bootstrap
- [ ] Run all 9 SQL migrations in exact order in your production Supabase project:
  1. `supabase/migrations/0001_initial_marketplace_schema.sql`
  2. `supabase/migrations/0002_row_level_security.sql`
  3. `supabase/migrations/0003_phase_c_order_idempotency_and_cod.sql`
  4. `supabase/migrations/0004_phase_d_customer_account_and_bulk_enquiries.sql`
  5. `supabase/migrations/0005_phase_e_rbac_rls_hardening.sql`
  6. `supabase/migrations/0006_security_persistence_and_rate_limits.sql`
  7. `supabase/migrations/0007_admin_analytics_inventory_orders_seo.sql`
  8. `supabase/migrations/0008_storefront_wishlist_restock_reviews.sql`
  9. `supabase/migrations/0009_official_business_settings.sql`
- [ ] Create your owner account via Supabase Auth, enable TOTP MFA on that account, and promote to `super_admin`:
  ```sql
  select public.bootstrap_first_super_admin('mktrader8057@gmail.com');
  ```
- [ ] Configure **Supabase Auth → URL Configuration** (`Site URL` and Redirect URLs for `/auth/callback`, `/reset-password`, `/verify-email`) and Google OAuth client credentials if using Google Sign-In.

### 2. Required Environment Variables & Cloudflare Secrets
- [ ] **Public Frontend (`NEXT_PUBLIC_*`)**:
  - `NEXT_PUBLIC_SITE_URL` (e.g. `https://mktraders.in`)
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` (e.g. `https://media.mktraders.in`)
  - `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
- [ ] **Worker Non-Secret Vars (`wrangler.jsonc` / `wrangler.api.jsonc`)**:
  - `APP_ENV="production"`
  - `APP_URL="https://mktraders.in"`
  - `API_WORKER_URL` (if deploying `mk-traders-api` separately)
  - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `R2_PUBLIC_BASE_URL`
  - `PAYMENT_PROVIDER` (`razorpay` / `stripe` / `cashfree`), `RAZORPAY_KEY_ID` (and/or `STRIPE_PUBLISHABLE_KEY`), `EMAIL_FROM`
- [ ] **Server-Only Worker Secrets (`wrangler secret put ...`)**:
  - `SESSION_SECRET` (cryptographically random string, min 32 chars)
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `TURNSTILE_SECRET_KEY`
  - `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (and/or Stripe/Cashfree secret & webhook keys)
  - Optional: `EMAIL_API_KEY` (Resend), `SHIPROCKET_EMAIL`, `SHIPROCKET_PASSWORD`, `CRON_SECRET`

### 3. Cloudflare R2, Webhooks & Deployment
- [ ] Provision R2 bucket (`npx wrangler r2 bucket create mk-traders-media`) and attach custom media domain.
- [ ] Register production webhook URL (`https://<your-domain>/api/payments/webhook/razorpay`) in your payment gateway dashboard.
- [ ] Deploy storefront (`npm run build && npx opennextjs-cloudflare deploy`) and API Worker (`npx wrangler deploy --config wrangler.api.jsonc --env production`) so the 15-minute reconciliation Cron Trigger is active.
- [ ] Verify `/api/health` returns `200` with `ready: true`, run a ₹1 live order + refund test, and add your FSSAI license number (for Rice, Honey, Spices) and bank transfer details once ready.
