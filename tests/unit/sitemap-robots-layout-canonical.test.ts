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
import { PRODUCTS } from '../../src/data/products';
import {
  buildCollectionJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
  getSiteUrl,
  resolveCanonicalUrl,
} from '../../src/lib/seo';
import { resolveCanonicalDomainRedirect } from '../../worker/lib/canonicalRedirect';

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

    const postWwwRes = resolveCanonicalDomainRedirect(
      new Request('https://www.mktraders.cc/api/contact', { method: 'POST' }),
    );
    expect(postWwwRes?.status).toBe(308);
    expect(postWwwRes?.headers.get('Location')).toBe('https://mktraders.cc/api/contact');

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

    // Graceful degradation when Supabase returns 500
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Internal Error', { status: 500 }));
    const fallbackEntries = await sitemap();
    expect(fallbackEntries.map((e) => e.url)).toContain('https://mktraders.cc/');
    expect(fallbackEntries.map((e) => e.url)).toContain('https://mktraders.cc/shop');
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
