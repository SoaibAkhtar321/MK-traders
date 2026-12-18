import {
  LEGAL_POLICY_VERSION,
  VALID_CONSENT_SOURCES,
  type ConsentSource,
} from '../../src/config/legal';
import { PRODUCTS } from '../../src/data/products';
import { isRemovedSampleProduct } from '../../src/data/removedSampleProducts';
import type { Product } from '../../src/types/store';
import { randomInt } from '../lib/crypto';
import { assertProductionPersistence } from '../lib/env';
import {
  buildPaginationMeta,
  isValidEmail,
  jsonError,
  jsonResponse,
  parseContentRangeTotal,
  parseJsonBody,
  parsePaginationParams,
  safeDecodeURIComponent,
} from '../lib/http';
import { buildPostgrestOrIlikeFilter } from '../lib/postgrest';
import { enforceRateLimit } from '../lib/rateLimit';
import {
  isSupabaseConfigured,
  recordAuditLog,
  recordCustomerConsent,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import { verifyTurnstileToken } from '../lib/turnstile';
import type { EnquiryStatusValue, Env } from '../types';
import { requireAdmin, verifySupabaseCustomerJwt } from './auth';
import { dispatchAdminAlertPush } from './push';

const VALID_ENQUIRY_STATUSES = new Set<EnquiryStatusValue>([
  'new',
  'contacted',
  'quoted',
  'closed',
]);

const VALID_ENQUIRY_TYPES = new Set(['general', 'wholesale', 'international']);

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function findCatalogProduct(productId?: string, productSlug?: string): Product | null {
  const runtimeCatalog = runtimeState.products as unknown as Product[];
  const pool = [...runtimeCatalog, ...PRODUCTS].filter((p) => !isRemovedSampleProduct(p));
  if (productId) {
    const byId = pool.find((p) => p && String(p.id) === productId);
    if (byId) return byId;
  }
  if (productSlug) {
    const bySlug = pool.find((p) => p && String(p.slug) === productSlug);
    if (bySlug) return bySlug;
  }
  return null;
}

async function syncEnquiryToSupabase(env: Env, enquiry: Record<string, unknown>): Promise<boolean> {
  if (!isSupabaseConfigured(env)) return true;

  // Primary table defined in migrations 0001 + 0004: `bulk_enquiries`
  const primaryRes = await supabaseAdminFetch(env, 'bulk_enquiries?on_conflict=reference_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      reference_id: enquiry.referenceId,
      product_id: enquiry.productId || null,
      product_slug: enquiry.productSlug || null,
      product_name: enquiry.productName || null,
      category_slug: enquiry.categorySlug || null,
      variant_label: enquiry.variantLabel || null,
      enquiry_type: enquiry.type || 'wholesale',
      customer_name: enquiry.customerName || '',
      phone: enquiry.phone || '',
      email: enquiry.email || '',
      company: enquiry.company || null,
      requested_quantity: enquiry.requestedQuantity || null,
      packaging_requirement: enquiry.packagingRequirement || null,
      message: enquiry.message || '',
      user_id: enquiry.userId || null,
      status: enquiry.status || 'new',
      admin_notes: enquiry.adminNotes || null,
      payload: enquiry,
      updated_at: String(enquiry.updatedAt || new Date().toISOString()),
    }),
  });

  if (primaryRes && primaryRes.ok) return true;

  // Backward compatibility if an older environment uses `enquiries`
  const fallbackRes = await supabaseAdminFetch(env, 'enquiries', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      reference_id: enquiry.referenceId,
      status: enquiry.status || 'new',
      customer_name: enquiry.customerName || '',
      email: enquiry.email || '',
      phone: enquiry.phone || '',
      payload: enquiry,
      updated_at: String(enquiry.updatedAt || new Date().toISOString()),
    }),
  });

  return Boolean(fallbackRes && fallbackRes.ok);
}

