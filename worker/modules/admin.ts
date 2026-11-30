import { isSafeHttpOrMediaUrl, jsonError, jsonResponse, parseJsonBody, sanitizeSlug } from '../lib/http';
import {
  isSupabaseConfigured,
  recordAuditLog,
  runtimeState,
  supabaseAdminFetch,
  type ManagedRoleAssignment,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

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

/**
 * Dedicated RBAC-protected Admin Domain Routes:
 *  - Categories management (`categories:write`)
 *  - Inventory management (`inventory:write`)
 *  - Customer management (`customers:read` / `customers:manage`)
 *  - Payment records (`payments:read`)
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

  if (pathname.startsWith('/api/admin/categories/') && (request.method === 'PATCH' || request.method === 'PUT')) {
    const guard = await requireAdmin(request, env, 'categories:write');
    if (!guard.authorized) return guard.response;

    const rawSlug = decodeURIComponent(pathname.slice('/api/admin/categories/'.length)).trim();
    const slug = sanitizeSlug(rawSlug);
    if (!slug || !ALLOWED_CATEGORY_SLUGS.has(slug)) {
      return jsonError('Valid category slug is required.', 400, 'INVALID_CATEGORY_SLUG');
    }

    const parsed = await parseJsonBody<Record<string, unknown>>(request);
    if (!parsed.ok) return parsed.response;

    const name = typeof parsed.data.name === 'string' ? parsed.data.name.trim().slice(0, 120) : '';
    const shortName =
      typeof parsed.data.shortName === 'string' ? parsed.data.shortName.trim().slice(0, 80) : name;
    const tagline =
      typeof parsed.data.tagline === 'string' ? parsed.data.tagline.trim().slice(0, 240) : '';
    const description =
      typeof parsed.data.description === 'string' ? parsed.data.description.trim().slice(0, 1200) : '';
    const heroImage =
      typeof parsed.data.heroImage === 'string' ? parsed.data.heroImage.trim() : '';

    if (heroImage && !isSafeHttpOrMediaUrl(heroImage)) {
      return jsonError(
        'Category image URL must use https://, http://, or an approved relative path.',
        400,
        'INVALID_IMAGE_URL',
      );
    }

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
      updatedAt: now,
    };

    if (existingIdx >= 0) {
      runtimeState.categories[existingIdx] = updated;
    } else {
      runtimeState.categories.push(updated);
    }

    await supabaseAdminFetch(env, 'categories', {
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
        updated_at: now,
      }),
    });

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

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'inventory?select=variant_id,quantity_available,low_stock_threshold,track_inventory,updated_at&limit=500',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = await supaRes.json();
        return jsonResponse({ inventory: rows, source: 'supabase' });
      }
    }

    return jsonResponse({
      inventory: Array.from(runtimeState.inventoryOverrides.values()),
      source: 'worker-memory',
    });
  }

  if (pathname.startsWith('/api/admin/inventory/') && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'inventory:write');
    if (!guard.authorized) return guard.response;

    const productId = decodeURIComponent(pathname.slice('/api/admin/inventory/'.length)).trim();
    if (!productId || productId.length > 100) {
      return jsonError('Valid product ID is required.', 400, 'INVALID_PRODUCT_ID');
    }

    const parsed = await parseJsonBody<{
      variantId?: unknown;
      stockQuantity?: unknown;
      lowStockThreshold?: unknown;
      availability?: unknown;
      status?: unknown;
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

    // Sync managed runtime product if present
    const prodIdx = runtimeState.products.findIndex((p) => String(p.id) === productId);
    if (prodIdx >= 0) {
      runtimeState.products[prodIdx] = {
        ...runtimeState.products[prodIdx],
        ...(changes.stockQuantity !== undefined ? { stockQuantity: changes.stockQuantity } : {}),
        ...(changes.lowStockThreshold !== undefined ? { lowStockThreshold: changes.lowStockThreshold } : {}),
        ...(changes.availability !== undefined ? { availability: changes.availability } : {}),
        ...(changes.status !== undefined ? { status: changes.status } : {}),
        updatedAt: now,
      };
    }

    // Sync to Supabase inventory/products tables when configured
    if (typeof parsed.data.variantId === 'string' && parsed.data.variantId.trim()) {
      await supabaseAdminFetch(env, 'inventory', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          variant_id: parsed.data.variantId.trim().slice(0, 100),
          ...(typeof changes.stockQuantity === 'number' ? { quantity_available: changes.stockQuantity } : {}),
          ...(typeof changes.lowStockThreshold === 'number'
            ? { low_stock_threshold: changes.lowStockThreshold }
            : {}),
          updated_at: now,
        }),
      });
    }

    if (changes.availability || changes.status) {
      await supabaseAdminFetch(env, `products?id=eq.${encodeURIComponent(productId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          ...(changes.availability ? { availability: changes.availability } : {}),
          ...(changes.status ? { status: changes.status } : {}),
          updated_at: now,
        }),
      });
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

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'profiles?select=id,full_name,email,phone,company_name,gstin,account_type,created_at,updated_at&order=updated_at.desc&limit=250',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as Record<string, unknown>[];
        return jsonResponse({ customers: rows, source: 'supabase' });
      }
    }

    const profiles = Array.from(runtimeState.customerProfiles.values());
    return jsonResponse({ customers: profiles, source: 'worker-memory' });
  }

  if (pathname.startsWith('/api/admin/customers/') && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'customers:manage');
    if (!guard.authorized) return guard.response;

    const customerId = decodeURIComponent(pathname.slice('/api/admin/customers/'.length)).trim();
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

    // Never allow role escalation through customer profile updates — roles require `/api/admin/roles` + `super_admin`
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
      await supabaseAdminFetch(env, `profiles?id=eq.${encodeURIComponent(customerId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ ...patch, updated_at: now }),
      });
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

    // Log ONLY non-sensitive metadata (never log raw email/phone PII unnecessarily)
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

    if (isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        'payments?select=id,order_id,provider,gateway_order_id,gateway_payment_id,amount_subunits,currency,status,verified_at,created_at,updated_at&order=created_at.desc&limit=250',
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const payments = await supaRes.json();
        return jsonResponse({ payments, source: 'supabase' });
      }
    }

    // Derive safe payment summaries from runtime orders (never exposing raw secrets/tokens)
    const payments = runtimeState.orders.map((order) => ({
      orderNumber: order.orderNumber,
      provider: order.paymentProvider || order.paymentMethod || 'cod',
      paymentMethod: order.paymentMethod || 'cod',
      paymentStatus: order.paymentStatus || 'pending',
      transactionRef: order.transactionRef || null,
      currency: order.currency || 'INR',
      totalINR: order.totalINR || 0,
      createdAt: order.createdAt || null,
      updatedAt: order.updatedAt || null,
    }));

    return jsonResponse({ payments, source: 'worker-memory' });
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
      ...(freeShippingThresholdINR !== undefined ? { freeShippingThresholdINR } : {}),
      ...(standardShippingINR !== undefined ? { standardShippingINR } : {}),
      ...(expressShippingINR !== undefined ? { expressShippingINR } : {}),
      ...(gstPercent !== undefined ? { gstPercent } : {}),
      updatedAt: now,
    };

    runtimeState.businessSettings = updated;

    await supabaseAdminFetch(env, 'business_settings', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        id: 'default',
        brand_name: String(updated.brandName || 'MK Traders'),
        phone_number: String(updated.phoneNumber || ''),
        whatsapp_number: String(updated.whatsappNumber || ''),
        sales_email: String(updated.salesEmail || ''),
        export_email: String(updated.exportEmail || ''),
        address: String(updated.address || ''),
        business_hours: String(updated.businessHours || ''),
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

    if (isSupabaseConfigured(env)) {
      const rolesRes = await supabaseAdminFetch(
        env,
        'user_roles?select=user_id,role,assigned_by,created_at&order=created_at.desc&limit=200',
        { method: 'GET' },
      );
      if (rolesRes && rolesRes.ok) {
        const roleRows = (await rolesRes.json()) as {
          user_id: string;
          role: 'customer' | 'admin' | 'super_admin';
          assigned_by?: string | null;
          created_at: string;
        }[];

        const profilesRes = await supabaseAdminFetch(
          env,
          'profiles?select=id,email,full_name&limit=250',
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

        const assignments: ManagedRoleAssignment[] = roleRows.map((row) => ({
          userId: row.user_id,
          email: profileMap.get(row.user_id)?.email || '',
          fullName: profileMap.get(row.user_id)?.fullName || '',
          role: row.role,
          assignedBy: row.assigned_by || null,
          createdAt: row.created_at,
        }));

        return jsonResponse({
          roles: assignments,
          canManageRoles: guard.actor.role === 'super_admin',
          source: 'supabase',
        });
      }
    }

    return jsonResponse({
      roles: runtimeState.roleAssignments,
      canManageRoles: guard.actor.role === 'super_admin',
      source: 'worker-memory',
    });
  }

  if (pathname === '/api/admin/roles' && request.method === 'POST') {
    // STRICTLY SUPER_ADMIN ONLY — regular admins receive 403 INSUFFICIENT_PERMISSIONS
    const guard = await requireAdmin(request, env, 'roles:manage');
    if (!guard.authorized) return guard.response;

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
      // Look up registered profile in Supabase by email if userId wasn't passed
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

      const upsertRes = await supabaseAdminFetch(env, 'user_roles', {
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
    }

    const assignment: ManagedRoleAssignment = {
      userId: targetUserId,
      email,
      fullName: targetFullName,
      role: role as 'customer' | 'admin' | 'super_admin',
      assignedBy: guard.actor.id,
      createdAt: new Date().toISOString(),
    };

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
    // STRICTLY SUPER_ADMIN ONLY — regular admins receive 403 INSUFFICIENT_PERMISSIONS
    const guard = await requireAdmin(request, env, 'roles:manage');
    if (!guard.authorized) return guard.response;

    const targetUserId = decodeURIComponent(pathname.slice('/api/admin/roles/'.length)).trim();
    const url = new URL(request.url);
    const roleToRevoke = (url.searchParams.get('role') || 'admin').trim();

    if (!targetUserId) {
      return jsonError('Target userId is required.', 400, 'MISSING_USER_ID');
    }
    if (roleToRevoke !== 'admin' && roleToRevoke !== 'super_admin') {
      return jsonError('Only admin or super_admin elevated roles can be revoked.', 400, 'INVALID_REVOKE_ROLE');
    }

    // Prevent self-lockout for super_admin
    if (roleToRevoke === 'super_admin' && guard.actor.id && guard.actor.id === targetUserId) {
      return jsonError(
        'You cannot revoke your own super_admin role from the active session.',
        400,
        'SELF_DEMOTION_BLOCKED',
      );
    }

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
    }

    runtimeState.roleAssignments = runtimeState.roleAssignments.filter(
      (r) => !(r.userId === targetUserId && r.role === roleToRevoke),
    );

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
