# MK Traders — Cloudflare Workers Deployment Guide (OpenNext + Bun)

This guide covers building, dry-run verifying, configuring secrets, and deploying MK Traders on **Cloudflare Workers** using `@opennextjs/cloudflare` and **Cloudflare R2**.

> Note: Live deployment is never executed automatically by the build pipeline. Run deployment commands only against your intended staging or production Cloudflare account.

## 1. Prerequisites

- **Bun** (`bun.lock` is the repository lockfile)
- Cloudflare account with Workers & R2 enabled
- Authenticated Wrangler CLI:
  ```bash
  bunx wrangler login
  ```

## 2. Unified Single-Worker Configuration (`wrangler.jsonc`)

MK Traders deploys as a **single unified Cloudflare Worker** (`mk-traders`):
- **Entry Point**: `"main": "worker/open-next-entry.ts"`
  - Re-exports OpenNext Durable Object handlers (`DOQueueHandler`, `DOShardedTagCache`, `BucketCachePurge`).
  - Delegates `fetch()` to `.open-next/worker.js` (Next.js App Router + `/api/[...path]` bridge to `worker/index.ts`).
  - Delegates `scheduled()` to `worker/index.ts` (`reconcilePendingPayments` + `processEmailOutbox`).
- **Cron Trigger**: `triggers.crons: ["*/15 * * * *"]` configured at both top-level and `env.production`.
- **Static Assets**: `assets.directory: ".open-next/assets"` bound as `ASSETS`.
- **Self-Reference Service Binding**: `WORKER_SELF_REFERENCE` pointing to `mk-traders` (required by `@opennextjs/cloudflare`).
- **R2 Media Binding**: `MEDIA_BUCKET` mapped to `mk-traders-media` (`mk-traders-media-preview` in preview).
- **Compatibility Flags**: `["nodejs_compat", "global_fetch_strictly_public"]`.

## 3. Provision Cloudflare R2 Buckets

```bash
bunx wrangler r2 bucket create mk-traders-media
bunx wrangler r2 bucket create mk-traders-media-preview
```

If serving product images from a custom domain (e.g., `https://media.mktraders.in`), attach it in Cloudflare Dashboard → R2 → `mk-traders-media` → Settings → Custom Domains, and set both `R2_PUBLIC_BASE_URL` and `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`.

## 4. Configure Production Secrets (Never Commit Secrets)

Set server-only secrets using `wrangler secret put`:

```bash
# Required core security & Supabase persistence
bunx wrangler secret put SESSION_SECRET --env production
bunx wrangler secret put SUPABASE_URL --env production
bunx wrangler secret put SUPABASE_ANON_KEY --env production
bunx wrangler secret put SUPABASE_SERVICE_ROLE_KEY --env production
bunx wrangler secret put TURNSTILE_SECRET_KEY --env production

# Primary Payment Gateway (Razorpay)
bunx wrangler secret put RAZORPAY_KEY_ID --env production
bunx wrangler secret put RAZORPAY_KEY_SECRET --env production
bunx wrangler secret put RAZORPAY_WEBHOOK_SECRET --env production

# Optional Secondary Gateways (backend support; Razorpay is default in production)
# bunx wrangler secret put STRIPE_SECRET_KEY --env production
# bunx wrangler secret put STRIPE_WEBHOOK_SECRET --env production
# bunx wrangler secret put CASHFREE_CLIENT_ID --env production
# bunx wrangler secret put CASHFREE_CLIENT_SECRET --env production
# bunx wrangler secret put CASHFREE_WEBHOOK_SECRET --env production

# Transactional Emails (Resend + email_outbox)
bunx wrangler secret put EMAIL_API_KEY --env production
bunx wrangler secret put EMAIL_FROM --env production

# Optional Courier Automation (Shiprocket; defaults to Manual Dispatch when unset)
# bunx wrangler secret put SHIPROCKET_EMAIL --env production
# bunx wrangler secret put SHIPROCKET_PASSWORD --env production
```

Public build-time variables (`NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_R2_PUBLIC_BASE_URL`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`) should be set in your CI/build environment before running `bun run cf:build`. See `ENVIRONMENT_VARIABLES.md`.

## 5. Local Development, Build & Dry-Run Verification

```bash
# Install dependencies via Bun
bun install

# Local Next.js dev server (runs App Router + /api/[...path] bridge on port 3000)
bun run dev

# Standard Next.js production build
bun run build

# OpenNext Cloudflare Worker build (outputs .open-next/worker.js + .open-next/assets)
bun run cf:build

# Verify Wrangler bundle & bindings without deploying
bunx wrangler deploy --dry-run

# Local Cloudflare Worker preview
bun run cf:preview
```

For local secrets during `bun run dev` or `bun run cf:preview`, create a git-ignored `.dev.vars` (copied from `.dev.vars.example`) and `.env.local` (copied from `.env.example`).

## 6. Deploying to Production

```bash
bun run cf:deploy:prod
```

## 7. Post-Deployment Verification Checklist

1. Verify `GET https://<your-domain>/api/health` returns HTTP `200`, `status: "ok"`, `ready: true`, `supabaseConfigured: true`, and `r2BindingConfigured: true`.
2. Confirm `GET /api/admin/orders` without an `Authorization: Bearer` token returns HTTP `401`.
3. Register payment gateway webhook URL:
   - Razorpay (Primary): `https://<your-domain>/api/payments/webhook/razorpay`
   - Optional Stripe: `https://<your-domain>/api/payments/webhook/stripe`
   - Optional Cashfree: `https://<your-domain>/api/payments/webhook/cashfree`
4. Configure Supabase Auth → URL Configuration → Site URL and Redirect URLs:
   - `https://<your-domain>/auth/callback`
   - `https://<your-domain>/reset-password`
   - `https://<your-domain>/verify-email`
5. Confirm Cloudflare Workers Cron Trigger (`*/15 * * * *`) is active on the `mk-traders` Worker for payment reconciliation and email outbox retries.
