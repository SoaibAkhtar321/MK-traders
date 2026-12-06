# MK Traders — Cloudflare Workers Deployment Guide (OpenNext + Bun)

This guide covers building, dry-run verifying, configuring secrets, and deploying MK Traders on **Cloudflare Workers** using `@opennextjs/cloudflare` and **Cloudflare R2**.

> Note: Live deployment is never executed automatically by the build pipeline. Run deployment commands only against your intended staging or production Cloudflare account.

## 1. Prerequisites

- **Bun 1.4+** (`packageManager: bun@1.4.5`, lockfile `bun.lock`) and Node.js 22+
- Cloudflare account with Workers & R2 enabled
- Authenticated Wrangler CLI:
  ```bash
  bunx wrangler login
  ```

## 2. Isolated Multi-Environment Worker Configuration (`wrangler.jsonc`)

MK Traders isolates **development**, **staging**, and **production** so default local/dev deploys can never overwrite production:

| Environment | Wrangler Flag | Worker Name | R2 Bucket (`MEDIA_BUCKET`) | `workers_dev` | Cron Trigger |
| --- | --- | --- | --- | --- | --- |
| Development (default) | `--env=""` | `mk-traders-dev` | `mk-traders-media-dev` | `true` | Disabled (`[]`) |
| Staging | `--env staging` | `mk-traders-staging` | `mk-traders-media-staging` | `true` | `*/15 * * * *` |
| Production | `--env production` | `mk-traders` | `mk-traders-media` | `false` | `*/15 * * * *` |

- **Entry Point**: `"main": "worker/open-next-entry.ts"` (re-exports OpenNext Durable Objects, routes `/api/*` directly to `worker/index.ts` when `API_WORKER_URL` is unset, delegates storefront pages/SSR to `.open-next/worker.js`, and routes `scheduled()` to `worker/index.ts`).
- **Self-Reference Service Binding**: `WORKER_SELF_REFERENCE` matches each environment's own Worker name (`mk-traders-dev`, `mk-traders-staging`, `mk-traders`).
- **Compatibility Flags**: `["nodejs_compat", "global_fetch_strictly_public"]`.
- **Production Domain Prerequisite**: `env.production` sets `"workers_dev": false` so it is never exposed on an unverified `*.workers.dev` URL. Before serving live traffic, attach your verified custom domain in Cloudflare Dashboard (**Workers & Pages → `mk-traders` → Settings → Domains & Routes**) or add `"routes"` targeting your active Cloudflare Zone in `wrangler.jsonc`.

## 3. Provision Isolated Cloudflare R2 Buckets

```bash
bunx wrangler r2 bucket create mk-traders-media-dev
bunx wrangler r2 bucket create mk-traders-media-staging
bunx wrangler r2 bucket create mk-traders-media
```

Private payment-proof uploads are stored under `payment-proofs/` and are **never** served via public `/api/media/*` routes (accessible only to authenticated admins via `GET /api/admin/orders/:orderNumber/payment-proof`).

## 4. Configure Environment Secrets (Never Commit Secrets)

Set server-only secrets per environment (`--env staging` or `--env production`):

