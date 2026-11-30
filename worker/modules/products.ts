import { isSafeHttpOrMediaUrl, jsonError, jsonResponse, parseJsonBody, sanitizeSlug } from '../lib/http';
import { recordAuditLog, runtimeState, supabaseAdminFetch } from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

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

function validateProductPayload(body: Record<string, unknown>): string | null {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 180) {
    return 'Product name is required (max 180 characters).';
  }
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const validCategories = new Set([
    'rice',
    'honey',
    'spices-masala',
    'clothing',
    'copper-brass',
    'gate-hardware',
  ]);
  if (!validCategories.has(category)) {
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
      const src = typeof (img as Record<string, unknown>)?.src === 'string'
        ? String((img as Record<string, unknown>).src)
        : '';
      if (src && !isSafeHttpOrMediaUrl(src)) {
        return 'Product image URLs must use https://, http://, or approved relative paths.';
      }
    }
  }
  return null;
}

export async function handleProductRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // Public catalog list (returns ONLY published products)
  if (pathname === '/api/products' && request.method === 'GET') {
    const supaRes = await supabaseAdminFetch(
      env,
      'products?status=eq.published&select=*&order=updated_at.desc&limit=200',
      { method: 'GET' },
    );
    if (supaRes && supaRes.ok) {
      const rows = await supaRes.json();
      return jsonResponse({ products: rows, source: 'supabase' });
    }
    const published = runtimeState.products.filter(
      (p) => !p.status || p.status === 'published',
    );
    return jsonResponse({ products: published, source: 'worker-memory' });
  }

  // Admin list ALL products including draft & archived (`products:write`)
  if (pathname === '/api/admin/products' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const supaRes = await supabaseAdminFetch(
      env,
      'products?select=*&order=updated_at.desc&limit=250',
      { method: 'GET' },
    );
    if (supaRes && supaRes.ok) {
      const rows = await supaRes.json();
      return jsonResponse({ products: rows, source: 'supabase' });
    }
    return jsonResponse({ products: runtimeState.products, source: 'worker-memory' });
  }

  // Admin create product (`products:write`)
  if (pathname === '/api/admin/products' && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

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
      updatedAt: new Date().toISOString(),
    };

    const existingIdx = runtimeState.products.findIndex((p) => String(p.id) === id);
    const previous = existingIdx >= 0 ? runtimeState.products[existingIdx] : null;
    if (existingIdx >= 0) {
      runtimeState.products[existingIdx] = record;
    } else {
      runtimeState.products.unshift(record);
    }

    await supabaseAdminFetch(env, 'products', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        id,
        slug,
        name: record.name,
        category_slug: record.category,
        status: record.status || 'published',
        availability: record.availability || 'in_stock',
        payload: record,
        updated_at: record.updatedAt,
      }),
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

  // Admin update / delete product by ID (`products:write`)
  if (pathname.startsWith('/api/admin/products/')) {
    const productId = decodeURIComponent(pathname.slice('/api/admin/products/'.length)).trim();
    if (!productId) {
      return jsonError('Product ID is required.', 400, 'MISSING_PRODUCT_ID');
    }

    if (request.method === 'PUT' || request.method === 'PATCH') {
      const guard = await requireAdmin(request, env, 'products:write');
      if (!guard.authorized) return guard.response;

      const parsed = await parseJsonBody<Record<string, unknown>>(request);
      if (!parsed.ok) return parsed.response;

      const validationError = validateProductPayload(parsed.data);
      if (validationError) {
        return jsonError(validationError, 400, 'INVALID_PRODUCT');
      }

      const idx = runtimeState.products.findIndex((p) => String(p.id) === productId);
      const previous = idx >= 0 ? runtimeState.products[idx] : null;

      const record: Record<string, unknown> = {
        ...parsed.data,
        id: productId,
        updatedAt: new Date().toISOString(),
      };

      if (idx >= 0) {
        runtimeState.products[idx] = record;
      } else {
        runtimeState.products.unshift(record);
      }

      await supabaseAdminFetch(
        env,
        `products?id=eq.${encodeURIComponent(productId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({
            name: record.name,
            category_slug: record.category,
            status: record.status || 'published',
            availability: record.availability || 'in_stock',
            payload: record,
            updated_at: record.updatedAt,
          }),
        },
      );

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

      const existing = runtimeState.products.find((p) => String(p.id) === productId);
      runtimeState.products = runtimeState.products.filter((p) => String(p.id) !== productId);
      await supabaseAdminFetch(
        env,
        `products?id=eq.${encodeURIComponent(productId)}`,
        { method: 'DELETE' },
      );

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
