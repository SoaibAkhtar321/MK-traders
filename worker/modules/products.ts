import {
  isValidSellingUnitForCategory,
  sanitizeCategoryAttributes,
  validateCategoryAttributesServer,
} from '../../src/config/categoryAttributes';
import { PRODUCTS } from '../../src/data/products';
import { isRemovedSampleProduct } from '../../src/data/removedSampleProducts';
import { parseCsvText } from '../lib/csv';
import { assertProductionPersistence, isProductionEnv } from '../lib/env';
import {
  buildPaginationMeta,
  isSafeHttpOrMediaUrl,
  jsonError,
  jsonResponse,
  parseContentRangeTotal,
  parseJsonBody,
  parsePaginationParams,
  safeDecodeURIComponent,
  sanitizeSlug,
} from '../lib/http';
import { buildPostgrestOrIlikeFilter } from '../lib/postgrest';
import { catalogCursorPostgrestFilter, decodeCatalogCursor, encodeCatalogCursor, PUBLIC_CATALOG_PAGE_SIZE, PUBLIC_CATALOG_MAX_PAGE_SIZE } from '../lib/catalogCursor';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';
import {
  deleteR2ObjectsIfOrphaned,
  extractR2ObjectKeyFromUrl,
  isApprovedPublicKey,
} from './r2';

const VALID_CATEGORIES = new Set([
  'rice',
  'honey',
  'spices-masala',
  'clothing',
  'copper-brass',
  'gate-hardware',
]);

const CATEGORY_LABELS: Record<string, string> = {
  rice: 'Rice & Grains',
  honey: 'Natural Honey',
  'spices-masala': 'Spices & Masala',
  clothing: 'Clothing & Textiles',
  'copper-brass': 'Copper & Brass Utensils',
  'gate-hardware': 'Gate Hardware & Fittings',
};

const VALID_STATUSES = new Set(['draft', 'published', 'archived']);
const VALID_AVAILABILITIES = new Set(['in_stock', 'bulk_enquiry', 'out_of_stock']);

function extractVariantPriceMap(variants: unknown): Record<string, number> {
  const map: Record<string, number> = {};
  if (!Array.isArray(variants)) return map;
  for (const item of variants) {
    const v = item as Record<string, unknown>;
    const key = String(v?.id || v?.sku || v?.label || '').trim();
    const price = Number(v?.priceINR);
    if (key && Number.isFinite(price)) {
      map[key] = price;
    }
  }
  return map;
}

function computePriceChanges(
  prevVariants: unknown,
  nextVariants: unknown,
): Array<{ variant: string; fromINR: number | null; toINR: number }> {
  const prevMap = extractVariantPriceMap(prevVariants);
  const nextMap = extractVariantPriceMap(nextVariants);
  const diffs: Array<{ variant: string; fromINR: number | null; toINR: number }> = [];
  for (const [key, nextPrice] of Object.entries(nextMap)) {
    const prevPrice = prevMap[key];
    if (prevPrice === undefined || prevPrice !== nextPrice) {
      diffs.push({ variant: key, fromINR: prevPrice ?? null, toINR: nextPrice });
    }
  }
  return diffs;
}

function sanitizeFaqEntries(raw: unknown): Array<{ question: string; answer: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      question: String(entry.question || '').trim().slice(0, 240),
      answer: String(entry.answer || '').trim().slice(0, 1000),
    }))
    .filter((entry) => entry.question.length >= 3 && entry.answer.length >= 3)
    .slice(0, 20);
}

type NormalizedProductImage = {
  id?: string;
  src: string;
  alt: string;
  caption: string;
  cropClass?: string;
  sortOrder: number;
  isPrimary: boolean;
  objectKey?: string;
  contentType?: string;
  sizeBytes?: number;
};

export const MAX_PRODUCT_IMAGES = 3;

const VALID_PRODUCT_STATUSES = new Set(['draft', 'published', 'archived']);
const VALID_AVAILABILITY_VALUES = new Set(['in_stock', 'out_of_stock', 'bulk_enquiry']);

function normalizeProductImages(
  rawImages: unknown,
  productName: string,
  env: Env,
): NormalizedProductImage[] {
  if (!Array.isArray(rawImages)) return [];

  const valid = rawImages
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const src = String(item.src || item.publicUrl || item.public_url || '').trim();
      const rawKey = String(item.objectKey || item.object_key || '').trim();
      const extractedKey =
        rawKey && isApprovedPublicKey(rawKey)
          ? rawKey
          : extractR2ObjectKeyFromUrl(src, env) || undefined;
      return {
        ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
        src,
        alt: String(item.alt || item.alt_text || productName || 'Product image').trim().slice(0, 240),
        caption: String(item.caption || '').trim().slice(0, 240),
        ...(typeof item.cropClass === 'string' && item.cropClass ? { cropClass: item.cropClass } : {}),
        isPrimary: Boolean(item.isPrimary ?? item.is_primary),
        ...(extractedKey ? { objectKey: extractedKey } : {}),
        ...(typeof item.contentType === 'string' && item.contentType
          ? { contentType: item.contentType }
          : typeof item.content_type === 'string' && item.content_type
          ? { contentType: item.content_type }
          : {}),
        ...(typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0
          ? { sizeBytes: Math.floor(item.sizeBytes) }
          : typeof item.size_bytes === 'number' && Number.isFinite(item.size_bytes) && item.size_bytes > 0
          ? { sizeBytes: Math.floor(item.size_bytes) }
          : {}),
      };
    })
    .filter((img) => img.src.length > 0)
    .slice(0, MAX_PRODUCT_IMAGES);

  if (valid.length === 0) return [];

  const firstPrimaryIdx = valid.findIndex((img) => img.isPrimary);
  const primaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;

  return valid.map((img, idx) => ({
    ...img,
    sortOrder: idx,
    isPrimary: idx === primaryIdx,
  }));
}

function extractProductR2Keys(images: unknown, env: Env): string[] {
  if (!Array.isArray(images)) return [];
  const keys: string[] = [];
  for (const item of images) {
    if (!item || typeof item !== 'object') continue;
    const img = item as Record<string, unknown>;
    const rawKey = String(img.objectKey || img.object_key || '').trim();
    if (rawKey && isApprovedPublicKey(rawKey)) {
      keys.push(rawKey);
      continue;
    }
    const src = String(img.src || img.publicUrl || img.public_url || '').trim();
    const extracted = extractR2ObjectKeyFromUrl(src, env);
    if (extracted) keys.push(extracted);
  }
  return Array.from(new Set(keys));
}

