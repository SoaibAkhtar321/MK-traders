import { revalidatePath, revalidateTag } from 'next/cache';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import workerHandler from '../../../../worker/index';
import { resolveAppEnvValue } from '../../../../worker/lib/appEnv';
import {
  buildWorkerEnv,
  normalizeLocalBindRequest,
  readStringBinding,
  type CloudflareEnvRecord,
} from '../../../lib/workerBridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function revalidateStorefrontAfterAdminMutation(request: Request, response: Response): void {
  if (!response.ok || !MUTATING_METHODS.has(request.method.toUpperCase())) return;
  let pathname = '';
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return;
  }

  const isCatalogMutation =
    pathname.startsWith('/api/admin/products') ||
    pathname.startsWith('/api/admin/categories') ||
    pathname.startsWith('/api/admin/inventory') ||
    pathname.startsWith('/api/admin/settings') ||
    pathname.startsWith('/api/admin/reviews');

  if (!isCatalogMutation) return;

  try {
    if (pathname.startsWith('/api/admin/settings')) {
      revalidateTag('settings', 'max');
      revalidatePath('/', 'page');
      return;
    }
    if (pathname.startsWith('/api/admin/reviews')) {
      revalidateTag('reviews', 'max');
      revalidatePath('/product/[slug]', 'page');
      return;
    }
    revalidateTag('catalog', 'max');
    revalidateTag('products', 'max');
    revalidateTag('categories', 'max');
    revalidatePath('/', 'page');
    revalidatePath('/shop', 'page');
    revalidatePath('/products', 'page');
    revalidatePath('/categories', 'page');
    revalidatePath('/category/[slug]', 'page');
    revalidatePath('/product/[slug]', 'page');
  } catch {
    // Safe no-op outside Next.js request cache context (e.g. direct unit tests)
  }
}

let cachedLocalDevVars: Record<string, string> | null = null;

async function readLocalDevVarsFallback(): Promise<Record<string, string>> {
  if (process.env.NODE_ENV !== 'development') return {};
  if (cachedLocalDevVars) return cachedLocalDevVars;
  try {
    const [{ readFileSync, existsSync }, { resolve }] = await Promise.all([
      import('node:fs'),
      import('node:path'),
    ]);
    const devVarsPath = resolve(process.cwd(), '.dev.vars');
    if (!existsSync(devVarsPath)) {
      cachedLocalDevVars = {};
      return cachedLocalDevVars;
    }
    const raw = readFileSync(devVarsPath, 'utf8');
    const parsed: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && value) {
        parsed[key] = value;
      }
    }
    cachedLocalDevVars = parsed;
    return parsed;
  } catch {
    return {};
  }
}

async function resolveCloudflareContext(): Promise<{
  env: CloudflareEnvRecord | undefined;
  ctx: { waitUntil?: (promise: Promise<unknown>) => void } | undefined;
}> {
  try {
    const context = await getCloudflareContext({ async: true });
    return {
      env: (context?.env as CloudflareEnvRecord | undefined) ?? undefined,
      ctx:
        (context?.ctx as { waitUntil?: (promise: Promise<unknown>) => void } | undefined) ??
        undefined,
    };
  } catch {
    // Outside OpenNext Cloudflare Worker runtime (e.g. `next dev`, Node tests)
    return { env: undefined, ctx: undefined };
  }
}

/**
 * Single-source-of-truth API Bridge for MK Traders.
 *
 * 1. If `API_WORKER_URL` is configured (http/https origin), proxies safely to the dedicated API service.
 * 2. Otherwise invokes `worker/index.ts` directly with Cloudflare bindings (`MEDIA_BUCKET`, `ASSETS`, secrets, `ctx.waitUntil`).
 */
async function proxyToApiWorker(request: Request): Promise<Response> {
  const { env: cfEnv, ctx: cfCtx } = await resolveCloudflareContext();
  const localDevVars = !cfEnv ? await readLocalDevVarsFallback() : {};
  const mergedProcessEnv: NodeJS.ProcessEnv =
    Object.keys(localDevVars).length > 0 ? { ...localDevVars, ...process.env } : process.env;

  // Mode 1: Explicit external API Worker URL (strictly validated origin, no credentials, no self-loop)
  const configuredApiUrl = (
    readStringBinding(cfEnv, mergedProcessEnv, 'API_WORKER_URL') || ''
  )
    .trim()
    .replace(/\/+$/, '');

  if (configuredApiUrl) {
    let parsedApiOrigin: URL | null = null;
    try {
      const candidate = new URL(configuredApiUrl);
      const isProd = resolveAppEnvValue(readStringBinding(cfEnv, mergedProcessEnv, 'APP_ENV')).env !== 'development';
      const allowedProtocol = candidate.protocol === 'https:' || (!isProd && candidate.protocol === 'http:');
      if (allowedProtocol && !candidate.username && !candidate.password) {
        parsedApiOrigin = candidate;
      }
    } catch {
      parsedApiOrigin = null;
    }

    if (parsedApiOrigin) {
      const incomingUrl = new URL(request.url);
      if (parsedApiOrigin.origin !== incomingUrl.origin) {
        const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, parsedApiOrigin.origin);
        const forwardHeaders = new Headers(request.headers);
        forwardHeaders.delete('host');
        const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase());
        const body = hasBody ? await request.arrayBuffer() : undefined;
        const proxiedResponse = await fetch(targetUrl.toString(), {
          method: request.method,
          headers: forwardHeaders,
          body,
          redirect: 'manual',
        });
        revalidateStorefrontAfterAdminMutation(request, proxiedResponse);
        return proxiedResponse;
      }
    }
  }

  // Mode 2: Direct in-process invocation of `worker/index.ts` with Cloudflare R2 & env bindings
  const workerEnv = buildWorkerEnv(cfEnv, mergedProcessEnv);
  // Local dev only: undo Next's `0.0.0.0` bind-address request URL so same-origin checks see the real origin.
  const response = await workerHandler.fetch(
    normalizeLocalBindRequest(request, workerEnv.APP_ENV),
    workerEnv,
    cfCtx,
  );
  revalidateStorefrontAfterAdminMutation(request, response);
  return response;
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
