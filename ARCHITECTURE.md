# MK Traders — System Architecture

## Overview

MK Traders is a multi-category Indian retail and wholesale e-commerce marketplace built on **Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS 4** and packaged as a **single unified Cloudflare Worker** via `@opennextjs/cloudflare` and `wrangler` (managed with **Bun**).

All six marketplace verticals are treated with equal storefront prominence:
1. Rice & Grains (`/category/rice`)
2. Honey (`/category/honey`)
3. Spices & Masala (`/category/spices-masala`)
4. Clothing (`/category/clothing`)
5. Copper & Brass Utensils (`/category/copper-brass`)
6. Gate Hardware & Fittings (`/category/gate-hardware`)

## High-Level Topology (Unified Single Cloudflare Worker)

```
Browser (Desktop & Mobile-First Next.js App Router Storefront)
   │
   ├── Cloudflare Worker Entry (`worker/open-next-entry.ts` via `wrangler.jsonc`)
   │     ├── `fetch()`     -> Delegates to `.open-next/worker.js` (Next.js App Router SSR/ISR + Static `ASSETS`)
   │     └── `scheduled()` -> Delegates to `worker/index.ts` Cron (`*/15 * * * *`):
   │                            1. `reconcilePendingPayments(env)` (releases expired stock holds & reconciles pending payments)
   │                            2. `processEmailOutbox(env)`       (retries failed transactional emails with exponential backoff)
   │
   ├── Edge API Bridge (`src/app/api/[...path]/route.ts`)
   │     └── Reads Cloudflare bindings (`MEDIA_BUCKET`, `ASSETS`, secrets) via `getCloudflareContext({ async: true })`
   │         and invokes `worker/index.ts` directly (pure Web Standards):
   │           ├── `worker/modules/auth.ts`          (Supabase Auth JWT + `public.user_roles` RBAC + AAL2 MFA + session revocation)
   │           ├── `worker/modules/orders.ts`        (Server-authoritative pricing, atomic idempotent orders, returns, refunds)
   │           ├── `worker/modules/payments.ts`      (Razorpay primary + optional Stripe/Cashfree, two-phase webhooks, payment ledger)
   │           ├── `worker/modules/products.ts`      (Catalog CRUD, category attributes, atomic gallery image sync)
   │           ├── `worker/modules/admin.ts`         (Inventory atomic adjustments, customer/role governance, settings)
   │           ├── `worker/modules/analytics.ts`     (IST `Asia/Kolkata` revenue/order analytics & permissioned CSV exports)
   │           ├── `worker/modules/notifications.ts` (Persistent `email_outbox` + Resend delivery & Cron retry)
   │           ├── `worker/modules/r2.ts`            (Cloudflare R2 upload, delivery & orphaned media cleanup via `MEDIA_BUCKET`)
   │           ├── `worker/modules/shipping.ts`      (Manual courier dispatch & Shiprocket integration)
   │           ├── `worker/modules/enquiries.ts`     (Wholesale & export quote desk)
   │           └── `worker/modules/storefront.ts`    (Banners, wishlist, restock alerts, verified product reviews)
   │
   ├── Authentication & Relational Database (Supabase PostgreSQL, Migrations 0001–0013)
   │     ├── Server Components (`src/lib/server/catalog.ts`) read published catalog & approved reviews for SSR/SEO
   │     └── Worker (`worker/lib/state.ts`) executes privileged RPCs with `SUPABASE_SERVICE_ROLE_KEY`
   │
   └── Object Media Storage (Cloudflare R2)
         └── `MEDIA_BUCKET` binding (`mk-traders-media`)
```

## Frontend Architecture

- **Next.js App Router (`src/app/`)**: Server Components for SEO-critical pages (`/`, `/shop`, `/categories`, `/category/[slug]`, `/product/[slug]`, `/about`, `/contact`, `/faq`, policy pages, dynamic `sitemap.ts`, `robots.ts`, `llms.txt`, `llms-full.txt`).
- **Admin Console (`src/app/admin/`)**: Explicitly marked `noindex, nofollow, nocache` via `src/app/admin/layout.tsx` and `X-Robots-Tag` headers in `next.config.ts`.
- **State Management**:
  - `AuthContext` (`src/context/AuthContext.tsx`): Wraps Supabase Auth session state, user profile, and RBAC role resolution (`guest | customer | admin | super_admin`).
  - `StoreContext` (`src/context/StoreContext.tsx`): Manages storefront catalog, cart with variant & category-attribute snapshots, Buy Now direct checkout, wishlist, currency display, order tracking, and business settings.
- **Compulsory Guest Checkout & Optional Accounts**:
  - Shoppers can browse, add to cart, and complete checkout without logging in.
  - Guest orders issue a high-entropy access token stored only as a SHA-256 hash (`guest_access_token_hash`). Tracking uses `X-Order-Token` or `POST /api/orders/lookup` (never URL query parameters).

## Backend Architecture & Security Guarantees

- **Server-Authoritative Checkout Pricing**: Both `POST /api/orders` and `POST /api/payments/create-order` call `validateAndPriceOrderItems` backed by `loadAuthoritativeProducts`. Whenever Supabase is configured (or in production), Supabase is the sole pricing source of truth; database outages fail closed with `503 CATALOG_UNAVAILABLE` and never fall back to static seed catalogs.
- **Sanitized Database Errors**: All Worker Supabase calls inspect errors server-side (`inspectSupabaseError`) and return safe static error messages and stable codes to HTTP clients without exposing PostgreSQL SQLSTATE, relation names, or constraint details.
- **Trusted Rate-Limit Client IP**: `worker/lib/rateLimit.ts` trusts only syntactically validated `cf-connecting-ip` headers and ignores spoofable `x-forwarded-for` / `x-real-ip` headers.
- **Transactional Integrity**: Orders, stock deductions, stock reservations, two-phase webhooks, payment ledger upserts, return restock approvals, and email outbox claims execute via atomic PostgreSQL RPCs (Migrations `0006`, `0010`, `0012`, `0013`).
