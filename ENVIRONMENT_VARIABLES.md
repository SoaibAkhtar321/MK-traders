# MK Traders — Environment Variables & Secrets Reference

## Security Boundary Rule

- **Public Client Variables (`NEXT_PUBLIC_*`)**: Inlined into client JavaScript during Next.js build. **NEVER** place secret keys, `SUPABASE_SERVICE_ROLE_KEY`, webhook secrets, `SESSION_SECRET`, or API keys in `NEXT_PUBLIC_*` variables.
- **Server-Only Worker Secrets**: Stored in git-ignored `.dev.vars` locally and set via `bunx wrangler secret put <NAME> --env production` in Cloudflare production. Never committed to Git.

---

## 1. Public Frontend Variables (`.env.local` / CI Build Environment)

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | Recommended | Canonical storefront URL (e.g., `https://mktraders.in`) used in metadata, canonical links, sitemap, and OpenGraph tags |
| `NEXT_PUBLIC_SUPABASE_URL` | For live Auth & SSR Catalog | Public Supabase project URL (`https://<ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | For live Auth & SSR Catalog | Public Supabase anon/publishable key (protected by PostgreSQL RLS) |
| `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` | Optional | Public custom CDN domain for Cloudflare R2 media (e.g., `https://media.mktraders.in`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Recommended in Prod | Cloudflare Turnstile public site key for signup, enquiry, and guest checkout spam protection |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | Optional | Public Razorpay Key ID (also returned dynamically by `/api/payments/config`) |
| `NEXT_PUBLIC_ENABLE_DEMO_PROMOS` | Optional (default `false` in prod) | Explicitly opt in to demo promo codes (`DEMO10`, `WELCOME5`) in storefront UI |

---

## 2. Worker Non-Secret Variables (`wrangler.jsonc` `vars` or `.dev.vars`)

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` (`production` under `env.production`) | Runtime environment mode; enables fail-closed persistence, AAL2 MFA enforcement, and strict pricing checks when `production` |
| `APP_URL` | — | Canonical public site URL (used in CORS allowlist, email links, and safe auth redirects) |
| `R2_PUBLIC_BASE_URL` | — | Public R2 custom domain; falls back to `/api/media/*` if unset |
| `PAYMENT_PROVIDER` | `auto` (`razorpay` in `env.production`) | Preferred payment provider (`auto`, `razorpay`, `stripe`, `cashfree`) |
| `ENABLE_COD` | `true` | Enables or disables Cash on Delivery |
| `ENABLE_DEMO_PROMOS` | `false` in production | Must be explicitly `'true'` to allow demo promo codes in production |
| `CASHFREE_ENV` | `sandbox` (`production` in `env.production`) | Cashfree API environment (`sandbox` or `production`) |
| `REQUIRE_ADMIN_MFA` | `true` in production | Enforces Supabase TOTP AAL2 MFA for admin routes in production |
| `SUPABASE_URL` | — | Supabase project URL for Worker-side REST/Auth/RPC calls |
| `SUPABASE_ANON_KEY` | — | Public Supabase anon key for JWT verification |
| `RAZORPAY_KEY_ID` | — | Public Razorpay Key ID exposed via `/api/payments/config` |
| `STRIPE_PUBLISHABLE_KEY` | — | Optional public Stripe publishable key |
| `EMAIL_FROM` | — | Verified Resend sender address (e.g., `orders@mktraders.in`) |

---

## 3. Server-Only Worker Secrets (`.dev.vars` / `bunx wrangler secret put`)

| Secret | Required For | Purpose |
|---|---|---|
| `SESSION_SECRET` | Production (min 32 chars) | Server cryptographic signing secret |
| `SUPABASE_SERVICE_ROLE_KEY` | Production DB & Auth | Privileged Supabase service key for atomic RPCs, RBAC lookups, and guest token verification |
| `TURNSTILE_SECRET_KEY` | Production Anti-Spam | Server-side Cloudflare Turnstile token verification |
| `RAZORPAY_KEY_SECRET` | Razorpay Live Payments (Primary) | Order creation, HMAC-SHA256 payment verification, and live refunds |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Webhooks | HMAC-SHA256 webhook signature verification |
| `STRIPE_SECRET_KEY` | Optional Stripe Backend | PaymentIntent creation, verification, and refunds |
| `STRIPE_WEBHOOK_SECRET` | Optional Stripe Webhooks | `stripe-signature` verification |
| `CASHFREE_CLIENT_ID` | Optional Cashfree Backend | Cashfree API authentication |
| `CASHFREE_CLIENT_SECRET` | Optional Cashfree Backend | Cashfree API secret |
| `CASHFREE_WEBHOOK_SECRET` | Optional Cashfree Webhooks | Cashfree webhook signature verification |
| `EMAIL_API_KEY` | Transactional Emails (Resend) | Resend API key for order, payment, shipping, refund, and low-stock notifications |
| `SHIPROCKET_EMAIL` | Optional Shiprocket Shipping | Shiprocket API account email (defaults to Manual Dispatch when unset) |
| `SHIPROCKET_PASSWORD` | Optional Shiprocket Shipping | Shiprocket API password |
| `CRON_SECRET` | Optional Manual Cron Trigger | Protects manual reconciliation endpoints if invoked outside Cloudflare Cron |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | Optional S3 CLI tools | Not required by Worker runtime (Worker uses native `MEDIA_BUCKET` binding) |

---

## 4. Staging Integration Test Variables (CI / Local Only)

| Variable | Purpose |
|---|---|
| `SUPABASE_TEST_URL` | Isolated staging/test Supabase project URL for `bun run test:integration` |
| `SUPABASE_TEST_SERVICE_KEY` | Service role key for the isolated staging/test Supabase project (never production) |
