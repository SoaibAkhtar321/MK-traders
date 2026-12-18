import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../next.config';
import robots from '../../src/app/robots';
import sitemap from '../../src/app/sitemap';
import {
  BUSINESS_CONFIG,
  getCanonicalSiteOrigin,
  normalizeSiteOrigin,
} from '../../src/config/business';
import { CATEGORIES } from '../../src/data/categories';
import { PRODUCTS } from '../fixtures/legacyProducts';
import {
  buildCollectionJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
  getSiteUrl,
  resolveCanonicalUrl,
} from '../../src/lib/seo';
import {
  DEFAULT_LAYOUT_CATALOG_LIMIT,
  getAllPublishedServerCatalog,
  getServerApprovedProductReviews,
  getServerCatalog,
} from '../../src/lib/server/catalog';
import { resolveCanonicalDomainRedirect } from '../../worker/lib/canonicalRedirect';
import {
  applyPreviewNoIndexHeader,
  isNonIndexablePreviewHost,
  PREVIEW_DISALLOW_ROBOTS_TXT,
  resolvePreviewRobotsResponse,
} from '../../worker/lib/previewIndexingGuard';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...ORIGINAL_ENV };
});

describe('Canonical domain https://mktraders.cc & redirect enforcement', () => {
  it('defaults to https://mktraders.cc and rejects dev/workers.dev/run.app/old domains', () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    delete process.env.APP_URL;

    expect(BUSINESS_CONFIG.websiteUrlPlaceholder).toBe('https://mktraders.cc');
    expect(getSiteUrl()).toBe('https://mktraders.cc');
    expect(getCanonicalSiteOrigin()).toBe('https://mktraders.cc');

    expect(normalizeSiteOrigin('http://mktraders.cc')).toBe('https://mktraders.cc');
    expect(normalizeSiteOrigin('https://www.mktraders.cc')).toBe('https://mktraders.cc');
    expect(normalizeSiteOrigin('https://mktraders.in')).toBe('https://mktraders.cc');
    expect(normalizeSiteOrigin('https://www.mktraders.in/shop')).toBe('https://mktraders.cc');
    expect(normalizeSiteOrigin('https://mk-traders.workers.dev')).toBeNull();
    expect(normalizeSiteOrigin('https://ais-dev-123.asia-east1.run.app')).toBeNull();
    expect(normalizeSiteOrigin('http://localhost:3000')).toBeNull();

    process.env.NEXT_PUBLIC_SITE_URL = 'https://www.mktraders.cc/';
    process.env.APP_URL = 'https://mk-traders-dev.workers.dev';
    expect(getSiteUrl()).toBe('https://mktraders.cc');
    expect(getCanonicalSiteOrigin()).toBe('https://mktraders.cc');

    process.env.NEXT_PUBLIC_SITE_URL = 'https://mk-traders.workers.dev';
    process.env.APP_URL = 'https://ais-dev-preview.asia-east1.run.app';
    expect(getSiteUrl()).toBe('https://mktraders.cc');
    expect(getCanonicalSiteOrigin()).toBe('https://mktraders.cc');
  });

  it('sanitizes stale mktraders.in, www.mktraders.cc, and workers.dev canonicalUrl overrides in metadata & JSON-LD', () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'https://mktraders.cc';

    expect(
      resolveCanonicalUrl('https://mktraders.in/product/basmati-rice/', '/product/basmati-rice'),
    ).toBe('https://mktraders.cc/product/basmati-rice');

    expect(
      resolveCanonicalUrl('https://www.mktraders.cc/category/honey/', '/category/honey'),
    ).toBe('https://mktraders.cc/category/honey');

    expect(
      resolveCanonicalUrl('https://mk-traders.workers.dev/product/test', '/product/test'),
    ).toBe('https://mktraders.cc/product/test');

    const meta = buildPageMetadata({
      title: 'Test Product | MK Traders',
      description: 'Test product description',
      path: '/product/test-slug',
      canonicalUrl: 'https://mktraders.in/product/test-slug',
    });
    expect(meta.alternates?.canonical).toBe('https://mktraders.cc/product/test-slug');
    expect((meta.openGraph as { url?: string })?.url).toBe('https://mktraders.cc/product/test-slug');

    const sampleProduct = {
      ...PRODUCTS[0],
      canonicalUrl: 'https://www.mktraders.cc/product/custom-canonical',
    };
    const productLd = buildProductJsonLd(sampleProduct);
    expect(productLd.url).toBe('https://mktraders.cc/product/custom-canonical');

    const sampleCat = {
      ...CATEGORIES[0],
      canonicalUrl: 'https://mk-traders.workers.dev/category/stale',
    };
    const collectionLd = buildCollectionJsonLd(sampleCat, [sampleProduct]);
    expect(collectionLd.url).toBe(`https://mktraders.cc/category/${CATEGORIES[0].slug}`);
  });

  it('configures permanent /faqs -> /faq and /products -> /shop redirects in next.config.ts', async () => {
    const redirects = await nextConfig.redirects?.();
    expect(redirects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: '/faqs',
          destination: '/faq',
          permanent: true,
        }),
        expect.objectContaining({
          source: '/products',
          destination: '/shop',
          permanent: true,
        }),
      ]),
    );
  });

  it('redirects www.mktraders.cc, http://mktraders.cc, and mktraders.in to https://mktraders.cc in worker', () => {
    const wwwRes = resolveCanonicalDomainRedirect(
      new Request('https://www.mktraders.cc/shop?category=rice', { method: 'GET' }),
    );
    expect(wwwRes?.status).toBe(301);
    expect(wwwRes?.headers.get('Location')).toBe('https://mktraders.cc/shop?category=rice');

    const httpApexRes = resolveCanonicalDomainRedirect(
      new Request('http://mktraders.cc/faq', { method: 'GET' }),
    );
    expect(httpApexRes?.status).toBe(301);
    expect(httpApexRes?.headers.get('Location')).toBe('https://mktraders.cc/faq');

    // Prevent Flexible SSL redirect loops when cf-visitor indicates HTTPS
    const cfVisitorHttps = resolveCanonicalDomainRedirect(
      new Request('http://mktraders.cc/faq', {
        method: 'GET',
        headers: { 'cf-visitor': '{"scheme":"https"}' },
      }),
    );
    expect(cfVisitorHttps).toBeNull();

    const headLegacyRes = resolveCanonicalDomainRedirect(
      new Request('https://mktraders.in/shop?category=rice', { method: 'HEAD' }),
    );
    expect(headLegacyRes?.status).toBe(301);
    expect(headLegacyRes?.headers.get('Location')).toBe('https://mktraders.cc/shop?category=rice');

    // Non-GET/HEAD requests, webhooks, APIs, auth/OAuth callbacks, and payment callbacks never redirect
    expect(
      resolveCanonicalDomainRedirect(
        new Request('https://www.mktraders.cc/api/contact', { method: 'POST' }),
      ),
    ).toBeNull();
    expect(
      resolveCanonicalDomainRedirect(
        new Request('https://www.mktraders.cc/api/payments/webhook/razorpay', { method: 'POST' }),
      ),
    ).toBeNull();
    expect(
      resolveCanonicalDomainRedirect(
        new Request('https://www.mktraders.cc/api/catalog', { method: 'GET' }),
      ),
    ).toBeNull();
    expect(
      resolveCanonicalDomainRedirect(
        new Request('https://www.mktraders.cc/auth/callback?code=pkce-123', { method: 'GET' }),
      ),
    ).toBeNull();
    expect(
      resolveCanonicalDomainRedirect(
        new Request('https://www.mktraders.cc/payment?session_id=cs_test_1', { method: 'GET' }),
      ),
    ).toBeNull();

    expect(
      resolveCanonicalDomainRedirect(new Request('https://mktraders.cc/sitemap.xml')),
    ).toBeNull();
    expect(resolveCanonicalDomainRedirect(new Request('http://localhost:3000/'))).toBeNull();
  });
});

