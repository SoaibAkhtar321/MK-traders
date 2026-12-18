import { BUSINESS_CONFIG } from '../../src/config/business';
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
import {
  SAFE_FILTER_TOKEN_RE,
  buildPostgrestEqFilter,
  buildPostgrestOrIlikeFilter,
} from '../lib/postgrest';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  recordAuditLog,
  recordStockMovement,
  runtimeState,
  supabaseAdminFetch,
  type ManagedRoleAssignment,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';
import { sendLowStockAdminNotification } from './notifications';
import { revokeAdminPushSubscriptionsForUser } from './push';

const ALLOWED_CATEGORY_SLUGS = new Set([
  'rice',
  'honey',
  'spices-masala',
  'clothing',
  'copper-brass',
  'gate-hardware',
]);

const ALLOWED_AVAILABILITY = new Set(['in_stock', 'bulk_enquiry', 'out_of_stock']);
const ALLOWED_PRODUCT_STATUS = new Set(['draft', 'published', 'archived']);
const ALLOWED_ROLES = new Set(['customer', 'admin', 'super_admin']);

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

async function resolveLowStockAlertRecipient(env: Env): Promise<string> {
  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      'business_settings?id=eq.default&select=sales_email&limit=1',
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as { sales_email?: string }[];
      const email = rows[0]?.sales_email?.trim();
      if (email && !email.includes('example.com')) return email;
    }
  }
  const runtimeEmail =
    typeof runtimeState.businessSettings?.salesEmail === 'string'
      ? runtimeState.businessSettings.salesEmail.trim()
      : '';
  if (runtimeEmail && !runtimeEmail.includes('example.com')) return runtimeEmail;
  const fallback = BUSINESS_CONFIG.emailPlaceholder.trim();
  return fallback.includes('example.com') ? '' : fallback;
}

function getMergedInventoryPool(): Array<Record<string, unknown>> {
  const byId = new Map<string, Record<string, unknown>>();
  for (const seed of PRODUCTS) {
    byId.set(seed.id, {
      id: seed.id,
      name: seed.name,
      category: seed.category,
      categoryName: seed.categoryName,
      status: seed.status || 'published',
      availability: seed.availability,
      stockQuantity: seed.stockQuantity ?? null,
      lowStockThreshold: seed.lowStockThreshold ?? 10,
      variants: seed.variants,
      sku: seed.variants[0]?.sku || '',
      updatedAt: new Date().toISOString(),
    });
  }
  for (const prod of runtimeState.products) {
    const id = String(prod.id || '');
    if (!id || isRemovedSampleProduct(prod)) continue;
    const variants = Array.isArray(prod.variants) ? (prod.variants as Record<string, unknown>[]) : [];
    byId.set(id, {
      id,
      name: String(prod.name || id),
      category: String(prod.category || ''),
      categoryName: String(prod.categoryName || prod.category || ''),
      status: String(prod.status || 'published'),
      availability: String(prod.availability || 'in_stock'),
      stockQuantity: typeof prod.stockQuantity === 'number' ? prod.stockQuantity : null,
      lowStockThreshold: typeof prod.lowStockThreshold === 'number' ? prod.lowStockThreshold : 10,
      variants,
      sku: String(variants[0]?.sku || ''),
      updatedAt: String(prod.updatedAt || new Date().toISOString()),
    });
  }
  for (const [id, ov] of runtimeState.inventoryOverrides.entries()) {
    const cur = byId.get(id);
    if (cur) {
      byId.set(id, {
        ...cur,
        ...(ov.stockQuantity !== undefined ? { stockQuantity: ov.stockQuantity } : {}),
        ...(ov.lowStockThreshold !== undefined ? { lowStockThreshold: ov.lowStockThreshold } : {}),
        ...(ov.availability !== undefined ? { availability: ov.availability } : {}),
        ...(ov.status !== undefined ? { status: ov.status } : {}),
        updatedAt: String(ov.updatedAt || cur.updatedAt),
      });
    }
  }
  return Array.from(byId.values());
}

/**
 * Dedicated RBAC-protected Admin Domain Routes:
 *  - Categories management (`categories:write`) with SEO & FAQ fields
 *  - Inventory management (`inventory:write`) with atomic stock movements, reservations & bulk CSV import
 *  - Customer management (`customers:read` / `customers:manage`) with server-side pagination
 *  - Payment records (`payments:read`) with server-side pagination
 *  - Business settings (`settings:manage`)
 *  - Role governance (`roles:read` / `roles:manage` — `super_admin` ONLY for mutations)
 */
