# MK Traders — Database Schema & Row Level Security (Supabase PostgreSQL)

All relational schema definitions and security policies live in versioned SQL migrations under `/supabase/migrations/`:

1. `/supabase/migrations/0001_initial_marketplace_schema.sql` — 18 normalized PostgreSQL tables, indexes, constraints, and `updated_at` triggers.
2. `/supabase/migrations/0002_row_level_security.sql` — Strict Row Level Security (RLS) policies and RBAC helper functions (`has_role()`, `is_admin()`, `is_super_admin()`).

## Monetary & Precision Conventions

- All monetary values use `numeric(12, 2)` (never floating-point `real` or `double precision`) to eliminate rounding drift on Indian Rupee (`INR`) amounts, GST calculations, volume discounts, and payment totals.
- Guest order tracking tokens are **never** stored in plaintext: `orders.guest_access_token_hash` stores a SHA-256 hex digest.

## Table Summary (18 Tables)

| # | Table | Purpose |
|---|-------|---------|
| 1 | `profiles` | Extended customer/admin profile linked 1:1 with `auth.users(id)` |
| 2 | `user_roles` | Explicit RBAC mapping (`customer`, `admin`, `super_admin`) |
| 3 | `addresses` | Saved customer shipping/billing addresses with landmark & delivery notes |
| 4 | `categories` | Six marketplace categories with display order, active toggle, hero image, and SEO metadata |
| 5 | `products` | Product catalog with `status` (`draft`, `published`, `archived`), availability, specs, and SEO |
| 6 | `product_variants` | Pack sizes / SKUs with `price_inr`, `compare_at_price_inr`, `min_order_qty`, and stock count |
| 7 | `product_images` | Ordered multi-image product gallery storing R2 object keys and public URLs |
| 8 | `carts` | Persistent carts supporting both authenticated `user_id` and anonymous `guest_session_id` |
| 9 | `cart_items` | Line items tied to `carts` and `product_variants` with size/color options |
| 10 | `wishlists` | Authenticated user saved products |
| 11 | `orders` | Retail, wholesale, and guest orders (`is_guest_order`, `guest_access_token_hash`, totals, fulfillment & payment status) |
| 12 | `order_items` | Immutable snapshot of purchased SKUs, pack labels, unit prices, and quantities |
| 13 | `payments` | Payment gateway transactions, provider IDs, verified status, and idempotent webhook references |
| 14 | `shipments` | Courier partner, tracking/AWB number, shipping provider (`manual` / `shiprocket`), and dispatch timeline |
| 15 | `bulk_enquiries` | Wholesale & international export quote requests with workflow status and admin notes |
| 16 | `banners` | Homepage promotional banners with active toggle, sort order, CTA text, and R2 media URL |
| 17 | `store_settings` | Singleton store contact, shipping thresholds, GST rate, announcements, and social links |
| 18 | `audit_logs` | Immutable admin and security mutation trail (`actor_id`, `actor_role`, `action`, `entity_type`, `changes`) |

## Row Level Security (RLS) Highlights (`0002_row_level_security.sql`)

- **Public Storefront Reads**: Anonymous and authenticated shoppers can read only `published` products, active categories, active banners, and public store settings. Draft/archived products are hidden from non-admins at the database layer.
- **Customer Isolation**: `profiles`, `addresses`, `wishlists`, `carts`, and `orders` enforce `user_id = auth.uid()` for customer access.
- **Guest Order Privacy**: Guest orders (`is_guest_order = true`) are NOT readable directly via anonymous Supabase client queries; lookups go through the Cloudflare Worker `/api/orders/:orderNumber` endpoint which verifies the SHA-256 hash of the guest access token using the server-only `SUPABASE_SERVICE_ROLE_KEY`.
- **Admin & Super Admin Enforcement**: All write operations to `products`, `categories`, `banners`, `store_settings`, `orders`, `shipments`, and `bulk_enquiries` require `public.is_admin()`. Role elevation on `user_roles` requires `public.is_super_admin()`.

## Applying Migrations

Using the Supabase CLI or Supabase Dashboard SQL Editor, apply migrations `0001` through `0011` in exact numerical order (`supabase db push`), then promote your first Super Admin user:

```sql
SELECT public.bootstrap_first_super_admin('<YOUR_AUTH_EMAIL>');
```

There is no separate `supabase/seed.sql` file; default storefront catalog definitions live in `src/data/products.ts` and `src/data/categories.ts`.