describe('Production XML Sitemap and robots.txt', () => {
  it('generates canonical https://mktraders.cc sitemap URLs without duplicates, query params, or private routes', async () => {
    process.env.APP_URL = 'https://ais-dev-preview.asia-east1.run.app';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://www.mktraders.cc';

    const entries = await sitemap();
    const urls = entries.map((e) => e.url);

    expect(urls.length).toBeGreaterThan(15);
    expect(new Set(urls).size).toBe(urls.length);

    for (const url of urls) {
      expect(url.startsWith('https://mktraders.cc')).toBe(true);
      expect(url).not.toContain('?');
      expect(url).not.toContain('#');
      expect(url).not.toContain('workers.dev');
      expect(url).not.toContain('mktraders.in');
      expect(url).not.toMatch(/\/(admin|account|cart|checkout|payment|order-confirmation|track-order|login|signup|forgot-password|reset-password|verify-email|auth|api|search|products|llms\.txt|llms-full\.txt)(\/|$)/);
    }

    expect(urls).toContain('https://mktraders.cc/');
    expect(urls).toContain('https://mktraders.cc/shop');
    expect(urls).toContain('https://mktraders.cc/faq');
    expect(urls).toContain('https://mktraders.cc/category/rice');
    expect(urls).toContain('https://mktraders.cc/category/honey');
  });

  it('fetches live published Supabase products with pagination, skips drafts/invalid slugs, and survives DB errors cleanly', async () => {
    process.env.APP_ENV = 'production';
    process.env.SUPABASE_URL = 'https://testproj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/rest/v1/products')) {
        return new Response(
          JSON.stringify([
            {
              id: 'p-pub-1',
              slug: 'live-basmati-export',
              name: 'Live Basmati Export',
              category_slug: 'rice',
              status: 'published',
              updated_at: '2026-10-01T10:00:00.000Z',
              payload: { variants: [{ id: 'v1', label: '25kg', sellingUnit: 'bag', weightOrSize: '25kg', priceINR: 3200, sku: 'R-1', minOrderQty: 1, inStock: true }] },
            },
            {
              id: 'p-pub-dup',
              slug: 'live-basmati-export',
              name: 'Live Basmati Export Duplicate',
              category_slug: 'rice',
              status: 'published',
              updated_at: '2026-10-02T10:00:00.000Z',
            },
            {
              id: 'p-draft-1',
              slug: 'secret-draft-item',
              name: 'Draft Item',
              category_slug: 'rice',
              status: 'draft',
              updated_at: '2026-10-01T10:00:00.000Z',
            },
            {
              id: 'p-bad-slug',
              slug: 'invalid?query=1',
              name: 'Bad Slug Item',
              category_slug: 'rice',
              status: 'published',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/rest/v1/categories')) {
        return new Response(
          JSON.stringify([
            { slug: 'rice', name: 'Rice & Grains', is_active: true, updated_at: '2026-09-20T00:00:00.000Z' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('[]', { status: 200 });
    });

    const entries = await sitemap();
    const urls = entries.map((e) => e.url);

    expect(urls.filter((u) => u === 'https://mktraders.cc/product/live-basmati-export')).toHaveLength(1);
    expect(urls).not.toContain('https://mktraders.cc/product/secret-draft-item');
    expect(urls.some((u) => u.includes('invalid?query'))).toBe(false);

    // FAIL-CLOSED: when Supabase returns 500 in production the sitemap must error (so crawlers
    // retry) instead of serving a 200 sitemap that silently has no products.
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Internal Error', { status: 500 }));
    await expect(sitemap()).rejects.toThrow(/Supabase products HTTP 500/);
  });

  it('fails closed when a LATER pagination page fails instead of returning a truncated product list', async () => {
    process.env.APP_ENV = 'production';
    process.env.SUPABASE_URL = 'https://testproj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const fullPage = Array.from({ length: 500 }, (_, i) => ({
      id: `p-${i}`,
      slug: `product-${i}`,
      category_slug: 'rice',
      status: 'published',
      updated_at: '2026-10-01T10:00:00.000Z',
    }));
    const requested: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/rest/v1/products')) {
        requested.push(url);
        if (url.includes('offset=0')) {
          return new Response(JSON.stringify(fullPage), { status: 200 });
        }
        return new Response('upstream error', { status: 502 });
      }
      return new Response('[]', { status: 200 });
    });

    await expect(sitemap()).rejects.toThrow(/offset 500/);
    expect(requested).toHaveLength(2);
  });

  it('paginates >500 published products with a stable (updated_at, id) order and a light column select', async () => {
    process.env.APP_ENV = 'production';
    process.env.SUPABASE_URL = 'https://testproj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';

    const mk = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `p-${from + i}`,
        slug: `item-${from + i}`,
        category_slug: 'rice',
        status: 'published',
        updated_at: '2026-10-01T10:00:00.000Z',
      }));
    const requested: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/rest/v1/products')) {
        requested.push(url);
        if (url.includes('offset=0')) return new Response(JSON.stringify(mk(0, 500)), { status: 200 });
        if (url.includes('offset=500')) return new Response(JSON.stringify(mk(500, 120)), { status: 200 });
        return new Response('[]', { status: 200 });
      }
      return new Response('[]', { status: 200 });
    });

    const urls = (await sitemap()).map((e) => e.url);
    const productUrls = urls.filter((u) => u.includes('/product/'));
    expect(productUrls).toHaveLength(620);
    expect(new Set(productUrls).size).toBe(620);
    expect(requested).toHaveLength(2);
    for (const url of requested) {
      expect(url).toContain('order=updated_at.desc,id.asc');
      expect(url).toContain('select=id,slug,category_slug,status,updated_at');
      expect(url).not.toContain('product_images');
    }
  });

  it('generates valid robots.txt referencing https://mktraders.cc/sitemap.xml and disallowing private routes only', () => {
    process.env.APP_URL = 'https://mk-traders.workers.dev';
    delete process.env.NEXT_PUBLIC_SITE_URL;

    const r = robots();
    expect(r.sitemap).toBe('https://mktraders.cc/sitemap.xml');
    expect(r.host).toBe('https://mktraders.cc');

    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    const wildcard = rules.find((rule) => rule.userAgent === '*');
    expect(wildcard).toBeTruthy();
    expect(wildcard?.allow).toContain('/');

    const disallow = Array.isArray(wildcard?.disallow)
      ? wildcard.disallow
      : [wildcard?.disallow];
    for (const privatePath of ['/admin', '/account', '/cart', '/checkout', '/payment', '/api/', '/search']) {
      expect(disallow).toContain(privatePath);
    }
    expect(disallow).not.toContain('/_next/');
    expect(disallow).not.toContain('/assets/');
  });
});

