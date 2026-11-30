# MK Traders — System Architecture

## Overview

MK Traders is a multi-category Indian retail and wholesale e-commerce marketplace built as a single-repository **React 19 + Vite 8 + TypeScript + Tailwind CSS 4** SPA paired with a **Cloudflare Workers** edge API (`@cloudflare/vite-plugin` + `wrangler`).

All six marketplace verticals are treated with equal storefront prominence:
1. Rice & Grains (`/category/rice`)
2. Honey (`/category/honey`)
3. Spices & Masala (`/category/spices-masala`)
4. Clothing (`/category/clothing`)
5. Copper & Brass Utensils (`/category/copper-brass`)
6. Gate Hardware & Fittings (`/category/gate-hardware`)

## High-Level Topology

```
Browser (Desktop & Mobile-First PWA-ready SPA)
   │
   ├── Static Assets (HTML, JS chunks, CSS, optimized WebP/JPG media)
   │     └── Served directly from Cloudflare Workers Assets (`ASSETS` binding)
   │         with `not_found_handling: "single-page-application"`
   │
   ├── Edge API (`/api/*` via `run_worker_first: ["/api/*"]`)
   │     └── `worker/index.ts` (Zero Node.js polyfills — pure Web Standards)
   │           ├── `worker/modules/auth.ts`          (Admin Bearer auth + Supabase JWT verification)
   │           ├── `worker/modules/payments.ts`      (Authoritative server pricing, Razorpay/Stripe/Cashfree + webhooks)
   │           ├── `worker/modules/orders.ts`        (Order creation, guest token verification, fulfillment, audit logs)
   │           ├── `worker/modules/enquiries.ts`     (Bulk & export quote desk)
   │           ├── `worker/modules/media.ts`         (Cloudflare R2 upload & delivery via `MEDIA_BUCKET`)
   │           ├── `worker/modules/shipping.ts`      (Manual courier dispatch & Shiprocket abstraction)
   │           ├── `worker/modules/notifications.ts` (Resend transactional email abstraction)
   │           └── `worker/modules/catalog.ts`       (Catalog & storefront config endpoints)
   │
   ├── Authentication & Relational Database (Supabase — ready via migrations + client SDK)
   │     ├── `src/lib/supabaseClient.ts` + `src/services/authService.ts` + `src/context/AuthContext.tsx`
   │     ├── `supabase/migrations/0001_initial_marketplace_schema.sql` (18 normalized tables)
   │     └── `supabase/migrations/0002_row_level_security.sql` (Strict RBAC & RLS policies)
   │
   └── Object Media Storage (Cloudflare R2)
         └── `MEDIA_BUCKET` binding (`mk-traders-media`)
```

## Frontend Architecture

- **Routing (`src/App.tsx`)**: React Router with `React.lazy` + `Suspense` route-level code splitting for secondary and heavy pages (`AdminPage`, `CheckoutPage`, `PaymentPage`, `AccountPage`, `TrackOrderPage`, `PolicyPage`, and `pages/auth/*`).
- **State Management**:
  - `AuthContext` (`src/context/AuthContext.tsx`): Wraps Supabase Auth session state, user profile, and RBAC role resolution (`guest | customer | admin | super_admin`).
  - `StoreContext` (`src/context/StoreContext.tsx`): Manages published storefront catalog (`products`), full admin catalog (`allProducts` including `draft` and `archived`), managed categories, promotional banners, cart with variant switching, Buy Now direct checkout item, wishlist, currency display, order history, enquiries, and business settings.
- **Mobile-First UX**:
  - Dedicated compact mobile header with full-width search trigger (`src/components/Layout.tsx`).
  - Fixed 5-item bottom navigation bar (`Home`, `Categories`, `Search`, `Wishlist`, `Profile`) with safe-area padding and instant search drawer with recent searches (`src/components/MobileBottomNav.tsx`).
- **Compulsory Guest Checkout & Optional Accounts**:
  - Shoppers are never forced to log in to browse, add to cart, or complete checkout.
  - Every guest order generates a random cryptographically-strong access token stored as a SHA-256 hash on the server (`guestAccessTokenHash`) so guests can securely track orders at `/track-order`.

## Backend Architecture (Cloudflare Worker)

- Pure Web Standard APIs (`Request`, `Response`, `crypto.subtle`, `fetch`, `FormData`, `R2Bucket`) — `compatibility_flags: []` in `wrangler.jsonc`.
- Authoritative server-side pricing on `/api/payments/create-order`: client prices, totals, shipping fees, and promo discounts are ignored; the Worker recalculates line totals, MOQ, stock availability, volume discounts, promo codes, shipping rates, and GST from server catalog records.
- Constant-time cryptographic comparisons (`worker/lib/crypto.ts`) for HMAC signatures, admin passcodes, and guest order token hashes.
- In-memory runtime state (`worker/lib/state.ts`) supports immediate sandbox and local operation when Supabase credentials are not yet configured, while SQL migrations and Supabase helpers are ready for persistent PostgreSQL operation.
