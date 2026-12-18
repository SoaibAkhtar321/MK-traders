import type { MetadataRoute } from 'next';
import { getSiteUrl } from '../lib/seo';
import { getPublishedProductsForSitemap, getServerCategories } from '../lib/server/catalog';

// Render dynamically at request time so Cloudflare Workers / OpenNext always serves
// live Supabase products & categories instead of a stale/empty build-time cache snapshot.
export const dynamic = 'force-dynamic';

const MAX_SITEMAP_URLS = 50_000;

const EXCLUDED_SITEMAP_PREFIXES = [
  '/admin',
  '/account',
  '/cart',
  '/checkout',
  '/payment',
  '/order-confirmation',
  '/track-order',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/auth',
  '/api',
  '/search',
  '/products',
  '/llms.txt',
  '/llms-full.txt',
];

function isValidPublicSlug(slug?: string | null): slug is string {
  if (typeof slug !== 'string') return false;
  const trimmed = slug.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  return !/[?#\/\\\s\u0000-\u001F\u007F]/.test(trimmed);
}

function parseValidTimestamp(value?: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  const year = parsed.getUTCFullYear();
  if (year < 2020 || year > 2100) return undefined;
  return parsed;
}

function getLatestTimestamp(dates: Array<Date | undefined>): Date | undefined {
  let latest: Date | undefined;
  for (const d of dates) {
    if (!d) continue;
    if (!latest || d.getTime() > latest.getTime()) {
      latest = d;
    }
  }
  return latest;
}

function isExcludedSitemapPathname(pathname: string): boolean {
  const normalized = pathname.toLowerCase();
  return EXCLUDED_SITEMAP_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl();

  // Products are FAIL-CLOSED: if the live catalog cannot be read in production this throws, so
  // crawlers get an error and retry instead of a 200 sitemap that silently has no products.
  // Categories keep their built-in fallback (the six static categories always exist).
  let products: Awaited<ReturnType<typeof getPublishedProductsForSitemap>>;
  try {
    products = await getPublishedProductsForSitemap();
  } catch (err) {
    console.error(
      '[sitemap] aborting: catalog unavailable:',
      err instanceof Error ? err.message : 'unknown',
    );
    throw err;
  }

  let categories: Awaited<ReturnType<typeof getServerCategories>> = [];
  try {
    categories = await getServerCategories();
  } catch (err) {
    console.error(
      '[sitemap] categories fetch failed:',
      err instanceof Error ? err.message : 'unknown',
    );
  }

  const publishedProducts = products.filter((p) => isValidPublicSlug(p.slug));

  const activeCategories = categories.filter(
    (c) =>
      isValidPublicSlug(c.slug) &&
      (c as { isActive?: boolean }).isActive !== false,
  );

  const productTimestampsByCategory = new Map<string, Date>();
  const productRoutes: MetadataRoute.Sitemap = publishedProducts.map((product) => {
    const updated = parseValidTimestamp(product.updatedAt);
    if (updated && product.category) {
      const existing = productTimestampsByCategory.get(product.category);
      if (!existing || updated.getTime() > existing.getTime()) {
        productTimestampsByCategory.set(product.category, updated);
      }
    }
    return {
      url: `${siteUrl}/product/${encodeURIComponent(product.slug.trim())}`,
      ...(updated ? { lastModified: updated } : {}),
      changeFrequency: 'weekly',
      priority: 0.8,
    };
  });

  const categoryRoutes: MetadataRoute.Sitemap = activeCategories.map((cat) => {
    const updated = getLatestTimestamp([
      parseValidTimestamp(cat.updatedAt),
      productTimestampsByCategory.get(cat.slug),
    ]);
    return {
      url: `${siteUrl}/category/${encodeURIComponent(cat.slug.trim())}`,
      ...(updated ? { lastModified: updated } : {}),
      changeFrequency: 'weekly',
      priority: 0.85,
    };
  });

  const latestCatalogUpdate = getLatestTimestamp([
    ...publishedProducts.map((p) => parseValidTimestamp(p.updatedAt)),
    ...activeCategories.map((c) => parseValidTimestamp(c.updatedAt)),
  ]);

  // XML sitemap intentionally excludes non-HTML helper endpoints (/llms.txt), query URLs,
  // private/auth/cart/checkout/admin routes, and omits synthetic `lastModified` timestamps
  // when no real modification timestamp exists.
  const staticRoutes: MetadataRoute.Sitemap = [
    {
      url: `${siteUrl}/`,
      ...(latestCatalogUpdate ? { lastModified: latestCatalogUpdate } : {}),
      changeFrequency: 'daily',
      priority: 1.0,
    },
    {
      url: `${siteUrl}/shop`,
      ...(latestCatalogUpdate ? { lastModified: latestCatalogUpdate } : {}),
      changeFrequency: 'daily',
      priority: 0.9,
    },
    {
      url: `${siteUrl}/categories`,
      ...(latestCatalogUpdate ? { lastModified: latestCatalogUpdate } : {}),
      changeFrequency: 'weekly',
      priority: 0.9,
    },
    { url: `${siteUrl}/bulk-orders`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${siteUrl}/about`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${siteUrl}/contact`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${siteUrl}/faq`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${siteUrl}/shipping-policy`, changeFrequency: 'yearly', priority: 0.4 },
    { url: `${siteUrl}/returns-policy`, changeFrequency: 'yearly', priority: 0.4 },
    { url: `${siteUrl}/cancellation-policy`, changeFrequency: 'yearly', priority: 0.4 },
    { url: `${siteUrl}/privacy-policy`, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${siteUrl}/terms`, changeFrequency: 'yearly', priority: 0.3 },
  ];

  const deduped = new Map<string, MetadataRoute.Sitemap[number]>();
  let droppedForSizeLimit = 0;
  for (const entry of [...staticRoutes, ...categoryRoutes, ...productRoutes]) {
    if (deduped.size >= MAX_SITEMAP_URLS) {
      droppedForSizeLimit += 1;
      continue;
    }
    try {
      const parsed = new URL(entry.url);
      if (parsed.search || parsed.hash) continue;
      const cleanPath =
        parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '') || '/';
      if (isExcludedSitemapPathname(cleanPath)) continue;
      const canonicalUrl = `${siteUrl}${cleanPath}`;
      if (!deduped.has(canonicalUrl)) {
        deduped.set(canonicalUrl, {
          ...entry,
          url: canonicalUrl,
        });
      }
    } catch {
      continue;
    }
  }

  if (droppedForSizeLimit > 0) {
    console.error(
      `[sitemap] ${droppedForSizeLimit} URL(s) exceeded the ${MAX_SITEMAP_URLS}-URL sitemap limit and were NOT included. Split into a sitemap index.`,
    );
  }

  return Array.from(deduped.values());
}
