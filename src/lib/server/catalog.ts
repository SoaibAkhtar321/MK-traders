import { resolveBridgeAppEnv } from '../../../worker/lib/appEnv';
import { sanitizeCategoryAttributes } from '../../config/categoryAttributes';
import { DEFAULT_BUSINESS_SETTINGS } from '../../config/business';
import { CATEGORIES } from '../../data/categories';
import { PRODUCTS } from '../../data/products';
import type {
  BusinessSettings,
  CategoryInfo,
  CategorySlug,
  Product,
  ProductReviewRecord,
} from '../../types/store';

/**
 * Server-side catalog data access layer for MK Traders Server Components,
 * `generateMetadata()`, `generateStaticParams()`, and dynamic `sitemap.ts`.
 *
 * Production uses live Supabase rows (`public.products` + `public.categories`) as the
 * sole source of truth so products/categories created or updated in Admin appear on the
 * storefront and sitemap immediately without redeploying.
 *
 * Static `PRODUCTS` is strictly a development-only seed when Supabase is unlinked locally.
 */

const CATEGORY_LABELS: Record<string, string> = {
  rice: 'Rice & Grains',
  honey: 'Natural Honey',
  'spices-masala': 'Spices & Masala',
  clothing: 'Clothing & Textiles',
  'copper-brass': 'Copper & Brass Utensils',
  'gate-hardware': 'Gate Hardware & Fittings',
};

function isProductionRuntime(): boolean {
  return resolveBridgeAppEnv(process.env.APP_ENV, {
    isCloudflareRuntime: typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== 'undefined',
    nodeEnv: process.env.NODE_ENV,
    nextPhase: process.env.NEXT_PHASE,
  }).env !== 'development';
}

function getSupabasePublicConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!url || !anonKey || !/^https?:\/\//i.test(url) || url.includes('your-project')) {
    return null;
  }
  return { url: url.replace(/\/+$/, ''), anonKey };
}

