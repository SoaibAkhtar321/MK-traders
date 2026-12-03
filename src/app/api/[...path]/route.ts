import workerHandler from '../../../../worker/index';
import type { Env } from '../../../../worker/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function buildWorkerEnv(): Env {
  const fromProcess = process.env;
  return {
    APP_ENV: fromProcess.APP_ENV || 'development',
    APP_URL: fromProcess.APP_URL || fromProcess.NEXT_PUBLIC_SITE_URL,
    R2_PUBLIC_BASE_URL:
      fromProcess.R2_PUBLIC_BASE_URL ||
      fromProcess.NEXT_PUBLIC_R2_PUBLIC_BASE_URL,
    PAYMENT_PROVIDER: fromProcess.PAYMENT_PROVIDER || 'auto',
    ENABLE_COD: fromProcess.ENABLE_COD || 'true',
    CASHFREE_ENV: fromProcess.CASHFREE_ENV || 'sandbox',
    SUPABASE_URL:
      fromProcess.SUPABASE_URL || fromProcess.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_ANON_KEY:
      fromProcess.SUPABASE_ANON_KEY ||
      fromProcess.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    RAZORPAY_KEY_ID: fromProcess.RAZORPAY_KEY_ID,
    STRIPE_PUBLISHABLE_KEY: fromProcess.STRIPE_PUBLISHABLE_KEY,
    EMAIL_FROM: fromProcess.EMAIL_FROM,
    REQUIRE_ADMIN_MFA: fromProcess.REQUIRE_ADMIN_MFA,
    SESSION_SECRET: fromProcess.SESSION_SECRET,
    SUPABASE_SERVICE_ROLE_KEY: fromProcess.SUPABASE_SERVICE_ROLE_KEY,
    TURNSTILE_SECRET_KEY: fromProcess.TURNSTILE_SECRET_KEY,
    RAZORPAY_KEY_SECRET: fromProcess.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: fromProcess.RAZORPAY_WEBHOOK_SECRET,
    STRIPE_SECRET_KEY: fromProcess.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: fromProcess.STRIPE_WEBHOOK_SECRET,
    CASHFREE_CLIENT_ID: fromProcess.CASHFREE_CLIENT_ID,
    CASHFREE_CLIENT_SECRET: fromProcess.CASHFREE_CLIENT_SECRET,
    CASHFREE_WEBHOOK_SECRET: fromProcess.CASHFREE_WEBHOOK_SECRET,
    R2_ACCOUNT_ID: fromProcess.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: fromProcess.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: fromProcess.R2_SECRET_ACCESS_KEY,
    EMAIL_API_KEY: fromProcess.EMAIL_API_KEY,
    SHIPROCKET_EMAIL: fromProcess.SHIPROCKET_EMAIL,
    SHIPROCKET_PASSWORD: fromProcess.SHIPROCKET_PASSWORD,
    CRON_SECRET: fromProcess.CRON_SECRET,
  };
}

/**
 * Single-source-of-truth API Bridge for MK Traders.
 *
 * 1. If `API_WORKER_URL` is configured (HTTPS origin), proxies safely to the dedicated API service.
 * 2. Otherwise invokes `worker/index.ts` directly in-process in Node.js.
 */
async function proxyToApiWorker(request: Request): Promise<Response> {
  // Mode 1: Explicit external API Worker URL (strictly validated http/https origin)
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

  // Mode 2: Direct in-process invocation of `worker/index.ts`
  const workerEnv = buildWorkerEnv();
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