export async function handleEnquiryRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // Security: NEVER expose private customer enquiries on any public GET endpoint
  if (pathname === '/api/enquiries' && request.method === 'GET') {
    return jsonError(
      'Private enquiry records are restricted to authorized store administrators.',
      403,
      'ENQUIRIES_PRIVATE',
    );
  }

  // 1. Public bulk / wholesale / export / product enquiry submission (strictly validated)
  if (pathname === '/api/enquiries' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const parsed = await parseJsonBody<Record<string, unknown>>(request, 65_536);
    if (!parsed.ok) return parsed.response;

    const body = parsed.data;
    const nested =
      body.payload && typeof body.payload === 'object'
        ? (body.payload as Record<string, unknown>)
        : {};

    const rawType = String(body.type || nested.type || 'wholesale').trim().toLowerCase();
    const enquiryType = VALID_ENQUIRY_TYPES.has(rawType) ? rawType : 'wholesale';

    const customerName = String(body.customerName || body.name || nested.name || '')
      .trim()
      .slice(0, 140);
    const phone = String(body.phone || nested.phone || '')
      .trim()
      .slice(0, 40);
    const email = String(body.email || nested.email || '')
      .trim()
      .slice(0, 160);

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'enquiry_submit',
      limit: 8,
      windowSeconds: 600,
      identifier: email || normalizePhoneDigits(phone) || null,
      identifierLimit: 5,
    });
    if (rateLimited) return rateLimited;

    const turnstile = await verifyTurnstileToken(
      request,
      env,
      body.turnstileToken ?? nested.turnstileToken,
    );
    if (!turnstile.ok) return turnstile.response;

    const company = String(body.company || nested.company || '')
      .trim()
      .slice(0, 140);
    const country = String(body.country || nested.country || 'India')
      .trim()
      .slice(0, 80);
    const requestedQuantity = String(
      body.requestedQuantity || body.estimatedQuantity || nested.estimatedQuantity || '',
    )
      .trim()
      .slice(0, 160);
    const packagingRequirement = String(
      body.packagingRequirement || body.packagingPreference || nested.packagingPreference || '',
    )
      .trim()
      .slice(0, 200);
    const message = String(body.message || nested.message || '')
      .trim()
      .slice(0, 2000);

    const rawProductId = String(body.productId || nested.productId || '')
      .trim()
      .slice(0, 120);
    const rawProductSlug = String(body.productSlug || nested.productSlug || '')
      .trim()
      .slice(0, 160);
    const rawProductName = String(body.productName || nested.productName || '')
      .trim()
      .slice(0, 200);
    const rawCategorySlug = String(body.categorySlug || body.categoryInterest || nested.categoryInterest || '')
      .trim()
      .slice(0, 80);
    const variantLabel = String(body.variantLabel || nested.variantLabel || '')
      .trim()
      .slice(0, 120);

    const fieldErrors: Record<string, string> = {};

    if (customerName.length < 2) {
      fieldErrors.customerName = 'Please enter your full name (at least 2 characters).';
    }

    const phoneDigits = normalizePhoneDigits(phone);
    if (!phone || phoneDigits.length < 7 || phoneDigits.length > 15) {
      fieldErrors.phone = 'Please enter a valid mobile or WhatsApp phone number (7–15 digits).';
    }

    if (email && !isValidEmail(email)) {
      fieldErrors.email = 'Please enter a valid email address or leave email blank.';
    }

    if (enquiryType !== 'general' && requestedQuantity.length < 1) {
      fieldErrors.requestedQuantity = 'Please specify your requested bulk quantity or volume.';
    }

    if (enquiryType === 'general' && message.length < 5) {
      fieldErrors.message = 'Please enter a short message describing your enquiry.';
    }

    if (Object.keys(fieldErrors).length > 0) {
      return jsonResponse(
        {
          error: Object.values(fieldErrors)[0],
          code: 'VALIDATION_ERROR',
          fieldErrors,
        },
        400,
      );
    }

    // Associate with authoritative product catalog entry when productId/slug is provided
    const matchedProduct = findCatalogProduct(rawProductId || undefined, rawProductSlug || undefined);
    const productId = matchedProduct ? matchedProduct.id : rawProductId || null;
    const productSlug = matchedProduct ? matchedProduct.slug : rawProductSlug || null;
    const productName = matchedProduct ? matchedProduct.name : rawProductName || null;
    const categorySlug = matchedProduct ? matchedProduct.category : rawCategorySlug || null;

    // Attach verified customer userId if logged in (NEVER trust body.userId)
    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);

    const now = new Date().toISOString();
    const prefix =
      enquiryType === 'international'
        ? 'MKT-EXP'
        : enquiryType === 'wholesale'
        ? 'MKT-BLK'
        : 'MKT-INQ';
    const referenceId = `${prefix}-${new Date().getFullYear()}-${randomInt(1000, 9999)}`;

    const normalizedPayload = {
      type: enquiryType,
      name: customerName,
      email,
      phone,
      company: company || undefined,
      country,
      categoryInterest: categorySlug || undefined,
      productId: productId || undefined,
      productSlug: productSlug || undefined,
      productName: productName || undefined,
      variantLabel: variantLabel || undefined,
      estimatedQuantity: requestedQuantity || undefined,
      packagingPreference: packagingRequirement || undefined,
      message:
        message ||
        (productName
          ? `Bulk enquiry for ${productName}${variantLabel ? ` (${variantLabel})` : ''} — Quantity: ${requestedQuantity}`
          : `Trade enquiry — Quantity: ${requestedQuantity}`),
    };

    const record: Record<string, unknown> = {
      referenceId,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
      type: enquiryType,
      status: 'new',
      adminNotes: '',
      customerName,
      phone,
      email,
      company: company || null,
      country,
      productId,
      productSlug,
      productName,
      categorySlug,
      variantLabel: variantLabel || null,
      requestedQuantity: requestedQuantity || null,
      packagingRequirement: packagingRequirement || null,
      message: normalizedPayload.message,
      userId: verifiedCustomer ? verifiedCustomer.id : null,
      payload: normalizedPayload,
    };

    const persisted = await syncEnquiryToSupabase(env, record);
    if (!persisted) {
      return jsonError(
        'Could not submit your enquiry right now. Please try again shortly.',
        502,
        'ENQUIRY_PERSIST_FAILED',
      );
    }

    runtimeState.enquiries.unshift(record);
    if (runtimeState.enquiries.length > 250) {
      runtimeState.enquiries = runtimeState.enquiries.slice(0, 250);
    }

    const marketingConsent =
      body.marketingConsent === true || nested.marketingConsent === true;
    const rawPolicyVersion = body.policyVersion ?? nested.policyVersion;
    const enquiryPolicyVersion =
      typeof rawPolicyVersion === 'string' && rawPolicyVersion.trim()
        ? rawPolicyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;
    const rawConsentSource = String(body.consentSource || nested.consentSource || '').trim();
    const defaultEnquirySource: ConsentSource =
      enquiryType === 'general'
        ? 'contact_form'
        : productId
        ? 'product_enquiry'
        : 'bulk_enquiry';
    const consentSource: ConsentSource = VALID_CONSENT_SOURCES.has(
      rawConsentSource as ConsentSource,
    )
      ? (rawConsentSource as ConsentSource)
      : defaultEnquirySource;

    await recordCustomerConsent(env, {
      userId: verifiedCustomer ? verifiedCustomer.id : null,
      email: email || null,
      referenceId,
      category: 'enquiry_privacy_notice',
      status: 'granted',
      policyVersion: enquiryPolicyVersion,
      source: consentSource,
      metadata: { enquiryType, productId },
    });
    if (marketingConsent) {
      await recordCustomerConsent(env, {
        userId: verifiedCustomer ? verifiedCustomer.id : null,
        email: email || null,
        referenceId,
        category: 'marketing_communications',
        status: 'granted',
        policyVersion: enquiryPolicyVersion,
        source: consentSource,
        metadata: { enquiryType },
      });
    }

    await recordAuditLog(env, {
      actorRole: 'system',
      action: 'bulk_enquiry_submitted',
      entityType: 'enquiry',
      entityId: referenceId,
      changes: {
        enquiryType,
        productId,
        productName,
        requestedQuantity,
        authenticatedUser: Boolean(verifiedCustomer),
        marketingOptIn: marketingConsent,
      },
    });

    await dispatchAdminAlertPush(env, {
      event: enquiryType === 'general' ? 'admin_quotation_request' : 'admin_bulk_enquiry',
      referenceId,
      eventKeySuffix: referenceId,
    });

    return jsonResponse(
      {
        ok: true,
        referenceId,
        submittedAt: now,
        enquiry: {
          referenceId,
          submittedAt: now,
          type: enquiryType,
          status: 'new',
          productId,
          productSlug,
          productName,
          variantLabel: variantLabel || null,
          requestedQuantity: requestedQuantity || null,
          packagingRequirement: packagingRequirement || null,
        },
      },
      201,
    );
  }

  // 2. Admin list enquiries with server-side pagination, search, and filters (`enquiries:manage`)
  if (pathname === '/api/admin/enquiries' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'enquiries:manage');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const { page, limit, offset, q } = parsePaginationParams(url, 25, 100);
    const status = (url.searchParams.get('status') || '').trim().toLowerCase();
    const type = (url.searchParams.get('type') || '').trim().toLowerCase();

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (status && VALID_ENQUIRY_STATUSES.has(status as EnquiryStatusValue)) {
        filters.push(`status=eq.${encodeURIComponent(status)}`);
      }
      if (type && VALID_ENQUIRY_TYPES.has(type)) {
        filters.push(`enquiry_type=eq.${encodeURIComponent(type)}`);
      }
      if (q) {
        const orFilter = buildPostgrestOrIlikeFilter(
          ['reference_id', 'customer_name', 'email', 'company', 'product_name'],
          q,
        );
        if (orFilter) filters.push(orFilter);
      }

      const query = [
        ...filters,
        'select=payload,status,admin_notes,reference_id,enquiry_type,created_at,updated_at',
        'order=updated_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');

      const supaRes = await supabaseAdminFetch(env, `bulk_enquiries?${query}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as {
          payload?: Record<string, unknown>;
          status?: string;
          admin_notes?: string | null;
        }[];
        const total = parseContentRangeTotal(supaRes.headers.get('content-range'), rows.length);
        const enquiries = rows
          .map((r): Record<string, unknown> | null =>
            r.payload
              ? {
                  ...r.payload,
                  status: r.status || r.payload.status || 'new',
                  adminNotes: r.admin_notes ?? r.payload.adminNotes ?? '',
                }
              : null,
          )
          .filter((p): p is Record<string, unknown> => p !== null);
        return jsonResponse({
          enquiries,
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    let list = runtimeState.enquiries;
    if (status && VALID_ENQUIRY_STATUSES.has(status as EnquiryStatusValue)) {
      list = list.filter((e) => String(e.status || 'new') === status);
    }
    if (type && VALID_ENQUIRY_TYPES.has(type)) {
      list = list.filter((e) => String(e.type || '') === type);
    }
    if (q) {
      const qLower = q.toLowerCase();
      list = list.filter((e) => {
        const p = (e.payload || {}) as Record<string, unknown>;
        return (
          String(e.referenceId || '').toLowerCase().includes(qLower) ||
          String(e.customerName || p.name || '').toLowerCase().includes(qLower) ||
          String(e.email || p.email || '').toLowerCase().includes(qLower) ||
          String(e.company || p.company || '').toLowerCase().includes(qLower) ||
          String(e.productName || p.productName || '').toLowerCase().includes(qLower)
        );
      });
    }

    return jsonResponse({
      enquiries: list.slice(offset, offset + limit),
      pagination: buildPaginationMeta(page, limit, list.length),
      source: 'worker-memory',
    });
  }

  // 3. Admin update enquiry status / notes (strictly protected by requireAdmin `enquiries:manage`)
  if (pathname.startsWith('/api/admin/enquiries/') && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'enquiries:manage');
    if (!guard.authorized) return guard.response;

    const decodedRef = safeDecodeURIComponent(pathname.slice('/api/admin/enquiries/'.length));
    const referenceId = decodedRef ? decodedRef.trim() : '';
    if (!referenceId) {
      return jsonError('Enquiry referenceId is required.', 400, 'MISSING_REFERENCE_ID');
    }

    const parsed = await parseJsonBody<{ status?: unknown; adminNotes?: unknown }>(request);
    if (!parsed.ok) return parsed.response;

    let existing =
      runtimeState.enquiries.find((e) => String(e.referenceId) === referenceId) || null;
    if (!existing && isSupabaseConfigured(env)) {
      const supaRes = await supabaseAdminFetch(
        env,
        `bulk_enquiries?reference_id=eq.${encodeURIComponent(referenceId)}&select=payload&limit=1`,
        { method: 'GET' },
      );
      if (supaRes && supaRes.ok) {
        const rows = (await supaRes.json()) as { payload?: Record<string, unknown> }[];
        existing = rows[0]?.payload || null;
      }
    }

    if (!existing) {
      return jsonError('Enquiry not found.', 404, 'ENQUIRY_NOT_FOUND');
    }

    const prevStatus = String(existing.status || 'new');
    const updated: Record<string, unknown> = {
      ...existing,
      updatedAt: new Date().toISOString(),
    };

    if (typeof parsed.data.status === 'string') {
      if (!VALID_ENQUIRY_STATUSES.has(parsed.data.status as EnquiryStatusValue)) {
        return jsonError('Invalid enquiry status.', 400, 'INVALID_ENQUIRY_STATUS');
      }
      updated.status = parsed.data.status;
    }

    if (typeof parsed.data.adminNotes === 'string') {
      updated.adminNotes = parsed.data.adminNotes.trim().slice(0, 1000);
    }

    const persisted = await syncEnquiryToSupabase(env, updated);
    if (!persisted) {
      return jsonError('Could not save enquiry update.', 502, 'ENQUIRY_PERSIST_FAILED');
    }

    const idx = runtimeState.enquiries.findIndex((e) => String(e.referenceId) === referenceId);
    if (idx >= 0) {
      runtimeState.enquiries[idx] = updated;
    } else {
      runtimeState.enquiries.unshift(updated);
    }

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'enquiry_status_updated',
      entityType: 'enquiry',
      entityId: referenceId,
      changes: {
        fromStatus: prevStatus,
        toStatus: updated.status || prevStatus,
        notesUpdated: typeof parsed.data.adminNotes === 'string',
      },
    });

    return jsonResponse({ ok: true, enquiry: updated });
  }

  return null;
}
