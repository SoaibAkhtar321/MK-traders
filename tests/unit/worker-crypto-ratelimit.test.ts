import { describe, expect, it } from 'vitest';
import {
  MissingSigningSecretError,
  base64UrlDecodeToString,
  base64UrlEncode,
  decodeJwtClaims,
  getSigningSecret,
  hmacSha256Base64,
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqualString,
} from '../../worker/lib/crypto';
import {
  consumeRateLimitKey,
  enforceRateLimit,
  getClientIp,
} from '../../worker/lib/rateLimit';
import type { Env } from '../../worker/types';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    ...overrides,
  } as Env;
}

describe('worker crypto utilities', () => {
  it('compares strings in constant time accurately', () => {
    expect(timingSafeEqualString('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqualString('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqualString('short', 'much-longer-string')).toBe(false);
    expect(timingSafeEqualString('', '')).toBe(true);
  });

  it('produces deterministic SHA-256 and HMAC-SHA256 digests', async () => {
    const digest1 = await sha256Hex('mk-traders-test');
    const digest2 = await sha256Hex('mk-traders-test');
    expect(digest1).toBe(digest2);
    expect(digest1).toMatch(/^[0-9a-f]{64}$/);

    const hexSig = await hmacSha256Hex('secret-key-123', 'payload-body');
    const b64Sig = await hmacSha256Base64('secret-key-123', 'payload-body');
    expect(hexSig).toMatch(/^[0-9a-f]{64}$/);
    expect(b64Sig.length).toBeGreaterThan(20);
  });

  it('round-trips base64url encoding and decodes JWT claims safely', () => {
    const encoded = base64UrlEncode('{"sub":"user-1","role":"admin"}');
    expect(base64UrlDecodeToString(encoded)).toBe('{"sub":"user-1","role":"admin"}');

    const fakeJwt = `${base64UrlEncode('{"alg":"HS256"}')}.${encoded}.signature`;
    expect(decodeJwtClaims(fakeJwt)).toEqual({ sub: 'user-1', role: 'admin' });
    expect(decodeJwtClaims('not-a-jwt')).toBeNull();
  });

  it('requires >=32 char SESSION_SECRET in production and provides dev fallback locally', () => {
    expect(() => getSigningSecret('', true)).toThrow(MissingSigningSecretError);
    expect(() => getSigningSecret('too-short', true)).toThrow(MissingSigningSecretError);

    const prodSecret = 'a'.repeat(32);
    expect(getSigningSecret(prodSecret, true)).toBe(prodSecret);
    expect(getSigningSecret('', false).length).toBeGreaterThanOrEqual(32);
  });
});

describe('worker rate limiting', () => {
  it('extracts client IP from Cloudflare and proxy headers', () => {
    const cfReq = new Request('https://example.com', {
      headers: { 'cf-connecting-ip': '203.0.113.10', 'x-forwarded-for': '198.51.100.1' },
    });
    expect(getClientIp(cfReq)).toBe('203.0.113.10');

    const fwdReq = new Request('https://example.com', {
      headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
    });
    expect(getClientIp(fwdReq)).toBe('198.51.100.2');

    const realReq = new Request('https://example.com', {
      headers: { 'x-real-ip': '192.0.2.5' },
    });
    expect(getClientIp(realReq)).toBe('192.0.2.5');

    expect(getClientIp(new Request('https://example.com'))).toBe('unknown');
  });

  it('enforces local rate limits and returns 429 with Retry-After header', async () => {
    const env = makeEnv({ APP_ENV: 'development' });
    const req = new Request('https://mktraders.in/api/enquiries', {
      headers: { 'cf-connecting-ip': `198.51.100.${Math.floor(Math.random() * 200) + 10}` },
    });

    const opts = {
      scope: `unit_test_scope_${Date.now()}`,
      limit: 2,
      windowSeconds: 60,
    };

    expect(await enforceRateLimit(req, env, opts)).toBeNull();
    expect(await enforceRateLimit(req, env, opts)).toBeNull();

    const blocked = await enforceRateLimit(req, env, opts);
    expect(blocked).not.toBeNull();
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    const body = (await blocked?.json()) as { code?: string; ok?: boolean };
    expect(body.ok).toBe(false);
    expect(body.code).toBe('RATE_LIMITED');
  });

  it('fails closed in production when Supabase rate_limits backend is unavailable', async () => {
    const prodEnv = makeEnv({ APP_ENV: 'production' });
    const decision = await consumeRateLimitKey(prodEnv, 'prod-test-key', 10, 60);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });
});
