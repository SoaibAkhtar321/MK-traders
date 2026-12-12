import type {
  HeldRefundReservationRecord,
  HeldRefundResolutionAction,
  HeldRefundResolutionAuditRecord,
  HeldRefundResolutionOutcome,
  ResolveHeldRefundReservationResponse,
} from '../../src/types/store';
import { assertProductionPersistence } from '../lib/env';
import {
  buildPaginationMeta,
  jsonError,
  jsonResponse,
  parseJsonBody,
  parsePaginationParams,
} from '../lib/http';
import {
  SAFE_FILTER_TOKEN_RE,
  SAFE_UUID_RE,
  buildPostgrestEqFilter,
  buildPostgrestInFilter,
} from '../lib/postgrest';
import {
  inspectSupabaseError,
  isSupabaseConfigured,
  recordAuditLog,
  supabaseAdminFetch,
  withKeyLock,
} from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_PROVIDERS = new Set(['razorpay', 'paypal', 'stripe', 'cashfree', 'bank_transfer']);
const CTRL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_OR_CTRL_RE = /[\s\u0000-\u001f\u007f]/;

const CONFLICT_CODES = new Set([
  'RESOLUTION_CONFLICT',
  'IDEMPOTENCY_KEY_CONFLICT',
  'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
  'DUPLICATE_GATEWAY_REFUND_ID',
  'GATEWAY_REFUND_FAILED_IN_LEDGER',
  'GATEWAY_REFUND_ID_MISMATCH',
  'GATEWAY_REFUND_LEDGER_CONFLICT',
  'GATEWAY_REFUND_AMOUNT_MISMATCH',
  'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION',
  'NOT_HELD',
  'TERMINAL_STATE_CONFLICT',
]);

const BAD_REQUEST_CODES = new Set([
  'INVALID_ACTION',
  'NOTES_REQUIRED',
  'GATEWAY_REFUND_ID_REQUIRED',
  'INVALID_GATEWAY_REFUND_ID',
  'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE',
  'INVALID_IDEMPOTENCY_KEY',
]);

const NOT_FOUND_CODES = new Set(['NOT_FOUND', 'ORDER_NOT_FOUND']);

function describeResolutionCode(
  code: string,
  action: HeldRefundResolutionAction | null,
): string {
  switch (code) {
    case 'RESOLVED':
      return action === 'release'
        ? 'Held refund reservation released back to refundable balance.'
        : 'Held refund reservation confirmed as processed and reconciled.';
    case 'ALREADY_RESOLVED':
      return 'Held refund reservation was already resolved with identical parameters (idempotent replay).';
    case 'UNAUTHORIZED_ACTOR':
      return 'Authenticated administrator is not authorized to resolve held refund reservations.';
    case 'INVALID_ACTION':
      return 'Action must be either "release" or "confirm_processed".';
    case 'NOTES_REQUIRED':
      return 'Resolution notes are required.';
    case 'GATEWAY_REFUND_ID_REQUIRED':
      return 'A verified gateway refund ID is required to confirm a refund as processed.';
    case 'INVALID_GATEWAY_REFUND_ID':
      return 'Gateway refund ID must be 3–255 characters with no whitespace or control characters.';
    case 'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE':
      return 'Gateway refund ID must not be supplied when releasing a held reservation.';
    case 'INVALID_IDEMPOTENCY_KEY':
      return 'Idempotency key must be 1–128 characters with no control characters.';
    case 'NOT_FOUND':
      return 'Held refund reservation not found.';
    case 'ORDER_NOT_FOUND':
      return 'Associated order not found.';
    case 'NOT_HELD':
      return 'Refund reservation is not currently held for review.';
    case 'RESOLUTION_CONFLICT':
      return 'Reservation was already resolved with different parameters; conflicting retry rejected.';
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return 'Idempotency key was already used to resolve a different reservation.';
    case 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT':
      return 'Gateway refund ID already belongs to a different order; reservation remains held.';
    case 'DUPLICATE_GATEWAY_REFUND_ID':
      return 'Gateway refund ID is already linked to another refund on this order; reservation remains held.';
    case 'GATEWAY_REFUND_FAILED_IN_LEDGER':
      return 'Gateway refund ID is recorded as failed in the provider ledger; reservation remains held.';
    case 'GATEWAY_REFUND_ID_MISMATCH':
      return 'Supplied gateway refund ID does not match the gateway refund ID already attached to this reservation.';
    case 'GATEWAY_REFUND_LEDGER_CONFLICT':
      return 'Provider refund ledger records a conflicting outcome for this gateway refund ID; reservation remains held.';
    case 'GATEWAY_REFUND_AMOUNT_MISMATCH':
      return 'Provider refund ledger amount or currency disagrees with this reservation; reservation remains held.';
    case 'HELD_RESERVATION_REQUIRES_ADMIN_RESOLUTION':
      return 'Reservation is held for admin review and cannot be finalized outside held-reservation authorization.';
    case 'TERMINAL_STATE_CONFLICT':
      return 'Refund is already in a conflicting terminal state.';
    default:
      return 'Unable to resolve held refund reservation.';
  }
}

