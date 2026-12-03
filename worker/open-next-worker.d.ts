import type { Env } from './types';

declare module '../.open-next/worker.js' {
  export const DOQueueHandler: unknown;
  export const DOShardedTagCache: unknown;
  export const BucketCachePurge: unknown;

  const openNextWorker: {
    fetch(
      request: Request,
      env: Env,
      ctx: { waitUntil(promise: Promise<unknown>): void },
    ): Promise<Response>;
  };

  export default openNextWorker;
}
