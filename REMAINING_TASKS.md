# MK Traders — Implementation Status & Remaining Launch Tasks

This checklist honestly separates **completed execution phases**, **fully implemented codebase capabilities**, and **external credentials, third-party dashboard setup, and legal/business sign-off** required before launching live production traffic.

---

## Execution Plan Progress (Phases A–J)

- [x] **Phase A: Design system and storefront responsive optimisation** — Completed & verified (MK Traders palette & radius tokens in `src/index.css`, mobile announcement bar & lean sticky header, fixed 5-item bottom nav synced to `managedCategories`, `320px`-safe `ProductCard` actions, horizontal desktop product carousels replaced with vertical 2/3/4-column responsive grids, cards-within-cards wrappers eliminated in favor of alternating hairline bands, and mobile-visible Trending & Brand/Trust sections).
- [x] **Phase B: Product details, product galleries, search, category pages and shopping interactions** — Completed & verified (multi-image `ProductDetailPage` with thumbnails, lightbox zoom, mobile touch swipe, shareable `?variant=` URL sync, back/share bar, category-specific variant labels, per-variant stock & MOQ state, and 56px mobile sticky bar alignment; R2/CDN URL resolution via `src/lib/mediaUrl.ts` and `ResilientImage`; Admin gallery manager with live R2 status badge, R2 object deletion on remove, dedicated `gate-hardware` preset, per-variant MOQ/stock fields, and interactive multi-image **Preview Before Publishing**; all 6 category pages synced to `managedCategories` with category-specific size, colour, order format, and pack/dimension filters; unified multi-token search across `/shop`, `/search`, desktop search bar, and mobile bottom-nav search overlay with shared recent searches and empty-state recovery).
- [x] **Phase C: Complete cart & compulsory guest checkout** — Completed & verified (stable cart item identity and catalog reconciliation in `src/lib/cartUtils.ts` with unavailable-product blocking, live price-change/stock-cap sync, inline variant/size/colour pickers, and guest-to-account merge helper; isolated Buy Now checkout via `/checkout?mode=buy-now`; compulsory mobile-first guest checkout with strict Indian PIN/mobile/address validation and zero login requirement; authoritative server-side `POST /api/orders/quote`, idempotent `POST /api/orders` ignoring client prices/totals/statuses with transactional `create_order_atomic` SQL RPC in `0003_phase_c_order_idempotency_and_cod.sql`; honest COD & "Online Payment Gateway Setup Pending" handling without simulated paid orders; protected guest order tracking via `POST /api/orders/lookup` and `X-Order-Token` header with zero tokens in URLs).
- [x] **Phase D: Customer authentication, account pages & bulk enquiry system** — Completed & verified (complete Supabase Auth flows across `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback` with zero fake authentication and safe post-auth redirect preservation; Google OAuth initiation & PKCE `exchangeCodeForSession` callback ready pending external Supabase + Google Cloud Console credentials; authenticated Customer Account Dashboard at `/account` with fake Demo Account removed, profile edit, saved addresses CRUD synced via `/api/customer/addresses`, authenticated order history via `GET /api/customer/orders`, secure cryptographic guest-order claiming via `POST /api/customer/orders/claim`, and automatic guest-to-account cart merge on login without duplicating product-variant items; server-verified Supabase JWT auth in `worker/modules/auth.ts` & `worker/modules/customer.ts` rejecting forged `userId` and role self-modification with `401`/`403`; inline product-linked "Interested in Bulk Buying?" enquiry form in `ProductBulkEnquiryCard.tsx` backed by strictly validated `POST /api/enquiries`, private-by-default `403` on public `GET /api/enquiries`, and SQL migration `0004_phase_d_customer_account_and_bulk_enquiries.sql`).
- [x] **Phase E: Admin security, role-based access control & database authorization** — Completed & verified locally (server-authoritative `customer` / `admin` / `super_admin` RBAC backed by `public.user_roles` in `worker/modules/auth.ts` with granular per-domain permissions across products, categories, inventory, orders, customers, enquiries, payments, settings, media, audit logs, and `super_admin`-only role governance in `worker/modules/admin.ts`; server-side session verification via `GET /api/admin/auth/verify`, immediate token `jti` revocation on `POST /api/admin/auth/logout`, client session-expiration handling, and dedicated `403 Administrator Access Required` denial screen in `AdminPage.tsx` when signed-in customer accounts access `/admin`; recursive secret/token/password redaction in `recordAuditLog` covering product/price diffs, categories, inventory, orders, customers, enquiries, settings, media, and roles; SQL hardening migration `0005_phase_e_rbac_rls_hardening.sql` keeping RLS enabled on all 18 tables, revoking `create_order_atomic` and `claim_guest_order` from `PUBLIC`/`anon`/`authenticated` so only `service_role` can execute them, tightening `inventory` and `product_media` reads, preventing removal of the last `super_admin`, making `audit_logs` append-only, and providing `public.bootstrap_first_super_admin(email)`).
- [ ] **Phase F: Complete admin panel, payment gateway live activation, Cloudflare deployment, SEO & launch verification.** *(NEXT PHASE TO EXECUTE — wait for instruction)*

