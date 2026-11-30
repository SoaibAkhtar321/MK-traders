# MK Traders — Environment Variables & Secrets Reference

## Security Boundary Rule

- **Frontend (`VITE_*`)**: Bundled into client JavaScript. **NEVER** place secret keys, service role keys, webhook secrets, or admin passcodes in `VITE_*` variables.
- **Worker Secrets**: Stored in `.dev.vars` locally (git-ignored) and via `wrangler secret put <NAME>` in Cloudflare production. Never committed to version control.

---

## 1. Public Frontend Variables (`.env` / Build Environment)

| Variable | Required | Purpose |
|---|---|---|
| `VITE_APP_NAME` | Optional | Storefront display name (defaults to `MK Traders`) |
| `VITE_SUPABASE_URL` | For live Customer Auth | Public Supabase project URL (`https://<ref>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | For live Customer Auth | Public Supabase anon/publishable key (protected by RLS) |
| `VITE_R2_PUBLIC_BASE_URL` | Optional | Public custom domain for R2 media CDN (`https://media.mktraders.in`) |
| `VITE_RAZORPAY_KEY_ID` | Optional | Public Razorpay Key ID (also fetched from `/api/payments/config`) |

---

## 2. Worker Non-Secret Variables (`wrangler.jsonc` `vars` or `.dev.vars`)

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | Environment label (`development`, `staging`, `production`) |
| `APP_URL` | — | Canonical public site URL (used in email links and OAuth redirects) |
| `R2_PUBLIC_BASE_URL` | — | Public R2 custom domain; falls back to `/api/media/*` if unset |
| `PAYMENT_PROVIDER` | `auto` | Preferred provider (`auto`, `razorpay`, `stripe`, `cashfree`) |
| `CASHFREE_ENV` | `sandbox` | Cashfree environment (`sandbox` or `production`) |
| `SUPABASE_URL` | — | Supabase project URL for Worker-side REST/Auth calls |
| `SUPABASE_ANON_KEY` | — | Public Supabase anon key for JWT verification |
| `RAZORPAY_KEY_ID` | — | Public Razorpay Key ID exposed via `/api/payments/config` |
| `STRIPE_PUBLISHABLE_KEY` | — | Public Stripe publishable key exposed via `/api/payments/config` |
| `EMAIL_FROM` | — | Verified sender address for Resend transactional emails (e.g., `orders@mktraders.in`) |

---

## 3. Server-Only Worker Secrets (`.dev.vars` / `wrangler secret put`)

| Secret | Required For | Purpose |
|---|---|---|
| `ADMIN_PASSCODE` | Production Admin Auth | Master admin password verified via constant-time comparison |
| `SUPABASE_SERVICE_ROLE_KEY` | Persistent DB & Server Auth | Privileged Supabase key for server-side order, audit, and guest-token verification |
| `RAZORPAY_KEY_SECRET` | Razorpay Live Payments | Order creation & HMAC-SHA256 payment signature verification |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Webhooks | HMAC-SHA256 webhook signature verification |
| `STRIPE_SECRET_KEY` | Stripe Live Payments | PaymentIntent creation & payment verification |
| `STRIPE_WEBHOOK_SECRET` | Stripe Webhooks | `stripe-signature` verification |
| `CASHFREE_CLIENT_ID` | Cashfree Live Payments | Cashfree API authentication |
| `CASHFREE_CLIENT_SECRET` | Cashfree Live Payments | Cashfree API secret |
| `CASHFREE_WEBHOOK_SECRET` | Cashfree Webhooks | Cashfree webhook signature verification |
| `EMAIL_API_KEY` | Transactional Emails | Resend API key for order confirmation & dispatch emails |
| `SHIPROCKET_EMAIL` | Shiprocket Shipping | Shiprocket API account email (defaults to Manual Dispatch when unset) |
| `SHIPROCKET_PASSWORD` | Shiprocket Shipping | Shiprocket API password |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Optional S3 CLI tools | Not required by Worker runtime (Worker uses native `MEDIA_BUCKET` binding) |
