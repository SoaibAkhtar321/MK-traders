import { describe, expect, it } from 'vitest';
import { normalizeLocalBindRequest } from '../../src/lib/workerBridge';
import { resolveAllowedCorsOrigin } from '../../worker/lib/http';
import type { Env } from '../../worker/types';

const env = {} as Env;

function req(url: string, headers: Record<string, string>, init: RequestInit = {}) {
  return new Request(url, { method: 'POST', headers, ...init });
}

describe('normalizeLocalBindRequest (dev 0.0.0.0 bind address)', () => {
  it('restores the real loopback origin so same-origin login is allowed in development', () => {
    const r = req('http://0.0.0.0:3000/api/auth/login', {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
    });
    expect(resolveAllowedCorsOrigin(r, env)).toBeNull(); // the original bug
    const fixed = normalizeLocalBindRequest(r, 'development');
    expect(new URL(fixed.url).origin).toBe('http://localhost:3000');
    expect(resolveAllowedCorsOrigin(fixed, env)).toBe('http://localhost:3000');
  });

  it('supports 127.0.0.1 and preserves path, query and body', async () => {
    const r = req(
      'http://0.0.0.0:3000/api/auth/login?x=1',
      { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
      { body: JSON.stringify({ a: 1 }) },
    );
    const fixed = normalizeLocalBindRequest(r, undefined);
    expect(fixed.url).toBe('http://127.0.0.1:3000/api/auth/login?x=1');
    expect(await fixed.json()).toEqual({ a: 1 });
  });

  it('still rejects untrusted origins after normalization', () => {
    const r = req('http://0.0.0.0:3000/api/auth/login', {
      host: 'localhost:3000',
      origin: 'https://evil.example',
    });
    expect(resolveAllowedCorsOrigin(normalizeLocalBindRequest(r, 'development'), env)).toBeNull();
  });

  it('does not accept a non-loopback Host header', () => {
    const r = req('http://0.0.0.0:3000/api/auth/login', {
      host: 'evil.example',
      origin: 'https://evil.example',
    });
    const out = normalizeLocalBindRequest(r, 'development');
    expect(out).toBe(r);
    expect(resolveAllowedCorsOrigin(out, env)).toBeNull();
  });

  it('is a no-op in production, even for a 0.0.0.0 URL', () => {
    const r = req('http://0.0.0.0:3000/api/auth/login', {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
    });
    expect(normalizeLocalBindRequest(r, 'production')).toBe(r);
  });

  it('is a no-op for real hostnames', () => {
    const r = req('https://mktraders.in/api/auth/login', { host: 'mktraders.in', origin: 'https://mktraders.in' });
    expect(normalizeLocalBindRequest(r, 'development')).toBe(r);
  });
});
