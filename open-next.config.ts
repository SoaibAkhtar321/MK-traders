import { defineCloudflareConfig } from '@opennextjs/cloudflare';

/**
 * MK Traders — OpenNext Cloudflare Workers Configuration
 *
 * Uses Cloudflare's official @opennextjs/cloudflare adapter.
 * When a Cloudflare R2 incremental cache bucket (`NEXT_INC_CACHE_R2_BUCKET`) is
 * provisioned in production, you may enable `r2IncrementalCache` here for ISR persistence.
 */
export default defineCloudflareConfig({});