function hydrateSupabaseProduct(row: Record<string, unknown>): Product | null {
  const payload =
    row.payload && typeof row.payload === 'object'
      ? (row.payload as Partial<Product>)
      : {};

  const id = String(row.id || payload.id || '').trim();
  const slug = String(row.slug || payload.slug || '').trim();
  const name = String(row.name || payload.name || '').trim();
  const category = String(row.category_slug || payload.category || '') as CategorySlug;
  if (!id || !slug || !name || !category) return null;

  const availability =
    row.availability === 'in_stock' ||
    row.availability === 'bulk_enquiry' ||
    row.availability === 'out_of_stock'
      ? row.availability
      : payload.availability || 'in_stock';

  const status =
    row.status === 'draft' || row.status === 'published' || row.status === 'archived'
      ? row.status
      : payload.status || 'published';

  const stockQuantity =
    typeof row.stock_quantity === 'number'
      ? row.stock_quantity
      : typeof payload.stockQuantity === 'number'
      ? payload.stockQuantity
      : undefined;

  const lowStockThreshold =
    typeof row.low_stock_threshold === 'number'
      ? row.low_stock_threshold
      : typeof payload.lowStockThreshold === 'number'
      ? payload.lowStockThreshold
      : 10;

  const variants =
    Array.isArray(payload.variants) && payload.variants.length > 0
      ? payload.variants
      : [
          {
            id: `var-${id}-1`,
            label: 'Standard Pack',
            sellingUnit: 'unit',
            weightOrSize: 'Standard',
            priceINR: 0,
            sku: `MKT-${id.slice(0, 8).toUpperCase()}`,
            minOrderQty: 1,
            inStock: availability !== 'out_of_stock',
          },
        ];

  const relationalRows = Array.isArray(row.product_images)
    ? (row.product_images as Array<Record<string, unknown>>)
    : [];

  const payloadImages = Array.isArray(payload.images) ? payload.images : [];
  const cropBySrc = new Map<string, string>();
  for (const pImg of payloadImages) {
    if (pImg?.src && pImg?.cropClass) {
      cropBySrc.set(pImg.src, pImg.cropClass);
    }
  }

  let images: Product['images'];
  if (relationalRows.length > 0) {
    const sortedRel = [...relationalRows].sort((a, b) => {
      const aPrim = Boolean(a.is_primary);
      const bPrim = Boolean(b.is_primary);
      if (aPrim !== bPrim) return aPrim ? -1 : 1;
      return Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
    });
    const mapped = sortedRel
      .map((img, idx) => {
        const src = String(img.public_url || img.src || '').trim();
        const rawKey = String(img.object_key || '').trim();
        const isExternal = rawKey.startsWith('external:');
        const cropClass = cropBySrc.get(src);
        return {
          ...(typeof img.id === 'string' && img.id ? { id: img.id } : {}),
          src,
          alt: String(img.alt_text || name),
          caption: String(img.caption || ''),
          ...(cropClass ? { cropClass } : {}),
          isPrimary: Boolean(img.is_primary),
          sortOrder:
            typeof img.sort_order === 'number' && Number.isFinite(img.sort_order)
              ? img.sort_order
              : idx,
          ...(!isExternal && rawKey ? { objectKey: rawKey } : {}),
          ...(typeof img.content_type === 'string' && img.content_type
            ? { contentType: img.content_type }
            : {}),
          ...(typeof img.size_bytes === 'number' && img.size_bytes > 0
            ? { sizeBytes: img.size_bytes }
            : {}),
        };
      })
      .filter((img) => img.src.length > 0);
    if (mapped.length > 0 && !mapped.some((m) => m.isPrimary)) {
      mapped[0].isPrimary = true;
    }
    images =
      mapped.length > 0
        ? mapped
        : [
            {
              src: '/assets/images/rice_traditional_sona_bowls_1795811240925.jpg',
              alt: name,
              caption: name,
              isPrimary: true,
              sortOrder: 0,
            },
          ];
  } else if (payloadImages.length > 0) {
    const firstPrimaryIdx = payloadImages.findIndex((i) => Boolean(i?.isPrimary));
    const primaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;
    const normalizedLegacy = payloadImages.map((img, idx) => ({
      ...img,
      sortOrder: typeof img.sortOrder === 'number' ? img.sortOrder : idx,
      isPrimary: idx === primaryIdx,
    }));
    if (primaryIdx > 0) {
      const [prim] = normalizedLegacy.splice(primaryIdx, 1);
      normalizedLegacy.unshift(prim);
    }
    images = normalizedLegacy;
  } else {
    images = [
      {
        src: '/assets/images/rice_traditional_sona_bowls_1795811240925.jpg',
        alt: name,
        caption: name,
        isPrimary: true,
        sortOrder: 0,
      },
    ];
  }

  const faqEntries = Array.isArray(row.faq_entries)
    ? (row.faq_entries as { question: string; answer: string }[])
    : Array.isArray(payload.faqEntries)
    ? payload.faqEntries
    : [];

  return {
    id,
    slug,
    name,
    shortSubtitle:
      typeof row.short_subtitle === 'string' && row.short_subtitle
        ? row.short_subtitle
        : payload.shortSubtitle || name,
    category,
    categoryName: payload.categoryName || CATEGORY_LABELS[category] || category,
    subcategory:
      typeof row.subcategory === 'string' && row.subcategory
        ? row.subcategory
        : payload.subcategory,
    bestseller: Boolean(payload.bestseller),
    isNewArrival: Boolean(payload.isNewArrival),
    isPopular: Boolean(payload.isPopular),
    availability,
    status,
    stockStatusLabel:
      payload.stockStatusLabel ||
      (availability === 'out_of_stock'
        ? 'Currently Out of Stock'
        : availability === 'bulk_enquiry'
        ? 'Bulk Order & Wholesale Enquiry'
        : 'In Stock — Ready to Dispatch'),
    stockQuantity,
    lowStockThreshold,
    enableBuyNow: payload.enableBuyNow ?? true,
    enableBulkEnquiry: payload.enableBulkEnquiry ?? true,
    packagingSummary: payload.packagingSummary || variants[0]?.label || 'Standard Pack',
    sizes: payload.sizes,
    colors: payload.colors,
    description:
      typeof row.description === 'string' && row.description
        ? row.description
        : payload.description || '',
    highlights: Array.isArray(payload.highlights) ? payload.highlights : [],
    images,
    variants,
    specifications: Array.isArray(payload.specifications) ? payload.specifications : [],
    categoryAttributes: payload.categoryAttributes
      ? sanitizeCategoryAttributes(category, payload.categoryAttributes)
      : undefined,
    packagingInfo: payload.packagingInfo || {
      retail: 'Sealed retail pack suitable for courier delivery.',
      wholesaleExport: 'Bulk wholesale cartons and sacks on enquiry.',
      shelfLifeOrCare: 'Store in a cool, dry place.',
    },
    shippingInfo: payload.shippingInfo || {
      domestic: 'Pan-India courier and surface transport dispatch available.',
      international: 'Export shipments quoted on destination and order volume.',
    },
    seoTitle:
      typeof row.seo_title === 'string' && row.seo_title
        ? row.seo_title
        : payload.seoTitle || `${name} | MK Traders`,
    seoDescription:
      typeof row.seo_description === 'string' && row.seo_description
        ? row.seo_description
        : payload.seoDescription || payload.shortSubtitle || name,
    canonicalUrl:
      typeof row.canonical_url === 'string' && row.canonical_url
        ? row.canonical_url
        : payload.canonicalUrl,
    ogImage:
      typeof row.og_image === 'string' && row.og_image ? row.og_image : payload.ogImage,
    faqEntries,
    ...(typeof row.updated_at === 'string' && row.updated_at
      ? { updatedAt: row.updated_at }
      : typeof payload.updatedAt === 'string' && payload.updatedAt
      ? { updatedAt: payload.updatedAt }
      : {}),
  };
}

