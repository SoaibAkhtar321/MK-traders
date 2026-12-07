import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ORDER_BASELINE,
  attachBaseline,
  computeDelta,
  guardUnversionedPaymentStatus,
  mergeOntoFresh,
  nextUpdatedAtIso,
  readBaseline,
} from '../../worker/lib/orderConcurrency';
import { resetRuntimeState } from '../../worker/lib/state';
import {
  ORDER_STALE_WRITE_CODE,
  findOrderByNumber,
  handleOrderRoutes,
  updateAuthoritativeOrder,
} from '../../worker/modules/orders';
import type { Env } from '../../worker/types';

/**
 * Phase 5 (A5): stale Worker writes must never overwrite authoritative order/payment/refund state.
 *
 * These are UNIT tests against an in-memory fake that implements PostgREST's conditional-PATCH
 * semantics (filters evaluated atomically with the update; `Prefer: return=representation`).
 * They do NOT prove behaviour against real PostgreSQL / hosted Supabase.
 */

const ENV = {
  APP_ENV: 'development',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef',
  REQUIRE_ADMIN_MFA: 'false',
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
} as Env;

type Row = {
  id: string;
  order_number: string;
  payment_status: string;
  fulfillment_status: string;
  refunded_inr: number;
  total_inr: number;
  courier_name: string | null;
  tracking_number: string | null;
  fulfillment_notes: string | null;
  updated_at: string;
  payload: Record<string, unknown>;
};

function makeRow(over: Partial<Row> = {}): Row {
  return {
    id: 'ord-uuid-1',
    order_number: 'MKT-A5-1',
    payment_status: 'pending',
    fulfillment_status: 'pending',
    refunded_inr: 0,
    total_inr: 1000,
    courier_name: null,
    tracking_number: null,
    fulfillment_notes: null,
    updated_at: '2026-12-07T10:00:00.123456+00:00',
    payload: { orderNumber: 'MKT-A5-1', items: [{ productId: 'p1', quantity: 1 }] },
    ...over,
  };
}

