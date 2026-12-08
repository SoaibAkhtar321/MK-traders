import { getCloudflareContext } from '@opennextjs/cloudflare';
import workerHandler from '../../../../worker/index';
import {
  buildWorkerEnv,
  normalizeLocalBindRequest,
  readStringBinding,
  type CloudflareEnvRecord,
} from '../../../lib/workerBridge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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

  // Mode 1: Explicit external API Worker URL (strictly validated origin, no credentials, no self-loop)
  const configuredApiUrl = (
    readStringBinding(cfEnv, process.env, 'API_WORKER_URL') || ''
  )
    .trim()
    .replace(/\/+$/, '');

  if (configuredApiUrl) {
    let parsedApiOrigin: URL | null = null;
    try {
      const candidate = new URL(configuredApiUrl);
      const appEnv = (readStringBinding(cfEnv, process.env, 'APP_ENV') || process.env.NODE_ENV || '').toLowerCase();
      const isProd = appEnv === 'production';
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
        return fetch(targetUrl.toString(), {
          method: request.method,
          headers: forwardHeaders,
          body,
          redirect: 'manual',
        });
      }
    }
  }

  // Mode 2: Direct in-process invocation of `worker/index.ts` with Cloudflare R2 & env bindings
  const workerEnv = buildWorkerEnv(cfEnv);
  // Local dev only: undo Next's `0.0.0.0` bind-address request URL so same-origin checks see the real origin.
  return workerHandler.fetch(normalizeLocalBindRequest(request, workerEnv.APP_ENV), workerEnv, cfCtx);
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
