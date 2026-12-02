import { sha256Hex } from './crypto';
import { isProductionEnv } from './env';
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

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const forwarded = request.headers.get('x-forwarded-for')?.trim();
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);

  return 'unknown';
}

function checkLocalBucket(
  key: string,
  limit: number,
  windowSeconds: number,
  lockoutThreshold?: number,
  lockoutSeconds = 900,
): RateLimitDecision {
  const now = Date.now();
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
    if (isProductionEnv(env)) {
      return {
        allowed: false,
        count: limit,
        retryAfterSeconds: 30,
        locked: false,
      };
    }
  } else if (isProductionEnv(env)) {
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
