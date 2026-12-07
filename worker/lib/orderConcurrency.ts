/**
 * Phase 5 (A5): stale-write protection for Worker writes to `public.orders`.
 *
 * A Worker order snapshot is loaded, then (often after gateway or RPC calls) written back. Without a
 * version check, any change made in between (a refund RPC, a webhook, an admin action) is silently
 * reverted. This module provides the pure pieces used by `updateAuthoritativeOrder`:
 *
 *  - a load-time BASELINE attached to hydrated orders under a Symbol key. Object spread copies
 *    enumerable symbol keys, so `{ ...order, x }` keeps its baseline, while JSON.stringify ignores it
 *    (the baseline is never persisted into `payload` or returned to clients);
 *  - a field-level three-way merge (baseline / snapshot / fresh row);
 *  - the ownership rule: refund totals are owned by the refund RPCs, never by a Worker snapshot.
 */

export const ORDER_BASELINE: unique symbol = Symbol.for('mk.traders.order.baseline') as never;

export interface OrderBaseline {
  /** orders.updated_at exactly as returned by PostgREST (microsecond precision preserved). */
  updatedAt: string | null;
  /** key -> JSON.stringify(value) at load time. */
  fields: Record<string, string>;
}

/** Keys that only the refund RPCs may change. A Worker snapshot never writes them. */
export const REFUND_OWNED_KEYS: ReadonlySet<string> = new Set(['refundedINR', 'refundedSubunits']);

/** `updatedAt` is the version itself, not a mergeable business field. */
const NON_MERGE_KEYS: ReadonlySet<string> = new Set(['updatedAt']);

const POSITIVE_PAYMENT_STATES: ReadonlySet<string> = new Set([
  'paid',
  'sandbox_paid',
  'partially_refunded',
  'refunded',
]);
const NEGATIVE_PAYMENT_STATES: ReadonlySet<string> = new Set(['pending', 'failed', 'abandoned']);

function ser(value: unknown): string {
  const s = JSON.stringify(value === undefined ? null : value);
  return s === undefined ? 'null' : s;
}

/** Attach a baseline to a freshly hydrated order. Returns the same object. */
export function attachBaseline<T extends Record<string, unknown>>(
  order: T,
  updatedAt: unknown,
): T {
  const fields: Record<string, string> = {};
  for (const key of Object.keys(order)) {
    if (NON_MERGE_KEYS.has(key)) continue;
    fields[key] = ser(order[key]);
  }
  const baseline: OrderBaseline = {
    updatedAt: typeof updatedAt === 'string' && updatedAt ? updatedAt : null,
    fields,
  };
  (order as Record<PropertyKey, unknown>)[ORDER_BASELINE] = baseline;
  return order;
}

export function readBaseline(order: Record<string, unknown>): OrderBaseline | null {
  const b = (order as Record<PropertyKey, unknown>)[ORDER_BASELINE];
  if (!b || typeof b !== 'object') return null;
  const bb = b as OrderBaseline;
  return bb.fields && typeof bb.fields === 'object' ? bb : null;
}

/** Keys the caller changed relative to the baseline it loaded. */
export function computeDelta(
  snapshot: Record<string, unknown>,
  baseline: OrderBaseline,
): Record<string, unknown> {
  const delta: Record<string, unknown> = {};
  for (const key of Object.keys(snapshot)) {
    if (NON_MERGE_KEYS.has(key)) continue;
    if (ser(snapshot[key]) !== (baseline.fields[key] ?? ser(undefined))) {
      delta[key] = snapshot[key];
    }
  }
  return delta;
}

export type MergeDecision =
  | {
      kind: 'merged';
      order: Record<string, unknown>;
      /** Refund-owned keys the caller tried to change; deliberately not written. */
      ignoredRefundKeys: string[];
    }
  | { kind: 'conflict'; conflictingKeys: string[]; reason: string };

/**
 * Three-way merge of a stale snapshot onto the fresh row.
 *  - a caller change equal to the fresh value is already applied: dropped;
 *  - a caller change to a key nobody else touched since the baseline: applied;
 *  - a caller change to a key that ALSO changed concurrently to a different value: true conflict;
 *  - refund-owned keys are never taken from the snapshot (the RPC that owns them already wrote them).
 */
export function mergeOntoFresh(
  fresh: Record<string, unknown>,
  snapshot: Record<string, unknown>,
  baseline: OrderBaseline,
): MergeDecision {
  const delta = computeDelta(snapshot, baseline);
  const ignoredRefundKeys: string[] = [];
  const conflictingKeys: string[] = [];
  const apply: Record<string, unknown> = {};

  for (const key of Object.keys(delta)) {
    if (REFUND_OWNED_KEYS.has(key)) {
      ignoredRefundKeys.push(key);
      continue;
    }
    const callerValue = delta[key];
    if (ser(callerValue) === ser(fresh[key])) continue; // already in the row
    const freshChangedSinceBaseline = ser(fresh[key]) !== (baseline.fields[key] ?? ser(undefined));
    if (freshChangedSinceBaseline) {
      conflictingKeys.push(key);
      continue;
    }
    apply[key] = callerValue;
  }

  if (conflictingKeys.length > 0) {
    return {
      kind: 'conflict',
      conflictingKeys,
      reason: `Concurrent change to: ${conflictingKeys.join(', ')}`,
    };
  }

  const merged: Record<string, unknown> = { ...fresh, ...apply };
  if (typeof snapshot.updatedAt === 'string') merged.updatedAt = snapshot.updatedAt;
  const freshBaseline = readBaseline(fresh);
  if (freshBaseline) (merged as Record<PropertyKey, unknown>)[ORDER_BASELINE] = freshBaseline;
  return { kind: 'merged', order: merged, ignoredRefundKeys };
}

/**
 * For snapshots that carry no baseline (built from a source that never recorded one): the value that
 * must be written for payment_status given the fresh row. Never regress a positive/refund state to a
 * negative one and never leave a refund state; refund states are owned by the refund RPCs.
 */
export function guardUnversionedPaymentStatus(
  freshStatus: unknown,
  snapshotStatus: unknown,
): string {
  const fresh = String(freshStatus || 'pending');
  const snap = String(snapshotStatus || 'pending');
  if (fresh === 'partially_refunded' || fresh === 'refunded') return fresh;
  if (snap === 'partially_refunded' || snap === 'refunded') return fresh; // RPC-owned
  if (POSITIVE_PAYMENT_STATES.has(fresh) && NEGATIVE_PAYMENT_STATES.has(snap)) return fresh;
  return snap;
}

/** Strictly-newer updated_at for the write, so a compare-and-set can never be satisfied by ABA. */
export function nextUpdatedAtIso(requestedIso: string, expected: string | null): string {
  if (!expected) return requestedIso;
  const req = Date.parse(requestedIso);
  const exp = Date.parse(expected);
  if (Number.isFinite(req) && Number.isFinite(exp) && req > exp) return requestedIso;
  const base = Number.isFinite(exp) ? exp : Date.now();
  return new Date(Math.max(base + 1, Date.now())).toISOString();
}
