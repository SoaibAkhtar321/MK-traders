import { getCloudflareContext } from '@opennextjs/cloudflare';
import workerHandler from '../../../../worker/index';
import type { Env } from '../../../../worker/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface CloudflareBindings extends Partial<Env> {
  API_WORKER?: {
    fetch(request: Request): Promise<Response>;
  };
}

async function resolveCloudflareEnv(): Promise<CloudflareBindings | null> {
  try {
    const ctx = await getCloudflareContext({ async: true });
    return (ctx?.env as CloudflareBindings) || null;
  } catch {
    return null;
  }
}

function buildWorkerEnv(cfEnv: CloudflareBindings | null): Env {
  const fromProcess = process.env;
  return {
    ASSETS: cfEnv?.ASSETS as Env['ASSETS'],
    MEDIA_BUCKET: cfEnv?.MEDIA_BUCKET,
    APP_ENV: cfEnv?.APP_ENV || fromProcess.APP_ENV || fromProcess.NODE_ENV || 'development',
    APP_URL: cfEnv?.APP_URL || fromProcess.APP_URL || fromProcess.NEXT_PUBLIC_SITE_URL,
    R2_PUBLIC_BASE_URL:
      cfEnv?.R2_PUBLIC_BASE_URL ||
      fromProcess.R2_PUBLIC_BASE_URL ||
      fromProcess.NEXT_PUBLIC_R2_PUBLIC_BASE_URL,
    PAYMENT_PROVIDER: cfEnv?.PAYMENT_PROVIDER || fromProcess.PAYMENT_PROVIDER || 'auto',
    ENABLE_COD: cfEnv?.ENABLE_COD || fromProcess.ENABLE_COD || 'true',
    CASHFREE_ENV: cfEnv?.CASHFREE_ENV || fromProcess.CASHFREE_ENV || 'sandbox',
    SUPABASE_URL:
      cfEnv?.SUPABASE_URL || fromProcess.SUPABASE_URL || fromProcess.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_ANON_KEY:
      cfEnv?.SUPABASE_ANON_KEY ||
      fromProcess.SUPABASE_ANON_KEY ||
      fromProcess.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    RAZORPAY_KEY_ID: cfEnv?.RAZORPAY_KEY_ID || fromProcess.RAZORPAY_KEY_ID,
    STRIPE_PUBLISHABLE_KEY: cfEnv?.STRIPE_PUBLISHABLE_KEY || fromProcess.STRIPE_PUBLISHABLE_KEY,
    EMAIL_FROM: cfEnv?.EMAIL_FROM || fromProcess.EMAIL_FROM,
    REQUIRE_ADMIN_MFA: cfEnv?.REQUIRE_ADMIN_MFA || fromProcess.REQUIRE_ADMIN_MFA,
    SESSION_SECRET: cfEnv?.SESSION_SECRET || fromProcess.SESSION_SECRET,
    SUPABASE_SERVICE_ROLE_KEY:
      cfEnv?.SUPABASE_SERVICE_ROLE_KEY || fromProcess.SUPABASE_SERVICE_ROLE_KEY,
    TURNSTILE_SECRET_KEY: cfEnv?.TURNSTILE_SECRET_KEY || fromProcess.TURNSTILE_SECRET_KEY,
    RAZORPAY_KEY_SECRET: cfEnv?.RAZORPAY_KEY_SECRET || fromProcess.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET:
      cfEnv?.RAZORPAY_WEBHOOK_SECRET || fromProcess.RAZORPAY_WEBHOOK_SECRET,
    STRIPE_SECRET_KEY: cfEnv?.STRIPE_SECRET_KEY || fromProcess.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: cfEnv?.STRIPE_WEBHOOK_SECRET || fromProcess.STRIPE_WEBHOOK_SECRET,
    CASHFREE_CLIENT_ID: cfEnv?.CASHFREE_CLIENT_ID || fromProcess.CASHFREE_CLIENT_ID,
    CASHFREE_CLIENT_SECRET: cfEnv?.CASHFREE_CLIENT_SECRET || fromProcess.CASHFREE_CLIENT_SECRET,
    CASHFREE_WEBHOOK_SECRET:
      cfEnv?.CASHFREE_WEBHOOK_SECRET || fromProcess.CASHFREE_WEBHOOK_SECRET,
    R2_ACCOUNT_ID: cfEnv?.R2_ACCOUNT_ID || fromProcess.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: cfEnv?.R2_ACCESS_KEY_ID || fromProcess.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: cfEnv?.R2_SECRET_ACCESS_KEY || fromProcess.R2_SECRET_ACCESS_KEY,
    EMAIL_API_KEY: cfEnv?.EMAIL_API_KEY || fromProcess.EMAIL_API_KEY,
    SHIPROCKET_EMAIL: cfEnv?.SHIPROCKET_EMAIL || fromProcess.SHIPROCKET_EMAIL,
    SHIPROCKET_PASSWORD: cfEnv?.SHIPROCKET_PASSWORD || fromProcess.SHIPROCKET_PASSWORD,
    CRON_SECRET: cfEnv?.CRON_SECRET || fromProcess.CRON_SECRET,
  };
}

/**
 * Single-source-of-truth API Bridge for MK Traders.
 *
 * 1. If a dedicated Cloudflare Service Binding (`API_WORKER`) is bound in Cloudflare Workers,
 *    forwards `/api/*` straight to `mk-traders-api` (`wrangler.api.jsonc`).
 * 2. Else if `API_WORKER_URL` is configured (HTTPS origin), proxies safely to the dedicated API Worker.
 * 3. Otherwise invokes the existing pure-Web-Standards `worker/index.ts` directly in-process
 *    so local `next dev`, `next start`, and single-Worker OpenNext deploys share 100% identical
 *    auth, RBAC, order idempotency, payment HMAC verification, and R2 logic without duplication.
 */
async function proxyToApiWorker(request: Request): Promise<Response> {
  const cfEnv = await resolveCloudflareEnv();

  // Mode 1: Cloudflare Service Binding to dedicated `mk-traders-api` Worker
  if (cfEnv?.API_WORKER && typeof cfEnv.API_WORKER.fetch === 'function') {
    return cfEnv.API_WORKER.fetch(request);
  }

  // Mode 2: Explicit external API Worker URL (strictly validated http/https origin)
  const configuredApiUrl = (process.env.API_WORKER_URL || '').trim().replace(/\/+$/, '');
  if (configuredApiUrl && /^https?:\/\//i.test(configuredApiUrl)) {
    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, configuredApiUrl);
    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.delete('host');
    const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase());
    const body = hasBody ? await request.arrayBuffer() : undefined;
    return fetch(targetUrl.toString(), {
      method: request.method,
      headers: forwardHeaders,
      body,
      redirect: 'manual',
    });
  }

  // Mode 3: Direct in-process invocation of `worker/index.ts` (zero code duplication)
  const workerEnv = buildWorkerEnv(cfEnv);
  return workerHandler.fetch(request, workerEnv);
}

export async function GET(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function POST(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function PUT(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function PATCH(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}

export async function HEAD(request: Request): Promise<Response> {
  return proxyToApiWorker(request);
}