export async function handleAdminRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  if (!pathname.startsWith('/api/admin/')) {
    return null;
  }

  // =========================================================================
  // 1. CATEGORY MANAGEMENT (`categories:write`)
  // =========================================================================
  if (pathname === '/api/admin/categories' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'categories:write');
    if (!guard.authorized) return guard.response;

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'categories?select=*&order=sort_order.asc&limit=50',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const categories = await supaRes.json();
        return jsonResponse({ categories, source: 'supabase' });
      }
    }

    return jsonResponse({ categories: runtimeState.categories, source: 'worker-memory' });
  }

  if (
    pathname.startsWith('/api/admin/categories/') &&
    (request.method === 'PATCH' || request.method === 'PUT')
  ) {
    const guard = await requireAdmin(request, env, 'categories:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedSlug = safeDecodeURIComponent(pathname.slice('/api/admin/categories/'.length));
    if (decodedSlug === null) {
      return jsonError('Invalid category slug encoding.', 400, 'INVALID_CATEGORY_SLUG');
    }
    const slug = sanitizeSlug(decodedSlug.trim());
    if (!slug || !ALLOWED_CATEGORY_SLUGS.has(slug)) {
      return jsonError('Valid category slug is required.', 400, 'INVALID_CATEGORY_SLUG');
    }

    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;

    const name = typeof parsed.data.name === 'string' ? parsed.data.name.trim().slice(0, 120) : '';
    const shortName =
      typeof parsed.data.shortName === 'string' ? parsed.data.shortName.trim().slice(0, 80) : name;
    const tagline =
      typeof parsed.data.tagline === 'string' ? parsed.data.tagline.trim().slice(0, 240) : undefined;
    const description =
      typeof parsed.data.description === 'string'
        ? parsed.data.description.trim().slice(0, 1200)
        : undefined;
    const heroImage =
      typeof parsed.data.heroImage === 'string' ? parsed.data.heroImage.trim() : '';

    if (heroImage && !isSafeHttpOrMediaUrl(heroImage)) {
      return jsonError(
        'Category image URL must use https://, http://, or an approved relative path.',
        400,
        'INVALID_IMAGE_URL',
      );
    }

    const seoTitle =
      typeof parsed.data.seoTitle === 'string' ? parsed.data.seoTitle.trim().slice(0, 160) : undefined;
    const seoDescription =
      typeof parsed.data.seoDescription === 'string'
        ? parsed.data.seoDescription.trim().slice(0, 320)
        : undefined;
    const canonicalUrl =
      typeof parsed.data.canonicalUrl === 'string'
        ? parsed.data.canonicalUrl.trim().slice(0, 300)
        : undefined;
    const ogImage =
      typeof parsed.data.ogImage === 'string' ? parsed.data.ogImage.trim().slice(0, 400) : undefined;

    if (canonicalUrl && !isSafeHttpOrMediaUrl(canonicalUrl)) {
      return jsonError('Canonical URL must be a valid https:// URL or relative path.', 400, 'INVALID_CANONICAL_URL');
    }
    if (ogImage && !isSafeHttpOrMediaUrl(ogImage)) {
      return jsonError('OG image URL must be a valid https:// URL or relative path.', 400, 'INVALID_OG_IMAGE');
    }

    const faqEntries =
      parsed.data.faqEntries !== undefined ? sanitizeFaqEntries(parsed.data.faqEntries) : undefined;

    const subcategories = Array.isArray(parsed.data.subcategories)
      ? parsed.data.subcategories
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 80))
          .slice(0, 25)
      : undefined;

    const sortOrder =
      typeof parsed.data.sortOrder === 'number' && Number.isFinite(parsed.data.sortOrder)
        ? Math.max(0, Math.min(999, Math.round(parsed.data.sortOrder)))
        : undefined;
    const isActive = typeof parsed.data.isActive === 'boolean' ? parsed.data.isActive : undefined;

    const now = new Date().toISOString();
    const existingIdx = runtimeState.categories.findIndex((c) => String(c.slug) === slug);
    const prev = existingIdx >= 0 ? runtimeState.categories[existingIdx] : {};

    const updated: Record<string, unknown> = {
      ...prev,
      slug,
      ...(name ? { name } : {}),
      ...(shortName ? { shortName } : {}),
      ...(tagline !== undefined ? { tagline } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(heroImage ? { heroImage } : {}),
      ...(subcategories ? { subcategories } : {}),
      ...(sortOrder !== undefined ? { sortOrder } : {}),
      ...(isActive !== undefined ? { isActive } : {}),
      ...(seoTitle !== undefined ? { seoTitle } : {}),
      ...(seoDescription !== undefined ? { seoDescription } : {}),
      ...(canonicalUrl !== undefined ? { canonicalUrl } : {}),
      ...(ogImage !== undefined ? { ogImage } : {}),
      ...(faqEntries !== undefined ? { faqEntries } : {}),
      updatedAt: now,
    };

    if (isSupabaseConfigured(env)) {
      const catRes = await supabaseAdminFetch(env, 'categories?on_conflict=slug', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          slug,
          name: String(updated.name || slug),
          short_name: String(updated.shortName || updated.name || slug),
          tagline: String(updated.tagline || ''),
          description: String(updated.description || ''),
          subcategories: Array.isArray(updated.subcategories) ? updated.subcategories : [],
          image_url: updated.heroImage ? String(updated.heroImage) : null,
          sort_order: typeof updated.sortOrder === 'number' ? updated.sortOrder : 0,
          is_active: typeof updated.isActive === 'boolean' ? updated.isActive : true,
          seo_title: typeof updated.seoTitle === 'string' && updated.seoTitle ? updated.seoTitle : null,
          seo_description:
            typeof updated.seoDescription === 'string' && updated.seoDescription
              ? updated.seoDescription
              : null,
          canonical_url:
            typeof updated.canonicalUrl === 'string' && updated.canonicalUrl
              ? updated.canonicalUrl
              : null,
          og_image: typeof updated.ogImage === 'string' && updated.ogImage ? updated.ogImage : null,
          faq_entries: Array.isArray(updated.faqEntries) ? updated.faqEntries : [],
          updated_at: now,
        }),
      });
      if (!catRes || !catRes.ok) {
        const inspected = await inspectSupabaseError(
          'admin_category_upsert',
          catRes,
          'Failed to save category changes.',
        );
        return jsonError(inspected.safeMessage, 502, 'CATEGORY_PERSIST_FAILED');
      }
    }

    if (existingIdx >= 0) {
      runtimeState.categories[existingIdx] = updated;
    } else {
      runtimeState.categories.push(updated);
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'category_updated',
      entityType: 'category',
      entityId: slug,
      changes: {
        name: updated.name,
        sortOrder: updated.sortOrder,
        isActive: updated.isActive,
        seoUpdated: Boolean(seoTitle || seoDescription || canonicalUrl || ogImage || faqEntries),
      },
    });

    return jsonResponse({ ok: true, category: updated });
  }

  // =========================================================================
  // 2. INVENTORY MANAGEMENT (`inventory:write`)
  // =========================================================================
  if (pathname === '/api/admin/inventory' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const filter = (url.searchParams.get('filter') || 'all').trim().toLowerCase();

    let items: Array<Record<string, unknown>> = [];
    let source: 'supabase' | 'worker-memory' = 'worker-memory';

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'products?select=id,name,category_slug,status,availability,stock_quantity,low_stock_threshold,payload,updated_at&order=updated_at.desc&limit=1000',
        { method: 'GET' },
      );
      if ((!supaRes || !supaRes.ok) && isProductionEnv(env)) {
        return jsonError('Inventory database is temporarily unavailable.', 503, 'INVENTORY_UNAVAILABLE');
      }
      if (supaRes && supaRes.ok) {
        source = 'supabase';
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        items = rows.filter((r) => !isRemovedSampleProduct({
          id: r.id,
          slug: (r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>).slug : undefined),
        })).map((r) => {
          const payload = (r.payload && typeof r.payload === 'object' ? r.payload : {}) as Record<
            string,
            unknown
          >;
          const variants = Array.isArray(payload.variants)
            ? (payload.variants as Record<string, unknown>[])
            : [];
          return {
            id: String(r.id || payload.id || ''),
            name: String(r.name || payload.name || ''),
            category: String(r.category_slug || payload.category || ''),
            categoryName: String(payload.categoryName || r.category_slug || ''),
            status: String(r.status || payload.status || 'published'),
            availability: String(r.availability || payload.availability || 'in_stock'),
            stockQuantity:
              typeof r.stock_quantity === 'number'
                ? r.stock_quantity
                : typeof payload.stockQuantity === 'number'
                ? payload.stockQuantity
                : null,
            lowStockThreshold:
              typeof r.low_stock_threshold === 'number'
                ? r.low_stock_threshold
                : typeof payload.lowStockThreshold === 'number'
                ? payload.lowStockThreshold
                : 10,
            sku: String(variants[0]?.sku || ''),
            variantId: String(variants[0]?.id || ''),
            variantsCount: variants.length,
            updatedAt: String(r.updated_at || payload.updatedAt || ''),
          };
        });
      }
    }

    if (source === 'worker-memory') {
      items = getMergedInventoryPool();
    }

    const stats = {
      total: items.length,
      inStock: items.filter((p) => p.availability === 'in_stock').length,
      lowStock: items.filter((p) => {
        const qty = typeof p.stockQuantity === 'number' ? p.stockQuantity : null;
        const threshold = Number(p.lowStockThreshold ?? 10);
        return qty !== null && qty > 0 && qty <= threshold;
      }).length,
      outOfStock: items.filter((p) => p.availability === 'out_of_stock' || p.stockQuantity === 0)
        .length,
      draft: items.filter((p) => p.status === 'draft').length,
    };

    let filtered = items;
    if (filter === 'low') {
      filtered = filtered.filter((p) => {
        const qty = typeof p.stockQuantity === 'number' ? p.stockQuantity : null;
        const threshold = Number(p.lowStockThreshold ?? 10);
        return qty !== null && qty > 0 && qty <= threshold;
      });
    } else if (filter === 'out') {
      filtered = filtered.filter((p) => p.availability === 'out_of_stock' || p.stockQuantity === 0);
    } else if (filter === 'draft') {
      filtered = filtered.filter((p) => p.status === 'draft');
    }

    if (q) {
      const qLower = q.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          String(p.name || '').toLowerCase().includes(qLower) ||
          String(p.sku || '').toLowerCase().includes(qLower) ||
          String(p.id || '').toLowerCase().includes(qLower) ||
          String(p.categoryName || '').toLowerCase().includes(qLower),
      );
    }

    const sliced = filtered.slice(offset, offset + limit);
    return jsonResponse({
      inventory: sliced,
      stats,
      pagination: buildPaginationMeta(page, limit, filtered.length),
      source,
    });
  }

  // 2a. Stock Movement History (`inventory:write`)
  if (pathname === '/api/admin/inventory/movements' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset } = parsePaginationParams(url, 30, 100);
    const productId = (url.searchParams.get('productId') || '').trim();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (productId) {
        const eqFilter = buildPostgrestEqFilter('product_id', productId, {
          pattern: SAFE_FILTER_TOKEN_RE,
        });
        if (eqFilter) filters.push(eqFilter);
      }
      const query = [
        ...filters,
        'select=*',
        'order=created_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');
      const supaRes = await supabaseAdminFetch(env, `stock_movements?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        const movements = rows.map((r) => ({
          id: String(r.id),
          productId: String(r.product_id),
          variantId: r.variant_id ? String(r.variant_id) : null,
          sku: r.sku ? String(r.sku) : null,
          delta: Number(r.delta) || 0,
          previousQty: typeof r.previous_qty === 'number' ? r.previous_qty : null,
          newQty: typeof r.new_qty === 'number' ? r.new_qty : null,
          reason: String(r.reason || ''),
          referenceId: r.reference_id ? String(r.reference_id) : null,
          actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
          actorRole: String(r.actor_role || 'admin'),
          createdAt: String(r.created_at || ''),
        }));
        return jsonResponse({
          movements,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    const filtered = productId
      ? runtimeState.stockMovements.filter((m) => m.productId === productId)
      : runtimeState.stockMovements;
    return jsonResponse({
      movements: filtered.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, filtered.length),
      source: 'worker-memory',
    });
  }

  // 2b. Atomic Stock Adjustment with Reason & Low-Stock Notification (`inventory:write`)
  if (pathname === '/api/admin/inventory/adjust' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{
      productId?: unknown;
      variantId?: unknown;
      sku?: unknown;
      delta?: unknown;
      reason?: unknown;
      lowStockThreshold?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const productId = typeof parsed.data.productId === 'string' ? parsed.data.productId.trim() : '';
    const variantId = typeof parsed.data.variantId === 'string' ? parsed.data.variantId.trim() : null;
    const sku = typeof parsed.data.sku === 'string' ? parsed.data.sku.trim().slice(0, 80) : null;
    const delta = Number(parsed.data.delta);
    const reason = typeof parsed.data.reason === 'string' ? parsed.data.reason.trim().slice(0, 240) : '';

    if (!productId || productId.length > 100) {
      return jsonError('Valid productId is required.', 400, 'INVALID_PRODUCT_ID');
    }
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100_000) {
      return jsonError('delta must be a non-zero integer.', 400, 'INVALID_DELTA');
    }
    if (reason.length < 3) {
      return jsonError('Please provide an adjustment reason (min 3 characters).', 400, 'REASON_REQUIRED');
    }

    const thresholdOverride =
      parsed.data.lowStockThreshold !== undefined && parsed.data.lowStockThreshold !== null
        ? Number(parsed.data.lowStockThreshold)
        : undefined;
    if (
      thresholdOverride !== undefined &&
      (!Number.isInteger(thresholdOverride) || thresholdOverride < 0 || thresholdOverride > 100_000)
    ) {
      return jsonError('lowStockThreshold must be a non-negative integer.', 400, 'INVALID_THRESHOLD');
    }

    const now = new Date().toISOString();
    let previousQty: number | null = null;
    let newQty: number | null = null;
    let threshold = thresholdOverride ?? 10;
    let crossedLowStock = false;
    let productName = productId;

    if (isSupabaseConfigured(env)) {
      if (thresholdOverride !== undefined) {
        await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(productId)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ low_stock_threshold: thresholdOverride, updated_at: now }),
        });
      }

      const isUuid =
        typeof guard.actor.id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);

      const rpcRes = await supabaseAdminFetch(env, 'rpc/adjust_inventory_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_product_id: productId,
          p_variant_id: variantId,
          p_sku: sku,
          p_delta: delta,
          p_reason: reason,
          p_reference_id: null,
          p_actor_user_id: isUuid ? guard.actor.id : null,
          p_actor_role: guard.actor.role,
        }),
      });

      if (!rpcRes || !rpcRes.ok) {
        return jsonError('Failed to adjust inventory atomically.', 502, 'INVENTORY_RPC_FAILED');
      }

      const rows = (await rpcRes.json()) as Array<{
        ok?: boolean;
        previous_qty?: number | null;
        new_qty?: number | null;
        low_stock_threshold?: number;
        crossed_low_stock?: boolean;
        error_code?: string | null;
      }>;
      const result = rows[0];
      if (!result?.ok) {
        const code = result?.error_code || 'ADJUSTMENT_FAILED';
        return jsonError(
          code === 'INSUFFICIENT_STOCK'
            ? `Cannot reduce stock below 0 (current stock: ${result?.previous_qty ?? 0}).`
            : 'Product not found for inventory adjustment.',
          400,
          code,
        );
      }

      previousQty = result.previous_qty ?? 0;
      newQty = result.new_qty ?? 0;
      threshold = thresholdOverride ?? result.low_stock_threshold ?? 10;
      crossedLowStock = Boolean(result.crossed_low_stock);
    } else {
      const poolItem = getMergedInventoryPool().find((p) => String(p.id) === productId);
      if (!poolItem) {
        return jsonError('Product not found.', 404, 'PRODUCT_NOT_FOUND');
      }
      productName = String(poolItem.name || productId);
      previousQty = typeof poolItem.stockQuantity === 'number' ? poolItem.stockQuantity : 0;
      newQty = previousQty + delta;
      if (newQty < 0) {
        return jsonError(
          `Cannot reduce stock below 0 (current stock: ${previousQty}).`,
          400,
          'INSUFFICIENT_STOCK',
        );
      }
      threshold = thresholdOverride ?? Number(poolItem.lowStockThreshold ?? 10);
      crossedLowStock = previousQty > threshold && newQty <= threshold;

      const availability =
        newQty === 0
          ? 'out_of_stock'
          : poolItem.availability === 'out_of_stock' && newQty > 0
          ? 'in_stock'
          : String(poolItem.availability || 'in_stock');

      runtimeState.inventoryOverrides.set(productId, {
        ...(runtimeState.inventoryOverrides.get(productId) || {}),
        productId,
        stockQuantity: newQty,
        lowStockThreshold: threshold,
        availability,
        updatedAt: now,
      });

      const prodIdx = runtimeState.products.findIndex((p) => String(p.id) === productId);
      if (prodIdx >= 0) {
        runtimeState.products[prodIdx] = {
          ...runtimeState.products[prodIdx],
          stockQuantity: newQty,
          lowStockThreshold: threshold,
          availability,
          updatedAt: now,
        };
      }

      await recordStockMovement(env, {
        productId,
        variantId,
        sku,
        delta,
        previousQty,
        newQty,
        reason,
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
      });
    }

    let lowStockAlertSent = false;
    if (crossedLowStock && newQty !== null) {
      const recipient = await resolveLowStockAlertRecipient(env);
      if (recipient) {
        const alertRes = await sendLowStockAdminNotification(env, recipient, {
          productId,
          productName,
          sku,
          newQuantity: newQty,
          threshold,
          reason,
        });
        lowStockAlertSent = alertRes.sent;
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'inventory_adjusted',
      entityType: 'inventory',
      entityId: productId,
      changes: { delta, previousQty, newQty, threshold, reason, lowStockAlertSent },
    });

    return jsonResponse({
      ok: true,
      productId,
      previousQty,
      newQty,
      lowStockThreshold: threshold,
      crossedLowStock,
      lowStockAlertSent,
    });
  }

  // 2c. Bulk Stock Update via CSV with Validation Preview (`inventory:write`)
  if (pathname === '/api/admin/inventory/bulk-import' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<{ csvText?: unknown; dryRun?: unknown }>(
      request,
      1024 * 1024,
    );
    if (!parsed.ok) return parsed.response;

    const csvText = typeof parsed.data.csvText === 'string' ? parsed.data.csvText : '';
    const dryRun = parsed.data.dryRun !== false;
    if (!csvText.trim()) {
      return jsonError('CSV content is required.', 400, 'EMPTY_CSV');
    }

    const { rows, truncated } = parseCsvText(csvText, 300);
    if (rows.length === 0) {
      return jsonError('CSV contains no rows.', 400, 'NO_CSV_ROWS');
    }

    // Load current stock snapshot by product_id and SKU for exact delta computation
    const currentById = new Map<
      string,
      { id: string; name: string; sku: string; stockQuantity: number; lowStockThreshold: number }
    >();
    const idBySku = new Map<string, string>();

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        'products?select=id,name,stock_quantity,low_stock_threshold,payload&limit=1000',
        { method: 'GET' },
      );
      if (res && res.ok) {
        const dbRows = (await res.json()) as Record<string, unknown>[];
        for (const r of dbRows) {
          const payload = (r.payload || {}) as Record<string, unknown>;
          const variants = Array.isArray(payload.variants)
            ? (payload.variants as Record<string, unknown>[])
            : [];
          const sku = String(variants[0]?.sku || '').trim();
          const id = String(r.id);
          currentById.set(id, {
            id,
            name: String(r.name || id),
            sku,
            stockQuantity: typeof r.stock_quantity === 'number' ? r.stock_quantity : 0,
            lowStockThreshold: typeof r.low_stock_threshold === 'number' ? r.low_stock_threshold : 10,
          });
          if (sku) idBySku.set(sku.toUpperCase(), id);
        }
      }
    } else {
      for (const item of getMergedInventoryPool()) {
        const id = String(item.id);
        const sku = String(item.sku || '').trim();
        currentById.set(id, {
          id,
          name: String(item.name || id),
          sku,
          stockQuantity: typeof item.stockQuantity === 'number' ? item.stockQuantity : 0,
          lowStockThreshold: Number(item.lowStockThreshold ?? 10),
        });
        if (sku) idBySku.set(sku.toUpperCase(), id);
      }
    }

    const validOps: Array<{
      row: number;
      productId: string;
      productName: string;
      sku: string;
      previousQty: number;
      delta: number;
      newQty: number;
      lowStockThreshold?: number;
      reason: string;
    }> = [];
    const errors: Array<{ row: number; message: string }> = [];

    rows.forEach((row, index) => {
      const rowNum = index + 2;
      const rawId = (row.product_id || row.id || '').trim();
      const rawSku = (row.sku || row.primary_sku || '').trim();
      const resolvedId = rawId || (rawSku ? idBySku.get(rawSku.toUpperCase()) || '' : '');
      const current = resolvedId ? currentById.get(resolvedId) : undefined;

      if (!current) {
        errors.push({
          row: rowNum,
          message: `Product not found for product_id="${rawId}" / sku="${rawSku}".`,
        });
        return;
      }

      const rawStockQty = row.stock_quantity ?? row.stock_qty ?? '';
      const rawDelta = row.delta ?? '';
      let delta = 0;

      if (rawDelta !== '') {
        const d = Number(rawDelta);
        if (!Number.isInteger(d) || Math.abs(d) > 100_000) {
          errors.push({ row: rowNum, message: `Invalid delta "${rawDelta}".` });
          return;
        }
        delta = d;
      } else if (rawStockQty !== '') {
        const target = Number(rawStockQty);
        if (!Number.isInteger(target) || target < 0 || target > 1_000_000) {
          errors.push({ row: rowNum, message: `Invalid stock_quantity "${rawStockQty}".` });
          return;
        }
        delta = target - current.stockQuantity;
      } else {
        errors.push({
          row: rowNum,
          message: 'Provide either stock_quantity or delta column.',
        });
        return;
      }

      const nextQty = current.stockQuantity + delta;
      if (nextQty < 0) {
        errors.push({
          row: rowNum,
          message: `Resulting stock (${nextQty}) cannot be negative for ${current.name}.`,
        });
        return;
      }

      const rawThresh = row.low_stock_threshold ?? '';
      let lowStockThreshold: number | undefined;
      if (rawThresh !== '') {
        const t = Number(rawThresh);
        if (!Number.isInteger(t) || t < 0 || t > 100_000) {
          errors.push({ row: rowNum, message: `Invalid low_stock_threshold "${rawThresh}".` });
          return;
        }
        lowStockThreshold = t;
      }

      validOps.push({
        row: rowNum,
        productId: current.id,
        productName: current.name,
        sku: current.sku,
        previousQty: current.stockQuantity,
        delta,
        newQty: nextQty,
        lowStockThreshold,
        reason: (row.reason || 'Bulk CSV stock update').trim().slice(0, 200),
      });
    });

    if (dryRun) {
      return jsonResponse({
        ok: true,
        dryRun: true,
        totalRows: rows.length,
        truncated,
        validCount: validOps.length,
        errorCount: errors.length,
        errors: errors.slice(0, 50),
        preview: validOps.slice(0, 30),
      });
    }

    if (validOps.length === 0) {
      return jsonError('No valid inventory rows to apply.', 400, 'NO_VALID_ROWS');
    }

    const now = new Date().toISOString();
    const isUuid =
      typeof guard.actor.id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);
    let appliedCount = 0;

    for (const op of validOps) {
      if (isSupabaseConfigured(env)) {
        if (op.lowStockThreshold !== undefined) {
          await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(op.productId)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ low_stock_threshold: op.lowStockThreshold, updated_at: now }),
          });
        }
        if (op.delta !== 0) {
          const rpcRes = await supabaseAdminFetch(env, 'rpc/adjust_inventory_atomic', {
            method: 'POST',
            body: JSON.stringify({
              p_product_id: op.productId,
              p_variant_id: null,
              p_sku: op.sku || null,
              p_delta: op.delta,
              p_reason: op.reason,
              p_reference_id: 'csv-bulk',
              p_actor_user_id: isUuid ? guard.actor.id : null,
              p_actor_role: guard.actor.role,
            }),
          });
          if (rpcRes && rpcRes.ok) appliedCount += 1;
        } else {
          appliedCount += 1;
        }
      } else {
        runtimeState.inventoryOverrides.set(op.productId, {
          ...(runtimeState.inventoryOverrides.get(op.productId) || {}),
          productId: op.productId,
          stockQuantity: op.newQty,
          ...(op.lowStockThreshold !== undefined
            ? { lowStockThreshold: op.lowStockThreshold }
            : {}),
          availability: op.newQty === 0 ? 'out_of_stock' : 'in_stock',
          updatedAt: now,
        });
        if (op.delta !== 0) {
          await recordStockMovement(env, {
            productId: op.productId,
            sku: op.sku || null,
            delta: op.delta,
            previousQty: op.previousQty,
            newQty: op.newQty,
            reason: op.reason,
            referenceId: 'csv-bulk',
            actorUserId: guard.actor.id,
            actorRole: guard.actor.role,
          });
        }
        appliedCount += 1;
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'inventory_bulk_imported',
      entityType: 'inventory',
      entityId: `csv:${appliedCount}`,
      changes: { appliedCount, errorCount: errors.length },
    });

    return jsonResponse({
      ok: true,
      dryRun: false,
      appliedCount,
      errorCount: errors.length,
      errors: errors.slice(0, 20),
    });
  }

  // 2d. Release Expired Pending-Payment Stock Reservations (`inventory:write`)
  if (pathname === '/api/admin/inventory/release-expired' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    let releasedCount = 0;
    if (isSupabaseConfigured(env)) {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/release_expired_stock_reservations', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (rpcRes && rpcRes.ok) {
        const val = await rpcRes.json();
        releasedCount = typeof val === 'number' ? val : 0;
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'stock_reservations_released',
      entityType: 'inventory',
      entityId: 'expired_reservations',
      changes: { releasedCount },
    });

    return jsonResponse({ ok: true, releasedCount });
  }

  // 2e. Direct Inventory Field Update (`PATCH /api/admin/inventory/:productId`)
  if (pathname.startsWith('/api/admin/inventory/') && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedProductId = safeDecodeURIComponent(pathname.slice('/api/admin/inventory/'.length));
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId || productId.length > 100) {
      return jsonError('Valid product ID is required.', 400, 'INVALID_PRODUCT_ID');
    }

    const parsed = await parseJsonBody<{
      variantId?: unknown;
      stockQuantity?: unknown;
      lowStockThreshold?: unknown;
      availability?: unknown;
      status?: unknown;
      reason?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const changes: Record<string, unknown> = {};
    const prevRecord = runtimeState.inventoryOverrides.get(productId) || {};

    if (parsed.data.stockQuantity !== undefined && parsed.data.stockQuantity !== null) {
      const qty = Number(parsed.data.stockQuantity);
      if (!Number.isInteger(qty) || qty < 0 || qty > 1_000_000) {
        return jsonError('stockQuantity must be a non-negative integer.', 400, 'INVALID_STOCK_QTY');
      }
      changes.previousStockQuantity = prevRecord.stockQuantity ?? null;
      changes.stockQuantity = qty;
    }

    if (parsed.data.lowStockThreshold !== undefined && parsed.data.lowStockThreshold !== null) {
      const threshold = Number(parsed.data.lowStockThreshold);
      if (!Number.isInteger(threshold) || threshold < 0 || threshold > 100_000) {
        return jsonError('lowStockThreshold must be a non-negative integer.', 400, 'INVALID_THRESHOLD');
      }
      changes.lowStockThreshold = threshold;
    }

    if (typeof parsed.data.availability === 'string') {
      if (!ALLOWED_AVAILABILITY.has(parsed.data.availability)) {
        return jsonError('Invalid availability status.', 400, 'INVALID_AVAILABILITY');
      }
      changes.availability = parsed.data.availability;
    }

    if (typeof parsed.data.status === 'string') {
      if (!ALLOWED_PRODUCT_STATUS.has(parsed.data.status)) {
        return jsonError('Invalid product publish status.', 400, 'INVALID_PRODUCT_STATUS');
      }
      changes.status = parsed.data.status;
    }

    if (Object.keys(changes).length === 0) {
      return jsonError('At least one inventory field is required.', 400, 'NO_CHANGES');
    }

    const now = new Date().toISOString();
    const updated = {
      ...prevRecord,
      productId,
      ...changes,
      updatedAt: now,
    };
    runtimeState.inventoryOverrides.set(productId, updated);

    const prodIdx = runtimeState.products.findIndex((p) => String(p.id) === productId);
    if (prodIdx >= 0) {
      runtimeState.products[prodIdx] = {
        ...runtimeState.products[prodIdx],
        ...(changes.stockQuantity !== undefined ? { stockQuantity: changes.stockQuantity } : {}),
        ...(changes.lowStockThreshold !== undefined
          ? { lowStockThreshold: changes.lowStockThreshold }
          : {}),
        ...(changes.availability !== undefined ? { availability: changes.availability } : {}),
        ...(changes.status !== undefined ? { status: changes.status } : {}),
        updatedAt: now,
      };
    }

    if (isSupabaseConfigured(env)) {
      if (typeof parsed.data.variantId === 'string' && parsed.data.variantId.trim()) {
        const invRes = await supabaseAdminFetch(env, 'inventory', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            variant_id: parsed.data.variantId.trim().slice(0, 100),
            ...(typeof changes.stockQuantity === 'number'
              ? { quantity_available: changes.stockQuantity }
              : {}),
            ...(typeof changes.lowStockThreshold === 'number'
              ? { low_stock_threshold: changes.lowStockThreshold }
              : {}),
            updated_at: now,
          }),
        });
        if (!invRes || !invRes.ok) {
          const inspected = await inspectSupabaseError(
            'admin_inventory_variant_patch',
            invRes,
            'Failed to update variant inventory record.',
          );
          return jsonError(inspected.safeMessage, 502, 'INVENTORY_PERSIST_FAILED');
        }
      }

      const productPatch: Record<string, unknown> = { updated_at: now };
      if (changes.availability) productPatch.availability = changes.availability;
      if (changes.status) productPatch.status = changes.status;
      if (typeof changes.stockQuantity === 'number') productPatch.stock_quantity = changes.stockQuantity;
      if (typeof changes.lowStockThreshold === 'number') {
        productPatch.low_stock_threshold = changes.lowStockThreshold;
      }

      const prodRes = await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(productPatch),
      });
      if (!prodRes || !prodRes.ok) {
        const inspected = await inspectSupabaseError(
          'admin_inventory_product_patch',
          prodRes,
          'Failed to update product inventory record.',
        );
        return jsonError(inspected.safeMessage, 502, 'INVENTORY_PERSIST_FAILED');
      }
    }

    if (typeof changes.stockQuantity === 'number') {
      const prevQty =
        typeof changes.previousStockQuantity === 'number' ? changes.previousStockQuantity : 0;
      const delta = changes.stockQuantity - prevQty;
      if (delta !== 0) {
        await recordStockMovement(env, {
          productId,
          variantId: typeof parsed.data.variantId === 'string' ? parsed.data.variantId : null,
          delta,
          previousQty: prevQty,
          newQty: changes.stockQuantity,
          reason:
            typeof parsed.data.reason === 'string' && parsed.data.reason.trim()
              ? parsed.data.reason.trim().slice(0, 200)
              : 'Direct stock update',
          actorUserId: guard.actor.id,
          actorRole: guard.actor.role,
        });
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'inventory_updated',
      entityType: 'inventory',
      entityId: productId,
      changes,
    });

    return jsonResponse({ ok: true, inventory: updated });
  }

  // =========================================================================
  // 3. CUSTOMER MANAGEMENT (`customers:read` / `customers:manage`)
  // =========================================================================
  if (pathname === '/api/admin/customers' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'customers:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const accountType = (url.searchParams.get('accountType') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (accountType === 'retail' || accountType === 'business') {
        filters.push(`account_type=eq.${accountType}`);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(
          ['full_name', 'email', 'phone', 'company_name'],
          q,
        );
        if (orFilter) filters.push(orFilter);
      }

      const query = [
        ...filters,
        'select=id,full_name,email,phone,company_name,gstin,account_type,created_at,updated_at',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `profiles?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        return jsonResponse({
          customers: rows,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let profiles = Array.from(runtimeState.customerProfiles.values());
    if (accountType === 'retail' || accountType === 'business') {
      profiles = profiles.filter((p) => String(p.accountType || 'retail') === accountType);
    }
    if (q) {
      const qLower = q.toLowerCase();
      profiles = profiles.filter(
        (p) =>
          String(p.fullName || '').toLowerCase().includes(qLower) ||
          String(p.email || '').toLowerCase().includes(qLower) ||
          String(p.phone || '').toLowerCase().includes(qLower) ||
          String(p.companyName || '').toLowerCase().includes(qLower),
      );
    }
    return jsonResponse({
      customers: profiles.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, profiles.length),
      source: 'worker-memory',
    });
  }

  if (pathname.startsWith('/api/admin/customers/') && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'customers:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedCustomerId = safeDecodeURIComponent(pathname.slice('/api/admin/customers/'.length));
    const customerId = decodedCustomerId ? decodedCustomerId.trim() : '';
    if (!customerId || customerId.length > 100) {
      return jsonError('Valid customer ID is required.', 400, 'INVALID_CUSTOMER_ID');
    }

    const parsed = await parseJsonBody<{
      accountType?: unknown;
      companyName?: unknown;
      gstin?: unknown;
      role?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    if (parsed.data.role !== undefined) {
      return jsonError(
        'User roles cannot be modified through customer management. Use Role Governance (super_admin required).',
        403,
        'ROLE_CHANGE_FORBIDDEN_HERE',
      );
    }

    const patch: Record<string, unknown> = {};
    if (typeof parsed.data.accountType === 'string') {
      if (parsed.data.accountType !== 'retail' && parsed.data.accountType !== 'business') {
        return jsonError('accountType must be "retail" or "business".', 400, 'INVALID_ACCOUNT_TYPE');
      }
      patch.account_type = parsed.data.accountType;
    }
    if (typeof parsed.data.companyName === 'string') {
      patch.company_name = parsed.data.companyName.trim().slice(0, 120) || null;
    }
    if (typeof parsed.data.gstin === 'string') {
      patch.gstin = parsed.data.gstin.trim().toUpperCase().slice(0, 20) || null;
    }

    if (Object.keys(patch).length === 0) {
      return jsonError('No valid customer fields provided.', 400, 'NO_CHANGES');
    }

    const now = new Date().toISOString();
    if (isSupabaseConfigured(env)) {
      const patchRes = await supabaseAdminFetch(env, `profiles?id=eq.${encodeURIComponent(customerId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ ...patch, updated_at: now }),
      });
      if (!patchRes || !patchRes.ok) {
        const inspected = await inspectSupabaseError(
          'admin_customer_patch',
          patchRes,
          'Failed to update customer profile.',
        );
        return jsonError(inspected.safeMessage, 502, 'CUSTOMER_PERSIST_FAILED');
      }
    }

    const existing = runtimeState.customerProfiles.get(customerId);
    if (existing) {
      runtimeState.customerProfiles.set(customerId, {
        ...existing,
        ...(patch.account_type ? { accountType: patch.account_type } : {}),
        ...(patch.company_name !== undefined ? { companyName: patch.company_name } : {}),
        ...(patch.gstin !== undefined ? { gstin: patch.gstin } : {}),
        updatedAt: now,
      });
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'customer_account_updated',
      entityType: 'customer',
      entityId: customerId,
      changes: {
        updatedFields: Object.keys(patch),
        ...(patch.account_type ? { accountType: patch.account_type } : {}),
      },
    });

    return jsonResponse({ ok: true, customerId, updatedFields: Object.keys(patch) });
  }

  // =========================================================================
  // 4. PAYMENT RECORDS (`payments:read`)
  // =========================================================================
  if (pathname === '/api/admin/payments' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const status = (url.searchParams.get('status') || '').trim().toLowerCase();
    const provider = (url.searchParams.get('provider') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (status) {
        const statusEq = buildPostgrestEqFilter('status', status, {
          pattern: SAFE_FILTER_TOKEN_RE,
        });
        if (statusEq) filters.push(statusEq);
      }
      if (provider) {
        const providerEq = buildPostgrestEqFilter('provider', provider, {
          pattern: SAFE_FILTER_TOKEN_RE,
        });
        if (providerEq) filters.push(providerEq);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(
          ['order_number', 'gateway_order_id', 'gateway_payment_id'],
          q,
        );
        if (orFilter) filters.push(orFilter);
      }

      const query = [
        ...filters,
        'select=id,order_id,order_number,attempt_number,provider,gateway_order_id,gateway_payment_id,amount_subunits,currency,provider_currency,settlement_currency,settlement_amount_subunits,refunded_amount_subunits,refund_status,status,failure_code,failure_reason,card_network,three_ds_status,reconciliation_status,dispute_status,verified_at,captured_at,failed_at,refunded_at,created_at,updated_at',
        'order=created_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `payments?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        const payments = rows.map((r) => ({
          id: String(r.id || ''),
          orderId: r.order_id ? String(r.order_id) : null,
          orderNumber: String(r.order_number || ''),
          attemptNumber: Number(r.attempt_number || 1),
          provider: String(r.provider || ''),
          gatewayOrderId: r.gateway_order_id ? String(r.gateway_order_id) : null,
          gatewayPaymentId: r.gateway_payment_id ? String(r.gateway_payment_id) : null,
          amountSubunits: Number(r.amount_subunits || 0),
          currency: String(r.currency || r.provider_currency || 'INR'),
          providerCurrency: String(r.provider_currency || r.currency || 'INR'),
          settlementCurrency: String(r.settlement_currency || 'INR'),
          settlementAmountSubunits:
            typeof r.settlement_amount_subunits === 'number' ? r.settlement_amount_subunits : null,
          refundedAmountSubunits: Number(r.refunded_amount_subunits || 0),
          refundStatus: String(r.refund_status || 'none'),
          status: String(r.status || 'pending'),
          failureCode: r.failure_code ? String(r.failure_code) : null,
          failureReason: r.failure_reason ? String(r.failure_reason) : null,
          cardNetwork: r.card_network ? String(r.card_network) : null,
          threeDsStatus: r.three_ds_status ? String(r.three_ds_status) : null,
          reconciliationStatus: String(r.reconciliation_status || 'pending'),
          disputeStatus: String(r.dispute_status || 'none'),
          verifiedAt: r.verified_at ? String(r.verified_at) : null,
          capturedAt: r.captured_at ? String(r.captured_at) : null,
          failedAt: r.failed_at ? String(r.failed_at) : null,
          refundedAt: r.refunded_at ? String(r.refunded_at) : null,
          createdAt: r.created_at ? String(r.created_at) : null,
          updatedAt: r.updated_at ? String(r.updated_at) : null,
        }));
        return jsonResponse({
          payments,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let payments: Array<Record<string, unknown>> =
      runtimeState.paymentLedger.length > 0
        ? runtimeState.paymentLedger.map((entry) => ({
            id: entry.id,
            orderId: entry.orderId,
            orderNumber: entry.orderNumber,
            attemptNumber: entry.attemptNumber,
            provider: entry.provider,
            gatewayOrderId: entry.gatewayOrderId,
            gatewayPaymentId: entry.gatewayPaymentId,
            amountSubunits: entry.amountSubunits,
            currency: entry.currency,
            providerCurrency: entry.currency,
            settlementCurrency: 'INR',
            settlementAmountSubunits: null,
            refundedAmountSubunits: entry.refundedAmountSubunits,
            refundStatus: entry.refundStatus,
            status: entry.status,
            failureCode: entry.failureCode,
            failureReason: entry.failureReason,
            cardNetwork: null,
            threeDsStatus: null,
            reconciliationStatus: entry.status === 'captured' ? 'matched' : 'pending',
            disputeStatus: 'none',
            verifiedAt: entry.verifiedAt,
            capturedAt: entry.capturedAt,
            failedAt: entry.failedAt,
            refundedAt: entry.refundedAt,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
          }))
        : runtimeState.orders.map((order) => ({
            id: String(order.id || order.orderNumber || ''),
            orderId: order.id ? String(order.id) : null,
            orderNumber: String(order.orderNumber || ''),
            attemptNumber: 1,
            provider: String(order.paymentProvider || order.paymentMethod || 'cod'),
            gatewayOrderId: order.gatewayOrderId ? String(order.gatewayOrderId) : null,
            gatewayPaymentId: order.gatewayPaymentId ? String(order.gatewayPaymentId) : null,
            amountSubunits: Number(order.providerAmountSubunits ?? Math.round((Number(order.totalINR) || 0) * 100)),
            currency: String(order.providerCurrency || order.currency || 'INR'),
            providerCurrency: String(order.providerCurrency || order.currency || 'INR'),
            settlementCurrency: String(order.settlementCurrency || 'INR'),
            settlementAmountSubunits:
              typeof order.settlementAmountSubunits === 'number'
                ? order.settlementAmountSubunits
                : Math.round((Number(order.totalINR) || 0) * 100),
            refundedAmountSubunits: Number(order.refundedSubunits ?? order.refundedAmountSubunits ?? 0),
            refundStatus:
              order.paymentStatus === 'refunded'
                ? 'fully_refunded'
                : order.paymentStatus === 'partially_refunded'
                ? 'partially_refunded'
                : 'none',
            status: String(order.paymentStatus || 'pending'),
            failureCode: null,
            failureReason: null,
            cardNetwork: null,
            threeDsStatus: null,
            reconciliationStatus: order.paymentStatus === 'paid' ? 'matched' : 'pending',
            disputeStatus: String(order.disputeStatus || 'none'),
            verifiedAt: null,
            capturedAt: null,
            failedAt: null,
            refundedAt: null,
            createdAt: order.createdAt ? String(order.createdAt) : null,
            updatedAt: order.updatedAt ? String(order.updatedAt) : null,
          }));

    if (status) payments = payments.filter((p) => String(p.status) === status);
    if (provider) payments = payments.filter((p) => String(p.provider) === provider);
    if (q) {
      const qLower = q.toLowerCase();
      payments = payments.filter(
        (p) =>
          String(p.orderNumber || '').toLowerCase().includes(qLower) ||
          String(p.gatewayOrderId || '').toLowerCase().includes(qLower) ||
          String(p.gatewayPaymentId || '').toLowerCase().includes(qLower),
      );
    }

    return jsonResponse({
      payments: payments.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, payments.length),
      source: 'worker-memory',
    });
  }

  // 4b. PAYMENT DISPUTES LEDGER (`payments:read`)
  if (pathname === '/api/admin/disputes' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset } = parsePaginationParams(url, 25, 100);
    const status = (url.searchParams.get('status') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (status) {
        const statusEq = buildPostgrestEqFilter('status', status, {
          pattern: SAFE_FILTER_TOKEN_RE,
        });
        if (statusEq) filters.push(statusEq);
      }
      const query = [
        ...filters,
        'select=id,order_id,order_number,provider,provider_dispute_id,gateway_payment_id,amount_subunits,currency,reason_code,status,evidence_due_at,created_at,updated_at',
        'order=created_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `payment_disputes?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        const disputes = rows.map((r) => ({
          id: String(r.id || ''),
          orderId: r.order_id ? String(r.order_id) : null,
          orderNumber: r.order_number ? String(r.order_number) : null,
          provider: String(r.provider || ''),
          providerDisputeId: String(r.provider_dispute_id || ''),
          gatewayPaymentId: r.gateway_payment_id ? String(r.gateway_payment_id) : null,
          amountSubunits: Number(r.amount_subunits || 0),
          currency: String(r.currency || 'INR'),
          reasonCode: r.reason_code ? String(r.reason_code) : null,
          status: String(r.status || 'open'),
          evidenceDueAt: r.evidence_due_at ? String(r.evidence_due_at) : null,
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || ''),
        }));
        return jsonResponse({
          disputes,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let disputes = runtimeState.paymentDisputes;
    if (status) {
      disputes = disputes.filter((d) => String(d.status).toLowerCase() === status);
    }
    return jsonResponse({
      disputes: disputes.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, disputes.length),
      source: 'worker-memory',
    });
  }

  // =========================================================================
  // 5. BUSINESS SETTINGS (`settings:manage`)
  // =========================================================================
  if (pathname === '/api/admin/settings' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'settings:manage');
    if (!guard.authorized) return guard.response;

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'business_settings?id=eq.default&select=*&limit=1',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        if (rows[0]) {
          return jsonResponse({ settings: rows[0], source: 'supabase' });
        }
      }
    }

    return jsonResponse({
      settings: runtimeState.businessSettings,
      source: 'worker-memory',
    });
  }

  if (pathname === '/api/admin/settings' && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'settings:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;

    const cleanString = (val: unknown, maxLen: number): string | undefined =>
      typeof val === 'string' ? val.trim().slice(0, maxLen) : undefined;

    const brandName = cleanString(parsed.data.brandName, 100);
    const phoneNumber = cleanString(parsed.data.phoneNumber, 40);
    const whatsappNumber = cleanString(parsed.data.whatsappNumber, 40);
    const salesEmail = cleanString(parsed.data.salesEmail, 120);
    const exportEmail = cleanString(parsed.data.exportEmail, 120);
    const address = cleanString(parsed.data.address, 300);
    const businessHours = cleanString(parsed.data.businessHours, 160);
    const showroomLabel = cleanString(parsed.data.showroomLabel, 120);

    const showroomLatitude =
      typeof parsed.data.showroomLatitude === 'number' &&
      Number.isFinite(parsed.data.showroomLatitude) &&
      parsed.data.showroomLatitude >= -90 &&
      parsed.data.showroomLatitude <= 90
        ? parsed.data.showroomLatitude
        : undefined;
    const showroomLongitude =
      typeof parsed.data.showroomLongitude === 'number' &&
      Number.isFinite(parsed.data.showroomLongitude) &&
      parsed.data.showroomLongitude >= -180 &&
      parsed.data.showroomLongitude <= 180
        ? parsed.data.showroomLongitude
        : undefined;

    const freeShippingThresholdINR =
      typeof parsed.data.freeShippingThresholdINR === 'number' &&
      Number.isFinite(parsed.data.freeShippingThresholdINR) &&
      parsed.data.freeShippingThresholdINR >= 0
        ? Math.round(parsed.data.freeShippingThresholdINR)
        : undefined;
    const standardShippingINR =
      typeof parsed.data.standardShippingINR === 'number' &&
      Number.isFinite(parsed.data.standardShippingINR) &&
      parsed.data.standardShippingINR >= 0
        ? Math.round(parsed.data.standardShippingINR)
        : undefined;
    const expressShippingINR =
      typeof parsed.data.expressShippingINR === 'number' &&
      Number.isFinite(parsed.data.expressShippingINR) &&
      parsed.data.expressShippingINR >= 0
        ? Math.round(parsed.data.expressShippingINR)
        : undefined;
    const gstPercent =
      typeof parsed.data.gstPercent === 'number' &&
      Number.isFinite(parsed.data.gstPercent) &&
      parsed.data.gstPercent >= 0 &&
      parsed.data.gstPercent <= 28
        ? parsed.data.gstPercent
        : undefined;

    const now = new Date().toISOString();
    const updated: Record<string, unknown> = {
      ...(runtimeState.businessSettings || {}),
      ...(brandName !== undefined ? { brandName } : {}),
      ...(phoneNumber !== undefined ? { phoneNumber } : {}),
      ...(whatsappNumber !== undefined ? { whatsappNumber } : {}),
      ...(salesEmail !== undefined ? { salesEmail } : {}),
      ...(exportEmail !== undefined ? { exportEmail } : {}),
      ...(address !== undefined ? { address } : {}),
      ...(businessHours !== undefined ? { businessHours } : {}),
      ...(showroomLabel !== undefined ? { showroomLabel } : {}),
      ...(showroomLatitude !== undefined ? { showroomLatitude } : {}),
      ...(showroomLongitude !== undefined ? { showroomLongitude } : {}),
      ...(freeShippingThresholdINR !== undefined ? { freeShippingThresholdINR } : {}),
      ...(standardShippingINR !== undefined ? { standardShippingINR } : {}),
      ...(expressShippingINR !== undefined ? { expressShippingINR } : {}),
      ...(gstPercent !== undefined ? { gstPercent } : {}),
      updatedAt: now,
    };

    runtimeState.businessSettings = updated;

    if (isSupabaseConfigured(env)) {
      const settingsRes = await supabaseAdminFetch(env, 'business_settings', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: 'default',
          brand_name: String(updated.brandName || BUSINESS_CONFIG.brandName),
          phone_number: String(updated.phoneNumber || BUSINESS_CONFIG.phonePlaceholder),
          whatsapp_number: String(updated.whatsappNumber || BUSINESS_CONFIG.whatsappPlaceholder),
          sales_email: String(updated.salesEmail || BUSINESS_CONFIG.emailPlaceholder),
          export_email: String(updated.exportEmail || BUSINESS_CONFIG.exportEmailPlaceholder),
          address: String(updated.address || ''),
          business_hours: String(updated.businessHours || ''),
          showroom_label: String(updated.showroomLabel || BUSINESS_CONFIG.showroom.label),
          showroom_latitude:
            typeof updated.showroomLatitude === 'number'
              ? updated.showroomLatitude
              : BUSINESS_CONFIG.showroom.latitude,
          showroom_longitude:
            typeof updated.showroomLongitude === 'number'
              ? updated.showroomLongitude
              : BUSINESS_CONFIG.showroom.longitude,
          shipping_config: {
            freeThresholdINR: updated.freeShippingThresholdINR,
            standardRateINR: updated.standardShippingINR,
            expressRateINR: updated.expressShippingINR,
          },
          tax_config: {
            gstPercent: updated.gstPercent,
          },
          updated_at: now,
        }),
      });
      if (!settingsRes || !settingsRes.ok) {
        const inspected = await inspectSupabaseError(
          'admin_business_settings_patch',
          settingsRes,
          'Failed to save business settings.',
        );
        return jsonError(inspected.safeMessage, 502, 'SETTINGS_PERSIST_FAILED');
      }
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'business_settings_updated',
      entityType: 'settings',
      entityId: 'business_settings',
      changes: {
        updatedFields: Object.keys(parsed.data).filter((k) => parsed.data[k] !== undefined),
        freeShippingThresholdINR,
        standardShippingINR,
        expressShippingINR,
        gstPercent,
      },
    });

    return jsonResponse({ ok: true, settings: updated });
  }

  // =========================================================================
  // 6. ROLE GOVERNANCE (`roles:read` for admin view, `roles:manage` = SUPER_ADMIN ONLY)
  // =========================================================================
  if (pathname === '/api/admin/roles' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'roles:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);

    if (isSupabaseConfigured(env)) {
      const rolesRes = await supabaseAdminFetch(
        env,
        `user_roles?select=user_id,role,assigned_by,created_at&order=created_at.desc&limit=${limit}&offset=${offset}`,
        { method: 'GET', headers: { Prefer: 'count=exact' } },
      );
      if (rolesRes && rolesRes.ok) {
        const roleRows = (await rolesRes.json()) as {
          user_id: string;
          role: 'customer' | 'admin' | 'super_admin';
          assigned_by?: string | null;
          created_at: string;
        }[];
        const total = parseContentRangeTotal(rolesRes.headers.get('content-range'), roleRows.length);

        const profilesRes = await supabaseAdminFetch(
          env,
          'profiles?select=id,email,full_name&limit=500',
          { method: 'GET' },
        );
        const profileMap = new Map<string, { email: string; fullName: string }>();
        if (profilesRes && profilesRes.ok) {
          const profiles = (await profilesRes.json()) as {
            id: string;
            email?: string;
            full_name?: string;
          }[];
          for (const p of profiles) {
            profileMap.set(p.id, {
              email: p.email || '',
              fullName: p.full_name || '',
            });
          }
        }

        let assignments: ManagedRoleAssignment[] = roleRows.map((row) => ({
          userId: row.user_id,
          email: profileMap.get(row.user_id)?.email || '',
          fullName: profileMap.get(row.user_id)?.fullName || '',
          role: row.role,
          assignedBy: row.assigned_by || null,
          createdAt: row.created_at,
        }));

        if (q) {
          const qLower = q.toLowerCase();
          assignments = assignments.filter(
            (a) =>
              a.email.toLowerCase().includes(qLower) ||
              a.fullName.toLowerCase().includes(qLower) ||
              a.role.toLowerCase().includes(qLower),
          );
        }

        return jsonResponse({
          roles: assignments,
          pagination: buildPaginationMeta(page, limit, total),
          canManageRoles: guard.actor.role === 'super_admin',
          source: 'supabase',
        });
      }
    }

    let roles = runtimeState.roleAssignments;
    if (q) {
      const qLower = q.toLowerCase();
      roles = roles.filter(
        (a) =>
          a.email.toLowerCase().includes(qLower) ||
          a.fullName.toLowerCase().includes(qLower) ||
          a.role.toLowerCase().includes(qLower),
      );
    }

    return jsonResponse({
      roles: roles.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, roles.length),
      canManageRoles: guard.actor.role === 'super_admin',
      source: 'worker-memory',
    });
  }

  if (pathname === '/api/admin/roles' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'roles:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'admin_roles_write',
      limit: 20,
      windowSeconds: 300,
      identifier: guard.actor.id || 'admin',
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<{
      email?: unknown;
      userId?: unknown;
      role?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const role = typeof parsed.data.role === 'string' ? parsed.data.role.trim() : '';
    if (!ALLOWED_ROLES.has(role)) {
      return jsonError('Role must be one of: customer, admin, super_admin.', 400, 'INVALID_ROLE');
    }

    const email = typeof parsed.data.email === 'string' ? parsed.data.email.trim().toLowerCase() : '';
    let targetUserId = typeof parsed.data.userId === 'string' ? parsed.data.userId.trim() : '';
    let targetFullName = '';

    if (!targetUserId && !email) {
      return jsonError('Target user email or userId is required.', 400, 'MISSING_TARGET_USER');
    }

    if (isSupabaseConfigured(env)) {
      if (!targetUserId && email) {
        const lookup = await supabaseAdminFetch(
          env,
          `profiles?email=eq.${encodeURIComponent(email)}&select=id,email,full_name&limit=1`,
          { method: 'GET' },
        );
        if (lookup && lookup.ok) {
          const rows = (await lookup.json()) as { id: string; email?: string; full_name?: string }[];
          if (rows[0]?.id) {
            targetUserId = rows[0].id;
            targetFullName = rows[0].full_name || '';
          }
        }
      }

      if (!targetUserId) {
        return jsonError(
          'No registered Supabase account found with that email. The user must register first.',
          404,
          'USER_NOT_FOUND',
        );
      }

      if (role === 'customer' && guard.actor.id && guard.actor.id === targetUserId) {
        return jsonError(
          'You cannot demote your own super_admin account from the active session.',
          400,
          'SELF_DEMOTION_BLOCKED',
        );
      }

      if (role === 'customer') {
        // Must delete elevated roles in Supabase so demoted users do not retain admin access
        const delRes = await supabaseAdminFetch(
          env,
          `user_roles?user_id=eq.${encodeURIComponent(targetUserId)}&role=in.(admin,super_admin)`,
          { method: 'DELETE' },
        );
        if (!delRes || !delRes.ok) {
          return jsonError(
            'Could not remove elevated roles for this user (the database protects the last remaining super_admin).',
            400,
            'ROLE_REVOKE_REJECTED',
          );
        }
      }

      const upsertRes = await supabaseAdminFetch(env, 'user_roles?on_conflict=user_id,role', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: targetUserId,
          role,
          ...(guard.actor.id ? { assigned_by: guard.actor.id } : {}),
        }),
      });

      if (!upsertRes || !upsertRes.ok) {
        return jsonError('Failed to persist role assignment in Supabase.', 502, 'ROLE_PERSIST_FAILED');
      }
    } else {
      if (!targetUserId) {
        targetUserId = `local_${email.replace(/[^a-z0-9]/g, '_')}`;
      }
      if (role === 'customer' && guard.actor.id && guard.actor.id === targetUserId) {
        return jsonError(
          'You cannot demote your own super_admin account from the active session.',
          400,
          'SELF_DEMOTION_BLOCKED',
        );
      }
    }

    const assignment: ManagedRoleAssignment = {
      userId: targetUserId,
      email,
      fullName: targetFullName,
      role: role as 'customer' | 'admin' | 'super_admin',
      assignedBy: guard.actor.id,
      createdAt: new Date().toISOString(),
    };

    if (role === 'customer') {
      runtimeState.roleAssignments = runtimeState.roleAssignments.filter(
        (r) => !(r.userId === targetUserId && (r.role === 'admin' || r.role === 'super_admin')),
      );
      await revokeAdminPushSubscriptionsForUser(env, targetUserId, 'Role changed to customer');
    } else {
      runtimeState.revokedAdminUserIds.delete(targetUserId);
    }

    const existingIdx = runtimeState.roleAssignments.findIndex(
      (r) => r.userId === targetUserId && r.role === role,
    );
    if (existingIdx < 0) {
      runtimeState.roleAssignments.unshift(assignment);
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'role_assigned',
      entityType: 'role',
      entityId: targetUserId,
      changes: { assignedRole: role },
    });

    return jsonResponse({ ok: true, assignment }, 201);
  }

  if (pathname.startsWith('/api/admin/roles/') && request.method === 'DELETE') {
    const guard = await requireAdmin(request, env, 'roles:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'admin_roles_write',
      limit: 20,
      windowSeconds: 300,
      identifier: guard.actor.id || 'admin',
      identifierLimit: 20,
    });
    if (rateLimited) return rateLimited;

    const decodedTargetUserId = safeDecodeURIComponent(pathname.slice('/api/admin/roles/'.length));
    const targetUserId = decodedTargetUserId ? decodedTargetUserId.trim() : '';
    const url = new URL(request.url);
    const roleToRevoke = (url.searchParams.get('role') || 'admin').trim();

    if (!targetUserId) {
      return jsonError('Target userId is required.', 400, 'MISSING_USER_ID');
    }
    if (roleToRevoke !== 'admin' && roleToRevoke !== 'super_admin') {
      return jsonError('Only admin or super_admin elevated roles can be revoked.', 400, 'INVALID_REVOKE_ROLE');
    }

    if (roleToRevoke === 'super_admin' && guard.actor.id && guard.actor.id === targetUserId) {
      return jsonError(
        'You cannot revoke your own super_admin role from the active session.',
        400,
        'SELF_DEMOTION_BLOCKED',
      );
    }

    let hasRemainingElevatedRole = false;
    if (isSupabaseConfigured(env)) {
      const delRes = await supabaseAdminFetch(
        env,
        `user_roles?user_id=eq.${encodeURIComponent(targetUserId)}&role=eq.${encodeURIComponent(roleToRevoke)}`,
        { method: 'DELETE' },
      );
      if (!delRes || !delRes.ok) {
        return jsonError(
          'Could not revoke role (the database protects the last remaining super_admin).',
          400,
          'ROLE_REVOKE_REJECTED',
        );
      }
      const remRes = await supabaseAdminFetch(
        env,
        `user_roles?user_id=eq.${encodeURIComponent(targetUserId)}&role=in.(admin,super_admin)&select=role&limit=1`,
        { method: 'GET' },
      );
      if (remRes && remRes.ok) {
        const remRows = (await remRes.json()) as { role?: string }[];
        hasRemainingElevatedRole = remRows.length > 0;
      }
    }

    runtimeState.roleAssignments = runtimeState.roleAssignments.filter(
      (r) => !(r.userId === targetUserId && r.role === roleToRevoke),
    );
    if (!isSupabaseConfigured(env)) {
      hasRemainingElevatedRole = runtimeState.roleAssignments.some(
        (r) => r.userId === targetUserId && (r.role === 'admin' || r.role === 'super_admin'),
      );
    }

    if (!hasRemainingElevatedRole) {
      await revokeAdminPushSubscriptionsForUser(
        env,
        targetUserId,
        `Admin role revoked (${roleToRevoke})`,
      );
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'role_revoked',
      entityType: 'role',
      entityId: targetUserId,
      changes: { revokedRole: roleToRevoke },
    });

    return jsonResponse({ ok: true, userId: targetUserId, revokedRole: roleToRevoke });
  }

  return null;
}
