import openNextWorker, {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from '../.open-next/worker.js';
import { resolveCanonicalDomainRedirect } from './lib/canonicalRedirect';
import workerHandler from './index';
import type { Env } from './types';

export { BucketCachePurge, DOQueueHandler, DOShardedTagCache, resolveCanonicalDomainRedirect };

const cloudflareUnifiedEntry = {
  async fetch(
    request: Request,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response> {
    const canonicalRedirect = resolveCanonicalDomainRedirect(request);
    if (canonicalRedirect) {
      return canonicalRedirect;
    }

    const pathname = new URL(request.url).pathname;
    const externalApiUrl = typeof env.API_WORKER_URL === 'string' ? env.API_WORKER_URL.trim() : '';
    if ((pathname === '/api' || pathname.startsWith('/api/')) && !externalApiUrl) {
      return workerHandler.fetch(request, env, ctx);
    }
    return openNextWorker.fetch(request, env, ctx);
  },

  async scheduled(
    controller: { cron: string; scheduledTime: number },
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    await workerHandler.scheduled(controller, env, ctx);
  },
};

export default cloudflareUnifiedEntry;
