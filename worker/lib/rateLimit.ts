import { sha256Hex } from './crypto';
import { isStrictRuntimeEnv } from './env';
import { jsonResponse } from './http';
import { isSupabaseConfigured, supabaseAdminFetch } from './state';
import type { Env } from '../types';

export interface RateLimitOptions {
  scope: string;
  limit: number;
  windowSeconds: number;
  identifier?: string | null;
  identifierLimit?: number;
  lockoutThreshold?: number;
  lockoutSeconds?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  locked: boolean;
  count: number;
}

interface LocalBucket {
  windowStartMs: number;
  count: number;
  lockedUntilMs: number | null;
}

// Development-only fallback bucket when Supabase is not linked locally.
// Production always uses persisted Supabase `public.rate_limits` via atomic RPC.
const devBuckets = new Map<string, LocalBucket>();

export function resetDevRateLimitBuckets(): void {
  devBuckets.clear();
}

const IPV4_SEGMENT = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_REGEX = new RegExp(`^${IPV4_SEGMENT}(?:\\.${IPV4_SEGMENT}){3}$`);
const IPV6_REGEX = /^[0-9a-fA-F:]{2,39}$/;

/**
 * Validates that a candidate IP header value is a syntactically well-formed IPv4 or IPv6 address
 * with no embedded commas, ports, whitespace, or control characters.
 */
export function isValidIpAddress(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.length > 45) return false;
  if (IPV4_REGEX.test(trimmed)) return true;
  if (trimmed.includes(':') && IPV6_REGEX.test(trimmed)) {
    const parts = trimmed.split('::');
    if (parts.length > 2) return false;
    const groups = trimmed.split(':').filter((g) => g.length > 0);
    if (groups.length === 0 || groups.length > 8) return false;
    if (parts.length === 1 && groups.length !== 8) return false;
    return groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
  }
  return false;
}

/**
 * Extracts the trusted client IP for rate limiting.
 *
 * Security policy:
 * - Only trusts `cf-connecting-ip`, which Cloudflare edge overwrites on every inbound request.
 * - Ignores client-spoofable `x-forwarded-for` and `x-real-ip` headers so attackers cannot rotate
 *   arbitrary header values to bypass per-IP rate limits.
 * - Falls back to `'unknown'` when `cf-connecting-ip` is absent or malformed.
 */
export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp && isValidIpAddress(cfIp)) {
    return cfIp.toLowerCase();
  }
  return 'unknown';
}

function pruneDevBuckets(now: number): void {
  if (devBuckets.size <= 2000) return;
  for (const [k, b] of devBuckets.entries()) {
    const expiredLock = !b.lockedUntilMs || b.lockedUntilMs <= now;
    if (expiredLock && now - b.windowStartMs > 3600_000) {
      devBuckets.delete(k);
    }
  }
}

function checkLocalBucket(
  key: string,
  limit: number,
  windowSeconds: number,
  lockoutThreshold?: number,
  lockoutSeconds = 900,
): RateLimitDecision {
  const now = Date.now();
  pruneDevBuckets(now);
  const existing = devBuckets.get(key);

  if (existing?.lockedUntilMs && existing.lockedUntilMs > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.lockedUntilMs - now) / 1000)),
      locked: true,
      count: existing.count,
    };
  }

  const windowMs = Math.max(1, windowSeconds) * 1000;
  if (!existing || now - existing.windowStartMs >= windowMs) {
    devBuckets.set(key, { windowStartMs: now, count: 1, lockedUntilMs: null });
    return { allowed: true, retryAfterSeconds: 0, locked: false, count: 1 };
  }

  if (existing.count >= limit) {
    const retrySec = Math.max(1, Math.ceil((existing.windowStartMs + windowMs - now) / 1000));
    if (lockoutThreshold && existing.count + 1 >= lockoutThreshold) {
      existing.count += 1;
      existing.lockedUntilMs = now + Math.max(60, lockoutSeconds) * 1000;
      devBuckets.set(key, existing);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(60, lockoutSeconds),
        locked: true,
        count: existing.count,
      };
    }
    return {
      allowed: false,
      retryAfterSeconds: retrySec,
      locked: false,
      count: existing.count,
    };
  }

  existing.count += 1;
  devBuckets.set(key, existing);
  return { allowed: true, retryAfterSeconds: 0, locked: false, count: existing.count };
}