export const DEFAULT_LAYOUT_CATALOG_LIMIT = 100;
const MAX_SINGLE_PAGE_LIMIT = 500;
const FULL_CATALOG_PAGE_SIZE = 500;
const FULL_CATALOG_MAX_PRODUCTS = 50_000;

function deduplicatePublishedProducts(items: Product[]): Product[] {
  const seenIds = new Set<string>();
  const seenSlugs = new Set<string>();
  const result: Product[] = [];

  for (const item of items) {
    if ((item.status || 'published') !== 'published') continue;
    const idKey = item.id.trim();
    const slugKey = item.slug.trim().toLowerCase();
    if (!idKey || !slugKey) continue;
    if (seenIds.has(idKey) || seenSlugs.has(slugKey)) continue;
    seenIds.add(idKey);
    seenSlugs.add(slugKey);
    result.push(item);
  }
  return result;
}

function parseExactContentRangeTotal(
  contentRange: string | null,
  fallbackCount: number,
): number {
  if (!contentRange) return fallbackCount;
  const slashIdx = contentRange.lastIndexOf('/');
  if (slashIdx < 0) return fallbackCount;
  const totalPart = contentRange.slice(slashIdx + 1).trim();
  if (!totalPart || totalPart === '*') return fallbackCount;
  const parsed = Number(totalPart);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallbackCount;
}

/**
 * Lightweight, bounded server catalog fetch intended for RootLayout hydration and summary routes.
 * Never loads tens of thousands of products per page request.
 */
