import openNextWorker, {
  BucketCachePurge,
  DOQueueHandler,
  DOShardedTagCache,
} from '../.open-next/worker.js';
import workerHandler from './index';
import type { Env } from './types';

export { BucketCachePurge, DOQueueHandler, DOShardedTagCache };

const cloudflareUnifiedEntry = {
  async fetch(
    request: Request,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response> {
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