```bash
# Required core security & Supabase persistence
bunx wrangler secret put SESSION_SECRET --env production
bunx wrangler secret put SUPABASE_URL --env production
bunx wrangler secret put SUPABASE_ANON_KEY --env production
bunx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --env production
bunx wrangler secret put TURNSTILE_SECRET_KEY --env production

# Primary Payment Gateway (Razorpay — Domestic INR + International Cards when merchant-activated)
bunx wrangler secret put RAZORPAY_KEY_ID --env production
bunx wrangler secret put RAZORPAY_KEY_SECRET --env production
bunx wrangler secret put RAZORPAY_WEBHOOK_SECRET --env production

# Optional International Provider: PayPal (requires PayPal India merchant approval)
# bunx wrangler secret put PAYPAL_CLIENT_ID --env production
# bunx wrangler secret put PAYPAL_CLIENT_SECRET --env production
# bunx wrangler secret put PAYPAL_WEBHOOK_ID --env production

# Server-Authoritative FX Feed (required for foreign-currency checkout in staging/production)
# bunx wrangler secret put FX_RATE_API_URL --env production
# (or FX_RATES_JSON as a controlled JSON map)

# Optional Secondary Gateways (Stripe gated behind STRIPE_INDIA_ELIGIBLE=true)
# bunx wrangler secret put STRIPE_SECRET_KEY --env production
# bunx wrangler secret put STRIPE_WEBHOOK_SECRET --env production
# bunx wrangler secret put CASHFREE_CLIENT_ID --env production
# bunx wrangler secret put CASHFREE_CLIENT_SECRET --env production
# bunx wrangler secret put CASHFREE_WEBHOOK_SECRET --env production

# Transactional Emails (Resend + email_outbox)
bunx wrangler secret put EMAIL_API_KEY --env production
bunx wrangler secret put EMAIL_FROM --env production

# Web Push Notifications (RFC 8291 + RFC 8292 VAPID — use distinct keypairs per environment)
# Generate keys with: bunx web-push generate-vapid-keys (or Web Crypto ECDSA P-256)
# Development (.dev.vars locally, or mk-traders-dev via --env=""):
# bunx wrangler secret put VAPID_PUBLIC_KEY --env=""
# bunx wrangler secret put VAPID_PRIVATE_KEY --env=""
# bunx wrangler secret put VAPID_SUBJECT --env=""
# Staging (mk-traders-staging):
# bunx wrangler secret put VAPID_PUBLIC_KEY --env staging
# bunx wrangler secret put VAPID_PRIVATE_KEY --env staging
# bunx wrangler secret put VAPID_SUBJECT --env staging
# Production (mk-traders):
bunx wrangler secret put VAPID_PUBLIC_KEY --env production
bunx wrangler secret put VAPID_PRIVATE_KEY --env production
bunx wrangler secret put VAPID_SUBJECT --env production
```

## 5. Local Development, Build & Dry-Run Verification

```bash
bun install
bun run dev
bun run build
bun run cf:build

# Verify all 3 isolated deployment targets without deploying
bunx wrangler deploy --env="" --dry-run
bunx wrangler deploy --env staging --dry-run
bunx wrangler deploy --env production --dry-run
```

## 6. Deploying Safely by Environment

```bash
bun run cf:deploy:dev      # Deploys isolated mk-traders-dev (also default `bun run cf:deploy`)
bun run cf:deploy:staging  # Deploys mk-traders-staging
bun run cf:deploy:prod     # Explicit production deploy to mk-traders
```

## 7. Post-Deployment Verification Checklist

1. Verify `GET https://<your-domain>/api/health` returns HTTP `200`, `status: "ok"`, `ready: true`, `supabaseConfigured: true`, and `r2BindingConfigured: true`.
2. Confirm `GET /api/admin/orders` without an `Authorization: Bearer` token returns HTTP `401`.
3. Register payment gateway webhook URLs:
   - Razorpay (Domestic & International): `https://<your-domain>/api/payments/webhook/razorpay`
   - PayPal (International, when activated): `https://<your-domain>/api/payments/webhook/paypal`
   - Optional Stripe (only if India-eligible): `https://<your-domain>/api/payments/webhook/stripe`
   - Optional Cashfree (Domestic): `https://<your-domain>/api/payments/webhook/cashfree`
4. Configure Supabase Auth → URL Configuration → Site URL and Redirect URLs (`APP_URL` must match production domain).
5. Confirm Supabase migrations `0001` through `0019` are applied in order on the target database before routing live traffic.
6. Confirm Cloudflare Workers Cron Trigger (`*/15 * * * *`) is active on `mk-traders` and `mk-traders-staging` (disabled on `mk-traders-dev`); each run reconciles pending payments, stale/unknown refunds, unresolved webhooks, transactional email outbox, and push notification outbox retries.

## 8. Web Push Browser & Device Compatibility Notes

- **Supported browsers:** Modern HTTPS desktop & mobile Chromium (Chrome, Edge, Brave, Samsung Internet), Firefox, and macOS Safari 16+ in normal browsing sessions.
- **iOS / iPadOS (16.4+):** Apple requires installing the storefront via **Share → Add to Home Screen** (`display: standalone` in `manifest.ts`) and launching from the Home Screen icon before Web Push APIs become available.
- **Limitations:** Private/incognito sessions, embedded third-party iframes, and older browsers without `ServiceWorker` / `PushManager` / `Notification` do not support Web Push; transactional order emails remain the universal fallback.
