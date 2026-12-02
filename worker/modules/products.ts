import { PRODUCTS } from '../../src/data/products';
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
  sanitizeSlug,
} from '../lib/http';
import {
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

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

function normalizeSupabaseProductRow(row: Record<string, unknown>): Record<string, unknown> {
  const payload =
    row.payload && typeof row.payload === 'object'
      ? (row.payload as Record<string, unknown>)
      : {};
  const category = String(row.category_slug || payload.category || 'rice');
  return {
    ...payload,
    id: String(row.id || payload.id || ''),
    slug: String(row.slug || payload.slug || ''),
    name: String(row.name || payload.name || ''),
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
  }
  if (Array.isArray(body.images)) {
    for (const img of body.images) {
      const src =
        typeof (img as Record<string, unknown>)?.src === 'string'
          ? String((img as Record<string, unknown>).src)
          : '';
      if (src && !isSafeHttpOrMediaUrl(src)) {
        return 'Product image URLs must use https://, http://, or approved relative paths.';
      }
    }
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

function getDevRuntimeCatalogPool(): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const seed of PRODUCTS) {
    byId.set(seed.id, { ...seed, status: seed.status || 'published' } as unknown as Record<string, unknown>);
  }
  for (const item of runtimeState.products) {
    if (item.id) byId.set(String(item.id), item);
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
  // 1. Public Storefront Catalog (Supabase is the sole source of truth in production)
  if (pathname === '/api/products' && request.method === 'GET') {
    const url = new URL(request.url);
    const category = (url.searchParams.get('category') || '').trim();
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters = ['status=eq.published'];
      if (category && VALID_CATEGORIES.has(category)) {
        filters.push(`category_slug=eq.${encodeURIComponent(category)}`);
      }
      if (q) {
        const safeQ = q.replace(/[*(),]/g, '');
        filters.push(`or=(name.ilike.*${encodeURIComponent(safeQ)}*,slug.ilike.*${encodeURIComponent(safeQ)}*)`);
      }

      const supaRes = await supabaseAdminFetch(
        env,
        `products?${filters.join('&')}&select=*&order=updated_at.desc&limit=500`,
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const normalized = rows.map(normalizeSupabaseProductRow);
        return jsonResponse({ products: normalized, source: 'supabase' });
      }

      if (isProductionEnv(env)) {
        return jsonError(
          'Catalog database is temporarily unreachable.',
          503,
          'CATALOG_UNAVAILABLE',
        );
      }
    } else if (isProductionEnv(env)) {
      return jsonError(
        'Live Supabase catalog is required in production.',
        503,
        'CATALOG_DB_NOT_CONFIGURED',
      );
    }

    // Local development fallback only
    let pool = getDevRuntimeCatalogPool().filter((p) => !p.status || p.status === 'published');
    if (category && VALID_CATEGORIES.has(category)) {
      pool = pool.filter((p) => String(p.category) === category);
    }
    if (q) {
      pool = pool.filter(
        (p) =>
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.slug || '').toLowerCase().includes(q) ||
          String(p.categoryName || '').toLowerCase().includes(q),
      );
    }
    return jsonResponse({ products: pool, source: 'dev-seed' });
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
        const safeQ = q.replace(/[*(),]/g, '');
        filters.push(
          `or=(name.ilike.*${encodeURIComponent(safeQ)}*,slug.ilike.*${encodeURIComponent(safeQ)}*,id.ilike.*${encodeURIComponent(safeQ)}*)`,
        );
      }

      const queryString = [
        ...filters,
        'select=*',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `products?${queryString}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });

      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        return jsonResponse({
          products: rows.map(normalizeSupabaseProductRow),
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let pool = getDevRuntimeCatalogPool();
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
        await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status, updated_at: now }),
        });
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

      const id = (row.id || '').trim().slice(0, 80) || `csv-${Date.now()}-${index}`;
      const slug = sanitizeSlug(row.slug || name) || `product-${Date.now()}-${index}`;
      const packLabel = (row.variant_label || row.pack_label || 'Standard Pack').trim().slice(0, 60);
      const sellingUnit = (row.selling_unit || packLabel).trim().slice(0, 40);
      const safeSku = sku || `MKT-${slug.slice(0, 8).toUpperCase()}-${index + 1}`;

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
        images: [
          {
            src: isSafeHttpOrMediaUrl(row.image_url || '') ? row.image_url : '/assets/images/rice_basmati_premium.jpg',
            alt: (row.image_alt || name).trim().slice(0, 160),
            caption: name,
          },
        ],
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
    for (const record of validRecords) {
      const idx = runtimeState.products.findIndex((p) => String(p.id) === String(record.id));
      if (idx >= 0) runtimeState.products[idx] = record;
      else runtimeState.products.unshift(record);

      if (isSupabaseConfigured(env)) {
        await supabaseAdminFetch(env, 'products?on_conflict=id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(buildSupabaseProductColumns(record)),
        });
      }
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
      ok: true,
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

    const record: Record<string, unknown> = {
      ...parsed.data,
      id,
      slug,
      faqEntries: sanitizeFaqEntries(parsed.data.faqEntries),
      updatedAt: new Date().toISOString(),
    };

    const existingIdx = runtimeState.products.findIndex((p) => String(p.id) === id);
    const previous = existingIdx >= 0 ? runtimeState.products[existingIdx] : null;
    if (existingIdx >= 0) {
      runtimeState.products[existingIdx] = record;
    } else {
      runtimeState.products.unshift(record);
    }

    await supabaseAdminFetch(env, 'products?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(buildSupabaseProductColumns(record)),
    });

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

    const sourceId = decodeURIComponent(
      pathname.slice('/api/admin/products/'.length, -'/duplicate'.length),
    ).trim();
    if (!sourceId) {
      return jsonError('Product ID is required.', 400, 'MISSING_PRODUCT_ID');
    }

    let source: Record<string, unknown> | null =
      getDevRuntimeCatalogPool().find((p) => String(p.id) === sourceId) || null;

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `products?id=eq.${encodeURIComponent(sourceId)}&select=*&limit=1`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        if (rows[0]) source = normalizeSupabaseProductRow(rows[0]);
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

    const clone: Record<string, unknown> = {
      ...source,
      id: newId,
      slug: newSlug,
      name: `${String(source.name)} (Copy)`.slice(0, 180),
      status: 'draft',
      variants,
      updatedAt: new Date().toISOString(),
    };

    runtimeState.products.unshift(clone);
    await supabaseAdminFetch(env, 'products?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(buildSupabaseProductColumns(clone)),
    });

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
    const productId = decodeURIComponent(pathname.slice('/api/admin/products/'.length)).trim();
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
      const previous = idx >= 0 ? runtimeState.products[idx] : null;
      const slug =
        sanitizeSlug(String(parsed.data.slug || parsed.data.name || productId)) || productId;

      const record: Record<string, unknown> = {
        ...parsed.data,
        id: productId,
        slug,
        faqEntries: sanitizeFaqEntries(parsed.data.faqEntries),
        updatedAt: new Date().toISOString(),
      };

      if (idx >= 0) {
        runtimeState.products[idx] = record;
      } else {
        runtimeState.products.unshift(record);
      }

      await supabaseAdminFetch(env, 'products?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(buildSupabaseProductColumns(record)),
      });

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
      runtimeState.products = runtimeState.products.filter((p) => String(p.id) !== productId);
      await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'DELETE',
      });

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
