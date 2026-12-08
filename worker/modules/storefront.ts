import { LEGAL_POLICY_VERSION } from '../../src/config/legal';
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
import { enforceRateLimit } from '../lib/rateLimit';
import {
  isSupabaseConfigured,
  recordAuditLog,
  recordCustomerConsent,
  runtimeState,
  supabaseAdminFetch,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin, requireCustomer, verifySupabaseCustomerJwt } from './auth';

interface LocalReviewRecord {
  id: string;
  productId: string;
  userId: string;
  orderNumber: string;
  reviewerName: string;
  rating: number;
  title: string;
  body: string;
  verifiedPurchase: boolean;
  status: 'pending' | 'approved' | 'rejected';
  moderationNote?: string | null;
  createdAt: string;
}

const localWishlists = new Map<string, Set<string>>();
const localRestockSubs = new Map<
  string,
  { productId: string; variantId?: string; email: string; phone?: string; createdAt: string }
>();
const localReviews: LocalReviewRecord[] = [];

function mapSupabaseReview(row: Record<string, unknown>): LocalReviewRecord {
  return {
    id: String(row.id || ''),
    productId: String(row.product_id || ''),
    userId: String(row.user_id || ''),
    orderNumber: String(row.order_number || ''),
    reviewerName: String(row.reviewer_name || 'Verified Buyer'),
    rating: Number(row.rating || 5),
    title: String(row.title || ''),
    body: String(row.body || ''),
    verifiedPurchase: row.verified_purchase !== false,
    status: (row.status as LocalReviewRecord['status']) || 'pending',
    moderationNote: row.moderation_note ? String(row.moderation_note) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

/**
 * Checks whether an authenticated user has at least one paid or delivered order
 * containing the specified `productId`. Guarantees zero fake or unverified reviews.
 */
async function findVerifiedOrderForProduct(
  env: Env,
  userId: string,
  _userEmail: string,
  productId: string,
): Promise<string | null> {
  if (!userId) return null;

  const matchesOrder = (order: Record<string, unknown>, rowUserId?: string | null): boolean => {
    const payStatus = String(order.paymentStatus || '').toLowerCase();
    const fulStatus = String(order.fulfillmentStatus || '').toLowerCase();
    if (fulStatus === 'cancelled' || payStatus === 'refunded' || payStatus === 'failed') {
      return false;
    }
    const isEligible =
      payStatus === 'paid' ||
      payStatus === 'sandbox_paid' ||
      fulStatus === 'delivered' ||
      fulStatus === 'shipped';
    if (!isEligible) return false;

    const resolvedOwnerId = String(rowUserId || order.userId || '').trim();
    if (!resolvedOwnerId || resolvedOwnerId !== userId) return false;

    const items = Array.isArray(order.items) ? (order.items as Array<Record<string, unknown>>) : [];
    return items.some((it) => String(it.productId || '') === productId);
  };

  if (isSupabaseConfigured(env)) {
    const res = await supabaseAdminFetch(
      env,
      `orders?user_id=eq.${encodeURIComponent(userId)}&select=order_number,user_id,payload&order=created_at.desc&limit=100`,
      { method: 'GET' },
    );
    if (res && res.ok) {
      const rows = (await res.json()) as Array<{
        order_number?: string;
        user_id?: string | null;
        payload?: Record<string, unknown>;
      }>;
      for (const row of rows) {
        if (row.payload && matchesOrder(row.payload, row.user_id)) {
          return String(row.payload.orderNumber || row.order_number || '');
        }
      }
    }
    return null;
  }

  for (const order of runtimeState.orders) {
    if (matchesOrder(order)) {
      return String(order.orderNumber || '');
    }
  }
  return null;
}

export async function handleStorefrontRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // =========================================================================
  // 1. PERSISTED CUSTOMER WISHLIST (/api/customer/wishlist)
  // =========================================================================
  if (pathname === '/api/customer/wishlist' && request.method === 'GET') {
    const guard = await requireCustomer(request, env);
    if (!guard.authorized) return guard.response;

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `customer_wishlists?user_id=eq.${encodeURIComponent(guard.user.id)}&select=product_id,created_at&order=created_at.desc`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Array<{ product_id?: string }>;
        return jsonResponse({
          productIds: rows.map((r) => String(r.product_id || '')).filter(Boolean),
          source: 'supabase',
        });
      }
    }

    const set = localWishlists.get(guard.user.id) || new Set<string>();
    return jsonResponse({ productIds: Array.from(set), source: 'worker-memory' });
  }

  if (pathname === '/api/customer/wishlist' && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const guard = await requireCustomer(request, env);
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_wishlist',
      limit: 60,
      windowSeconds: 300,
      identifier: guard.user.id,
      identifierLimit: 60,
    });
    if (rateLimited) return rateLimited;

    const parsed = await parseJsonBody<{ productId?: string }>(request, 4096);
    if (!parsed.ok) return parsed.response;
    const productId = (parsed.data.productId || '').trim();
    if (!productId || productId.length > 120) {
      return jsonError('Valid productId is required.', 400, 'INVALID_PRODUCT_ID');
    }

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        'customer_wishlists?on_conflict=user_id,product_id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: guard.user.id,
          product_id: productId,
        }),
      });
      if (!res || !res.ok) {
        return jsonError('Could not save wishlist item.', 500, 'WISHLIST_SAVE_FAILED');
      }
      return jsonResponse({ ok: true, productId }, 201);
    }

    const set = localWishlists.get(guard.user.id) || new Set<string>();
    set.add(productId);
    localWishlists.set(guard.user.id, set);
    return jsonResponse({ ok: true, productId }, 201);
  }

  if (pathname.startsWith('/api/customer/wishlist/') && request.method === 'DELETE') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const guard = await requireCustomer(request, env);
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'customer_wishlist_write',
      limit: 30,
      windowSeconds: 300,
      identifier: guard.user.id,
      identifierLimit: 30,
    });
    if (rateLimited) return rateLimited;

    const decodedProductId = safeDecodeURIComponent(pathname.replace('/api/customer/wishlist/', ''));
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId) {
      return jsonError('Product ID is required.', 400, 'INVALID_PRODUCT_ID');
    }

    if (isSupabaseConfigured(env)) {
      const delRes = await supabaseAdminFetch(
        env,
        `customer_wishlists?user_id=eq.${encodeURIComponent(
          guard.user.id,
        )}&product_id=eq.${encodeURIComponent(productId)}`,
        { method: 'DELETE' },
      );
      if (!delRes || !delRes.ok) {
        return jsonError('Could not remove item from wishlist.', 502, 'WISHLIST_DELETE_FAILED');
      }
      return jsonResponse({ ok: true, productId });
    }

    const set = localWishlists.get(guard.user.id);
    if (set) set.delete(productId);
    return jsonResponse({ ok: true, productId });
  }

  // =========================================================================
  // 2. BACK-IN-STOCK NOTIFICATION (/api/products/:id/notify-restock)
  // =========================================================================
  const restockMatch = pathname.match(/^\/api\/products\/([^/]+)\/notify-restock$/);
  if (restockMatch && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedProductId = safeDecodeURIComponent(restockMatch[1]);
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId) {
      return jsonError('Invalid product ID.', 400, 'INVALID_PRODUCT_ID');
    }
    const parsed = await parseJsonBody<{
      email?: string;
      phone?: string;
      variantId?: string;
      policyVersion?: string;
    }>(request, 8192);
    if (!parsed.ok) return parsed.response;

    const email = (parsed.data.email || '').trim().toLowerCase();
    const phone = (parsed.data.phone || '').trim().slice(0, 32);
    const variantId = (parsed.data.variantId || '').trim().slice(0, 120) || null;
    const policyVersion =
      typeof parsed.data.policyVersion === 'string' && parsed.data.policyVersion.trim()
        ? parsed.data.policyVersion.trim().slice(0, 40)
        : LEGAL_POLICY_VERSION;

    if (!isValidEmail(email)) {
      return jsonError('Please enter a valid email address.', 400, 'INVALID_EMAIL');
    }

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'restock_notify',
      limit: 10,
      windowSeconds: 600,
      identifier: email,
      identifierLimit: 5,
    });
    if (rateLimited) return rateLimited;

    const verifiedCustomer = await verifySupabaseCustomerJwt(request, env);

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        'back_in_stock_subscriptions?on_conflict=product_id,email',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            product_id: productId,
            variant_id: variantId,
            email,
            phone: phone || null,
            status: 'pending',
          }),
        },
      );
      if (!res || !res.ok) {
        return jsonError('Could not save restock alert.', 500, 'RESTOCK_SAVE_FAILED');
      }

      await recordCustomerConsent(env, {
        userId: verifiedCustomer ? verifiedCustomer.id : null,
        email,
        referenceId: productId,
        category: 'enquiry_privacy_notice',
        status: 'granted',
        policyVersion,
        source: 'restock_alert',
        metadata: { productId, variantId },
      });

      return jsonResponse(
        {
          ok: true,
          message: 'We will notify you by email as soon as this item is restocked.',
        },
        201,
      );
    }

    localRestockSubs.set(`${productId}:${email}`, {
      productId,
      variantId: variantId || undefined,
      email,
      phone: phone || undefined,
      createdAt: new Date().toISOString(),
    });

    await recordCustomerConsent(env, {
      userId: verifiedCustomer ? verifiedCustomer.id : null,
      email,
      referenceId: productId,
      category: 'enquiry_privacy_notice',
      status: 'granted',
      policyVersion,
      source: 'restock_alert',
      metadata: { productId, variantId },
    });

    return jsonResponse(
      {
        ok: true,
        message: 'We will notify you by email as soon as this item is restocked.',
      },
      201,
    );
  }

  // =========================================================================
  // 3. PRODUCT REVIEWS — VERIFIED PURCHASERS ONLY (/api/products/:id/reviews)
  // =========================================================================
  const reviewsMatch = pathname.match(/^\/api\/products\/([^/]+)\/reviews$/);
  if (reviewsMatch && request.method === 'GET') {
    const decodedProductId = safeDecodeURIComponent(reviewsMatch[1]);
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId) {
      return jsonError('Invalid product ID.', 400, 'INVALID_PRODUCT_ID');
    }
    let approved: LocalReviewRecord[] = [];

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        `product_reviews?product_id=eq.${encodeURIComponent(
          productId,
        )}&status=eq.approved&order=created_at.desc&limit=50`,
        { method: 'GET' },
      );
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        approved = rows.map(mapSupabaseReview);
      }
    } else {
      approved = localReviews
        .filter((r) => r.productId === productId && r.status === 'approved')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    const reviewCount = approved.length;
    const averageRating =
      reviewCount > 0
        ? Number((approved.reduce((sum, r) => sum + r.rating, 0) / reviewCount).toFixed(1))
        : null;

    return jsonResponse({
      reviews: approved.map((r) => ({
        id: r.id,
        productId: r.productId,
        reviewerName: r.reviewerName,
        rating: r.rating,
        title: r.title,
        body: r.body,
        verifiedPurchase: r.verifiedPurchase,
        status: r.status,
        createdAt: r.createdAt,
      })),
      reviewCount,
      averageRating,
    });
  }

  if (reviewsMatch && request.method === 'POST') {
    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const guard = await requireCustomer(request, env);
    if (!guard.authorized) return guard.response;

    const rateLimited = await enforceRateLimit(request, env, {
      scope: 'submit_review',
      limit: 5,
      windowSeconds: 900,
      identifier: guard.user.id,
      identifierLimit: 5,
    });
    if (rateLimited) return rateLimited;

    const decodedProductId = safeDecodeURIComponent(reviewsMatch[1]);
    const productId = decodedProductId ? decodedProductId.trim() : '';
    if (!productId) {
      return jsonError('Invalid product ID.', 400, 'INVALID_PRODUCT_ID');
    }
    const parsed = await parseJsonBody<{
      rating?: number;
      title?: string;
      body?: string;
      reviewerName?: string;
    }>(request, 16_384);
    if (!parsed.ok) return parsed.response;

    const rating = Number(parsed.data.rating);
    const title = (parsed.data.title || '').trim().slice(0, 120);
    const bodyText = (parsed.data.body || '').trim().slice(0, 2000);
    const reviewerName =
      (parsed.data.reviewerName || guard.user.fullName || 'Verified Buyer')
        .trim()
        .slice(0, 80);

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return jsonError('Rating must be a whole number from 1 to 5.', 400, 'INVALID_RATING');
    }
    if (bodyText.length < 10) {
      return jsonError('Please write at least 10 characters in your review.', 400, 'REVIEW_TOO_SHORT');
    }

    // Strict verified-purchase check: reject unverified submissions
    const verifiedOrderNumber = await findVerifiedOrderForProduct(
      env,
      guard.user.id,
      guard.user.email,
      productId,
    );
    if (!verifiedOrderNumber) {
      return jsonError(
        'Only customers with a verified paid or delivered order for this product can submit a review.',
        403,
        'VERIFIED_PURCHASE_REQUIRED',
      );
    }

    if (isSupabaseConfigured(env)) {
      const res = await supabaseAdminFetch(
        env,
        'product_reviews?on_conflict=product_id,user_id',
        {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          product_id: productId,
          user_id: guard.user.id,
          order_number: verifiedOrderNumber,
          reviewer_name: reviewerName,
          rating,
          title,
          body: bodyText,
          verified_purchase: true,
          status: 'pending',
          updated_at: new Date().toISOString(),
        }),
      });
      if (!res || !res.ok) {
        return jsonError('Could not submit your review. Please try again.', 500, 'REVIEW_SAVE_FAILED');
      }
      const rows = (await res.json()) as Record<string, unknown>[];
      return jsonResponse(
        {
          ok: true,
          review: rows[0] ? mapSupabaseReview(rows[0]) : null,
          message:
            'Thank you! Your verified purchase review has been submitted and is awaiting moderation.',
        },
        201,
      );
    }

    const record: LocalReviewRecord = {
      id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      productId,
      userId: guard.user.id,
      orderNumber: verifiedOrderNumber,
      reviewerName,
      rating,
      title,
      body: bodyText,
      verifiedPurchase: true,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    const existingIdx = localReviews.findIndex(
      (r) => r.productId === productId && r.userId === guard.user.id,
    );
    if (existingIdx >= 0) localReviews[existingIdx] = record;
    else localReviews.unshift(record);

    return jsonResponse(
      {
        ok: true,
        review: record,
        message:
          'Thank you! Your verified purchase review has been submitted and is awaiting moderation.',
      },
      201,
    );
  }

  // =========================================================================
  // 4. ADMIN REVIEWS MODERATION (/api/admin/reviews)
  // =========================================================================
  if (pathname === '/api/admin/reviews' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'dashboard:read');
    if (!guard.authorized) return guard.response;

    const url = new URL(request.url);
    const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();
    const { page, limit, offset } = parsePaginationParams(url, 25, 100);

    if (isSupabaseConfigured(env)) {
      const filters: string[] = [];
      if (['pending', 'approved', 'rejected'].includes(statusFilter)) {
        filters.push(`status=eq.${encodeURIComponent(statusFilter)}`);
      }
      const queryStr = [
        ...filters,
        'order=created_at.desc',
        `limit=${limit}`,
        `offset=${offset}`,
      ].join('&');
      const res = await supabaseAdminFetch(env, `product_reviews?${queryStr}`, {
        method: 'GET',
        headers: { Prefer: 'count=exact' },
      });
      if (res && res.ok) {
        const rows = (await res.json()) as Record<string, unknown>[];
        const total = parseContentRangeTotal(res.headers.get('content-range'), rows.length);
        return jsonResponse({
          reviews: rows.map(mapSupabaseReview),
          pagination: buildPaginationMeta(page, limit, total),
          source: 'supabase',
        });
      }
    }

    const filtered = ['pending', 'approved', 'rejected'].includes(statusFilter)
      ? localReviews.filter((r) => r.status === statusFilter)
      : [...localReviews];
    const paged = filtered.slice(offset, offset + limit);
    return jsonResponse({
      reviews: paged,
      pagination: buildPaginationMeta(page, limit, filtered.length),
      source: 'worker-memory',
    });
  }

  const adminReviewMatch = pathname.match(/^\/api\/admin\/reviews\/([^/]+)$/);
  if (adminReviewMatch && request.method === 'PATCH') {
    const guard = await requireAdmin(request, env, 'products:write');
    if (!guard.authorized) return guard.response;

    const decodedReviewId = safeDecodeURIComponent(adminReviewMatch[1]);
    const reviewId = decodedReviewId ? decodedReviewId.trim() : '';
    if (!reviewId) {
      return jsonError('Invalid review ID.', 400, 'INVALID_REVIEW_ID');
    }
    const parsed = await parseJsonBody<{ status?: string; moderationNote?: string }>(request, 8192);
    if (!parsed.ok) return parsed.response;

    const status = (parsed.data.status || '').trim().toLowerCase();
    if (!['approved', 'rejected', 'pending'].includes(status)) {
      return jsonError('Status must be approved, rejected, or pending.', 400, 'INVALID_STATUS');
    }
    const moderationNote = (parsed.data.moderationNote || '').trim().slice(0, 300) || null;

    if (isSupabaseConfigured(env)) {
      const isUuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(guard.actor.id);
      const res = await supabaseAdminFetch(
        env,
        `product_reviews?id=eq.${encodeURIComponent(reviewId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            status,
            moderation_note: moderationNote,
            moderated_by: isUuid ? guard.actor.id : null,
            moderated_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }),
        },
      );
      if (!res || !res.ok) {
        return jsonError('Could not update review status.', 500, 'REVIEW_UPDATE_FAILED');
      }
      const rows = (await res.json()) as Record<string, unknown>[];
      if (!rows[0]) return jsonError('Review not found.', 404, 'REVIEW_NOT_FOUND');

      await recordAuditLog(env, {
        actorUserId: guard.actor.id,
        actorRole: guard.actor.role,
        action: `review_${status}`,
        entityType: 'product_review',
        entityId: reviewId,
        changes: { status, moderationNote },
      });

      return jsonResponse({ ok: true, review: mapSupabaseReview(rows[0]) });
    }

    const match = localReviews.find((r) => r.id === reviewId);
    if (!match) return jsonError('Review not found.', 404, 'REVIEW_NOT_FOUND');
    match.status = status as LocalReviewRecord['status'];
    match.moderationNote = moderationNote;
    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: `review_${status}`,
      entityType: 'product_review',
      entityId: reviewId,
      changes: { status, moderationNote },
    });
    return jsonResponse({ ok: true, review: match });
  }

  return null;
}