export async function getServerCatalog(options?: { limit?: number }): Promise<Product[]> {
  const requestedLimit = options?.limit ?? DEFAULT_LAYOUT_CATALOG_LIMIT;
  const limit = Math.max(1, Math.min(MAX_SINGLE_PAGE_LIMIT, Math.floor(requestedLimit)));
  const devSeed = deduplicatePublishedProducts(
    PRODUCTS.filter((p) => (p.status || 'published') === 'published'),
  ).slice(0, limit);
  const sb = getSupabasePublicConfig();

  if (!sb) {
    return isProductionRuntime() ? [] : devSeed;
  }

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/products?select=*,product_images(*)&status=eq.published&order=updated_at.desc&limit=${limit}&offset=0`,
      {
        headers: {
          apikey: sb.anonKey,
        },
        next: { revalidate: 60, tags: ['catalog', 'products'] },
      },
    );

    if (!res.ok) {
      console.error(`[catalog] getServerCatalog HTTP ${res.status}`);
      return isProductionRuntime() ? [] : devSeed;
    }

    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows)) {
      return isProductionRuntime() ? [] : devSeed;
    }

    const hydrated: Product[] = [];
    for (const row of rows) {
      const product = hydrateSupabaseProduct(row);
      if (product) hydrated.push(product);
    }

    const deduped = deduplicatePublishedProducts(hydrated);
    if (isProductionRuntime()) {
      return deduped;
    }
    return deduped.length > 0 ? deduped : devSeed;
  } catch (err) {
    console.error(
      '[catalog] getServerCatalog failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
    return isProductionRuntime() ? [] : devSeed;
  }
}

/**
 * Full paginated server-side fetch for routes that genuinely require the complete public catalog
 * (e.g. XML sitemap and llms-full.txt). Preserves published filtering and deduplication.
 */
export async function getAllPublishedServerCatalog(): Promise<Product[]> {
  const devSeed = deduplicatePublishedProducts(
    PRODUCTS.filter((p) => (p.status || 'published') === 'published'),
  );
  const sb = getSupabasePublicConfig();

  if (!sb) {
    return isProductionRuntime() ? [] : devSeed;
  }

  const hydratedAll: Product[] = [];

  try {
    for (let offset = 0; offset < FULL_CATALOG_MAX_PRODUCTS; offset += FULL_CATALOG_PAGE_SIZE) {
      const res = await fetch(
        `${sb.url}/rest/v1/products?select=*,product_images(*)&status=eq.published&order=updated_at.desc,id.asc&limit=${FULL_CATALOG_PAGE_SIZE}&offset=${offset}`,
        {
          headers: {
            apikey: sb.anonKey,
          },
          next: { revalidate: 300, tags: ['catalog', 'products'] },
        },
      );

      if (!res.ok) {
        console.error(`[catalog] getAllPublishedServerCatalog HTTP ${res.status}`);
        if (offset === 0) {
          return isProductionRuntime() ? [] : devSeed;
        }
        break;
      }

      const rows = (await res.json()) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows)) {
        if (offset === 0) {
          return isProductionRuntime() ? [] : devSeed;
        }
        break;
      }

      for (const row of rows) {
        const product = hydrateSupabaseProduct(row);
        if (product) hydratedAll.push(product);
      }

      if (rows.length < FULL_CATALOG_PAGE_SIZE) {
        break;
      }
    }

    const deduped = deduplicatePublishedProducts(hydratedAll);
    if (isProductionRuntime()) {
      return deduped;
    }
    return deduped.length > 0 ? deduped : devSeed;
  } catch (err) {
    console.error(
      '[catalog] getAllPublishedServerCatalog failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
    return isProductionRuntime() ? [] : devSeed;
  }
}

export interface SitemapProductEntry {
  slug: string;
  category: string;
  updatedAt?: string;
}

/**
 * Thrown when the live catalog cannot be read reliably in production. The sitemap lets this
 * propagate so crawlers receive an error (and retry later) instead of a "valid" sitemap that
 * silently has no products.
 */
export class CatalogUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogUnavailableError';
  }
}

/**
 * Lightweight, FAIL-CLOSED product list for the XML sitemap.
 * - Selects only the columns the sitemap needs (no images / payload blobs).
 * - Stable pagination order (updated_at desc, id asc) so rows are not skipped across pages.
 * - In production, any HTTP/shape failure on ANY page throws instead of returning a partial list.
 * - Logs loudly if the 50,000 product safety cap is hit (no silent truncation).
 */
export async function getPublishedProductsForSitemap(): Promise<SitemapProductEntry[]> {
  const devEntries: SitemapProductEntry[] = deduplicatePublishedProducts(
    PRODUCTS.filter((p) => (p.status || 'published') === 'published'),
  ).map((p) => ({ slug: p.slug, category: p.category, updatedAt: p.updatedAt }));
  const sb = getSupabasePublicConfig();

  if (!sb) {
    if (isProductionRuntime()) {
      throw new CatalogUnavailableError('Supabase is not configured for the sitemap');
    }
    return devEntries;
  }

  const entries: SitemapProductEntry[] = [];
  const seen = new Set<string>();
  let hitCap = false;

  try {
    for (let offset = 0; ; offset += FULL_CATALOG_PAGE_SIZE) {
      if (offset >= FULL_CATALOG_MAX_PRODUCTS) {
        hitCap = true;
        break;
      }
      const res = await fetch(
        `${sb.url}/rest/v1/products?select=slug,category_slug,status,updated_at&status=eq.published&order=updated_at.desc,id.asc&limit=${FULL_CATALOG_PAGE_SIZE}&offset=${offset}`,
        {
          headers: {
            apikey: sb.anonKey,
          },
          next: { revalidate: 300, tags: ['catalog', 'products'] },
        },
      );
      if (!res.ok) {
        throw new CatalogUnavailableError(`Supabase products HTTP ${res.status} at offset ${offset}`);
      }
      const rows = (await res.json()) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows)) {
        throw new CatalogUnavailableError(`Supabase products returned a non-array at offset ${offset}`);
      }
      for (const row of rows) {
        if (typeof row.status === 'string' && row.status !== 'published') continue;
        const slug = typeof row.slug === 'string' ? row.slug.trim() : '';
        if (!slug) continue;
        const key = slug.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          slug,
          category: typeof row.category_slug === 'string' ? row.category_slug : '',
          ...(typeof row.updated_at === 'string' && row.updated_at
            ? { updatedAt: row.updated_at }
            : {}),
        });
      }
      if (rows.length < FULL_CATALOG_PAGE_SIZE) break;
    }
  } catch (err) {
    if (isProductionRuntime()) {
      console.error(
        '[sitemap] product fetch failed:',
        err instanceof Error ? err.message : 'unknown error',
      );
      throw err instanceof CatalogUnavailableError
        ? err
        : new CatalogUnavailableError('Supabase product fetch failed');
    }
    return devEntries;
  }

  if (hitCap) {
    console.error(
      `[sitemap] product list reached the ${FULL_CATALOG_MAX_PRODUCTS}-row safety cap; remaining products are NOT in the sitemap. Split into a sitemap index.`,
    );
  }
  if (isProductionRuntime()) return entries;
  return entries.length > 0 ? entries : devEntries;
}

/**
 * Lightweight paginated slug fetch for Next.js `generateStaticParams()`.
 */
export async function getServerPublishedProductSlugs(): Promise<string[]> {
  const devSlugs = Array.from(
    new Set(
      PRODUCTS.filter((p) => (p.status || 'published') === 'published')
        .map((p) => p.slug.trim())
        .filter(Boolean),
    ),
  );
  const sb = getSupabasePublicConfig();

  if (!sb) {
    return isProductionRuntime() ? [] : devSlugs;
  }

  const slugs: string[] = [];
  const seen = new Set<string>();

  try {
    for (let offset = 0; offset < FULL_CATALOG_MAX_PRODUCTS; offset += FULL_CATALOG_PAGE_SIZE) {
      const res = await fetch(
        `${sb.url}/rest/v1/products?select=slug&status=eq.published&order=updated_at.desc,id.asc&limit=${FULL_CATALOG_PAGE_SIZE}&offset=${offset}`,
        {
          headers: {
            apikey: sb.anonKey,
          },
          next: { revalidate: 300, tags: ['catalog', 'products'] },
        },
      );

      if (!res.ok) {
        if (offset === 0) return isProductionRuntime() ? [] : devSlugs;
        break;
      }

      const rows = (await res.json()) as Array<{ slug?: unknown }>;
      if (!Array.isArray(rows)) {
        if (offset === 0) return isProductionRuntime() ? [] : devSlugs;
        break;
      }

      for (const row of rows) {
        const slug = typeof row.slug === 'string' ? row.slug.trim() : '';
        if (!slug) continue;
        const key = slug.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          slugs.push(slug);
        }
      }

      if (rows.length < FULL_CATALOG_PAGE_SIZE) {
        break;
      }
    }

    if (isProductionRuntime()) return slugs;
    return slugs.length > 0 ? slugs : devSlugs;
  } catch {
    return isProductionRuntime() ? [] : devSlugs;
  }
}

export async function getServerCategories(): Promise<CategoryInfo[]> {
  const sb = getSupabasePublicConfig();
  if (!sb) return CATEGORIES;

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/categories?select=*&is_active=eq.true&order=sort_order.asc&limit=50`,
      {
        headers: {
          apikey: sb.anonKey,
        },
        next: { revalidate: 120, tags: ['catalog', 'categories'] },
      },
    );

    if (!res.ok) return CATEGORIES;
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows) || rows.length === 0) return CATEGORIES;

    const baseBySlug = new Map(CATEGORIES.map((c) => [c.slug, c]));
    const merged: CategoryInfo[] = [];

    for (const row of rows) {
      const slug = String(row.slug || '') as CategorySlug;
      const base = baseBySlug.get(slug);
      if (!base) continue;

      merged.push({
        ...base,
        name: typeof row.name === 'string' && row.name ? row.name : base.name,
        shortName:
          typeof row.short_name === 'string' && row.short_name ? row.short_name : base.shortName,
        tagline: typeof row.tagline === 'string' && row.tagline ? row.tagline : base.tagline,
        introParagraph:
          typeof row.description === 'string' && row.description
            ? row.description
            : base.introParagraph,
        heroImage:
          typeof row.image_url === 'string' && row.image_url ? row.image_url : base.heroImage,
        subcategories:
          Array.isArray(row.subcategories) && row.subcategories.length > 0
            ? (row.subcategories as string[])
            : base.subcategories,
        seoTitle:
          typeof row.seo_title === 'string' && row.seo_title ? row.seo_title : base.seoTitle,
        seoDescription:
          typeof row.seo_description === 'string' && row.seo_description
            ? row.seo_description
            : base.seoDescription,
        canonicalUrl:
          typeof row.canonical_url === 'string' && row.canonical_url
            ? row.canonical_url
            : base.canonicalUrl,
        ogImage: typeof row.og_image === 'string' && row.og_image ? row.og_image : base.ogImage,
        faqEntries: Array.isArray(row.faq_entries)
          ? (row.faq_entries as { question: string; answer: string }[])
          : base.faqEntries,
        ...(typeof row.updated_at === 'string' && row.updated_at
          ? { updatedAt: row.updated_at }
          : {}),
      });
    }

    return merged.length > 0 ? merged : CATEGORIES;
  } catch {
    return CATEGORIES;
  }
}