export async function consumeRateLimitKey(
  env: Env,
  rawKey: string,
  limit: number,
  windowSeconds: number,
  lockoutThreshold?: number,
  lockoutSeconds = 900,
): Promise<RateLimitDecision> {
  const hashedKey = `rl:${await sha256Hex(rawKey)}`;

  if (isSupabaseConfigured(env)) {
    const rpcRes = await supabaseAdminFetch(env, 'rpc/check_rate_limit', {
      method: 'POST',
      body: JSON.stringify({
        p_key: hashedKey,
        p_limit: limit,
        p_window_seconds: windowSeconds,
        p_lockout_threshold: lockoutThreshold ?? null,
        p_lockout_seconds: lockoutSeconds,
      }),
    });

    if (rpcRes && rpcRes.ok) {
      const rows = (await rpcRes.json()) as {
        allowed?: boolean;
        current_count?: number;
        retry_after_seconds?: number;
        locked?: boolean;
      }[];
      const row = rows[0];
      if (row && typeof row.allowed === 'boolean') {
        return {
          allowed: row.allowed,
          count: Number(row.current_count) || 0,
          retryAfterSeconds: Number(row.retry_after_seconds) || 0,
          locked: Boolean(row.locked),
        };
      }
    }

    // In production, fail closed if persisted rate limiter RPC is unavailable
    if (isStrictRuntimeEnv(env)) {
      return {
        allowed: false,
        count: limit,
        retryAfterSeconds: 30,
        locked: false,
      };
    }
  } else if (isStrictRuntimeEnv(env)) {
    return {
      allowed: false,
      count: limit,
      retryAfterSeconds: 30,
      locked: false,
    };
  }

  return checkLocalBucket(hashedKey, limit, windowSeconds, lockoutThreshold, lockoutSeconds);
}

/**
 * Enforces persisted per-IP and optional per-identifier (email/phone/user) rate limits.
 * Returns a 429 Response with `Retry-After` and `code: "RATE_LIMITED"` when exceeded.
 */
export async function enforceRateLimit(
  request: Request,
  env: Env,
  options: RateLimitOptions,
): Promise<Response | null> {
  const ip = getClientIp(request);

  const ipDecision = await consumeRateLimitKey(
    env,
    `${options.scope}:ip:${ip}`,
    options.limit,
    options.windowSeconds,
    options.lockoutThreshold,
    options.lockoutSeconds,
  );

  if (!ipDecision.allowed) {
    return buildRateLimitedResponse(ipDecision.retryAfterSeconds, ipDecision.locked);
  }

  const normalizedId = options.identifier?.trim().toLowerCase();
  if (normalizedId) {
    const idDecision = await consumeRateLimitKey(
      env,
      `${options.scope}:id:${normalizedId}`,
      options.identifierLimit ?? options.limit,
      options.windowSeconds,
      options.lockoutThreshold,
      options.lockoutSeconds,
    );

    if (!idDecision.allowed) {
      return buildRateLimitedResponse(idDecision.retryAfterSeconds, idDecision.locked);
    }
  }

  return null;
}

export async function checkLockoutStatus(
  env: Env,
  rawKey: string,
): Promise<{ locked: boolean; retryAfterSeconds: number }> {
  const hashedKey = `rl:${await sha256Hex(rawKey)}`;
  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `rate_limits?key=eq.${encodeURIComponent(hashedKey)}&select=locked_until&limit=1`,
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { locked_until?: string | null }[];
      const lockedUntil = rows[0]?.locked_until ? Date.parse(rows[0].locked_until) : NaN;
      if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
        return {
          locked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000)),
        };
      }
      return { locked: false, retryAfterSeconds: 0 };
    }
    if (isStrictRuntimeEnv(env)) {
      return { locked: true, retryAfterSeconds: 30 };
    }
  } else if (isStrictRuntimeEnv(env)) {
    return { locked: true, retryAfterSeconds: 30 };
  }

  const local = devBuckets.get(hashedKey);
  if (local?.lockedUntilMs && local.lockedUntilMs > Date.now()) {
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((local.lockedUntilMs - Date.now()) / 1000)),
    };
  }
  return { locked: false, retryAfterSeconds: 0 };
}

export function buildRateLimitedResponse(retryAfterSeconds: number, locked = false): Response {
  const retry = Math.max(1, Math.ceil(retryAfterSeconds || 60));
  return jsonResponse(
    {
      ok: false,
      code: 'RATE_LIMITED',
      locked,
      retryAfterSeconds: retry,
      error: locked
        ? `Too many failed attempts. Access temporarily locked for ${Math.ceil(retry / 60)} minute(s).`
        : `Too many requests. Please wait ${retry} second(s) and try again.`,
    },
    429,
    {
      'Retry-After': String(retry),
    },
  );
}
