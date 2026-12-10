import { resolveAppEnvValue, resolveBridgeAppEnv } from '../../worker/lib/appEnv';
import type { Env, WorkerAssetsFetcher, WorkerR2Bucket } from '../../worker/types';

export type CloudflareEnvRecord = Record<string, unknown> & {
  MEDIA_BUCKET?: WorkerR2Bucket;
  ASSETS?: WorkerAssetsFetcher;
  API_WORKER_URL?: string;
};

export function readStringBinding(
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

export function buildWorkerEnv(
  cfEnv?: CloudflareEnvRecord,
  fromProcess: NodeJS.ProcessEnv = process.env,
): Env {
  return {
    MEDIA_BUCKET: cfEnv?.MEDIA_BUCKET,
    ASSETS: cfEnv?.ASSETS,
    APP_ENV: resolveBridgeAppEnv(readStringBinding(cfEnv, fromProcess, 'APP_ENV'), {
      isCloudflareRuntime: Boolean(cfEnv && (cfEnv.ASSETS || cfEnv.MEDIA_BUCKET)),
      nodeEnv: fromProcess.NODE_ENV,
      nextPhase: fromProcess.NEXT_PHASE,
    }).env,
    APP_URL: readStringBinding(cfEnv, fromProcess, 'APP_URL', 'NEXT_PUBLIC_SITE_URL'),
    R2_PUBLIC_BASE_URL: readStringBinding(
      cfEnv,
      fromProcess,
      'R2_PUBLIC_BASE_URL',
      'NEXT_PUBLIC_R2_PUBLIC_BASE_URL',
    ),
    PAYMENT_MODE: readStringBinding(cfEnv, fromProcess, 'PAYMENT_MODE'),
    PAYMENT_PROVIDER: readStringBinding(cfEnv, fromProcess, 'PAYMENT_PROVIDER') || 'auto',
    ENABLE_COD: readStringBinding(cfEnv, fromProcess, 'ENABLE_COD') || 'true',
    ENABLE_DEMO_PROMOS: readStringBinding(cfEnv, fromProcess, 'ENABLE_DEMO_PROMOS'),
    CASHFREE_ENV: readStringBinding(cfEnv, fromProcess, 'CASHFREE_ENV') || 'sandbox',
    PAYPAL_ENV: readStringBinding(cfEnv, fromProcess, 'PAYPAL_ENV') || 'sandbox',
    RAZORPAY_INTERNATIONAL_ENABLED: readStringBinding(
      cfEnv,
      fromProcess,
      'RAZORPAY_INTERNATIONAL_ENABLED',
    ),
    RAZORPAY_SUPPORTED_CURRENCIES: readStringBinding(
      cfEnv,
      fromProcess,
      'RAZORPAY_SUPPORTED_CURRENCIES',
    ),
    RAZORPAY_ENABLED_NETWORKS: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_ENABLED_NETWORKS'),
    PAYPAL_SUPPORTED_CURRENCIES: readStringBinding(
      cfEnv,
      fromProcess,
      'PAYPAL_SUPPORTED_CURRENCIES',
    ),
    STRIPE_INDIA_ELIGIBLE: readStringBinding(cfEnv, fromProcess, 'STRIPE_INDIA_ELIGIBLE'),
    APPLE_PAY_ENABLED: readStringBinding(cfEnv, fromProcess, 'APPLE_PAY_ENABLED'),
    GOOGLE_PAY_ENABLED: readStringBinding(cfEnv, fromProcess, 'GOOGLE_PAY_ENABLED'),
    FX_RATE_API_URL: readStringBinding(cfEnv, fromProcess, 'FX_RATE_API_URL'),
    FX_RATES_JSON: readStringBinding(cfEnv, fromProcess, 'FX_RATES_JSON'),
    FX_RATE_MAX_AGE_SECONDS: readStringBinding(cfEnv, fromProcess, 'FX_RATE_MAX_AGE_SECONDS'),
    SUPABASE_URL: readStringBinding(cfEnv, fromProcess, 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'),
    SUPABASE_ANON_KEY: readStringBinding(
      cfEnv,
      fromProcess,
      'SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    ),
    RAZORPAY_KEY_ID: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_KEY_ID'),
    PAYPAL_CLIENT_ID: readStringBinding(cfEnv, fromProcess, 'PAYPAL_CLIENT_ID'),
    STRIPE_PUBLISHABLE_KEY: readStringBinding(cfEnv, fromProcess, 'STRIPE_PUBLISHABLE_KEY'),
    EMAIL_FROM: readStringBinding(cfEnv, fromProcess, 'EMAIL_FROM'),
    REQUIRE_ADMIN_MFA: readStringBinding(cfEnv, fromProcess, 'REQUIRE_ADMIN_MFA'),
    SESSION_SECRET: readStringBinding(cfEnv, fromProcess, 'SESSION_SECRET'),
    SUPABASE_SERVICE_ROLE_KEY: readStringBinding(cfEnv, fromProcess, 'SUPABASE_SERVICE_ROLE_KEY'),
    TURNSTILE_SECRET_KEY: readStringBinding(cfEnv, fromProcess, 'TURNSTILE_SECRET_KEY'),
    RAZORPAY_KEY_SECRET: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_KEY_SECRET'),
    RAZORPAY_WEBHOOK_SECRET: readStringBinding(cfEnv, fromProcess, 'RAZORPAY_WEBHOOK_SECRET'),
    PAYPAL_CLIENT_SECRET: readStringBinding(cfEnv, fromProcess, 'PAYPAL_CLIENT_SECRET'),
    PAYPAL_WEBHOOK_ID: readStringBinding(cfEnv, fromProcess, 'PAYPAL_WEBHOOK_ID'),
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
    VAPID_PUBLIC_KEY: readStringBinding(cfEnv, fromProcess, 'VAPID_PUBLIC_KEY'),
    VAPID_PRIVATE_KEY: readStringBinding(cfEnv, fromProcess, 'VAPID_PRIVATE_KEY'),
    VAPID_SUBJECT: readStringBinding(cfEnv, fromProcess, 'VAPID_SUBJECT'),
  };
}

const UNSPECIFIED_BIND_HOSTNAMES = new Set(['0.0.0.0', '[::]', '::']);
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Local-development only: `next dev -H 0.0.0.0` / `next start -H 0.0.0.0` make Next.js build
 * `request.url` from the wildcard bind address (`http://0.0.0.0:3000/...`) even though the browser
 * loaded the page from `http://localhost:3000` and sends `Origin: http://localhost:3000`.
 * The Worker's strict same-origin check compares `Origin` against `new URL(request.url).origin`,
 * so every mutating `/api/*` call would be denied with `CORS_ORIGIN_DENIED`.
 *
 * This restores the real origin ONLY when ALL of the following hold, otherwise the request is
 * returned untouched:
 *   - `APP_ENV` is not `production`;
 *   - `request.url` hostname is a wildcard bind address (never a real hostname);
 *   - the `Host` header is a loopback name (`localhost`, `127.0.0.1`, `[::1]`).
 * It never adds origins, never reads `Origin`, and never relaxes the Worker's CORS rules.
 * Deployed Workers (Cloudflare) always receive a real request URL, so this is a no-op there.
 */
export function normalizeLocalBindRequest(request: Request, appEnv?: string): Request {
  // Only an explicit, recognised development value enables the local bind-address rewrite.
  // Unset is accepted (the wildcard-bind URL below cannot occur on Cloudflare); any other value must
  // be an explicit, recognised development value.
  if (appEnv && appEnv.trim() && resolveAppEnvValue(appEnv).env !== 'development') return request;

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return request;
  }
  if (!UNSPECIFIED_BIND_HOSTNAMES.has(url.hostname)) return request;

  const hostHeader = request.headers.get('host')?.trim();
  if (!hostHeader) return request;

  let hostUrl: URL;
  try {
    hostUrl = new URL(`${url.protocol}//${hostHeader}`);
  } catch {
    return request;
  }
  if (!LOOPBACK_HOSTNAMES.has(hostUrl.hostname) || hostUrl.username || hostUrl.password) {
    return request;
  }

  const rewritten = new URL(`${url.pathname}${url.search}`, hostUrl.origin);
  return new Request(rewritten, request);
}