function mapAuditRow(row: Record<string, unknown>): HeldRefundResolutionAuditRecord {
  const action: HeldRefundResolutionAction =
    String(row.action || '') === 'confirm_processed' ? 'confirm_processed' : 'release';
  const outcome: 'resolved' | 'rejected' =
    String(row.outcome || '') === 'resolved' ? 'resolved' : 'rejected';
  const actorRole: 'admin' | 'super_admin' =
    String(row.actor_role || '') === 'super_admin' ? 'super_admin' : 'admin';

  return {
    id: String(row.id || ''),
    refundId: String(row.refund_id || ''),
    orderNumber: String(row.order_number || ''),
    provider: String(row.provider || ''),
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    action,
    outcome,
    outcomeCode: String(row.outcome_code || ''),
    actorUserId: String(row.actor_user_id || ''),
    actorRole,
    priorStatus: String(row.prior_status || ''),
    newStatus: String(row.new_status || ''),
    gatewayRefundId: row.gateway_refund_id ? String(row.gateway_refund_id) : null,
    notes: String(row.notes || ''),
    reconciliationRecordIds: Array.isArray(row.reconciliation_record_ids)
      ? row.reconciliation_record_ids.map((id) => String(id))
      : [],
    createdAt: String(row.created_at || ''),
  };
}

function mapReservationRow(
  row: Record<string, unknown>,
  auditByRefundId: Map<string, HeldRefundResolutionAuditRecord[]>,
): HeldRefundReservationRecord {
  const rawMeta =
    row.raw_meta && typeof row.raw_meta === 'object'
      ? (row.raw_meta as Record<string, unknown>)
      : {};
  const rawRes =
    rawMeta.resolution && typeof rawMeta.resolution === 'object'
      ? (rawMeta.resolution as Record<string, unknown>)
      : null;

  const refundId = String(row.id || '');
  const status = String(row.status || 'unknown');
  const heldForReview =
    status === 'unknown' &&
    (rawMeta.heldForReview === true || String(rawMeta.heldForReview || '').toLowerCase() === 'true');

  return {
    refundId,
    orderNumber: String(row.order_number || ''),
    provider: String(row.provider || 'razorpay'),
    status,
    heldForReview,
    amountINR: Number(row.amount_inr || 0),
    refundCurrency: String(row.refund_currency || 'INR').toUpperCase(),
    refundAmountSubunits: Number(row.refund_amount_subunits || 0),
    gatewayRefundId: row.gateway_refund_id ? String(row.gateway_refund_id) : null,
    conflictCode: rawMeta.conflictCode ? String(rawMeta.conflictCode) : null,
    owningOrderNumber: rawMeta.owningOrderNumber ? String(rawMeta.owningOrderNumber) : null,
    owningRefundId: rawMeta.owningRefundId ? String(rawMeta.owningRefundId) : null,
    claimedGatewayRefundId: rawMeta.claimedGatewayRefundId
      ? String(rawMeta.claimedGatewayRefundId)
      : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    heldAt: rawMeta.heldAt ? String(rawMeta.heldAt) : null,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || row.created_at || ''),
    resolution: rawRes
      ? {
          action: String(rawRes.action || ''),
          actor: rawRes.actor ? String(rawRes.actor) : null,
          actorRole: rawRes.actorRole ? String(rawRes.actorRole) : null,
          idempotencyKey: rawRes.idempotencyKey ? String(rawRes.idempotencyKey) : null,
          notes: rawRes.notes ? String(rawRes.notes) : null,
          at: rawRes.at ? String(rawRes.at) : null,
        }
      : null,
    auditHistory: auditByRefundId.get(refundId) || [],
  };
}