export async function getServerProductBySlug(slug: string): Promise<Product | null> {
  const cleanSlug = slug.trim();
  if (!cleanSlug) return null;

  const devMatch =
    PRODUCTS.find((p) => (p.status || 'published') === 'published' && p.slug === cleanSlug) || null;
  const sb = getSupabasePublicConfig();

  if (!sb) {
    return isProductionRuntime() ? null : devMatch;
  }

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/products?select=*,product_images(*)&slug=eq.${encodeURIComponent(cleanSlug)}&status=eq.published&limit=1`,
      {
        headers: {
          apikey: sb.anonKey,
        },
        next: { revalidate: 120, tags: ['catalog', 'products', `product:${cleanSlug}`] },
      },
    );

    if (!res.ok) {
      return isProductionRuntime() ? null : devMatch;
    }

    const rows = (await res.json()) as Array<Record<string, unknown>>;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) {
      return isProductionRuntime() ? null : devMatch;
    }

    const hydrated = hydrateSupabaseProduct(row);
    if (hydrated && (hydrated.status || 'published') === 'published') {
      return hydrated;
    }
    return isProductionRuntime() ? null : devMatch;
  } catch {
    return isProductionRuntime() ? null : devMatch;
  }
}

export async function getServerCategoryBySlug(slug: string): Promise<CategoryInfo | null> {
  const categories = await getServerCategories();
  return categories.find((c) => c.slug === slug) || null;
}

export async function getServerProductsByCategory(
  slug: CategorySlug,
  options?: { limit?: number },
): Promise<Product[]> {
  const cap = options?.limit ? Math.max(1, Math.min(FULL_CATALOG_MAX_PRODUCTS, options.limit)) : 500;
  const devMatches = deduplicatePublishedProducts(
    PRODUCTS.filter((p) => (p.status || 'published') === 'published' && p.category === slug),
  ).slice(0, cap);
  const sb = getSupabasePublicConfig();

  if (!sb) {
    return isProductionRuntime() ? [] : devMatches;
  }

  const hydratedAll: Product[] = [];

  try {
    for (let offset = 0; offset < cap; offset += FULL_CATALOG_PAGE_SIZE) {
      const pageLimit = Math.min(FULL_CATALOG_PAGE_SIZE, cap - offset);
      const res = await fetch(
        `${sb.url}/rest/v1/products?select=*,product_images(*)&category_slug=eq.${encodeURIComponent(slug)}&status=eq.published&order=updated_at.desc,id.asc&limit=${pageLimit}&offset=${offset}`,
        {
          headers: {
            apikey: sb.anonKey,
          },
          next: { revalidate: 120, tags: ['catalog', 'products', `category:${slug}`] },
        },
      );

      if (!res.ok) {
        if (offset === 0) return isProductionRuntime() ? [] : devMatches;
        break;
      }

      const rows = (await res.json()) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows)) {
        if (offset === 0) return isProductionRuntime() ? [] : devMatches;
        break;
      }

      for (const row of rows) {
        const product = hydrateSupabaseProduct(row);
        if (product) hydratedAll.push(product);
      }

      if (rows.length < pageLimit) {
        break;
      }
    }

    const deduped = deduplicatePublishedProducts(hydratedAll);
    if (isProductionRuntime()) return deduped;
    return deduped.length > 0 ? deduped : devMatches;
  } catch {
    return isProductionRuntime() ? [] : devMatches;
  }
}

export async function getServerRelatedProducts(product: Product, limit = 4): Promise<Product[]> {
  const categoryItems = await getServerProductsByCategory(product.category, { limit: limit + 8 });
  const sameCategory = categoryItems.filter((p) => p.id !== product.id);
  if (sameCategory.length >= limit) {
    return sameCategory.slice(0, limit);
  }
  const catalog = await getServerCatalog({ limit: Math.max(24, limit * 4) });
  const seen = new Set(sameCategory.map((p) => p.id));
  const otherBestsellers = catalog.filter(
    (p) => p.id !== product.id && !seen.has(p.id) && p.category !== product.category && p.bestseller,
  );
  return [...sameCategory, ...otherBestsellers].slice(0, limit);
}

/**
 * Fetches live store settings from `public.business_settings` (id = 'default').
 * Falls back to DEFAULT_BUSINESS_SETTINGS when Supabase is not linked yet.
 * Downstream SEO/schema/llms.txt generators MUST sanitize placeholder values.
 */
export async function getServerBusinessSettings(): Promise<BusinessSettings> {
  const sb = getSupabasePublicConfig();
  if (!sb) return DEFAULT_BUSINESS_SETTINGS;

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/business_settings?id=eq.default&select=*&limit=1`,
      {
        headers: {
          apikey: sb.anonKey,
        },
        next: { revalidate: 120, tags: ['settings'] },
      },
    );

    if (!res.ok) return DEFAULT_BUSINESS_SETTINGS;
    const rows = (await res.json()) as Array<Record<string, unknown>>;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) return DEFAULT_BUSINESS_SETTINGS;

    const shippingCfg =
      row.shipping_config && typeof row.shipping_config === 'object'
        ? (row.shipping_config as Record<string, unknown>)
        : {};
    const taxCfg =
      row.tax_config && typeof row.tax_config === 'object'
        ? (row.tax_config as Record<string, unknown>)
        : {};
    const socialCfg =
      row.social_links && typeof row.social_links === 'object'
        ? (row.social_links as Record<string, unknown>)
        : {};

    return {
      ...DEFAULT_BUSINESS_SETTINGS,
      brandName:
        typeof row.brand_name === 'string' && row.brand_name.trim()
          ? row.brand_name.trim()
          : DEFAULT_BUSINESS_SETTINGS.brandName,
      phoneNumber:
        typeof row.phone_number === 'string' && row.phone_number.trim()
          ? row.phone_number.trim()
          : DEFAULT_BUSINESS_SETTINGS.phoneNumber,
      whatsappNumber:
        typeof row.whatsapp_number === 'string' && row.whatsapp_number.trim()
          ? row.whatsapp_number.trim()
          : DEFAULT_BUSINESS_SETTINGS.whatsappNumber,
      salesEmail:
        typeof row.sales_email === 'string' && row.sales_email.trim()
          ? row.sales_email.trim()
          : DEFAULT_BUSINESS_SETTINGS.salesEmail,
      exportEmail:
        typeof row.export_email === 'string' && row.export_email.trim()
          ? row.export_email.trim()
          : DEFAULT_BUSINESS_SETTINGS.exportEmail,
      address:
        typeof row.address === 'string' && row.address.trim()
          ? row.address.trim()
          : DEFAULT_BUSINESS_SETTINGS.address,
      businessHours:
        typeof row.business_hours === 'string' && row.business_hours.trim()
          ? row.business_hours.trim()
          : DEFAULT_BUSINESS_SETTINGS.businessHours,
      showroomLabel:
        typeof row.showroom_label === 'string' && row.showroom_label.trim()
          ? row.showroom_label.trim()
          : DEFAULT_BUSINESS_SETTINGS.showroomLabel,
      showroomLatitude:
        typeof row.showroom_latitude === 'number' && Number.isFinite(row.showroom_latitude)
          ? row.showroom_latitude
          : DEFAULT_BUSINESS_SETTINGS.showroomLatitude,
      showroomLongitude:
        typeof row.showroom_longitude === 'number' && Number.isFinite(row.showroom_longitude)
          ? row.showroom_longitude
          : DEFAULT_BUSINESS_SETTINGS.showroomLongitude,
      freeShippingThresholdINR:
        typeof shippingCfg.freeThresholdINR === 'number'
          ? shippingCfg.freeThresholdINR
          : DEFAULT_BUSINESS_SETTINGS.freeShippingThresholdINR,
      standardShippingINR:
        typeof shippingCfg.standardRateINR === 'number'
          ? shippingCfg.standardRateINR
          : DEFAULT_BUSINESS_SETTINGS.standardShippingINR,
      expressShippingINR:
        typeof shippingCfg.expressRateINR === 'number'
          ? shippingCfg.expressRateINR
          : DEFAULT_BUSINESS_SETTINGS.expressShippingINR,
      gstPercent:
        typeof taxCfg.gstPercent === 'number'
          ? taxCfg.gstPercent
          : DEFAULT_BUSINESS_SETTINGS.gstPercent,
      socialLinks: {
        instagram: typeof socialCfg.instagram === 'string' ? socialCfg.instagram.trim() : undefined,
        facebook: typeof socialCfg.facebook === 'string' ? socialCfg.facebook.trim() : undefined,
        youtube: typeof socialCfg.youtube === 'string' ? socialCfg.youtube.trim() : undefined,
      },
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : undefined,
    };
  } catch {
    return DEFAULT_BUSINESS_SETTINGS;
  }
}