async function syncProductImages(
  env: Env,
  productId: string,
  images: NormalizedProductImage[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  runtimeState.productImages.set(
    productId,
    images.map((img) => ({ ...img })),
  );

  if (!isSupabaseConfigured(env)) {
    return { ok: true };
  }

  const rpcRes = await supabaseAdminFetch(env, 'rpc/sync_product_images_atomic', {
    method: 'POST',
    body: JSON.stringify({
      p_product_id: productId,
      p_images: images,
    }),
  });

  if (!rpcRes || !rpcRes.ok) {
    const inspected = await inspectSupabaseError(
      'sync_product_images',
      rpcRes,
      'Failed to persist product gallery images.',
    );
    return {
      ok: false,
      error: inspected.safeMessage,
    };
  }

  return { ok: true };
}

function mapRelationalProductImages(
  row: Record<string, unknown>,
  payload: Record<string, unknown>,
  productName: string,
  sortPrimaryFirst: boolean,
): NormalizedProductImage[] | null {
  const rel = Array.isArray(row.product_images) ? row.product_images : [];
  if (rel.length === 0) return null;

  const payloadImgs = Array.isArray(payload.images)
    ? (payload.images as Array<Record<string, unknown>>)
    : [];
  const cropBySrc = new Map<string, string>();
  for (const pImg of payloadImgs) {
    const s = String(pImg?.src || '').trim();
    if (s && typeof pImg?.cropClass === 'string' && pImg.cropClass) {
      cropBySrc.set(s, pImg.cropClass);
    }
  }

  const sorted = [...rel]
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .sort((a, b) => {
      if (sortPrimaryFirst) {
        const aPrim = Boolean(a.is_primary);
        const bPrim = Boolean(b.is_primary);
        if (aPrim !== bPrim) return aPrim ? -1 : 1;
      }
      const aSort = typeof a.sort_order === 'number' ? a.sort_order : Number(a.sort_order || 0);
      const bSort = typeof b.sort_order === 'number' ? b.sort_order : Number(b.sort_order || 0);
      return aSort - bSort;
    });

  const mapped: NormalizedProductImage[] = sorted
    .map((r, idx) => {
      const src = String(r.public_url || r.src || '').trim();
      const rawKey = String(r.object_key || '').trim();
      const isExternalKey = rawKey.startsWith('external:');
      const cropClass = cropBySrc.get(src);
      return {
        ...(typeof r.id === 'string' && r.id ? { id: r.id } : {}),
        src,
        alt: String(r.alt_text || productName || 'Product image'),
        caption: String(r.caption || ''),
        ...(cropClass ? { cropClass } : {}),
        sortOrder:
          typeof r.sort_order === 'number' && Number.isFinite(r.sort_order) ? r.sort_order : idx,
        isPrimary: Boolean(r.is_primary),
        ...(!isExternalKey && rawKey ? { objectKey: rawKey } : {}),
        ...(typeof r.content_type === 'string' && r.content_type
          ? { contentType: r.content_type }
          : {}),
        ...(typeof r.size_bytes === 'number' && r.size_bytes > 0
          ? { sizeBytes: r.size_bytes }
          : {}),
      };
    })
    .filter((img) => img.src.length > 0);

  if (mapped.length === 0) return null;
  if (!mapped.some((img) => img.isPrimary)) {
    mapped[0].isPrimary = true;
  }
  return mapped;
}

function normalizeSupabaseProductRow(
  row: Record<string, unknown>,
  options?: { sortPrimaryFirst?: boolean },
): Record<string, unknown> {
  const payload =
    row.payload && typeof row.payload === 'object'
      ? (row.payload as Record<string, unknown>)
      : {};
  const category = String(row.category_slug || payload.category || 'rice');
  const name = String(row.name || payload.name || '');
  const sortPrimaryFirst = options?.sortPrimaryFirst ?? true;

  const relationalImages = mapRelationalProductImages(row, payload, name, sortPrimaryFirst);
  let resolvedImages: unknown = relationalImages;
  if (!resolvedImages) {
    const legacyImages = Array.isArray(payload.images)
      ? (payload.images as Array<Record<string, unknown>>)
      : [];
    if (legacyImages.length > 0) {
      const firstPrimaryIdx = legacyImages.findIndex((i) => Boolean(i?.isPrimary));
      const primaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;
      const normalizedLegacy = legacyImages.map((img, idx) => ({
        ...img,
        sortOrder: typeof img.sortOrder === 'number' ? img.sortOrder : idx,
        isPrimary: idx === primaryIdx,
      }));
      if (sortPrimaryFirst && primaryIdx > 0) {
        const [prim] = normalizedLegacy.splice(primaryIdx, 1);
        normalizedLegacy.unshift(prim);
      }
      resolvedImages = normalizedLegacy;
    } else {
      resolvedImages = [];
    }
  }

  return {
    ...payload,
    id: String(row.id || payload.id || ''),
    slug: String(row.slug || payload.slug || ''),
    name,
    category,
    categoryName: String(payload.categoryName || CATEGORY_LABELS[category] || category),
    subcategory:
      typeof row.subcategory === 'string' && row.subcategory
        ? row.subcategory
        : payload.subcategory,
    status: String(row.status || payload.status || 'published'),
    availability: String(row.availability || payload.availability || 'in_stock'),
    stockQuantity:
      typeof row.stock_quantity === 'number'
        ? row.stock_quantity
        : typeof payload.stockQuantity === 'number'
        ? payload.stockQuantity
        : undefined,
    lowStockThreshold:
      typeof row.low_stock_threshold === 'number'
        ? row.low_stock_threshold
        : typeof payload.lowStockThreshold === 'number'
        ? payload.lowStockThreshold
        : 10,
    images: resolvedImages,
    categoryAttributes: payload.categoryAttributes
      ? sanitizeCategoryAttributes(category, payload.categoryAttributes)
      : undefined,
    seoTitle:
      typeof row.seo_title === 'string' && row.seo_title
        ? row.seo_title
        : String(payload.seoTitle || ''),
    seoDescription:
      typeof row.seo_description === 'string' && row.seo_description
        ? row.seo_description
        : String(payload.seoDescription || ''),
    canonicalUrl:
      typeof row.canonical_url === 'string' && row.canonical_url
        ? row.canonical_url
        : typeof payload.canonicalUrl === 'string'
        ? payload.canonicalUrl
        : undefined,
    ogImage:
      typeof row.og_image === 'string' && row.og_image
        ? row.og_image
        : typeof payload.ogImage === 'string'
        ? payload.ogImage
        : undefined,
    faqEntries: Array.isArray(row.faq_entries)
      ? row.faq_entries
      : Array.isArray(payload.faqEntries)
      ? payload.faqEntries
      : [],
    updatedAt: String(row.updated_at || payload.updatedAt || new Date().toISOString()),
  };
}

/** Bundled homepage, category and promotional art is not verified product media. */
function isBundledPromotionalImage(src: string): boolean {
  if (!src.startsWith('/assets/images/')) return false;
  const file = src.slice('/assets/images/'.length).toLowerCase();
  return ['hero_', 'category_', 'banner_', 'product_'].some((prefix) => file.startsWith(prefix));
}

function validateProductPayload(body: Record<string, unknown>): string | null {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 180) {
    return 'Product name is required (max 180 characters).';
  }
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  if (!VALID_CATEGORIES.has(category)) {
    return 'Valid product category is required.';
  }
  if (!Array.isArray(body.variants) || body.variants.length === 0) {
    return 'At least one pricing variant is required.';
  }
  for (const variant of body.variants) {
    const v = variant as Record<string, unknown>;
    const price = Number(v?.priceINR);
    if (!Number.isFinite(price) || price <= 0) {
      return 'Every product variant must have a positive priceINR.';
    }
    const unitSource =
      typeof v?.sellingUnit === 'string' && v.sellingUnit.trim()
        ? v.sellingUnit
        : typeof v?.label === 'string'
        ? v.label
        : '';
    const unitCheck = isValidSellingUnitForCategory(category, unitSource);
    if (!unitCheck.ok) {
      return unitCheck.error;
    }
  }
  if (body.categoryAttributes !== undefined && body.categoryAttributes !== null) {
    const attrCheck = validateCategoryAttributesServer(category, body.categoryAttributes);
    if (!attrCheck.ok) {
      return attrCheck.error;
    }
  }
  if (body.status !== undefined && body.status !== null) {
    const status = typeof body.status === 'string' ? body.status.trim() : '';
    if (!VALID_PRODUCT_STATUSES.has(status)) {
      return 'Product status must be Draft or Published.';
    }
  }
  if (body.availability !== undefined && body.availability !== null) {
    const availability = typeof body.availability === 'string' ? body.availability.trim() : '';
    if (!VALID_AVAILABILITY_VALUES.has(availability)) {
      return 'Availability must be In Stock, Out of Stock, or Made to Order.';
    }
  }
  const requiresImages = (body.status ?? 'published') === 'published';
  if (body.images !== undefined && !Array.isArray(body.images)) {
    return 'Product images must be an array.';
  }
  const requestedImages = Array.isArray(body.images) ? body.images : [];
  if (requiresImages && requestedImages.length === 0) {
    return 'Please add a product image before publishing.';
  }
  let validImageCount = 0;
  for (const img of requestedImages) {
    const src =
      typeof (img as Record<string, unknown>)?.src === 'string'
        ? String((img as Record<string, unknown>).src).trim()
        : '';
    if (!src) continue;
    if (!isSafeHttpOrMediaUrl(src)) {
      return 'Product image URLs must use https://, http://, or approved relative paths.';
    }
    if (requiresImages && isBundledPromotionalImage(src)) {
      return 'Use a verified product photograph, not a bundled category or promotional image.';
    }
    validImageCount += 1;
  }
  if (requiresImages && validImageCount === 0) {
    return 'Please add at least one valid product image before publishing.';
  }
  if (validImageCount > MAX_PRODUCT_IMAGES) {
    return `You can upload up to ${MAX_PRODUCT_IMAGES} images per product.`;
  }
  if (typeof body.ogImage === 'string' && body.ogImage.trim() && !isSafeHttpOrMediaUrl(body.ogImage)) {
    return 'OG image URL must use https://, http://, or approved relative paths.';
  }
  if (
    typeof body.canonicalUrl === 'string' &&
    body.canonicalUrl.trim() &&
    !isSafeHttpOrMediaUrl(body.canonicalUrl)
  ) {
    return 'Canonical URL must be a valid https:// URL or relative path.';
  }
  return null;
}