---

## A. Fully Implemented & Verified in Codebase

- [x] **Storefront & Mobile-First Marketplace UX**: Multi-category storefront across all 6 verticals (`Rice & Grains`, `Honey`, `Spices & Masala`, `Clothing`, `Copper & Brass Utensils`, `Gate Hardware & Fittings`), responsive mobile header, fixed 5-item mobile bottom navigation (`Home`, `Categories`, `Search`, `Wishlist`, `Profile`), vertical 2/3/4-column product grids, recent searches, Buy Now direct checkout, multi-image product gallery with zoom, and inline product-linked bulk enquiry workflow.
- [x] **Compulsory Guest Checkout & Secure Guest Order Tracking**: Guests can check out without creating an account, receive a cryptographically-random `guestAccessToken` (stored server-side strictly as a SHA-256 hash), track orders at `/track-order` via `X-Order-Token` / `POST /api/orders/lookup` (never in URLs), and optionally create an account post-checkout and claim guest orders using their verified `orderNumber` + `guestAccessToken`.
- [x] **Customer Authentication, Account Dashboard & Cart Merge**: Complete Supabase Auth routes (`/login`, `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback`), `authService.ts` + `customerApi`, `AuthContext.tsx`, `/account` dashboard (Profile edit, My Orders, Saved Addresses, Wishlist, Logout), automatic guest-to-account cart merging on login (`StoreContext.tsx`), and server-verified JWT endpoints under `/api/customer/*` (never trusting client `userId` or `role`, never exposing guest orders by email/phone alone).
- [x] **Product-Linked Bulk Enquiry System**: Inline `ProductBulkEnquiryCard` on every product detail page + `QuickQuoteModal` + `/contact`, backed by strictly validated `POST /api/enquiries` storing structured enquiries into `public.bulk_enquiries` (and Worker fallback), with public `GET /api/enquiries` blocked (`403`) and admin access gated behind `requireAdmin`.
- [x] **Authoritative Server-Side Pricing & Payment Verification**: Cloudflare Worker (`worker/modules/orders.ts`, `worker/modules/payments.ts`) recalculates product pricing, MOQ, stock, volume discounts, promo codes, shipping, and GST server-side; derives customer ownership strictly from verified Supabase JWT; verifies Razorpay HMAC, Stripe PaymentIntent, and Cashfree orders; enforces webhook HMAC verification and event idempotency.
- [x] **Admin RBAC, Session Revocation & Sanitized Audit Logging**: Every `/api/admin/*` route enforces `requireAdmin(request, env, requiredPermission)` with separate domain permissions (`products:write`, `categories:write`, `inventory:write`, `orders:manage`, `customers:read/manage`, `enquiries:manage`, `payments:read/manage`, `settings:manage`, `media:write`, `audit:read`, `roles:read`, and `super_admin`-only `roles:manage`); customer accounts receive `403 ADMIN_ACCESS_REQUIRED`; logout revokes signed token `jti` immediately (`401 SESSION_REVOKED`); all sensitive admin mutations write redacted entries to `/api/admin/audit-logs`.
- [x] **Route-Structured Admin Control Center (`/admin/*`)**: All 11 sections (`dashboard`, `products`, `categories`, `orders`, `inventory`, `customers`, `enquiries`, `banners`, `payments`, `settings`, `users`), Draft/Published/Archived lifecycle (drafts hidden from public `/api/products`), Product Preview modal, R2 image upload, manual shipment dispatch, Super Admin Role Governance UI, and Audit Log viewer.
- [x] **Supabase PostgreSQL Migrations & Hardened RLS**: Normalized tables (`0001_initial_marketplace_schema.sql`), strict RBAC/RLS policies (`0002_row_level_security.sql`), atomic order idempotency (`0003_phase_c_order_idempotency_and_cod.sql`), customer auto-provisioning & bulk enquiries (`0004_phase_d_customer_account_and_bulk_enquiries.sql`), and Phase E RBAC/RLS hardening (`0005_phase_e_rbac_rls_hardening.sql` — zero RLS disables, `SECURITY DEFINER` RPCs locked to `service_role`, tightened `inventory`/`product_media` SELECT, append-only `audit_logs`, last-`super_admin` protection, and `bootstrap_first_super_admin`).
- [x] **Cloudflare Workers + R2 Architecture**: Pure Web Standards Worker (`wrangler.jsonc`, `MEDIA_BUCKET`), zero Node.js polyfills, SPA asset routing, and route-level `React.lazy` code splitting.

---

## B. Pending External Credentials & Third-Party Dashboard Setup