describe('Bounded layout catalog vs paginated sitemap & exact reviews', () => {
  it('caps getServerCatalog() for root layout hydration while getAllPublishedServerCatalog() paginates all published rows', async () => {
    process.env.APP_ENV = 'production';
    process.env.SUPABASE_URL = 'https://testproj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';

    const makeRows = (count: number, offset: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `p-${offset + idx}`,
        slug: `product-${offset + idx}`,
        name: `Product ${offset + idx}`,
        category_slug: 'rice',
        status: 'published',
        updated_at: '2026-10-01T10:00:00.000Z',
        payload: {
          variants: [
            {
              id: `v-${offset + idx}`,
              label: '1 kg',
              sellingUnit: 'kg',
              weightOrSize: '1 kg',
              priceINR: 150,
              sku: `SKU-${offset + idx}`,
              minOrderQty: 1,
              inStock: true,
            },
          ],
        },
      }));

    const productFetchUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/rest/v1/products')) {
        productFetchUrls.push(url);
        const parsed = new URL(url);
        const limit = Number(parsed.searchParams.get('limit') ?? '0');
        const offset = Number(parsed.searchParams.get('offset') ?? '0');
        if (limit === 500 && offset === 0) {
          return new Response(JSON.stringify(makeRows(500, 0)), { status: 200 });
        }
        if (limit === 500 && offset === 500) {
          return new Response(JSON.stringify(makeRows(30, 500)), { status: 200 });
        }
        return new Response(JSON.stringify(makeRows(Math.min(limit, 10), offset)), { status: 200 });
      }
      if (url.includes('/rest/v1/categories')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    });

    const layoutSnapshot = await getServerCatalog();
    expect(productFetchUrls).toHaveLength(1);
    expect(productFetchUrls[0]).toContain(`limit=${DEFAULT_LAYOUT_CATALOG_LIMIT}`);
    expect(layoutSnapshot.length).toBeLessThanOrEqual(DEFAULT_LAYOUT_CATALOG_LIMIT);

    productFetchUrls.length = 0;
    const fullSnapshot = await getAllPublishedServerCatalog();
    expect(productFetchUrls).toHaveLength(2);
    expect(fullSnapshot).toHaveLength(530);
  });

  it('computes exact reviewCount and averageRating across >50 approved reviews via Content-Range + pagination', async () => {
    process.env.SUPABASE_URL = 'https://testproj.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test';

    const first50 = Array.from({ length: 50 }, (_, idx) => ({
      id: `rev-${idx}`,
      product_id: 'prod-1',
      reviewer_name: `Buyer ${idx}`,
      rating: 5,
      title: 'Great',
      body: 'Very good',
      verified_purchase: true,
      created_at: '2026-10-01T10:00:00.000Z',
    }));
    const remaining20Ratings = Array.from({ length: 20 }, () => ({ rating: 3 }));

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('limit=50')) {
        return new Response(JSON.stringify(first50), {
          status: 200,
          headers: { 'content-range': '0-49/70' },
        });
      }
      if (url.includes('select=rating') && url.includes('offset=50')) {
        return new Response(JSON.stringify(remaining20Ratings), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    });

    const summary = await getServerApprovedProductReviews('prod-1');
    expect(summary.reviewCount).toBe(70);
    // (50 * 5 + 20 * 3) / 70 = 310 / 70 = 4.428... -> 4.4
    expect(summary.averageRating).toBe(4.4);
    expect(summary.reviews).toHaveLength(50);
  });
});