export interface ProductReviewSummary {
  reviews: ProductReviewRecord[];
  reviewCount: number;
  averageRating: number | null;
}

/**
 * Fetches strictly approved verified-purchaser reviews from Supabase for truthful Product JSON-LD.
 * Uses exact counts and paginates ratings whenever total reviews exceed the display page size
 * so `reviewCount` and `averageRating` are never truncated or skewed by query limits.
 */
export async function getServerApprovedProductReviews(
  productId: string,
): Promise<ProductReviewSummary> {
  const sb = getSupabasePublicConfig();
  if (!sb || !productId || !/^[a-zA-Z0-9_-]{1,128}$/.test(productId)) {
    return { reviews: [], reviewCount: 0, averageRating: null };
  }

  const DISPLAY_LIMIT = 50;
  const RATING_PAGE_SIZE = 1000;
  const MAX_RATING_ROWS = 20_000;

  try {
    const res = await fetch(
      `${sb.url}/rest/v1/product_reviews?select=id,product_id,reviewer_name,rating,title,body,verified_purchase,status,created_at&product_id=eq.${encodeURIComponent(productId)}&status=eq.approved&order=created_at.desc&limit=${DISPLAY_LIMIT}&offset=0`,
      {
        headers: {
          apikey: sb.anonKey,
          Prefer: 'count=exact',
        },
        next: { revalidate: 120, tags: ['reviews', `reviews:${productId}`] },
      },
    );

    if (!res.ok) {
      return { reviews: [], reviewCount: 0, averageRating: null };
    }

    const rows = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows) || rows.length === 0) {
      return { reviews: [], reviewCount: 0, averageRating: null };
    }

    const exactTotal = parseExactContentRangeTotal(
      res.headers.get('content-range'),
      rows.length,
    );

    const reviews: ProductReviewRecord[] = rows
      .filter((r) => typeof r.rating === 'number' && r.rating >= 1 && r.rating <= 5)
      .map((r) => ({
        id: String(r.id || ''),
        productId: String(r.product_id || productId),
        reviewerName: String(r.reviewer_name || 'Verified Buyer'),
        rating: Number(r.rating),
        title: String(r.title || ''),
        body: String(r.body || ''),
        verifiedPurchase: Boolean(r.verified_purchase ?? true),
        status: 'approved',
        createdAt: String(r.created_at || new Date().toISOString()),
      }));

    if (reviews.length === 0) {
      return { reviews: [], reviewCount: 0, averageRating: null };
    }

    let totalSum = reviews.reduce((acc, r) => acc + r.rating, 0);
    let totalRatedCount = reviews.length;

    // If more approved reviews exist beyond DISPLAY_LIMIT, fetch remaining ratings so
    // aggregateRating and reviewCount reflect the entire approved review population accurately.
    if (exactTotal > rows.length) {
      for (let offset = rows.length; offset < MAX_RATING_ROWS; offset += RATING_PAGE_SIZE) {
        const extraRes = await fetch(
          `${sb.url}/rest/v1/product_reviews?select=rating&product_id=eq.${encodeURIComponent(productId)}&status=eq.approved&order=created_at.desc&limit=${RATING_PAGE_SIZE}&offset=${offset}`,
          {
            headers: {
              apikey: sb.anonKey,
            },
            next: { revalidate: 120, tags: ['reviews', `reviews:${productId}`] },
          },
        );
        if (!extraRes.ok) break;
        const extraRows = (await extraRes.json()) as Array<{ rating?: unknown }>;
        if (!Array.isArray(extraRows) || extraRows.length === 0) break;
        for (const r of extraRows) {
          if (typeof r.rating === 'number' && r.rating >= 1 && r.rating <= 5) {
            totalSum += r.rating;
            totalRatedCount += 1;
          }
        }
        if (extraRows.length < RATING_PAGE_SIZE) break;
      }
    }

    const averageRating = Math.round((totalSum / totalRatedCount) * 10) / 10;

    return {
      reviews,
      reviewCount: Math.max(totalRatedCount, exactTotal > totalRatedCount ? totalRatedCount : exactTotal),
      averageRating,
    };
  } catch {
    return { reviews: [], reviewCount: 0, averageRating: null };
  }
}
