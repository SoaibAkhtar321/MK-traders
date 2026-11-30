# MK Traders — Admin Control Center Guide

The MK Traders Admin Control Center is accessible at `/admin` (redirecting to `/admin/dashboard`) and `/admin/login`.

## 1. Signing In & Security

- All `/admin/*` routes are locked behind a server-verified sign-in screen.
- **First-Time Local Setup**: If `ADMIN_PASSCODE` is not set in `.dev.vars`, the login form guides you to create an initial admin password (minimum 6 characters).
- **Production**: Set `ADMIN_PASSCODE` via `wrangler secret put ADMIN_PASSCODE`.
- Admin Bearer tokens are kept strictly in React memory (never saved in `localStorage`) and cleared immediately on Sign Out or page reload.

## 2. Admin Sections & Routes

| Route | Capabilities |
|---|---|
| `/admin/dashboard` | Real-time order value, pending/fulfilled order counts, catalog stock summary, payment mode status, recent orders, and quick controls |
| `/admin/products` | Create, edit, preview, publish, draft, archive, and delete products; upload multiple photos to Cloudflare R2; reorder gallery & set Main image; load category-specific pack/pricing presets; manage sizes, colors, specs, Buy Now & Bulk Enquiry toggles |
| `/admin/categories` | Edit names, short labels, taglines, subcategories, and R2 hero images across all six categories; reorder display order; toggle storefront visibility |
| `/admin/orders` | Search & filter orders by fulfillment status (`pending`, `confirmed`, `packed`, `shipped`, `delivered`, `cancelled`); inspect Guest vs Registered badge, landmark & delivery instructions; update payment/fulfillment status; record Courier Partner & AWB via **Dispatch Shipment (Manual / Shiprocket)** |
| `/admin/inventory` | Track stock quantities, set low-stock alert thresholds, filter by Low Stock / Out of Stock / Drafts, and toggle product publishing status inline |
| `/admin/customers` | Directory of retail, guest, and B2B wholesale buyers derived directly from orders and enquiries with order counts, enquiry counts, and total spend |
| `/admin/enquiries` | Manage retail bulk and international export quote requests (`new`, `contacted`, `quoted`, `closed`) with internal admin notes |
| `/admin/banners` | Create, edit, upload R2 artwork, reorder, pause/activate, and delete homepage promotional banners |
| `/admin/payments` | Inspect live vs sandbox status for Razorpay, Stripe, and Cashfree; configure preferred provider and enabled payment methods; copy webhook URLs |
| `/admin/settings` | Manage store brand name, phone, WhatsApp, sales/export emails, address, business hours, domestic shipping thresholds/rates, GST rate, top announcement strip, bulk enquiry copy, and social media URLs |
| `/admin/users` | View the Role & Permission Matrix (`Guest`, `Customer`, `Admin`, `Super Admin`), check Supabase Auth configuration status, and inspect live server-recorded **Admin & Security Audit Logs** |

## 3. Product Publishing Lifecycle

- **Published**: Immediately visible to shoppers across Home, Shop, Category pages, Search, and Checkout.
- **Draft**: Visible only in Admin (`/admin/products`, `/admin/inventory`) with a **Preview** modal so you can inspect pricing and media before publishing.
- **Archived**: Hidden from shoppers and blocked from server-side checkout while preserved in Admin records.
