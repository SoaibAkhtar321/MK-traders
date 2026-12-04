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
  isValidIpAddress,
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

describe('worker rate limiting and trusted IP extraction', () => {
  it('validates IPv4 and IPv6 syntax strictly', () => {
    expect(isValidIpAddress('203.0.113.10')).toBe(true);
    expect(isValidIpAddress('127.0.0.1')).toBe(true);
    expect(isValidIpAddress('2001:db8::1')).toBe(true);
    expect(isValidIpAddress('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(true);

    expect(isValidIpAddress('999.0.0.1')).toBe(false);
    expect(isValidIpAddress('203.0.113.10:443')).toBe(false);
    expect(isValidIpAddress('203.0.113.10, 10.0.0.1')).toBe(false);
    expect(isValidIpAddress('spoofed-value')).toBe(false);
    expect(isValidIpAddress('')).toBe(false);
  });

  it('trusts only validated cf-connecting-ip and ignores spoofable x-forwarded-for and x-real-ip headers', () => {
    // Valid IPv4 cf-connecting-ip wins and ignores x-forwarded-for
    const cfIpv4 = new Request('https://mktraders.in', {
      headers: { 'cf-connecting-ip': '203.0.113.10', 'x-forwarded-for': '198.51.100.1' },
    });
    expect(getClientIp(cfIpv4)).toBe('203.0.113.10');

    // Valid IPv6 cf-connecting-ip is normalized to lowercase
    const cfIpv6 = new Request('https://mktraders.in', {
      headers: { 'cf-connecting-ip': '2001:DB8::1A' },
    });
    expect(getClientIp(cfIpv6)).toBe('2001:db8::1a');

    // Spoofed x-forwarded-for without cf-connecting-ip MUST NOT be trusted
    const spoofedXff = new Request('https://mktraders.in', {
      headers: { 'x-forwarded-for': '198.51.100.2, 10.0.0.1' },
    });
    expect(getClientIp(spoofedXff)).toBe('unknown');

    // Spoofed x-real-ip without cf-connecting-ip MUST NOT be trusted
    const spoofedReal = new Request('https://mktraders.in', {
      headers: { 'x-real-ip': '192.0.2.5' },
    });
    expect(getClientIp(spoofedReal)).toBe('unknown');

    // Malformed cf-connecting-ip falls back safely to unknown
    const malformedCf = new Request('https://mktraders.in', {
      headers: { 'cf-connecting-ip': '203.0.113.10, 10.0.0.1' },
    });
    expect(getClientIp(malformedCf)).toBe('unknown');

    // Missing IP headers fall back to unknown
    expect(getClientIp(new Request('https://mktraders.in'))).toBe('unknown');
  });

  it('prevents rate-limit bypass by rotating spoofed x-forwarded-for headers', async () => {
    const env = makeEnv({ APP_ENV: 'development' });
    const scope = `xff_spoof_test_${Date.now()}`;

    const req1 = new Request('https://mktraders.in/api/enquiries', {
      headers: { 'x-forwarded-for': '198.51.100.10' },
    });
    const req2 = new Request('https://mktraders.in/api/enquiries', {
      headers: { 'x-forwarded-for': '198.51.100.11' },
    });
    const req3 = new Request('https://mktraders.in/api/enquiries', {
      headers: { 'x-forwarded-for': '198.51.100.12' },
    });

    const opts = { scope, limit: 2, windowSeconds: 60 };
    expect(await enforceRateLimit(req1, env, opts)).toBeNull();
    expect(await enforceRateLimit(req2, env, opts)).toBeNull();

    // Third attempt with a DIFFERENT spoofed X-Forwarded-For still hits the shared 'unknown' bucket
    const blocked = await enforceRateLimit(req3, env, opts);
    expect(blocked?.status).toBe(429);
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