### 1. Supabase Project, Email Auth, Google OAuth & Live RLS Verification *(Not Live-Tested Until Credentials Added)*
- [ ] Create production Supabase project and run all 5 SQL migrations in order:
  1. `supabase/migrations/0001_initial_marketplace_schema.sql`
  2. `supabase/migrations/0002_row_level_security.sql`
  3. `supabase/migrations/0003_phase_c_order_idempotency_and_cod.sql`
  4. `supabase/migrations/0004_phase_d_customer_account_and_bulk_enquiries.sql`
  5. `supabase/migrations/0005_phase_e_rbac_rls_hardening.sql`
- [ ] Configure client build vars (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) and Worker secrets (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET` via `wrangler secret put` — NEVER expose `SUPABASE_SERVICE_ROLE_KEY` or `SESSION_SECRET` in `VITE_*` or frontend bundles).
- [ ] Bootstrap the **first Super Administrator** via Supabase SQL Editor (after registering the owner's email account in Supabase Auth):
  ```sql
  select public.bootstrap_first_super_admin('owner@mktraders.in');
  ```
- [ ] Run live PostgreSQL RLS verification against the hosted Supabase database (confirming `anon` cannot read `orders`, `payments`, `profiles`, `bulk_enquiries`, or `audit_logs`; customer A cannot read customer B's orders/addresses; customers cannot insert/update `user_roles`; `anon`/`authenticated` cannot execute `create_order_atomic`, `claim_guest_order`, or `bootstrap_first_super_admin`; and `audit_logs` rejects `UPDATE`/`DELETE`).
- [ ] Configure **Supabase Auth → URL Configuration**:
  - Site URL: `https://<your-production-domain>`
  - Additional Redirect URLs:
    - `https://<your-production-domain>/auth/callback`
    - `https://<your-production-domain>/reset-password`
    - `https://<your-production-domain>/verify-email`
    - `http://localhost:3000/auth/callback` (local dev)
    - `http://localhost:3000/reset-password` (local dev)
- [ ] Configure **Google Cloud Console** for Google OAuth:
  1. Go to **Google Cloud Console → APIs & Services → OAuth consent screen**, configure External app name ("MK Traders"), support email, and authorized domains.
  2. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID (Web application)**.
  3. Add **Authorized JavaScript origins**: `https://<your-production-domain>` and `http://localhost:3000`.
  4. Add **Authorized redirect URI**: `https://<your-supabase-project-ref>.supabase.co/auth/v1/callback`.
  5. Copy the generated **Client ID** and **Client Secret** into **Supabase Dashboard → Authentication → Providers → Google**, toggle Google **ON**, and save.
  6. Test a real sign-up, email verification, password reset, Google OAuth login, cart merge, and guest-order claim before declaring OAuth operational in production.

### 2. Payment Gateway Live Activation (Razorpay / Stripe / Cashfree)
- [ ] Complete KYC & merchant verification in Razorpay (and Stripe/Cashfree if used).
- [ ] Set live secrets via `wrangler secret put`: `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (and public `RAZORPAY_KEY_ID` / `VITE_RAZORPAY_KEY_ID`).
- [ ] Register production webhook URL `https://<your-domain>/api/payments/webhook/razorpay` in Razorpay Dashboard (`payment.captured`, `order.paid`, `payment.failed`).
- [ ] Run a live ₹1 end-to-end verification order and refund test before opening public marketing traffic.

### 3. Cloudflare R2 & Production Deployment
- [ ] Provision R2 bucket: `npx wrangler r2 bucket create mk-traders-media`.
- [ ] Attach custom media domain (e.g., `https://media.mktraders.in`) and set `R2_PUBLIC_BASE_URL` & `VITE_R2_PUBLIC_BASE_URL`.
- [ ] Set `ADMIN_PASSCODE` via `wrangler secret put ADMIN_PASSCODE`.
- [ ] Deploy via `npm run build && npx wrangler deploy --env production` and attach your custom domain in Cloudflare Dashboard.

### 4. Transactional Email & Automated Shipping (Optional Enhancements)
- [ ] Verify sending domain in **Resend** and configure `EMAIL_API_KEY` + `EMAIL_FROM` to activate automated order confirmation and dispatch emails (`worker/modules/notifications.ts`).
- [ ] Configure `SHIPROCKET_EMAIL` + `SHIPROCKET_PASSWORD` if switching from Manual Courier/AWB Dispatch to automated Shiprocket pickup/AWB generation (`worker/modules/shipping.ts`).

---

## C. Pending Business & Legal Review

- [ ] Review and finalize legal policy pages (`/privacy-policy`, `/terms`, `/returns-policy`, `/shipping-policy`, `/cancellation-policy`, `/bulk-orders`) with business counsel, adding official GSTIN, FSSAI license numbers (for Rice, Honey, Spices), registered company entity name, and final customer support contact details.
- [ ] Replace any placeholder catalog pack pricing or business contact numbers via `/admin/products` and `/admin/settings` before going live.
