import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolveAppEnvValue, resolveBridgeAppEnv } from '../../worker/lib/appEnv';
import { assertProductionPersistence, isAdminMfaEnforced, resolveAppEnv } from '../../worker/lib/env';
import { normalizeLocalBindRequest } from '../../src/lib/workerBridge';
import { readBodyWithLimit } from '../../worker/modules/payments';
import { checkR2ObjectReferenced, deleteR2ObjectsIfOrphaned } from '../../worker/modules/r2';
import { runtimeState } from '../../worker/lib/state';
import type { Env } from '../../worker/types';

const e = (v?: string) => ({ APP_ENV: v }) as unknown as Env;

describe('MK-01 environment resolution fails closed', () => {
  it.each([
    ['development', 'development'],
    ['staging', 'staging'],
    ['preview', 'staging'],
    ['production', 'production'],
    ['prod', 'production'],
    ['PRODUCTION ', 'production'],
  ])('%s -> %s', (raw, expected) => {
    expect(resolveAppEnv(e(raw))).toBe(expected);
  });

  it.each([undefined, '', '   ', 'prodution', 'stagin', 'test'])('%j -> production (invalid)', (raw) => {
    expect(resolveAppEnv(e(raw))).toBe('production');
    expect(resolveAppEnvValue(raw).valid).toBe(false);
    expect(assertProductionPersistence(e(raw))?.status).toBe(503);
  });

  it('bridge: missing env is development only for local next dev or build phase', () => {
    expect(resolveBridgeAppEnv(undefined, { isCloudflareRuntime: false, nodeEnv: 'development' }).env).toBe('development');
    expect(resolveBridgeAppEnv(undefined, { isCloudflareRuntime: false, nodeEnv: 'production', nextPhase: 'phase-production-build' }).env).toBe('development');
    expect(resolveBridgeAppEnv(undefined, { isCloudflareRuntime: true, nodeEnv: 'production' }).env).toBe('production');
    expect(resolveBridgeAppEnv(undefined, { isCloudflareRuntime: false, nodeEnv: 'production' }).env).toBe('production');
    expect(resolveBridgeAppEnv('', { isCloudflareRuntime: true }).valid).toBe(false);
  });

  it('NODE_ENV=production does not reclassify an explicit development/staging APP_ENV', () => {
    expect(resolveBridgeAppEnv('development', { isCloudflareRuntime: true, nodeEnv: 'production' }).env).toBe('development');
    expect(resolveBridgeAppEnv('staging', { isCloudflareRuntime: true, nodeEnv: 'production' }).env).toBe('staging');
  });

  it('bridge and worker agree on every input', () => {
    for (const raw of ['production', 'prod', 'staging', 'preview', 'development', 'typo']) {
      const bridge = resolveBridgeAppEnv(raw, { isCloudflareRuntime: true }).env;
      expect(resolveAppEnv(e(bridge))).toBe(bridge);
    }
  });

  it('MFA: production always, staging by default, development relaxed', () => {
    expect(isAdminMfaEnforced({ APP_ENV: 'production', REQUIRE_ADMIN_MFA: 'false' } as unknown as Env)).toBe(true);
    expect(isAdminMfaEnforced(e('staging'))).toBe(true);
    expect(isAdminMfaEnforced(e('development'))).toBe(false);
    expect(isAdminMfaEnforced(e(undefined))).toBe(true);
  });

  it('local bind rewrite only for explicit development', () => {
    const req = new Request('http://0.0.0.0:3000/api/x', { headers: { host: 'localhost:3000' } });
    expect(new URL(normalizeLocalBindRequest(req, 'development').url).hostname).toBe('localhost');
    expect(normalizeLocalBindRequest(req, 'typo')).toBe(req);
  });
});

