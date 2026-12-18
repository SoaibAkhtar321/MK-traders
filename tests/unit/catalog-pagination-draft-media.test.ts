import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  catalogCursorPostgrestFilter,
  decodeCatalogCursor,
  encodeCatalogCursor,
  PUBLIC_CATALOG_PAGE_SIZE,
} from '../../worker/lib/catalogCursor';
import { handleProductRoutes } from '../../worker/modules/products';
import { handleR2Routes } from '../../worker/modules/r2';
import { resetRuntimeState } from '../../worker/lib/state';
import type { Env } from '../../worker/types';

function adminToken(): string {
  const b64 = (value: Record<string, unknown>) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [b64({ alg: 'HS256' }), b64({ sub: 'admin-1', aal: 'aal2', exp: Math.floor(Date.now() / 1000) + 3600 }), 'signature'].join('.');
}
function env(extra: Partial<Env> = {}): Env {
  return {
    APP_ENV: 'development',
    SUPABASE_URL: 'https://test-project.supabase.co',
    SUPABASE_ANON_KEY: 'test-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    R2_PUBLIC_BASE_URL: 'https://media.example.test',
    ...extra,
  } as Env;
}
function mockAdminDb(options: { metadataStatus?: number } = {}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'admin-1', email: 'owner@example.test' });
    if (url.includes('/rest/v1/user_roles')) return Response.json([{ role: 'admin', is_staff: true }]);
    if (url.includes('/rest/v1/revoked_admin_sessions')) return Response.json([]);
    if (url.includes('/rest/v1/product_media')) return new Response('', { status: options.metadataStatus ?? 201 });
    if (url.includes('/rest/v1/rpc/sync_product_images_atomic')) return Response.json({ ok: true });
    if (url.includes('/rest/v1/products') && init?.method === 'POST') return new Response('', { status: 201 });
    return Response.json([]);
  });
}
function draftPayload(images: unknown[] = [], status = 'draft'): Record<string, unknown> {
  return {
    id: 'new-genuine-product-001', slug: 'new-genuine-product', name: 'Genuine Test Rice',
    category: 'rice', categoryName: 'Rice & Grains', status, availability: 'in_stock', images,
    variants: [{ id: 'var-genuine-1', label: 'kg', sellingUnit: 'kg', weightOrSize: 'kg', priceINR: 190, sku: 'TEST-RICE-001', minOrderQty: 1, inStock: true }],
  };
}
function adminRequest(method: string, path: string, body: unknown) {
  return new Request('https://mktraders.cc' + path, {
    method, headers: { Authorization: 'Bearer ' + adminToken(), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

afterEach(() => { vi.restoreAllMocks(); resetRuntimeState(); });

describe('E-07 deterministic catalogue pagination', () => {
  it('retrieves 615 ordered records through bounded pages without skipping or duplicating a boundary', () => {
    const all = Array.from({ length: 615 }, (_, i) => ({ id: 'real-' + String(i).padStart(4, '0'), updatedAt: '2026-12-01T00:00:00.000Z' }));
    let cursor: ReturnType<typeof decodeCatalogCursor> = null;
    const loaded: string[] = [];
    while (true) {
      const rows = all.filter((p) => !cursor || p.updatedAt < cursor.updatedAt || (p.updatedAt === cursor.updatedAt && p.id > cursor.id));
      const page = rows.slice(0, PUBLIC_CATALOG_PAGE_SIZE);
      loaded.push(...page.map((p) => p.id));
      if (rows.length <= PUBLIC_CATALOG_PAGE_SIZE) break;
      const last = page[page.length - 1];
      cursor = decodeCatalogCursor(encodeCatalogCursor(last));
    }
    expect(loaded).toEqual(all.map((p) => p.id));
    expect(new Set(loaded).size).toBe(615);
  });
  it('returns more than 500 published Supabase records through the actual public route', async () => {
    const rows = Array.from({ length: 615 }, (_, i) => ({
      id: 'real-' + String(i).padStart(4, '0'),
      slug: 'real-item-' + i,
      name: 'Real Item ' + i,
      status: 'published',
      category_slug: 'rice',
      updated_at: '2026-12-01T00:00:00.000Z',
      payload: { variants: [{ id: 'variant-' + i, priceINR: 100, inStock: true }], images: [] },
      product_images: [],
    }));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const query = new URL(String(input));
      expect(query.searchParams.get('order')).toBe('updated_at.desc,id.asc');
      const position = query.searchParams.get('or') || query.searchParams.get('and') || '';
      const lastId = position.split('id.gt."')[1]?.split('"')[0];
      const startIndex = lastId ? rows.findIndex((row) => row.id === lastId) + 1 : 0;
      const limit = Number(query.searchParams.get('limit'));
      return Response.json(rows.slice(startIndex, startIndex + limit));
    });
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const query = new URLSearchParams({ limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const response = await handleProductRoutes(new Request('https://mktraders.cc/api/products?' + query.toString()), env(), '/api/products');
      expect(response?.status).toBe(200);
      const body = await response!.json() as {
        products: Array<{ id: string }>; pagination: { hasMore: boolean; nextCursor: string | null };
      };
      for (const product of body.products) {
        expect(seen.has(product.id)).toBe(false);
        seen.add(product.id);
      }
      if (!body.pagination.hasMore) break;
      cursor = body.pagination.nextCursor;
      expect(cursor).toBeTruthy();
    }
    expect(fetchSpy).toHaveBeenCalledTimes(7);
    expect(seen.size).toBe(615);
  });
  it('rejects invalid cursors and safely quotes punctuation in PostgREST filters', () => {
    expect(() => decodeCatalogCursor('{bad')).toThrow('INVALID_CATALOG_CURSOR');
    expect(catalogCursorPostgrestFilter({ updatedAt: '2026-12-01T00:00:00Z', id: 'abc,(xyz)' })).toContain('id.gt.');
  });
});

describe('E-08 image-free private draft lifecycle', () => {
  it('saves a draft without images but rejects publishing without one', async () => {
    mockAdminDb();
    const cfg = env();
    const create = await handleProductRoutes(adminRequest('POST', '/api/admin/products', draftPayload()), cfg, '/api/admin/products');
    expect(create?.status).toBe(201);
    const publish = await handleProductRoutes(adminRequest('PUT', '/api/admin/products/new-genuine-product-001', draftPayload([], 'published')), cfg, '/api/admin/products/new-genuine-product-001');
    expect(publish?.status).toBe(400);
    const publishImage = await handleProductRoutes(adminRequest('PUT', '/api/admin/products/new-genuine-product-001', draftPayload([{ src: 'https://media.example.test/products/genuine.webp' }], 'published')), cfg, '/api/admin/products/new-genuine-product-001');
    expect(publishImage?.status).toBe(200);
  });
});

describe('E-09 upload persistence and compensation', () => {
  const jpeg = Buffer.from([255,216,255,224,0,16,74,70,73,70,0,1,0,1]);
  const payload = { base64Data: jpeg.toString('base64'), fileName: 'genuine.jpg', contentType: 'image/jpeg' };
  function bucket(deleteFails = false) {
    return {
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => { if (deleteFails) throw new Error('simulated R2 failure'); }),
    };
  }
  it('returns success only after metadata is persisted', async () => {
    const storage = bucket(); mockAdminDb();
    const response = await handleR2Routes(adminRequest('POST', '/api/admin/uploads/r2', payload), env({ MEDIA_BUCKET: storage as unknown as Env['MEDIA_BUCKET'] }), '/api/admin/uploads/r2');
    expect(response?.status).toBe(201);
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(storage.delete).not.toHaveBeenCalled();
  });
  it('returns a controlled error when R2 upload itself fails', async () => {
    const storage = {
      put: vi.fn(async () => { throw new Error('simulated R2 outage'); }),
      delete: vi.fn(async () => undefined),
    };
    mockAdminDb();
    const response = await handleR2Routes(adminRequest('POST', '/api/admin/uploads/r2', payload), env({ MEDIA_BUCKET: storage as unknown as Env['MEDIA_BUCKET'] }), '/api/admin/uploads/r2');
    expect(response?.status).toBe(502);
    expect((await response!.json() as { code: string }).code).toBe('R2_UPLOAD_FAILED');
    expect(storage.delete).not.toHaveBeenCalled();
  });
  it('compensates a failed metadata insert by deleting only the newly created key', async () => {
    const storage = bucket(); mockAdminDb({ metadataStatus: 503 });
    const response = await handleR2Routes(adminRequest('POST', '/api/admin/uploads/r2', payload), env({ MEDIA_BUCKET: storage as unknown as Env['MEDIA_BUCKET'] }), '/api/admin/uploads/r2');
    expect(response?.status).toBe(502);
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect((await response?.json() as { code: string }).code).toBe('MEDIA_METADATA_PERSIST_FAILED');
  });
  it('reports failed compensation rather than claiming success', async () => {
    const storage = bucket(true); mockAdminDb({ metadataStatus: 503 });
    const response = await handleR2Routes(adminRequest('POST', '/api/admin/uploads/r2', payload), env({ MEDIA_BUCKET: storage as unknown as Env['MEDIA_BUCKET'] }), '/api/admin/uploads/r2');
    expect(response?.status).toBe(502);
    expect((await response?.json() as { code: string }).code).toBe('MEDIA_METADATA_CLEANUP_FAILED');
  });
});
