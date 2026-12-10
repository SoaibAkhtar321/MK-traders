/**
 * Single source of truth for APP_ENV resolution. No imports: usable from the Worker, the
 * Next.js bridge and tests.
 *
 * Policy (fail closed):
 *   - `production` | `prod`            -> production
 *   - `staging` | `preview`            -> staging
 *   - `development` | `dev` | `local`  -> development (must be EXPLICIT in a deployed Worker)
 *   - anything else (empty, missing, misspelled) -> production, flagged invalid
 *
 * The only implicit development case is the Next.js bridge on a developer machine
 * (see `resolveBridgeAppEnv`), never a deployed Worker and never a runtime serving requests
 * with NODE_ENV=production.
 */
export type AppEnvName = 'production' | 'staging' | 'development';

export interface AppEnvResolution {
  env: AppEnvName;
  /** True only when the raw value was explicitly recognised. */
  valid: boolean;
  raw: string | null;
}

export function resolveAppEnvValue(rawValue: string | null | undefined): AppEnvResolution {
  const raw = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
  if (raw === 'production' || raw === 'prod') return { env: 'production', valid: true, raw };
  if (raw === 'staging' || raw === 'preview') return { env: 'staging', valid: true, raw };
  if (raw === 'development' || raw === 'dev' || raw === 'local') {
    return { env: 'development', valid: true, raw };
  }
  return { env: 'production', valid: false, raw: raw || null };
}

export interface BridgeEnvContext {
  /** True when Cloudflare bindings are present (a deployed or `wrangler dev` Worker). */
  isCloudflareRuntime: boolean;
  nodeEnv?: string;
  nextPhase?: string;
}

/**
 * Bridge-level resolution. A missing APP_ENV is treated as development ONLY for local
 * `next dev` (no Cloudflare bindings, NODE_ENV !== 'production') and for the Next.js build phase,
 * which never serves requests. NODE_ENV=production alone never selects production semantics
 * when APP_ENV is explicitly set.
 */
export function resolveBridgeAppEnv(
  rawValue: string | null | undefined,
  ctx: BridgeEnvContext,
): AppEnvResolution {
  const explicit = typeof rawValue === 'string' && rawValue.trim().length > 0;
  if (explicit) return resolveAppEnvValue(rawValue);

  if (ctx.nextPhase === 'phase-production-build') {
    return { env: 'development', valid: true, raw: null };
  }
  if (!ctx.isCloudflareRuntime && ctx.nodeEnv !== 'production') {
    return { env: 'development', valid: true, raw: null };
  }
  return { env: 'production', valid: false, raw: null };
}