/** Fake `orders` table. `beforePatch` lets a test inject a concurrent writer between load and write. */
function installOrdersDb(initial: Row, hooks: { beforePatch?: (row: Row) => void } = {}) {
  const row = initial;
  const patches: Array<{ url: string; body: Record<string, unknown> }> = [];
  let lastPatchUrl = '';
  let bump = 0;

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (!url.includes('/rest/v1/orders')) return new Response(JSON.stringify([]), { status: 200 });

    if (method === 'GET') {
      return new Response(JSON.stringify([{ ...row }]), { status: 200 });
    }
    if (method === 'PATCH') {
      lastPatchUrl = url;
      hooks.beforePatch?.(row);
      const q = new URL(url).searchParams;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      patches.push({ url, body });
      // Conditional filters, evaluated atomically with the update (single-statement semantics).
      const eq = (key: string) => {
        const v = q.get(key);
        return v === null ? null : v.replace(/^eq\./, '');
      };
      const matches =
        eq('order_number') === row.order_number &&
        (eq('updated_at') === null || eq('updated_at') === row.updated_at) &&
        (eq('payment_status') === null || eq('payment_status') === row.payment_status) &&
        (eq('refunded_inr') === null || Number(eq('refunded_inr')) === Number(row.refunded_inr));
      if (!matches) return new Response(JSON.stringify([]), { status: 200 });
      for (const [k, v] of Object.entries(body)) {
        if (k in row) (row as unknown as Record<string, unknown>)[k] = v;
      }
      bump += 1;
      return new Response(JSON.stringify([{ id: row.id, bump }]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  });

  return { row, patches, spy, lastPatchUrl: () => lastPatchUrl };
}

/** Simulates a refund RPC (finalize_order_refund_atomic): bumps refunded_inr, status, updated_at. */
function applyRefundRpc(row: Row, cumulative: number, status: string) {
  row.refunded_inr = cumulative;
  row.payment_status = status;
  row.updated_at = '2026-12-07T10:00:05.654321+00:00';
}

beforeEach(() => {
  resetRuntimeState();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('orderConcurrency (pure)', () => {
  it('attaches the baseline under a symbol: survives spread, never serialised', () => {
    const o = attachBaseline({ orderNumber: 'X', paymentStatus: 'pending' }, '2026-12-07T10:00:00.1+00:00');
    const spread = { ...o, courierName: 'DTDC' };
    expect(readBaseline(spread)?.updatedAt).toBe('2026-12-07T10:00:00.1+00:00');
    expect(JSON.stringify(spread)).not.toContain('baseline');
    expect(Object.keys(spread)).not.toContain(String(ORDER_BASELINE));
    expect(JSON.parse(JSON.stringify(spread))).toEqual({
      orderNumber: 'X',
      paymentStatus: 'pending',
      courierName: 'DTDC',
    });
    expect(readBaseline(JSON.parse(JSON.stringify(spread)))).toBeNull();
  });

  it('computeDelta reports only what the caller changed and ignores updatedAt', () => {
    const o = attachBaseline({ a: 1, b: { c: 2 }, updatedAt: 't0' }, 't0');
    const next = { ...o, a: 1, b: { c: 3 }, updatedAt: 't1', d: 'new' };
    expect(computeDelta(next, readBaseline(o)!)).toEqual({ b: { c: 3 }, d: 'new' });
  });

  it('merges disjoint changes onto the fresh row', () => {
    const loaded = attachBaseline({ fulfillmentStatus: 'pending', courierName: null, paymentStatus: 'pending' }, 't0');
    const snapshot = { ...loaded, courierName: 'DTDC' };
    const fresh = attachBaseline({ fulfillmentStatus: 'pending', courierName: null, paymentStatus: 'paid' }, 't1');
    const d = mergeOntoFresh(fresh, snapshot, readBaseline(loaded)!);
    expect(d.kind).toBe('merged');
    if (d.kind === 'merged') {
      expect(d.order.courierName).toBe('DTDC');
      expect(d.order.paymentStatus).toBe('paid'); // the concurrent change is kept
    }
  });

  it('reports a true conflict when the same field changed concurrently to a different value', () => {
    const loaded = attachBaseline({ paymentStatus: 'pending', fulfillmentStatus: 'pending' }, 't0');
    const snapshot = { ...loaded, paymentStatus: 'abandoned', fulfillmentStatus: 'cancelled' };
    const fresh = attachBaseline({ paymentStatus: 'paid', fulfillmentStatus: 'confirmed' }, 't1');
    const d = mergeOntoFresh(fresh, snapshot, readBaseline(loaded)!);
    expect(d.kind).toBe('conflict');
    if (d.kind === 'conflict') {
      expect(d.conflictingKeys.sort()).toEqual(['fulfillmentStatus', 'paymentStatus']);
    }
  });

  it('treats a caller change equal to the fresh value as already applied (post-RPC sync)', () => {
    const loaded = attachBaseline({ paymentStatus: 'paid', refundedINR: 0 }, 't0');
    const snapshot = { ...loaded, paymentStatus: 'partially_refunded', refundedINR: 300 };
    const fresh = attachBaseline({ paymentStatus: 'partially_refunded', refundedINR: 300 }, 't1');
    const d = mergeOntoFresh(fresh, snapshot, readBaseline(loaded)!);
    expect(d.kind).toBe('merged');
    if (d.kind === 'merged') expect(d.ignoredRefundKeys).toEqual(['refundedINR']);
  });

  it('never takes refund-owned totals from a snapshot', () => {
    const loaded = attachBaseline({ paymentStatus: 'paid', refundedINR: 0, courierName: null }, 't0');
    const snapshot = { ...loaded, refundedINR: 50, courierName: 'X' };
    const fresh = attachBaseline({ paymentStatus: 'partially_refunded', refundedINR: 400, courierName: null }, 't1');
    const d = mergeOntoFresh(fresh, snapshot, readBaseline(loaded)!);
    expect(d.kind).toBe('merged');
    if (d.kind === 'merged') {
      expect(d.order.refundedINR).toBe(400);
      expect(d.order.paymentStatus).toBe('partially_refunded');
      expect(d.order.courierName).toBe('X');
    }
  });

  it('guardUnversionedPaymentStatus never regresses paid/refund states', () => {
    expect(guardUnversionedPaymentStatus('paid', 'abandoned')).toBe('paid');
    expect(guardUnversionedPaymentStatus('paid', 'pending')).toBe('paid');
    expect(guardUnversionedPaymentStatus('partially_refunded', 'paid')).toBe('partially_refunded');
    expect(guardUnversionedPaymentStatus('refunded', 'pending')).toBe('refunded');
    expect(guardUnversionedPaymentStatus('paid', 'partially_refunded')).toBe('paid'); // RPC-owned
    expect(guardUnversionedPaymentStatus('pending', 'paid')).toBe('paid'); // legitimate forward move
    expect(guardUnversionedPaymentStatus('pending', 'failed')).toBe('failed');
  });

  it('nextUpdatedAtIso is strictly newer than the expected version', () => {
    const exp = '2026-12-07T10:00:00.500000+00:00';
    expect(nextUpdatedAtIso('2026-12-07T10:00:01.000Z', exp)).toBe('2026-12-07T10:00:01.000Z');
    const same = nextUpdatedAtIso('2026-12-07T10:00:00.500Z', exp);
    expect(Date.parse(same)).toBeGreaterThan(Date.parse(exp));
    const older = nextUpdatedAtIso('2026-12-07T09:00:00.000Z', exp);
    expect(Date.parse(older)).toBeGreaterThan(Date.parse(exp));
  });
});

describe('updateAuthoritativeOrder (A5 compare-and-set)', () => {
  it('loads orders with a baseline and the baseline never reaches the persisted payload', async () => {
    const db = installOrdersDb(makeRow());
    const order = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    expect(readBaseline(order)?.updatedAt).toBe('2026-12-07T10:00:00.123456+00:00');
    const res = await updateAuthoritativeOrder(ENV, {
      ...order,
      fulfillmentStatus: 'confirmed',
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    expect(JSON.stringify(db.patches[0].body)).not.toContain('mk.traders');
    expect(db.row.fulfillment_status).toBe('confirmed');
  });

  it('sends an atomic compare-and-set filter and NEVER writes refunded_inr', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid', refunded_inr: 250 }));
    const order = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    const res = await updateAuthoritativeOrder(ENV, {
      ...order,
      courierName: 'DTDC',
      refundedINR: 0, // stale/hostile value a snapshot must not be able to write
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    const url = new URL(db.patches[0].url);
    expect(url.searchParams.get('updated_at')).toBe('eq.2026-12-07T10:00:00.123456+00:00');
    expect(db.patches[0].url).toContain('updated_at=eq.2026-12-07T10%3A00%3A00.123456%2B00%3A00');
    expect(url.searchParams.get('payment_status')).toBe('eq.paid');
    expect(url.searchParams.get('refunded_inr')).toBe('eq.250');
    expect(url.searchParams.get('select')).toBe('id');
    expect(Object.keys(db.patches[0].body)).not.toContain('refunded_inr');
    expect(db.row.refunded_inr).toBe(250);
  });

  it('rejects a stale reconcile "abandon" of an order a webhook already marked paid', async () => {
    const db = installOrdersDb(makeRow());
    const stale = (await findOrderByNumber(ENV, 'MKT-A5-1'))!; // reconcile loads: pending
    // webhook confirms payment before reconcile writes
    db.row.payment_status = 'paid';
    db.row.fulfillment_status = 'confirmed';
    db.row.updated_at = '2026-12-07T10:00:02.000001+00:00';

    const res = await updateAuthoritativeOrder(ENV, {
      ...stale,
      paymentStatus: 'abandoned',
      fulfillmentStatus: 'cancelled',
      updatedAt: new Date().toISOString(),
    });
    expect(res).toMatchObject({ ok: false, stale: true, code: ORDER_STALE_WRITE_CODE });
    expect(db.row.payment_status).toBe('paid');
    expect(db.row.fulfillment_status).toBe('confirmed');
  });

  it('does not lower refunded_inr or revert a refund state when a stale snapshot changes other fields', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid' }));
    const stale = (await findOrderByNumber(ENV, 'MKT-A5-1'))!; // loaded before the refund
    applyRefundRpc(db.row, 400, 'partially_refunded'); // refund RPC lands afterwards

    const res = await updateAuthoritativeOrder(ENV, {
      ...stale,
      courierName: 'DTDC',
      trackingNumber: 'TRK1',
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true); // disjoint change merged
    expect(db.row.refunded_inr).toBe(400);
    expect(db.row.payment_status).toBe('partially_refunded');
    expect(db.row.courier_name).toBe('DTDC');
    expect(db.row.tracking_number).toBe('TRK1');
    expect((db.row.payload as Record<string, unknown>).refundedINR).toBe(400);
    expect((db.row.payload as Record<string, unknown>).paymentStatus).toBe('partially_refunded');
  });

  it('refund-route style sync after the RPC succeeds (no false stale error, RPC totals win)', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid' }));
    const existing = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    applyRefundRpc(db.row, 300, 'partially_refunded');
    const res = await updateAuthoritativeOrder(ENV, {
      ...existing,
      paymentStatus: 'partially_refunded',
      refundedINR: 300,
      refundedSubunits: 30000,
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    expect(db.row.refunded_inr).toBe(300);
    expect(db.row.payment_status).toBe('partially_refunded');
  });

  it('a refund snapshot with the WRONG total cannot overwrite what the RPC wrote', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid' }));
    const existing = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    applyRefundRpc(db.row, 300, 'partially_refunded');
    const res = await updateAuthoritativeOrder(ENV, {
      ...existing,
      paymentStatus: 'partially_refunded',
      refundedINR: 10,
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    expect(db.row.refunded_inr).toBe(300);
  });

  it('rejects same-field concurrent changes with a stale-write conflict and writes nothing', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid', fulfillment_status: 'confirmed' }));
    const stale = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    db.row.fulfillment_status = 'cancelled';
    db.row.updated_at = '2026-12-07T10:00:03.000001+00:00';
    const before = JSON.stringify(db.row);
    const res = await updateAuthoritativeOrder(ENV, {
      ...stale,
      fulfillmentStatus: 'shipped',
      courierName: 'DTDC',
      updatedAt: new Date().toISOString(),
    });
    expect(res).toMatchObject({ ok: false, stale: true, code: ORDER_STALE_WRITE_CODE });
    expect(JSON.stringify(db.row)).toBe(before);
  });

  it('two concurrent writers from the same baseline: disjoint changes both survive (no lost update)', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid', fulfillment_status: 'confirmed' }));
    const a = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    const b = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    const [ra, rb] = await Promise.all([
      updateAuthoritativeOrder(ENV, { ...a, courierName: 'DTDC', updatedAt: new Date().toISOString() }),
      updateAuthoritativeOrder(ENV, { ...b, fulfillmentNotes: 'fragile', updatedAt: new Date().toISOString() }),
    ]);
    expect(ra.ok).toBe(true);
    expect(rb.ok).toBe(true);
    expect(db.row.courier_name).toBe('DTDC');
    expect(db.row.fulfillment_notes).toBe('fragile');
  });

  it('two concurrent writers changing the same field: exactly one wins, the other is rejected', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid', fulfillment_status: 'confirmed' }));
    const a = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    const b = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    const results = await Promise.all([
      updateAuthoritativeOrder(ENV, { ...a, fulfillmentStatus: 'shipped', updatedAt: new Date().toISOString() }),
      updateAuthoritativeOrder(ENV, { ...b, fulfillmentStatus: 'cancelled', updatedAt: new Date().toISOString() }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const loser = results.find((r) => !r.ok)!;
    expect(loser).toMatchObject({ stale: true, code: ORDER_STALE_WRITE_CODE });
    expect(['shipped', 'cancelled']).toContain(db.row.fulfillment_status);
  });

  it('catches a writer that did not bump updated_at via the payment_status / refunded_inr conditions', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid' }));
    const stale = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    db.row.refunded_inr = 120; // changed WITHOUT touching updated_at
    db.row.payment_status = 'partially_refunded';
    const res = await updateAuthoritativeOrder(ENV, {
      ...stale,
      courierName: 'DTDC',
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    expect(db.row.refunded_inr).toBe(120);
    expect(db.row.payment_status).toBe('partially_refunded');
  });

  it('unversioned snapshots: never regress paid / refund states and never write refunded_inr', async () => {
    const db = installOrdersDb(makeRow({ payment_status: 'paid', refunded_inr: 0 }));
    const res = await updateAuthoritativeOrder(ENV, {
      orderNumber: 'MKT-A5-1',
      paymentStatus: 'pending', // e.g. a proof upload built from a stale draft
      fulfillmentStatus: 'pending',
      refundedINR: 0,
      updatedAt: new Date().toISOString(),
    });
    expect(res.ok).toBe(true);
    expect(db.row.payment_status).toBe('paid');
    expect(Object.keys(db.patches[0].body)).not.toContain('refunded_inr');

    applyRefundRpc(db.row, 200, 'partially_refunded');
    const res2 = await updateAuthoritativeOrder(ENV, {
      orderNumber: 'MKT-A5-1',
      paymentStatus: 'paid',
      refundedINR: 0,
      updatedAt: new Date().toISOString(),
    });
    expect(res2.ok).toBe(true);
    expect(db.row.payment_status).toBe('partially_refunded');
    expect(db.row.refunded_inr).toBe(200);
  });

  it('fails closed when the write response cannot prove the compare-and-set matched', async () => {
    installOrdersDb(makeRow());
    const order = (await findOrderByNumber(ENV, 'MKT-A5-1'))!;
    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
    const res = await updateAuthoritativeOrder(ENV, { ...order, courierName: 'X', updatedAt: new Date().toISOString() });
    expect(res.ok).toBe(false);
    expect(res.stale).toBeUndefined();
  });

  it('reports ORDER_NOT_FOUND instead of a silent success when the row does not exist', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify([]), { status: 200 }));
    const res = await updateAuthoritativeOrder(ENV, {
      orderNumber: 'MKT-NOPE',
      paymentStatus: 'pending',
      updatedAt: new Date().toISOString(),
    });
    expect(res).toMatchObject({ ok: false, code: 'ORDER_NOT_FOUND' });
  });

  it('local development path (no Supabase) is unchanged', async () => {
    const res = await updateAuthoritativeOrder(
      { APP_ENV: 'development', SESSION_SECRET: 'x'.repeat(32) } as Env,
      { orderNumber: 'MKT-LOCAL-1', paymentStatus: 'paid', refundedINR: 5, updatedAt: new Date().toISOString() },
    );
    expect(res.ok).toBe(true);
  });
});

describe('admin routes surface stale writes as 409', () => {
  function makeJwt(sub: string, email: string): string {
    const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const p = btoa(JSON.stringify({ sub, email, aal: 'aal2', exp: Math.floor(Date.now() / 1000) + 3600 }));
    return `${h}.${p}.sig`;
  }

  it('PATCH /api/admin/orders/:n/fulfillment returns 409 ORDER_STALE_WRITE and keeps the concurrent paid state', async () => {
    const row = makeRow({ payment_status: 'pending' });
    const orders = installOrdersDb(row);
    const dbFetch = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = dbFetch.getMockImplementation()!;
    // Wrap: handle auth endpoints, delegate orders, and inject a concurrent webhook before the PATCH lands.
    let injected = false;
    dbFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: '00000000-0000-0000-0000-000000000001', email: 'admin@mktraders.in' }), { status: 200 });
      }
      if (url.includes('/rest/v1/user_roles')) return new Response(JSON.stringify([{ role: 'super_admin' }]), { status: 200 });
      if (url.includes('/rest/v1/revoked_admin_sessions')) return new Response(JSON.stringify([]), { status: 200 });
      if (url.includes('/rest/v1/rpc/check_rate_limit')) {
        return new Response(JSON.stringify([{ allowed: true, current_count: 1, retry_after_seconds: 0, locked: false }]), { status: 200 });
      }
      if (url.includes('/rest/v1/orders') && method === 'PATCH' && !injected) {
        injected = true;
        orders.row.payment_status = 'paid'; // webhook lands between admin's read and write
        orders.row.fulfillment_status = 'confirmed';
        orders.row.updated_at = '2026-12-07T10:00:09.000001+00:00';
      }
      return inner(input, init);
    });

    const res = await handleOrderRoutes(
      new Request('https://mktraders.in/api/admin/orders/MKT-A5-1/fulfillment', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${makeJwt('00000000-0000-0000-0000-000000000001', 'admin@mktraders.in')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paymentStatus: 'failed', fulfillmentStatus: 'cancelled' }),
      }),
      ENV,
      '/api/admin/orders/MKT-A5-1/fulfillment',
    );
    expect(res?.status).toBe(409);
    expect(((await res?.json()) as { code?: string }).code).toBe(ORDER_STALE_WRITE_CODE);
    expect(orders.row.payment_status).toBe('paid');
    expect(orders.row.fulfillment_status).toBe('confirmed');
  });
});