describe('MK-05 webhook bounded body reading', () => {
  const mk = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request('https://x.test/api/payments/webhook/razorpay', { method: 'POST', body, headers });

  it('rejects oversized declared Content-Length without reading', async () => {
    const r = await readBodyWithLimit(mk('{}', { 'content-length': String(2 * 1024 * 1024) }), 1024 * 1024);
    expect(r.ok).toBe(false);
  });
  it('rejects malformed Content-Length', async () => {
    expect((await readBodyWithLimit(mk('{}', { 'content-length': 'abc' }), 1024)).ok).toBe(false);
  });
  it('accepts missing Content-Length within limit and preserves exact bytes', async () => {
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"a":')); c.enqueue(new TextEncoder().encode('1}')); c.close(); } });
    const r = await readBodyWithLimit(new Request('https://x.test', { method: 'POST', body: stream, duplex: 'half' } as RequestInit), 1024);
    expect(r.ok && new TextDecoder().decode(r.bytes)).toBe('{"a":1}');
  });
  it('aborts when streamed body exceeds limit with no Content-Length', async () => {
    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(600)); c.enqueue(new Uint8Array(600)); c.close(); } });
    const r = await readBodyWithLimit(new Request('https://x.test', { method: 'POST', body: stream, duplex: 'half' } as RequestInit), 1000);
    expect(r.ok).toBe(false);
  });
});