describe('Preview / workers.dev / staging indexing protection & worker exports', () => {
  it('blocks indexing on *.workers.dev, *.run.app, and non-production hosts while leaving https://mktraders.cc indexable', () => {
    expect(isNonIndexablePreviewHost('mk-traders.workers.dev', { APP_ENV: 'production' })).toBe(true);
    expect(isNonIndexablePreviewHost('mk-traders-dev.workers.dev', { APP_ENV: 'development' })).toBe(true);
    expect(isNonIndexablePreviewHost('mk-traders-staging.workers.dev', { APP_ENV: 'staging' })).toBe(true);
    expect(isNonIndexablePreviewHost('ais-dev-preview.asia-east1.run.app', { APP_ENV: 'production' })).toBe(true);
    expect(isNonIndexablePreviewHost('staging.mktraders.cc', { APP_ENV: 'staging' })).toBe(true);
    expect(isNonIndexablePreviewHost('mktraders.cc', { APP_ENV: 'production' })).toBe(false);

    const previewRobots = resolvePreviewRobotsResponse(
      new Request('https://mk-traders-dev.workers.dev/robots.txt'),
      { APP_ENV: 'development' },
    );
    expect(previewRobots?.status).toBe(200);
    expect(previewRobots?.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    const prodRobots = resolvePreviewRobotsResponse(
      new Request('https://mktraders.cc/robots.txt'),
      { APP_ENV: 'production' },
    );
    expect(prodRobots).toBeNull();

    const prodHtml = applyPreviewNoIndexHeader(
      new Request('https://mktraders.cc/shop'),
      new Response('<html></html>', { status: 200 }),
      { APP_ENV: 'production' },
    );
    expect(prodHtml.headers.get('X-Robots-Tag')).toBeNull();

    const workersDevHtml = applyPreviewNoIndexHeader(
      new Request('https://mk-traders.workers.dev/shop'),
      new Response('<html></html>', { status: 200 }),
      { APP_ENV: 'production' },
    );
    expect(workersDevHtml.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(PREVIEW_DISALLOW_ROBOTS_TXT).toBe('User-agent: *\nDisallow: /\n');
  });

  it('exports only OpenNext required classes from worker/open-next-entry.ts (not resolveCanonicalDomainRedirect)', () => {
    const entrySrc = fs.readFileSync(
      path.join(process.cwd(), 'worker', 'open-next-entry.ts'),
      'utf8',
    );
    expect(entrySrc).toContain(
      'export { BucketCachePurge, DOQueueHandler, DOShardedTagCache };',
    );
    expect(entrySrc).not.toMatch(/export\s*\{[^}]*resolveCanonicalDomainRedirect[^}]*\}/);
  });
});


describe('Organization JSON-LD privacy', () => {
  it('never publishes the GSTIN (it embeds the proprietor PAN) or the proprietor legal name', async () => {
    const { buildOrganizationJsonLd } = await import('../../src/lib/seo');
    const { DEFAULT_BUSINESS_SETTINGS } = await import('../../src/config/business');
    const ld = buildOrganizationJsonLd(DEFAULT_BUSINESS_SETTINGS);
    const json = JSON.stringify(ld);
    expect(ld).not.toHaveProperty('taxID');
    expect(ld).not.toHaveProperty('legalName');
    expect(json).not.toContain(BUSINESS_CONFIG.credentialsPlaceholders.gstin);
    expect(json).not.toContain('Khalid');
    const address = ld.address as { addressCountry?: string; addressLocality?: string };
    expect(address.addressCountry).toBe('IN');
    expect(address.addressLocality).toBeUndefined();
  });
});