function getDevRuntimeCatalogPool(sortPrimaryFirst = true): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const seed of PRODUCTS) {
    byId.set(seed.id, { ...seed, status: seed.status || 'published' } as unknown as Record<string, unknown>);
  }
  for (const item of runtimeState.products) {
    if (item.id && !isRemovedSampleProduct(item)) byId.set(String(item.id), item);
  }
  for (const [id, item] of byId.entries()) {
    const syncedImgs = runtimeState.productImages.get(id);
    if (syncedImgs && syncedImgs.length > 0) {
      const sorted = [...syncedImgs].sort((a, b) => {
        if (sortPrimaryFirst) {
          const aP = Boolean(a.isPrimary);
          const bP = Boolean(b.isPrimary);
          if (aP !== bP) return aP ? -1 : 1;
        }
        return Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0);
      });
      byId.set(id, { ...item, images: sorted });
    }
  }
  return Array.from(byId.values());
}

function buildSupabaseProductColumns(record: Record<string, unknown>) {
  const stockQty =
    typeof record.stockQuantity === 'number' && Number.isFinite(record.stockQuantity)
      ? Math.max(0, Math.floor(record.stockQuantity))
      : null;
  const lowThreshold =
    typeof record.lowStockThreshold === 'number' && Number.isFinite(record.lowStockThreshold)
      ? Math.max(0, Math.floor(record.lowStockThreshold))
      : 10;

  return {
    id: String(record.id),
    slug: String(record.slug),
    name: String(record.name),
    category_slug: String(record.category),
    subcategory: typeof record.subcategory === 'string' ? record.subcategory.slice(0, 80) : null,
    short_subtitle: typeof record.shortSubtitle === 'string' ? record.shortSubtitle.slice(0, 240) : '',
    description: typeof record.description === 'string' ? record.description.slice(0, 4000) : '',
    status: VALID_STATUSES.has(String(record.status)) ? String(record.status) : 'published',
    availability: VALID_AVAILABILITIES.has(String(record.availability))
      ? String(record.availability)
      : 'in_stock',
    stock_quantity: stockQty,
    low_stock_threshold: lowThreshold,
    seo_title: typeof record.seoTitle === 'string' ? record.seoTitle.trim().slice(0, 160) : null,
    seo_description:
      typeof record.seoDescription === 'string' ? record.seoDescription.trim().slice(0, 320) : null,
    canonical_url:
      typeof record.canonicalUrl === 'string' && record.canonicalUrl.trim()
        ? record.canonicalUrl.trim().slice(0, 300)
        : null,
    og_image:
      typeof record.ogImage === 'string' && record.ogImage.trim()
        ? record.ogImage.trim().slice(0, 400)
        : null,
    faq_entries: sanitizeFaqEntries(record.faqEntries),
    payload: record,
    updated_at: String(record.updatedAt || new Date().toISOString()),
  };
}

