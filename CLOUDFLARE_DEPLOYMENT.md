# MK Traders — Cloudflare Workers Deployment Guide

This guide covers building, previewing, configuring secrets, and deploying MK Traders on **Cloudflare Workers with Static Assets** and **Cloudflare R2**.

> Note: Live deployment is intentionally NOT executed automatically by the build pipeline. Follow these steps when you are ready to publish to your Cloudflare account.

## 1. Prerequisites

- Node.js 20+ or Bun
- Cloudflare account with Workers & R2 enabled
- Authenticated Wrangler CLI:
  ```bash
  npx wrangler login
  ```

## 2. Wrangler Configuration (`wrangler.jsonc`)

`wrangler.jsonc` is preconfigured for single-command Workers + Static Assets deployment:
- **Worker Entry**: `./worker/index.ts`
- **Assets Routing**: `not_found_handling: "single-page-application"` with `run_worker_first: ["/api/*"]` so all SPA routes (`/shop`, `/product/:slug`, `/track-order`, `/admin/dashboard`, `/login`, etc.) serve `index.html`, while `/api/*` executes the Worker.
- **R2 Binding**: `MEDIA_BUCKET` mapped to `mk-traders-media` (and `mk-traders-media-preview` for preview).
- **Compatibility Flags**: Empty (`[]`) — zero Node.js polyfills needed.

## 3. Provision Cloudflare R2 Bucket

```bash
npx wrangler r2 bucket create mk-traders-media
npx wrangler r2 bucket create mk-traders-media-preview
```

If serving product images from a custom public domain (e.g., `https://media.mktraders.in`), attach the domain in Cloudflare Dashboard → R2 → `mk-traders-media` → Settings → Custom Domains, and set `R2_PUBLIC_BASE_URL` and `VITE_R2_PUBLIC_BASE_URL`.

## 4. Configure Production Secrets (Never Commit Secrets)

Set server-only secrets using `wrangler secret put`:

```bash
# Required for Admin Panel security
npx wrangler secret put ADMIN_PASSCODE

# Supabase Backend Persistence (required for multi-instance persistent storage)
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY

# Payment Gateways (set the provider(s) you use)
npx wrangler secret put RAZORPAY_KEY_SECRET
npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
# Optional secondary gateways:
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put CASHFREE_CLIENT_ID
npx wrangler secret put CASHFREE_CLIENT_SECRET
npx wrangler secret put CASHFREE_WEBHOOK_SECRET

# Optional Transactional Email (Resend)
npx wrangler secret put EMAIL_API_KEY

# Optional Courier Automation (Shiprocket)
npx wrangler secret put SHIPROCKET_EMAIL
npx wrangler secret put SHIPROCKET_PASSWORD
```

Public frontend build variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_R2_PUBLIC_BASE_URL`, `VITE_RAZORPAY_KEY_ID`) should be configured in your CI/build environment before running `npm run build`. See `ENVIRONMENT_VARIABLES.md`.

## 5. Local Development & Preview

```bash
# Local development with @cloudflare/vite-plugin (runs frontend + Worker together on port 3000)
npm run dev

# Production build check (builds client SPA + Worker bundle into dist/)
npm run build

# Local Wrangler preview of the built Worker + static assets
npx wrangler dev
```

For local secrets during `npm run dev` or `wrangler dev`, create a git-ignored `.dev.vars` file in the project root (copied from the server-only section of `.env.example`).

## 6. Deploying to Production

```bash
npm run build
npx wrangler deploy --env production
```

## 7. Post-Deployment Verification Checklist

1. Verify `GET https://<your-domain>/api/health` returns `status: "ok"`, `runtime: "cloudflare-workers"`, and expected `emailConfigured` / `shippingProvider` flags.
2. Confirm `GET /api/admin/orders` without an `Authorization: Bearer` header returns HTTP `401`.
3. Configure payment gateway webhooks to point to:
   - Razorpay: `https://<your-domain>/api/payments/webhook/razorpay`
   - Stripe: `https://<your-domain>/api/payments/webhook/stripe`
   - Cashfree: `https://<your-domain>/api/payments/webhook/cashfree`
4. Update Supabase Auth → URL Configuration → Site URL and Redirect URLs to include:
   - `https://<your-domain>/auth/callback`
   - `https://<your-domain>/reset-password`
   - `https://<your-domain>/verify-email`
