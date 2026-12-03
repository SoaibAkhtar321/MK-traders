import { getCloudflareContext } from '@opennextjs/cloudflare';
import workerHandler from '../../../../worker/index';
import type { Env, WorkerAssetsFetcher, WorkerR2Bucket } from '../../../../worker/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type CloudflareEnvRecord = Record<string, unknown> & {
  MEDIA_BUCKET?: WorkerR2Bucket;
  ASSETS?: WorkerAssetsFetcher;
  API_WORKER_URL?: string;
};

function readStringBinding(
  cfEnv: CloudflareEnvRecord | undefined,
  fromProcess: NodeJS.ProcessEnv,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const cfValue = cfEnv?.[key];
    if (typeof cfValue === 'string' && cfValue.trim().length > 0) {
      return cfValue;
    }
    const procValue = fromProcess[key];
    if (typeof procValue === 'string' && procValue.trim().length > 0) {
      return procValue;
    }
  }
  return undefined;
}

async function resolveCloudflareEnv(): Promise<CloudflareEnvRecord | undefined> {
  try {
    const context = await getCloudflareContext({ async: true });
    return (context?.env as CloudflareEnvRecord | undefined) ?? undefined;
  } catch {
    // Outside OpenNext Cloudflare Worker runtime (e.g. `next dev`, Node tests)
    return undefined;
  }
}

function buildWorkerEnv(cfEnv?: CloudflareEnvRecord): Env {
  const fromProcess = process.env;
  return {
    MEDIA_BUCKET: cfEnv?.MEDIA_BUCKET,
    ASSETS: cfEnv?.ASSETS,
    APP_ENV: readStringBinding(cfEnv, fromProcess, 'APP_ENV') || 'development',
    APP_URL: readStringBinding(cfEnv, fromProcess, 'APP_URL', 'NEXT_PUBLIC_SITE_URL'),
    R2_PUBLIC_BASE_URL: readStringBinding(
      cfEnv,
      fromProcess,
      'R2_PUBLIC_BASE_URL',
      'NEXT_PUBLIC_R2_PUBLIC_BASE_URL',
    ),
    PAYMENT_PROVIDER: readStringBinding(cfEnv, fromProcess, 'PAYMENT_PROVIDER') || 'auto',
    ENABLE_COD: readStringBinding(cfEnv, fromProcess, 'ENABLE_COD') || 'true',
    ENABLE_DEMO_PROMOS: readStringBinding(cfEnv, fromProcess, 'ENABLE_DEMO_PROMOS'),
    CASHFREE_ENV: readStringBinding(cfEnv, fromProcess, 'CASHFREE_ENV') || 'sandbox',
    SUPABASE_URL: readStringBinding(cfEnv, fromProcess, 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'),
    SUPABASE_ANON_KEY: readStringBinding(
      cfEnv,
      fromProcess,
      'SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    ),
    RAZORPAY_KEY_ID: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_KEY_ID'),
    STRIPE_PUBLISHABLE_KEY: readStringBinding(cfEnv, fromProcess, 'STRIPE_PUBLISHABLE_KEY'),
    EMAIL_FROM: readStringBinding(cfEnv, fromProcess, 'EMAIL_FROM'),
    REQUIRE_ADMIN_MFA: readStringBinding(cfEnv, fromProcess, 'REQUIRE_ADMIN_MFA'),
    SESSION_SECRET: readStringBinding(cfEnv, fromProcess, 'SESSION_SECRET'),
    SUPABASE_SERVICE_ROLE_KEY: readStringBinding(cfEnv, fromProcess, 'SUPABASE_SERVICE_ROLE_KEY'),
    TURNSTILE_SECRET_KEY: readStringBinding(cfEnv, fromProcess, 'TURNSTILE_SECRET_KEY'),
    RAZORPAY_KEY_SECRET: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_KEY_SECRET'),
    RAZORPAY_WEBHOOK_SECRET: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_WEBHOOK_SECRET'),
    STRIPE_SECRET_KEY: readStringBinding(cfEnv, fromProcess, 'STRIPE_SECRET_KEY'),
    STRIPE_WEBHOOK_SECRET: readStringBinding(cfEnv, fromProcess, 'STRIPE_WEBHOOK_SECRET'),
    CASHFREE_CLIENT_ID: readStringBinding(cfEnv, fromProcess, 'CASHFREE_CLIENT_ID'),
    CASHFREE_CLIENT_SECRET: readStringBinding(cfEnv, fromProcess, 'CASHFREE_CLIENT_SECRET'),
    CASHFREE_WEBHOOK_SECRET: readStringBinding(cfEnv, fromProcess, 'CASHFREE_WEBHOOK_SECRET'),
    R2_ACCOUNT_ID: readStringBinding(cfEnv, fromProcess, 'R2_ACCOUNT_ID'),
    R2_ACCESS_KEY_ID: readStringBinding(cfEnv, fromProcess, 'R2_ACCESS_KEY_ID'),
    R2_SECRET_ACCESS_KEY: readStringBinding(cfEnv, fromProcess, 'R2_SECRET_ACCESS_KEY'),
    EMAIL_API_KEY: readStringBinding(cfEnv, fromProcess, 'EMAIL_API_KEY'),
    SHIPROCKET_EMAIL: readStringBinding(cfEnv, fromProcess, 'SHIPROCKET_EMAIL'),
    SHIPROCKET_PASSWORD: readStringBinding(cfEnv, fromProcess, 'SHIPROCKET_PASSWORD'),
    CRON_SECRET: readStringBinding(cfEnv, fromProcess, 'CRON_SECRET'),
  };
}

/**
 * Single-source-of-truth API Bridge for MK Traders.
 *
 * 1. If `API_WORKER_URL` is configured (http/https origin), proxies safely to the dedicated API service.
 * 2. Otherwise invokes `worker/index.ts` directly with Cloudflare bindings (`MEDIA_BUCKET`, `ASSETS`, secrets).
 */
async function proxyToApiWorker(request: Request): Promise<Response> {
  const cfEnv = await resolveCloudflareEnv();

  // Mode 1: Explicit external API Worker URL (strictly validated http/https origin)
  const configuredApiUrl = (
    readStringBinding(cfEnv, process.env, 'API_WORKER_URL') || ''
  )
    .trim()
    .replace(/\/+$/, '');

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

  // Mode 2: Direct in-process invocation of `worker/index.ts` with Cloudflare R2 & env bindings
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