export async function handleProductRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. Public Storefront Catalog (bounded keyset pagination; Supabase is authoritative in production)
  if (pathname === '/api/products' && request.method === 'GET') {
    const url = new URL(request.url);
    const category = (url.searchParams.get('category') || '').trim();
    const q = (url.searchParams.get('q') || '').trim().slice(0, 100).toLowerCase();
    const requestedSize = Number(url.searchParams.get('limit') || PUBLIC_CATALOG_PAGE_SIZE);
    if (!Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > PUBLIC_CATALOG_MAX_PAGE_SIZE) {
      return jsonError('Catalogue page size must be between 1 and 100.', 400, 'INVALID_PAGE_SIZE');
    }
    let cursor: ReturnType<typeof decodeCatalogCursor>;
    try {
      cursor = decodeCatalogCursor(url.searchParams.get('cursor'));
    } catch {
      return jsonError('Invalid catalogue page cursor.', 400, 'INVALID_CATALOG_CURSOR');
    }

    if (isSupabaseConfigured(env)) {
      const filters = ['status=eq.published'];
      if (category && VALID_CATEGORIES.has(category)) {
        filters.push(`category_slug=eq.${encodeURIComponent(category)}`);
      }
      const search = q ? buildPostgrestOrIlikeFilter(['name', 'slug'], q) : null;
      const position = cursor ? catalogCursorPostgrestFilter(cursor) : null;
      if (search && position) {
        filters.push(`and=(${search.slice(3)},${position.slice(3)})`);
      } else if (search || position) {
        filters.push((search || position)!);
      }

      const supaRes = await supabaseAdminFetch(
        env,
        `products?${filters.join('&')}&select=*,product_images(*)&order=updated_at.desc,id.asc&limit=${requestedSize + 1}`,
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json().catch(() => null)) as Record<string, unknown>[] | null;
        if (!Array.isArray(rows)) {
          return jsonError('Malformed catalogue data.', 503, 'CATALOG_UNAVAILABLE');
        }
        const pageRows = rows.slice(0, requestedSize);
        const normalized = pageRows
          .filter((row) => !isRemovedSampleProduct({ id: row.id, slug: row.slug }))
          .map((row) => normalizeSupabaseProductRow(row, { sortPrimaryFirst: true }));
        const hasMore = rows.length > requestedSize;
        const last = pageRows[pageRows.length - 1];
        const nextCursor = hasMore && last && typeof last.updated_at === 'string' && typeof last.id === 'string'
          ? encodeCatalogCursor({ updatedAt: last.updated_at, id: last.id })
          : null;
        if (hasMore && !nextCursor) {
          return jsonError('Catalogue pagination data is incomplete.', 503, 'CATALOG_UNAVAILABLE');
        }
        return jsonResponse({
          products: normalized,
          source: 'supabase',
          pagination: { limit: requestedSize, hasMore, nextCursor },
        });
      }
      if (isProductionEnv(env)) {
        return jsonError('Catalog database is temporarily unreachable.', 503, 'CATALOG_UNAVAILABLE');
      }
    } else if (isProductionEnv(env)) {
      return jsonError('Live Supabase catalog is required in production.', 503, 'CATALOG_DB_NOT_CONFIGURED');
    }

    // Local development only. No retired seed products are present in this pool.
    let pool = getDevRuntimeCatalogPool().filter((p) => !p.status || p.status === 'published');
    if (category && VALID_CATEGORIES.has(category)) pool = pool.filter((p) => String(p.category) === category);
    if (q) pool = pool.filter((p) =>
      String(p.name || '').toLowerCase().includes(q) ||
      String(p.slug || '').toLowerCase().includes(q) ||
      String(p.categoryName || '').toLowerCase().includes(q),
    );
    const ordered = [...pool].sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || String(a.id).localeCompare(String(b.id)),
    );
    const remaining = cursor ? ordered.filter((p) =>
      String(p.updatedAt || '1970-01-01T00:00:00.000Z') < cursor.updatedAt ||
      (String(p.updatedAt || '1970-01-01T00:00:00.000Z') === cursor.updatedAt && String(p.id) > cursor.id),
    ) : ordered;
    const selected = remaining.slice(0, requestedSize);
    const last = selected[selected.length - 1];
    const hasMore = remaining.length > selected.length;
    return jsonResponse({
      products: selected, source: 'dev-seed',
      pagination: {
        limit: requestedSize, hasMore,
        nextCursor: hasMore && last ? encodeCatalogCursor({ updatedAt: String(last.updatedAt || '1970-01-01T00:00:00.000Z'), id: String(last.id) }) : null,
      },
    });
  }

  // 2. Admin List Products (Server-side Pagination + Search + Filters)
  if (pathname === '/api/admin/products' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const category = (url.searchParams.get('category') || '').trim();
    const status = (url.searchParams.get('status') || '').trim();
    const availability = (url.searchParams.get('availability') || '').trim();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (category && VALID_CATEGORIES.has(category)) {
        filters.push(`category_slug=eq.${encodeURIComponent(category)}`);
      }
      if (status && VALID_STATUSES.has(status)) {
        filters.push(`status=eq.${encodeURIComponent(status)}`);
      }
      if (availability && VALID_AVAILABILITIES.has(availability)) {
        filters.push(`availability=eq.${encodeURIComponent(availability)}`);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(['name', 'slug', 'id'], q);
        if (orFilter) filters.push(orFilter);
      }

      const queryString = [
        ...filters,
        'select=*,product_images(*)',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `products?${queryString}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });

      if (!supaRes || !supaRes.ok) {
        if (isProductionEnv(env)) {
          return jsonError('Admin catalogue is temporarily unavailable.', 503, 'CATALOG_UNAVAILABLE');
        }
      }
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        return jsonResponse({
          products: rows.filter((row) => !isRemovedSampleProduct({ id: row.id, slug: row.slug }))
            .map((row) => normalizeSupabaseProductRow(row, { sortPrimaryFirst: false })),
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let pool = getDevRuntimeCatalogPool(false);
    if (category && VALID_CATEGORIES.has(category)) {
      pool = pool.filter((p) => String(p.category) === category);
    }
    if (status && VALID_STATUSES.has(status)) {
      pool = pool.filter((p) => String(p.status || 'published') === status);
    }
    if (availability && VALID_AVAILABILITIES.has(availability)) {
      pool = pool.filter((p) => String(p.availability || 'in_stock') === availability);
    }
    if (q) {
      const qLower = q.toLowerCase();
      pool = pool.filter(
        (p) =>
          String(p.name || '').toLowerCase().includes(qLower) ||
          String(p.slug || '').toLowerCase().includes(qLower) ||
          String(p.categoryName || '').toLowerCase().includes(qLower),
      );
    }

    const sliced = pool.slice(offset, offset + limit);
    return jsonResponse({
      products: sliced,
      pagination: buildPaginationMeta(page, limit, pool.length),
      source: 'worker-memory',
    });
  }

  // 3. Admin Bulk Status Change (`products:write`)
  if (pathname === '/api/admin/products/bulk-status' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ ids?: unknown; status?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    const status = typeof parsed.data.status === 'string' ? parsed.data.status.trim() : '';
    if (!VALID_STATUSES.has(status)) {
      return jsonError('Status must be draft, published, or archived.', 400, 'INVALID_STATUS');
    }

    const rawIds = Array.isArray(parsed.data.ids) ? parsed.data.ids : [];
    const ids = Array.from(
      new Set(
        rawIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim().slice(0, 100)),
      ),
    ).slice(0, 100);

    if (ids.length === 0) {
      return jsonError('Select at least one product ID.', 400, 'EMPTY_IDS');
    }

    // Preflight all selected rows before changing any status to published.
    // Do not allow bulk publication to bypass the single-product image requirement.
    if (status === 'published') {
      for (const id of ids) {
        let candidate: Record<string, unknown> | null = null;
        if (isSupabaseConfigured(env)) {
          const found = await supabaseAdminFetch(
            env, `products?id=eq.${encodeURIComponent(id)}&select=*,product_images(*)&limit=1`,
            { method: 'GET' },
          );
          if (!found || !found.ok) {
            return jsonError('Cannot verify products before publication.', 503, 'CATALOG_UNAVAILABLE');
          }
          const rows = await found.json().catch(() => null) as Record<string, unknown>[] | null;
          if (!Array.isArray(rows)) {
            return jsonError('Cannot verify products before publication.', 503, 'CATALOG_UNAVAILABLE');
          }
          if (rows[0]) candidate = normalizeSupabaseProductRow(rows[0], { sortPrimaryFirst: false });
        } else {
          candidate = runtimeState.products.find((p) => String(p.id) === id) || null;
        }
        if (!candidate) return jsonError('Cannot publish a missing product.', 404, 'PRODUCT_NOT_FOUND');
        const validation = validateProductPayload({ ...candidate, status: 'published' });
        if (validation) {
          return jsonError(`Cannot publish product ${id}: ${validation}`, 400, 'INVALID_PRODUCT');
        }
      }
    }

    const now = new Date().toISOString();
    for (const id of ids) {
      const idx = runtimeState.products.findIndex((p) => String(p.id) === id);
      if (idx >= 0) {
        runtimeState.products[idx] = { ...runtimeState.products[idx], status, updatedAt: now };
      } else {
        const seedMatch = PRODUCTS.find((p) => p.id === id);
        if (seedMatch) {
          runtimeState.products.unshift({
            ...(seedMatch as unknown as Record<string, unknown>),
            status,
            updatedAt: now,
          });
        }
      }

      if (isSupabaseConfigured(env)) {
        const patchRes = await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status, updated_at: now }),
        });
        if (!patchRes || !patchRes.ok) {
          return jsonError(
            `Failed to update product status for ${id}.`,
            502,
            'PRODUCT_PERSIST_FAILED',
          );
        }
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'products_bulk_status_updated',
      entityType: 'product',
      entityId: `bulk:${ids.length}`,
      changes: { status, count: ids.length, ids: ids.slice(0, 20) },
    });

    return jsonResponse({ ok: true, updatedCount: ids.length, status, ids });
  }

  // 4. Admin Bulk CSV Import with Validation Preview (`dryRun: true | false`)
  if (pathname === '/api/admin/products/bulk-import' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ csvText?: unknown; dryRun?: unknown }>(
      request,
      2 * 1024 * 1024,
    );
    if (!parsed.ok) return parsed.response;

    const csvText = typeof parsed.data.csvText === 'string' ? parsed.data.csvText : '';
    const dryRun = parsed.data.dryRun !== false;

    if (!csvText.trim()) {
      return jsonError('CSV content is required.', 400, 'EMPTY_CSV');
    }

    const { rows, truncated } = parseCsvText(csvText, 300);
    if (rows.length === 0) {
      return jsonError('CSV contains no data rows.', 400, 'NO_CSV_ROWS');
    }

    const validRecords: Record<string, unknown>[] = [];
    const validRecordRows: number[] = [];
    const errors: Array<{ row: number; message: string }> = [];

    rows.forEach((row, index) => {
      const rowNum = index + 2; // 1-based + header line
      const name = (row.name || row.product_name || '').trim();
      const category = (row.category || row.category_slug || '').trim().toLowerCase();
      const price = Number(row.price_inr || row.primary_price_inr || row.price || '');
      const sku = (row.sku || row.primary_sku || '').trim();
      const status = (row.status || 'draft').trim().toLowerCase();
      const availability = (row.availability || 'in_stock').trim().toLowerCase();
      const stockRaw = row.stock_qty ?? row.stock_quantity ?? '';
      const stockQuantity = stockRaw === '' ? undefined : Number(stockRaw);
      const lowThresholdRaw = row.low_stock_threshold ?? '';
      const lowStockThreshold =
        lowThresholdRaw === '' ? 10 : Math.max(1, Math.floor(Number(lowThresholdRaw) || 10));

      if (!name || name.length > 180) {
        errors.push({ row: rowNum, message: 'Missing or invalid product name.' });
        return;
      }
      if (!VALID_CATEGORIES.has(category)) {
        errors.push({
          row: rowNum,
          message: `Invalid category "${category}". Use one of: ${Array.from(VALID_CATEGORIES).join(', ')}.`,
        });
        return;
      }
      if (!Number.isFinite(price) || price <= 0) {
        errors.push({ row: rowNum, message: 'Price (INR) must be a positive number.' });
        return;
      }
      if (stockQuantity !== undefined && (!Number.isInteger(stockQuantity) || stockQuantity < 0)) {
        errors.push({ row: rowNum, message: 'Stock quantity must be a non-negative integer.' });
        return;
      }
      if (!VALID_STATUSES.has(status)) {
        errors.push({ row: rowNum, message: `Invalid status "${status}". Use draft, published, or archived.` });
        return;
      }
      if (!VALID_AVAILABILITIES.has(availability)) {
        errors.push({ row: rowNum, message: `Invalid availability "${availability}".` });
        return;
      }

      const imageUrl = (row.image_url || '').trim();
      if (imageUrl && !isSafeHttpOrMediaUrl(imageUrl)) {
        errors.push({ row: rowNum, message: 'Invalid product image URL.' });
        return;
      }
      if (status === 'published' && !imageUrl) {
        errors.push({ row: rowNum, message: 'Published products need a genuine product image URL.' });
        return;
      }

      const id = (row.id || '').trim().slice(0, 80) || `csv-${Date.now()}-${index}`;
      const slug = sanitizeSlug(row.slug || name) || `product-${Date.now()}-${index}`;
      if (isRemovedSampleProduct({ id, slug })) {
        errors.push({ row: rowNum, message: 'Retired sample product IDs cannot be reimported.' });
        return;
      }
      const packLabel = (row.variant_label || row.pack_label || 'Standard Pack').trim().slice(0, 60);
      const sellingUnit = (row.selling_unit || packLabel).trim().slice(0, 40);
      const safeSku = sku || `MKT-${slug.slice(0, 8).toUpperCase()}-${index + 1}`;

      validRecordRows.push(rowNum);
      validRecords.push({
        id,
        slug,
        name,
        shortSubtitle: (row.short_subtitle || row.subtitle || name).trim().slice(0, 180),
        category,
        categoryName: CATEGORY_LABELS[category] || category,
        subcategory: (row.subcategory || '').trim().slice(0, 80) || undefined,
        bestseller: false,
        availability,
        status,
        stockStatusLabel:
          availability === 'out_of_stock'
            ? 'Currently Out of Stock'
            : availability === 'bulk_enquiry'
            ? 'Bulk Order & Wholesale Enquiry'
            : 'In Stock — Ready to Dispatch',
        stockQuantity,
        lowStockThreshold,
        enableBuyNow: true,
        enableBulkEnquiry: true,
        packagingSummary: packLabel,
        description: (row.description || `${name} supplied by MK Traders.`).trim().slice(0, 2000),
        highlights: ['Quality-checked by MK Traders before dispatch'],
        images: imageUrl ? [{ src: imageUrl, alt: (row.image_alt || name).trim().slice(0, 160), caption: name }] : [],
        variants: [
          {
            id: `var-${id}-1`,
            label: packLabel,
            sellingUnit,
            weightOrSize: (row.weight_or_size || packLabel).trim().slice(0, 40),
            priceINR: Math.round(price),
            sku: safeSku,
            minOrderQty: Math.max(1, Math.floor(Number(row.min_order_qty || 1) || 1)),
            inStock: availability !== 'out_of_stock',
          },
        ],
        specifications: [{ label: 'Brand', value: 'MK Traders' }],
        packagingInfo: {
          retail: 'Sealed retail packaging suitable for courier dispatch.',
          wholesaleExport: 'Bulk sacks or 5-ply master cartons on request.',
          shelfLifeOrCare: 'Store in a cool, dry place.',
        },
        shippingInfo: {
          domestic: 'Pan-India courier and surface transport dispatch available.',
          international: 'Export shipments quoted on destination and order volume.',
        },
        seoTitle: (row.seo_title || `${name} | MK Traders`).trim().slice(0, 160),
        seoDescription: (row.seo_description || row.short_subtitle || '').trim().slice(0, 320),
        canonicalUrl: (row.canonical_url || '').trim() || undefined,
        ogImage: isSafeHttpOrMediaUrl(row.og_image || '') ? row.og_image : undefined,
        faqEntries: [],
        updatedAt: new Date().toISOString(),
      });
    });

    if (dryRun) {
      return jsonResponse({
        ok: true,
        dryRun: true,
        totalRows: rows.length,
        truncated,
        validCount: validRecords.length,
        errorCount: errors.length,
        errors: errors.slice(0, 50),
        preview: validRecords.slice(0, 20).map((r) => ({
          id: r.id,
          slug: r.slug,
          name: r.name,
          category: r.category,
          status: r.status,
          availability: r.availability,
          priceINR: ((r.variants as Record<string, unknown>[])[0] || {}).priceINR,
          stockQuantity: r.stockQuantity ?? null,
        })),
      });
    }

    if (validRecords.length === 0) {
      return jsonError('No valid rows to import. Fix CSV validation errors first.', 400, 'NO_VALID_ROWS');
    }

    let importedCount = 0;
    for (const [recordIndex, record] of validRecords.entries()) {
      const imgs = normalizeProductImages(record.images, String(record.name || ''), env);
      if (isSupabaseConfigured(env)) {
        const upsertRes = await supabaseAdminFetch(env, 'products?on_conflict=id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(buildSupabaseProductColumns(record)),
        });
        if (!upsertRes || !upsertRes.ok) {
          errors.push({ row: validRecordRows[recordIndex], message: 'Database rejected product; record not imported.' });
          continue;
        }
        const imageSync = await syncProductImages(env, String(record.id), imgs);
        if (!imageSync.ok) {
          errors.push({ row: validRecordRows[recordIndex], message: 'Product saved, but image sync failed. Review this record.' });
          continue;
        }
      } else {
        runtimeState.productImages.set(String(record.id), imgs);
      }
      const idx = runtimeState.products.findIndex((p) => String(p.id) === String(record.id));
      if (idx >= 0) runtimeState.products[idx] = record;
      else runtimeState.products.unshift(record);
      importedCount += 1;
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'products_bulk_imported',
      entityType: 'product',
      entityId: `csv:${importedCount}`,
      changes: { importedCount, errorCount: errors.length },
    });

    return jsonResponse({
      ok: errors.length === 0,
      partialSuccess: importedCount > 0 && errors.length > 0,
      dryRun: false,
      importedCount,
      errorCount: errors.length,
      errors: errors.slice(0, 20),
    });
  }

  // 5. Admin Create Product (`products:write`)
  if (pathname === '/api/admin/products' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;

    const validationError = validateProductPayload(parsed.data);
    if (validationError) {
      return jsonError(validationError, 400, 'INVALID_PRODUCT');
    }

    const id =
      typeof parsed.data.id === 'string' && parsed.data.id.trim()
        ? parsed.data.id.trim().slice(0, 80)
        : `prod-${Date.now()}`;
    const slug =
      sanitizeSlug(String(parsed.data.slug || parsed.data.name || id)) || `product-${Date.now()}`;
    if (isRemovedSampleProduct({ id, slug })) {
      return jsonError('This retired sample product ID cannot be reused.', 409, 'RETIRED_PRODUCT_ID');
    }
    const normalizedImages = normalizeProductImages(
      parsed.data.images,
      String(parsed.data.name || ''),
      env,
    );
    if ((parsed.data.status ?? 'published') === 'published' && normalizedImages.length === 0) {
      return jsonError('At least one product image is required before publishing.', 400, 'INVALID_PRODUCT');
    }

    const category = String(parsed.data.category || 'rice');
    const sanitizedAttributes = sanitizeCategoryAttributes(category, parsed.data.categoryAttributes);

    const record: Record<string, unknown> = {
      ...parsed.data,
      id,
      slug,
      images: normalizedImages,
      ...(Object.keys(sanitizedAttributes).length > 0
        ? { categoryAttributes: sanitizedAttributes }
        : { categoryAttributes: undefined }),
      faqEntries: sanitizeFaqEntries(parsed.data.faqEntries),
      updatedAt: new Date().toISOString(),
    };

    const existingIdx = runtimeState.products.findIndex((p) => String(p.id) === id);
    const previous = existingIdx >= 0 ? runtimeState.products[existingIdx] : null;

    if (isSupabaseConfigured(env)) {
      const upsertRes = await supabaseAdminFetch(env, 'products?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(buildSupabaseProductColumns(record)),
      });
      if (!upsertRes || !upsertRes.ok) {
        const inspected = await inspectSupabaseError(
          'create_product',
          upsertRes,
          'Failed to save product record. Please check your input and retry.',
        );
        return jsonError(
          inspected.safeMessage,
          inspected.sentinel === 'DUPLICATE_KEY' ? 409 : 502,
          inspected.sentinel === 'DUPLICATE_KEY' ? 'PRODUCT_DUPLICATE' : 'PRODUCT_PERSIST_FAILED',
        );
      }
    }

    const imgSync = await syncProductImages(env, id, normalizedImages);
    if (!imgSync.ok) {
      return jsonError(imgSync.error, 502, 'PRODUCT_IMAGES_SYNC_FAILED');
    }
    // Reflect only successfully saved records in development Worker memory.
    if (existingIdx >= 0) runtimeState.products[existingIdx] = record;
    else runtimeState.products.unshift(record);

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: previous ? 'product_updated' : 'product_created',
      entityType: 'product',
      entityId: id,
      changes: {
        name: record.name,
        category: record.category,
        status: record.status || 'published',
        availability: record.availability || 'in_stock',
        variantPricesINR: extractVariantPriceMap(record.variants),
        imageCount: normalizedImages.length,
      },
    });

    return jsonResponse({ ok: true, product: record }, 201);
  }

  // 6. Admin Duplicate Product (`products:write`)
  if (
    pathname.startsWith('/api/admin/products/') &&
    pathname.endsWith('/duplicate') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedSourceId = safeDecodeURIComponent(
      pathname.slice('/api/admin/products/'.length, -'/duplicate'.length),
    );
    const sourceId = decodedSourceId ? decodedSourceId.trim() : '';
    if (!sourceId) {
      return jsonError('Product ID is required.', 400, 'MISSING_PRODUCT_ID');
    }

    let source: Record<string, unknown> | null =
      getDevRuntimeCatalogPool(false).find((p) => String(p.id) === sourceId) || null;

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `products?id=eq.${encodeURIComponent(sourceId)}&select=*,product_images(*)&limit=1`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        if (rows[0]) source = normalizeSupabaseProductRow(rows[0], { sortPrimaryFirst: false });
      }
    }

    if (!source) {
      return jsonError('Source product not found.', 404, 'PRODUCT_NOT_FOUND');
    }

    const suffix = String(Date.now()).slice(-5);
    const newId = `prod-${Date.now()}`;
    const newSlug = sanitizeSlug(`${String(source.slug || source.name)}-copy-${suffix}`);
    const variants = Array.isArray(source.variants)
      ? (source.variants as Record<string, unknown>[]).map((v, idx) => ({
          ...v,
          id: `var-${suffix}-${idx + 1}`,
          sku: `${String(v.sku || 'MK')}-C${suffix.slice(-3)}`,
        }))
      : [];
    const clonedImages = normalizeProductImages(source.images, String(source.name || ''), env).map(
      ({ id: _omitId, objectKey: _omitKey, ...rest }) => rest,
    );

    const clone: Record<string, unknown> = {
      ...source,
      id: newId,
      slug: newSlug,
      name: `${String(source.name)} (Copy)`.slice(0, 180),
      status: 'draft',
      images: clonedImages,
      variants,
      updatedAt: new Date().toISOString(),
    };

    if (isSupabaseConfigured(env)) {
      const upsertRes = await supabaseAdminFetch(env, 'products?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(buildSupabaseProductColumns(clone)),
      });
      if (!upsertRes || !upsertRes.ok) {
        return jsonError('Failed to duplicate product in database.', 502, 'PRODUCT_PERSIST_FAILED');
      }
      if (clonedImages.length > 0) {
        await syncProductImages(env, newId, clonedImages);
      }
    } else if (clonedImages.length > 0) {
      runtimeState.productImages.set(newId, clonedImages);
    }
    runtimeState.products.unshift(clone);

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'product_duplicated',
      entityType: 'product',
      entityId: newId,
      changes: { sourceId, newSlug, status: 'draft' },
    });

    return jsonResponse({ ok: true, product: clone }, 201);
  }

  // 7. Admin Update / Delete Product by ID (`products:write`)
  if (pathname.startsWith('/api/admin/products/')) {
    const decodedProductId = safeDecodeURIComponent(pathname.slice('/api/admin/products/'.length));
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId) {
      return jsonError('Product ID is required.', 400, 'MISSING_PRODUCT_ID');
    }

    if (request.method === 'PUT' || request.method === 'PATCH') {
      const guard = await requireAdmin(request, env, 'products:write');
      if (!guard.authorized) return guard.response;

      const prodGuard = assertProductionPersistence(env);
      if (prodGuard) return prodGuard;

      const parsed = await parseJsonBody<Record<string, unknown>>(request);
      if (!parsed.ok) return parsed.response;

      const validationError = validateProductPayload(parsed.data);
      if (validationError) {
        return jsonError(validationError, 400, 'INVALID_PRODUCT');
      }

      const idx = runtimeState.products.findIndex((p) => String(p.id) === productId);
      let previous: Record<string, unknown> | null =
        idx >= 0 ? runtimeState.products[idx] : null;
      const previousR2Keys = new Set<string>(
        extractProductR2Keys(
          runtimeState.productImages.get(productId) || previous?.images,
          env,
        ),
      );

      if (isSupabaseConfigured(env)) {
        const prevRes = await supabaseAdminFetch(
          env,
          `products?id=eq.${encodeURIComponent(productId)}&select=*,product_images(*)&limit=1`,
          { method: 'GET' },
        );
        if (prevRes && prevRes.ok) {
          const rows = (await prevRes.json()) as Record<string, unknown>[];
          if (rows[0]) {
            const normalizedPrev = normalizeSupabaseProductRow(rows[0], {
              sortPrimaryFirst: false,
            });
            previous = normalizedPrev;
            for (const key of extractProductR2Keys(normalizedPrev.images, env)) {
              previousR2Keys.add(key);
            }
          }
        }
      }

      const slug =
        sanitizeSlug(String(parsed.data.slug || parsed.data.name || productId)) || productId;
      if (isRemovedSampleProduct({ id: productId, slug })) {
        return jsonError('This retired sample product ID cannot be reused.', 409, 'RETIRED_PRODUCT_ID');
      }
      const normalizedImages = normalizeProductImages(
        parsed.data.images,
        String(parsed.data.name || ''),
        env,
      );
      if ((parsed.data.status ?? 'published') === 'published' && normalizedImages.length === 0) {
        return jsonError('At least one product image is required before publishing.', 400, 'INVALID_PRODUCT');
      }

      const category = String(parsed.data.category || 'rice');
      const sanitizedAttributes = sanitizeCategoryAttributes(category, parsed.data.categoryAttributes);

      const record: Record<string, unknown> = {
        ...parsed.data,
        id: productId,
        slug,
        images: normalizedImages,
        ...(Object.keys(sanitizedAttributes).length > 0
          ? { categoryAttributes: sanitizedAttributes }
          : { categoryAttributes: undefined }),
        faqEntries: sanitizeFaqEntries(parsed.data.faqEntries),
        updatedAt: new Date().toISOString(),
      };

      if (isSupabaseConfigured(env)) {
        const upsertRes = await supabaseAdminFetch(env, 'products?on_conflict=id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(buildSupabaseProductColumns(record)),
        });
        if (!upsertRes || !upsertRes.ok) {
          const inspected = await inspectSupabaseError(
            'update_product',
            upsertRes,
            'Failed to update product record. Please check your input and retry.',
          );
          return jsonError(
            inspected.safeMessage,
            inspected.sentinel === 'DUPLICATE_KEY' ? 409 : 502,
            inspected.sentinel === 'DUPLICATE_KEY' ? 'PRODUCT_DUPLICATE' : 'PRODUCT_PERSIST_FAILED',
          );
        }
      }

      const imgSync = await syncProductImages(env, productId, normalizedImages);
      if (!imgSync.ok) {
        return jsonError(imgSync.error, 502, 'PRODUCT_IMAGES_SYNC_FAILED');
      }
      if (idx >= 0) runtimeState.products[idx] = record;
      else runtimeState.products.unshift(record);

      const nextR2Keys = new Set(extractProductR2Keys(normalizedImages, env));
      const orphanedR2Keys = Array.from(previousR2Keys).filter((k) => !nextR2Keys.has(k));
      if (orphanedR2Keys.length > 0) {
        await deleteR2ObjectsIfOrphaned(env, orphanedR2Keys, productId, guard.actor);
      }

      const priceChanges = computePriceChanges(previous?.variants, record.variants);
      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: priceChanges.length > 0 ? 'product_and_price_updated' : 'product_updated',
        entityType: 'product',
        entityId: productId,
        changes: {
          name: record.name,
          status: record.status || 'published',
          availability: record.availability || 'in_stock',
          imageCount: normalizedImages.length,
          ...(orphanedR2Keys.length > 0 ? { removedR2Keys: orphanedR2Keys } : {}),
          ...(priceChanges.length > 0 ? { priceChanges } : {}),
        },
      });

      return jsonResponse({ ok: true, product: record });
    }

    if (request.method === 'DELETE') {
      const guard = await requireAdmin(request, env, 'products:write');
      if (!guard.authorized) return guard.response;

      const prodGuard = assertProductionPersistence(env);
      if (prodGuard) return prodGuard;

      const existing = runtimeState.products.find((p) => String(p.id) === productId);
      const existingR2Keys = new Set<string>(
        extractProductR2Keys(
          runtimeState.productImages.get(productId) || existing?.images,
          env,
        ),
      );
      if (isSupabaseConfigured(env)) {
        const prevRes = await supabaseAdminFetch(
          env,
          `products?id=eq.${encodeURIComponent(productId)}&select=*,product_images(*)&limit=1`,
          { method: 'GET' },
        );
        if (prevRes && prevRes.ok) {
          const rows = (await prevRes.json()) as Record<string, unknown>[];
          if (rows[0]) {
            const normalizedPrev = normalizeSupabaseProductRow(rows[0], {
              sortPrimaryFirst: false,
            });
            for (const key of extractProductR2Keys(normalizedPrev.images, env)) {
              existingR2Keys.add(key);
            }
          }
        }
      }

      if (isSupabaseConfigured(env)) {
        const delRes = await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(productId)}`, {
          method: 'DELETE',
        });
        if (!delRes || !delRes.ok) {
          return jsonError('Failed to delete product from database.', 502, 'PRODUCT_DELETE_FAILED');
        }
      }

      runtimeState.products = runtimeState.products.filter((p) => String(p.id) !== productId);
      runtimeState.productImages.delete(productId);

      if (existingR2Keys.size > 0) {
        await deleteR2ObjectsIfOrphaned(
          env,
          Array.from(existingR2Keys),
          productId,
          guard.actor,
        );
      }

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: 'product_deleted',
        entityType: 'product',
        entityId: productId,
        changes: {
          name: existing?.name || productId,
        },
      });

      return jsonResponse({ ok: true, deletedId: productId });
    }
  }

  return null;
}
