import type { MetadataRoute } from 'next';
import { getSiteUrl } from '../lib/seo';
import { getServerCatalog, getServerCategories } from '../lib/server/catalog';

export const revalidate = 300;

function parseValidTimestamp(value?: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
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

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl();

  let products: Awaited<ReturnType<typeof getServerCatalog>> = [];
  let categories: Awaited<ReturnType<typeof getServerCategories>> = [];

  try {
    [products, categories] = await Promise.all([
      getServerCatalog(),
      getServerCategories(),
    ]);
  } catch (err) {
    console.error('[sitemap] catalog fetch failed:', err instanceof Error ? err.message : 'unknown');
    products = [];
    categories = [];
  }

  const publishedProducts = products.filter((p) => (p.status || 'published') === 'published');

  const productTimestampsByCategory = new Map<string, Date>();
  const productRoutes: MetadataRoute.Sitemap = publishedProducts.map((product) => {
    const updated = parseValidTimestamp(product.updatedAt);
    if (updated) {
      const existing = productTimestampsByCategory.get(product.category);
      if (!existing || updated.getTime() > existing.getTime()) {
        productTimestampsByCategory.set(product.category, updated);
      }
    }
    return {
      url: `${siteUrl}/product/${product.slug}`,
      ...(updated ? { lastModified: updated } : {}),
      changeFrequency: 'weekly',
      priority: 0.8,
    };
  });

  const categoryRoutes: MetadataRoute.Sitemap = categories.map((cat) => {
    const updated = getLatestTimestamp([
      parseValidTimestamp(cat.updatedAt),
      productTimestampsByCategory.get(cat.slug),
    ]);
    return {
      url: `${siteUrl}/category/${cat.slug}`,
      ...(updated ? { lastModified: updated } : {}),
      changeFrequency: 'weekly',
      priority: 0.85,
    };
  });

  const latestCatalogUpdate = getLatestTimestamp([
    ...publishedProducts.map((p) => parseValidTimestamp(p.updatedAt)),
    ...categories.map((c) => parseValidTimestamp(c.updatedAt)),
  ]);

  // XML sitemap intentionally excludes non-HTML helper endpoints such as /llms.txt
  // and omits synthetic `lastModified` timestamps when no real modification timestamp exists.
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

  return [...staticRoutes, ...categoryRoutes, ...productRoutes];
}