describe('MK-02 R2 orphan cleanup fails closed', () => {
  const KEY = 'products/a.jpg';
  let calls: { url: string; method: string }[];
  let handler: (url: string, method: string) => Response | Promise<Response>;
  const bucket = () => ({ delete: vi.fn(async () => undefined) });
  const baseEnv = (extra: Record<string, unknown> = {}) =>
    ({ APP_ENV: 'development', SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k', ...extra }) as unknown as Env;
  const actor = { id: null, role: 'system' as const };

  beforeEach(() => {
    calls = [];
    runtimeState.productImages.clear();
    runtimeState.mediaMetadata = [{ object_key: KEY }];
    handler = (url, method) =>
      method === 'GET' ? Response.json([]) : new Response(null, { status: 204 });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      calls.push({ url, method });
      if (url.includes('audit_logs')) return new Response(null, { status: 201 });
      return handler(url, method);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const mediaDeletes = () => calls.filter((c) => c.method === 'DELETE' && c.url.includes('product_media'));
  const auditCount = () => calls.filter((c) => c.url.includes('audit_logs')).length;

  it('missing bucket: nothing deleted, metadata kept, no audit', async () => {
    const r = await deleteR2ObjectsIfOrphaned(baseEnv(), [KEY], 'p1', actor);
    expect(r.failed).toEqual([{ key: KEY, code: 'R2_NOT_BOUND' }]);
    expect(mediaDeletes()).toHaveLength(0);
    expect(runtimeState.mediaMetadata).toHaveLength(1);
    expect(auditCount()).toBe(0);
  });
  it('reference lookup HTTP failure -> no delete', async () => {
    handler = () => new Response('boom', { status: 500 });
    const b = bucket();
    const r = await deleteR2ObjectsIfOrphaned(baseEnv({ MEDIA_BUCKET: b }), [KEY], 'p1', actor);
    expect(r.failed[0].code).toBe('REFERENCE_LOOKUP_FAILED');
    expect(b.delete).not.toHaveBeenCalled();
  });
  it('reference lookup parse failure -> no delete', async () => {
    handler = () => new Response('not json', { status: 200 });
    const b = bucket();
    const r = await deleteR2ObjectsIfOrphaned(baseEnv({ MEDIA_BUCKET: b }), [KEY], 'p1', actor);
    expect(r.failed[0].code).toBe('REFERENCE_LOOKUP_FAILED');
    expect(b.delete).not.toHaveBeenCalled();
  });
  it('non-array body -> no delete', async () => {
    handler = () => Response.json({ message: 'x' });
    expect((await checkR2ObjectReferenced(baseEnv(), KEY, 'p1')).ok).toBe(false);
  });
  it('object still referenced -> retained', async () => {
    handler = () => Response.json([{ id: 'img1' }]);
    const b = bucket();
    const r = await deleteR2ObjectsIfOrphaned(baseEnv({ MEDIA_BUCKET: b }), [KEY], 'p1', actor);
    expect(r.retained).toEqual([KEY]);
    expect(b.delete).not.toHaveBeenCalled();
  });
  it('success deletes object, metadata, audits once; repeat is safe', async () => {
    const b = bucket();
    const env = baseEnv({ MEDIA_BUCKET: b });
    const r1 = await deleteR2ObjectsIfOrphaned(env, [KEY], 'p1', actor);
    const r2 = await deleteR2ObjectsIfOrphaned(env, [KEY], 'p1', actor);
    expect(r1.deleted).toEqual([KEY]);
    expect(r2.deleted).toEqual([KEY]);
    expect(runtimeState.mediaMetadata).toHaveLength(0);
    expect(r1.failed.length + r2.failed.length).toBe(0);
  });
  it('R2 delete failure -> metadata preserved, no audit', async () => {
    const b = { delete: vi.fn(async () => { throw new Error('r2 down'); }) };
    const r = await deleteR2ObjectsIfOrphaned(baseEnv({ MEDIA_BUCKET: b }), [KEY], 'p1', actor);
    expect(r.failed[0].code).toBe('R2_DELETE_FAILED');
    expect(mediaDeletes()).toHaveLength(0);
    expect(auditCount()).toBe(0);
  });
  it('metadata delete failure -> reported, no audit, retry-safe', async () => {
    handler = (_u, m) => (m === 'DELETE' ? new Response('err', { status: 500 }) : Response.json([]));
    const r = await deleteR2ObjectsIfOrphaned(baseEnv({ MEDIA_BUCKET: bucket() }), [KEY], 'p1', actor);
    expect(r.failed[0].code).toBe('METADATA_DELETE_FAILED');
    expect(auditCount()).toBe(0);
    expect(runtimeState.mediaMetadata).toHaveLength(1);
  });
  it('strict env without database cannot prove object unused', async () => {
    const r = await checkR2ObjectReferenced({ APP_ENV: 'production' } as unknown as Env, KEY, 'p1');
    expect(r.ok).toBe(false);
  });
  it('admin path (no excluded product) still checks references', async () => {
    handler = () => Response.json([{ id: 'img1' }]);
    const r = await checkR2ObjectReferenced(baseEnv(), KEY);
    expect(r).toEqual({ ok: true, referenced: true });
    expect(calls[0].url).not.toContain('product_id=neq');
  });
});

describe('Profile permissions and consent migrations', () => {
  const sql = (f: string) => readFileSync(`supabase/migrations/${f}`, 'utf8');
  it('profiles: clients keep SELECT only', () => {
    const s = sql('0033_profiles_least_privilege.sql');
    expect(s).toMatch(/revoke all on table public\.profiles from anon/);
    expect(s).toMatch(/grant select on table public\.profiles to authenticated/);
    expect(s).not.toMatch(/grant (insert|update|delete|truncate)/i);
  });
  it('consent: only user_id anonymisation after auth deletion may update; delete still blocked', () => {
    const s = sql('0034_consent_records_deletion_safe.sql');
    expect(s).toMatch(/new\.user_id is null/);
    expect(s).toMatch(/not exists \(select 1 from auth\.users/);
    expect(s).toMatch(/grant select, insert on table public\.consent_records to service_role/);
    expect(s).not.toMatch(/grant [^;]*(update|delete)[^;]*to (anon|authenticated|service_role)/i);
    expect(sql('0032_customer_consent_records.sql')).toMatch(/before delete on public\.consent_records/);
  });
});

describe('authService.updateUserProfile has no direct upsert fallback', () => {
  it('source contains no profiles upsert and requires a token', () => {
    const src = readFileSync('src/services/authService.ts', 'utf8');
    expect(src).not.toMatch(/from\('profiles'\)\s*\.upsert/);
    expect(src).toMatch(/SESSION_REQUIRED/);
  });
});