function parseContentRangeTotal(res: Response, fallbackCount: number): number {
  const cr = res.headers.get('content-range');
  if (cr) {
    const slashIdx = cr.lastIndexOf('/');
    if (slashIdx >= 0) {
      const total = Number(cr.slice(slashIdx + 1));
      if (Number.isFinite(total) && total >= 0) return total;
    }
  }
  return fallbackCount;
}

/**
 * Admin-only endpoints for the Phase 6 held refund reservation lifecycle.
 *
 * Security & architectural invariants:
 * - Every route requires an authenticated admin session verified via `requireAdmin`.
 * - Actor identity (`p_actor_user_id`) is ALWAYS derived strictly from `guard.actor.id`;
 *   any client-supplied actor ID or role field is ignored.
 * - Zero financial accounting logic is duplicated here: resolution delegates atomically
 *   to the authoritative PostgreSQL RPC `public.resolve_held_refund_reservation` (migration 0029).
 */
export async function handleAdminHeldRefundRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  // 1. GET /api/admin/payments/held-refunds (`payments:read`)
  if (pathname === '/api/admin/payments/held-refunds' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'payments:read');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const url = new URL(request.url);
    const { page, limit, offset } = parsePaginationParams(url, 25, 100);
    const rawQueue = (url.searchParams.get('queue') || 'held').trim().toLowerCase();
    const queue: 'held' | 'resolved' | 'all' =
      rawQueue === 'resolved' || rawQueue === 'all' ? rawQueue : 'held';
    const providerFilter = (url.searchParams.get('provider') || '').trim().toLowerCase();
    const orderNumberFilter = (url.searchParams.get('orderNumber') || '').trim().slice(0, 64);

    if (providerFilter && !VALID_PROVIDERS.has(providerFilter)) {
      return jsonError('Invalid payment provider filter.', 400, 'INVALID_PROVIDER');
    }

    if (!isSupabaseConfigured(env)) {
      return jsonResponse({
        items: [],
        pagination: buildPaginationMeta(page, limit, 0),
        source: 'unconfigured',
        dbRequired: true,
      });
    }

    const filters: string[] = [];
    if (queue === 'held') {
      filters.push('status=eq.unknown');
      filters.push('raw_meta->>heldForReview=eq.true');
    } else if (queue === 'resolved') {
      filters.push('raw_meta->resolution=not.is.null');
    } else {
      filters.push(
        'or=(and(status.eq.unknown,raw_meta->>heldForReview.eq.true),raw_meta->resolution.not.is.null)',
      );
    }

    if (providerFilter) {
      filters.push(`provider=eq.${encodeURIComponent(providerFilter)}`);
    }
    if (orderNumberFilter) {
      const orderEq = buildPostgrestEqFilter('order_number', orderNumberFilter, {
        pattern: SAFE_FILTER_TOKEN_RE,
      });
      if (orderEq) filters.push(orderEq);
    }

    const selectCols =
      'id,order_number,provider,gateway_refund_id,amount_inr,refund_currency,refund_amount_subunits,status,error_message,raw_meta,created_at,updated_at';
    const queryPath =
      `order_refunds?${filters.join('&')}` +
      `&select=${selectCols}&order=updated_at.desc&limit=${limit}&offset=${offset}`;

    const listRes = await supabaseAdminFetch(env, queryPath, {
      method: 'GET',
      headers: { Prefer: 'count=exact' },
    });

    if (!listRes || !listRes.ok) {
      const inspected = await inspectSupabaseError(
        'list_held_refund_reservations',
        listRes,
        'Unable to load held refund reservations.',
      );
      return jsonError(inspected.safeMessage, 503, 'HELD_REFUNDS_UNAVAILABLE');
    }

    const rows = (await listRes.json().catch(() => [])) as Array<Record<string, unknown>>;
    const total = parseContentRangeTotal(listRes, rows.length);

    // Batch-load append-only resolution audit history for all returned reservations
    const auditByRefundId = new Map<string, HeldRefundResolutionAuditRecord[]>();
    const refundIds = rows
      .map((r) => String(r.id || '').trim())
      .filter((id) => UUID_RE.test(id));

    const refundInFilter = buildPostgrestInFilter('refund_id', refundIds, {
      pattern: SAFE_UUID_RE,
    });
    if (refundInFilter) {
      const auditSelect =
        'id,refund_id,order_number,provider,idempotency_key,action,outcome,outcome_code,actor_user_id,actor_role,prior_status,new_status,gateway_refund_id,notes,reconciliation_record_ids,created_at';
      const auditPath =
        `refund_reservation_resolution_audit?${refundInFilter}` +
        `&select=${auditSelect}&order=created_at.desc&limit=250`;

      const auditRes = await supabaseAdminFetch(env, auditPath, { method: 'GET' });
      if (!auditRes || !auditRes.ok) {
        const inspected = await inspectSupabaseError(
          'list_held_refund_resolution_audit',
          auditRes,
          'Unable to load held refund resolution audit history.',
        );
        return jsonError(inspected.safeMessage, 503, 'HELD_REFUND_AUDIT_UNAVAILABLE');
      }

      const auditRows = (await auditRes.json().catch(() => [])) as Array<Record<string, unknown>>;
      for (const aRow of auditRows) {
        const mapped = mapAuditRow(aRow);
        const list = auditByRefundId.get(mapped.refundId) || [];
        list.push(mapped);
        auditByRefundId.set(mapped.refundId, list);
      }
    }

    const items = rows.map((row) => mapReservationRow(row, auditByRefundId));
    return jsonResponse({
      items,
      pagination: buildPaginationMeta(page, limit, total),
      source: 'supabase',
    });
  }

  // 2. POST /api/admin/payments/held-refunds/:refundId/resolve (`payments:manage`)
  const resolveMatch = pathname.match(/^\/api\/admin\/payments\/held-refunds\/([^/]+)\/resolve$/);
  if (resolveMatch && request.method === 'POST') {
    const guard = await requireAdmin(request, env, 'payments:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    let refundId = '';
    try {
      refundId = decodeURIComponent(resolveMatch[1]).trim();
    } catch {
      return jsonError('Invalid refund reservation identifier.', 400, 'INVALID_REFUND_ID');
    }

    if (!UUID_RE.test(refundId)) {
      return jsonError('Refund reservation ID must be a valid UUID.', 400, 'INVALID_REFUND_ID');
    }

    // Fail closed if Supabase is unavailable — never duplicate financial accounting in Worker memory
    if (!isSupabaseConfigured(env)) {
      return jsonError(
        'Authoritative PostgreSQL database is required to resolve held refund reservations.',
        503,
        'HELD_REFUND_DB_REQUIRED',
      );
    }

    const parsed = await parseJsonBody<{
      action?: unknown;
      notes?: unknown;
      gatewayRefundId?: unknown;
      idempotencyKey?: unknown;
      // Intentionally accepted & ignored if a client attempts spoofing:
      actorUserId?: unknown;
      actor_user_id?: unknown;
      actorRole?: unknown;
      role?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const rawAction =
      typeof parsed.data.action === 'string' ? parsed.data.action.trim().toLowerCase() : '';
    if (rawAction !== 'release' && rawAction !== 'confirm_processed') {
      return jsonError(
        describeResolutionCode('INVALID_ACTION', null),
        400,
        'INVALID_ACTION',
      );
    }
    const action: HeldRefundResolutionAction = rawAction;

    const notes = typeof parsed.data.notes === 'string' ? parsed.data.notes.trim() : '';
    if (!notes) {
      return jsonError(
        describeResolutionCode('NOTES_REQUIRED', action),
        400,
        'NOTES_REQUIRED',
      );
    }
    if (notes.length > 1000) {
      return jsonError('Resolution notes must be 1000 characters or fewer.', 400, 'NOTES_TOO_LONG');
    }

    const gatewayRefundId =
      typeof parsed.data.gatewayRefundId === 'string' && parsed.data.gatewayRefundId.trim()
        ? parsed.data.gatewayRefundId.trim()
        : null;

    if (action === 'release' && gatewayRefundId !== null) {
      return jsonError(
        describeResolutionCode('GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE', action),
        400,
        'GATEWAY_REFUND_ID_NOT_ALLOWED_FOR_RELEASE',
      );
    }

    if (action === 'confirm_processed') {
      if (!gatewayRefundId) {
        return jsonError(
          describeResolutionCode('GATEWAY_REFUND_ID_REQUIRED', action),
          400,
          'GATEWAY_REFUND_ID_REQUIRED',
        );
      }
      if (
        gatewayRefundId.length < 3 ||
        gatewayRefundId.length > 255 ||
        WHITESPACE_OR_CTRL_RE.test(gatewayRefundId)
      ) {
        return jsonError(
          describeResolutionCode('INVALID_GATEWAY_REFUND_ID', action),
          400,
          'INVALID_GATEWAY_REFUND_ID',
        );
      }
    }

    const headerIdemKey = (request.headers.get('Idempotency-Key') || '').trim() || null;
    const bodyIdemKey =
      typeof parsed.data.idempotencyKey === 'string' && parsed.data.idempotencyKey.trim()
        ? parsed.data.idempotencyKey.trim()
        : null;

    if (headerIdemKey && bodyIdemKey && headerIdemKey !== bodyIdemKey) {
      return jsonError(
        'Idempotency-Key header does not match idempotencyKey in request body.',
        400,
        'IDEMPOTENCY_KEY_HEADER_MISMATCH',
      );
    }

    const idempotencyKey = headerIdemKey || bodyIdemKey;
    if (
      idempotencyKey &&
      (idempotencyKey.length > 128 || CTRL_CHAR_RE.test(idempotencyKey))
    ) {
      return jsonError(
        describeResolutionCode('INVALID_IDEMPOTENCY_KEY', action),
        400,
        'INVALID_IDEMPOTENCY_KEY',
      );
    }

    // Server-derived authenticated actor identity ONLY (never client-supplied)
    const serverActorUserId = guard.actor.id;
    const serverActorRole = guard.actor.role;

    return withKeyLock(`held_refund_resolve:${refundId}`, async () => {
      const rpcRes = await supabaseAdminFetch(env, 'rpc/resolve_held_refund_reservation', {
        method: 'POST',
        body: JSON.stringify({
          p_refund_id: refundId,
          p_action: action,
          p_notes: notes,
          p_actor_user_id: serverActorUserId,
          p_gateway_refund_id: gatewayRefundId,
          p_raw_meta: {
            source: 'admin_api',
            actorEmail: guard.actor.email,
            actorRole: serverActorRole,
          },
          p_idempotency_key: idempotencyKey,
        }),
      });

      if (!rpcRes || !rpcRes.ok) {
        const inspected = await inspectSupabaseError(
          'resolve_held_refund_reservation',
          rpcRes,
          'Unable to resolve held refund reservation.',
        );
        return jsonResponse(
          {
            ok: false,
            outcome: 'failed',
            code: 'HELD_REFUND_RPC_UNAVAILABLE',
            error: inspected.safeMessage,
            message: inspected.safeMessage,
            idempotentReplay: false,
            refundId,
            orderNumber: null,
            refundStatus: null,
            action,
            gatewayRefundId,
            cumulativeRefundedSubunits: 0,
            cumulativeRefundedINR: 0,
            orderPaymentStatus: null,
            auditId: null,
          } satisfies ResolveHeldRefundReservationResponse & { error: string },
          503,
        );
      }

      const rpcPayload = (await rpcRes.json().catch(() => null)) as
        | Array<Record<string, unknown>>
        | Record<string, unknown>
        | null;
      const row = Array.isArray(rpcPayload)
        ? rpcPayload[0]
        : rpcPayload && typeof rpcPayload === 'object'
          ? rpcPayload
          : null;

      if (!row || typeof row.ok !== 'boolean' || typeof row.code !== 'string') {
        const msg = 'Unexpected response from held refund resolution database RPC.';
        return jsonResponse(
          {
            ok: false,
            outcome: 'failed',
            code: 'INVALID_RPC_RESPONSE',
            error: msg,
            message: msg,
            idempotentReplay: false,
            refundId,
            orderNumber: null,
            refundStatus: null,
            action,
            gatewayRefundId,
            cumulativeRefundedSubunits: 0,
            cumulativeRefundedINR: 0,
            orderPaymentStatus: null,
            auditId: null,
          } satisfies ResolveHeldRefundReservationResponse & { error: string },
          502,
        );
      }

      const rpcOk = Boolean(row.ok);
      const rpcCode = String(row.code);
      const idempotentReplay = Boolean(row.idempotent_replay) || rpcCode === 'ALREADY_RESOLVED';
      const resolvedAction: HeldRefundResolutionAction | null =
        row.action === 'release' || row.action === 'confirm_processed' ? row.action : action;

      let outcome: HeldRefundResolutionOutcome = 'failed';
      let httpStatus = 400;

      if (rpcOk && idempotentReplay) {
        outcome = 'already_resolved';
        httpStatus = 200;
      } else if (rpcOk) {
        outcome = 'resolved';
        httpStatus = 200;
      } else if (rpcCode === 'UNAUTHORIZED_ACTOR') {
        outcome = 'failed';
        httpStatus = 403;
      } else if (NOT_FOUND_CODES.has(rpcCode)) {
        outcome = 'failed';
        httpStatus = 404;
      } else if (CONFLICT_CODES.has(rpcCode)) {
        outcome = 'conflict';
        httpStatus = 409;
      } else if (BAD_REQUEST_CODES.has(rpcCode)) {
        outcome = 'failed';
        httpStatus = 400;
      } else {
        outcome = 'failed';
        httpStatus = 422;
      }

      const message = describeResolutionCode(rpcCode, resolvedAction);
      const body: ResolveHeldRefundReservationResponse & { error?: string } = {
        ok: rpcOk,
        outcome,
        code: rpcCode,
        message,
        ...(rpcOk ? {} : { error: message }),
        idempotentReplay,
        refundId: row.refund_id ? String(row.refund_id) : refundId,
        orderNumber: row.order_number ? String(row.order_number) : null,
        refundStatus: row.refund_status ? String(row.refund_status) : null,
        action: resolvedAction,
        gatewayRefundId: row.gateway_refund_id ? String(row.gateway_refund_id) : null,
        cumulativeRefundedSubunits: Number(row.cumulative_refunded_subunits || 0),
        cumulativeRefundedINR: Number(row.cumulative_refunded_inr || 0),
        orderPaymentStatus: row.order_payment_status ? String(row.order_payment_status) : null,
        auditId: row.audit_id ? String(row.audit_id) : null,
      };

      // Best-effort operational audit trail (financial audit is already committed atomically by 0029)
      await recordAuditLog(env, {
        actorUserId: serverActorUserId,
        actorRole: serverActorRole,
        action: rpcOk
          ? idempotentReplay
            ? 'admin_held_refund_resolution_replayed'
            : 'admin_held_refund_resolved'
          : 'admin_held_refund_resolution_rejected',
        entityType: 'payment',
        entityId: body.orderNumber || refundId,
        changes: {
          refundId: body.refundId,
          orderNumber: body.orderNumber,
          action: resolvedAction,
          outcome,
          code: rpcCode,
          idempotentReplay,
          gatewayRefundId: body.gatewayRefundId,
          auditId: body.auditId,
        },
      });

      return jsonResponse(body, httpStatus);
    });
  }

  return null;
}
