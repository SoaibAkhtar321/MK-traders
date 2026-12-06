import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SUPABASE_TEST_URL = process.env.SUPABASE_TEST_URL?.trim() || '';
const SUPABASE_TEST_SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_KEY?.trim() || '';
const HAS_LIVE_TEST_DB = Boolean(SUPABASE_TEST_URL && SUPABASE_TEST_SERVICE_KEY);

async function restCall(path: string, init?: RequestInit) {
  return fetch(`${SUPABASE_TEST_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_TEST_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_TEST_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
}

describe('SQL migration chain static integrity (0001-0024)', () => {
  it('maintains sequential forward-only migrations 0001..0024 with durable 0017-0024 tables, RPCs, and service_role grants', () => {
    const migrationsDir = join(process.cwd(), 'supabase', 'migrations');
    expect(existsSync(migrationsDir)).toBe(true);
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(24);
    expect(files.some((f) => f.startsWith('0016_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0017_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0018_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0019_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0020_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0021_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0022_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0023_'))).toBe(true);
    expect(files.some((f) => f.startsWith('0024_'))).toBe(true);

    const sql17 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0017_'))!), 'utf8');
    expect(sql17).toContain('CREATE OR REPLACE FUNCTION public.reserve_order_refund_atomic');
    expect(sql17).toContain('CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic');
    expect(sql17).toContain('CREATE TABLE IF NOT EXISTS public.order_return_restocks');
    expect(sql17).toContain('CREATE OR REPLACE FUNCTION public.approve_return_restock_atomic');
    expect(sql17).toContain('CREATE OR REPLACE FUNCTION public.defer_webhook_processing');
    expect(sql17).toContain("'unresolved'");
    expect(sql17).toContain("'unknown'");
    expect(sql17).toContain('CREATE TABLE IF NOT EXISTS public.push_notification_deliveries');
    expect(sql17).toContain('uq_push_deliveries_outbox_sub');
    expect(sql17).toContain('REVOKE ALL ON TABLE public.push_notification_deliveries FROM PUBLIC, anon, authenticated');
    expect(sql17).toContain('GRANT EXECUTE ON FUNCTION public.reserve_order_refund_atomic');
    expect(sql17).toContain('GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic');
    expect(sql17).toContain('GRANT EXECUTE ON FUNCTION public.defer_webhook_processing');

    const sql18 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0018_'))!), 'utf8');
    expect(sql18).toContain('CREATE TABLE IF NOT EXISTS public.push_notification_preferences');
    expect(sql18).toContain('last_used_at');

    const sql19 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0019_'))!), 'utf8');
    expect(sql19).toContain('CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic');
    expect(sql19).toContain('CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic');
    expect(sql19).toContain('CREATE OR REPLACE FUNCTION public.approve_return_restock_atomic');
    expect(sql19).toContain('CREATE OR REPLACE FUNCTION public.claim_due_push_outbox');
    expect(sql19).toContain('REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated');
    expect(sql19).toContain('REVOKE ALL ON TABLE public.push_notification_preferences FROM PUBLIC, anon, authenticated');

    const sql20 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0020_'))!), 'utf8');
    // D1: ON CONFLICT ON CONSTRAINT resolves ambiguous user_id/role_scope/endpoint output variables
    expect(sql20).toContain('CREATE OR REPLACE FUNCTION public.upsert_push_subscription_atomic');
    expect(sql20).toContain('ON CONFLICT ON CONSTRAINT uq_push_subscriptions_user_scope_endpoint');
    expect(sql20).not.toContain('ON CONFLICT (user_id, role_scope, endpoint)');
    expect(sql20).toContain('GRANT EXECUTE ON FUNCTION public.upsert_push_subscription_atomic');
    // D2: Database-level zero/negative-amount refund guard
    expect(sql20).toContain('CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic');
    expect(sql20).toContain('UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED');
    expect(sql20).toContain('UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED');
    expect(sql20).toContain('INVALID_ZERO_AMOUNT_IGNORED');
    expect(sql20).toContain('GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic');
    // D3: Narrowly scoped server-validated relinquishment RPC
    expect(sql20).toContain('CREATE OR REPLACE FUNCTION public.relinquish_push_endpoint_atomic');
    expect(sql20).toContain('REVOKE ALL ON FUNCTION public.relinquish_push_endpoint_atomic');
    expect(sql20).toContain('GRANT EXECUTE ON FUNCTION public.relinquish_push_endpoint_atomic');

    const sql21 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0021_'))!), 'utf8');
    // N1: Explicitly qualified table aliases in claim_due_push_outbox (no #variable_conflict shortcut)
    expect(sql21).toContain('CREATE OR REPLACE FUNCTION public.claim_due_push_outbox');
    expect(sql21).toContain('UPDATE public.push_notification_outbox AS o');
    expect(sql21).toContain('AND o.attempt_count >= o.max_attempts');
    expect(sql21).toContain('AND o.attempt_count < o.max_attempts');
    expect(sql21).not.toMatch(/^\s*#variable_conflict\b/m);
    expect(sql21).toContain('REVOKE ALL ON FUNCTION public.claim_due_push_outbox(integer)');
    expect(sql21).toContain('GRANT EXECUTE ON FUNCTION public.claim_due_push_outbox(integer)');
    // N2: Distinct handling of positive-subunit refunds converting to 0.00 INR
    expect(sql21).toContain('CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic');
    expect(sql21).toContain('POSITIVE_SUBUNIT_ZERO_INR_REVIEW_REQUIRED');
    expect(sql21).toContain('REVOKE ALL ON FUNCTION public.record_webhook_refund_atomic');
    expect(sql21).toContain('GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic');

    const sql22 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0022_'))!), 'utf8');
    // F4: orders.refunded_inr precision upgraded to numeric(12, 2)
    expect(sql22).toContain('ALTER COLUMN refunded_inr TYPE numeric(12, 2)');
    // F5/F6: durable webhook quarantine + admin resolution RPC
    expect(sql22).toContain('ADD COLUMN IF NOT EXISTS review_required boolean NOT NULL DEFAULT false');
    expect(sql22).toContain('ADD COLUMN IF NOT EXISTS quarantine_reason text');
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.quarantine_webhook_processing');
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.resolve_unresolved_webhook_event_atomic');
    expect(sql22).toContain('GRANT EXECUTE ON FUNCTION public.quarantine_webhook_processing');
    expect(sql22).toContain('GRANT EXECUTE ON FUNCTION public.resolve_unresolved_webhook_event_atomic');
    // F3 & F7: cross-order gateway_refund_id guard + order/payment currency enforcement + currency-scoped subunit totals
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.reserve_order_refund_atomic');
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic');
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic');
    expect(sql22).toContain('CREATE OR REPLACE FUNCTION public.get_admin_analytics');
    expect(sql22).toContain('CROSS_ORDER_GATEWAY_REFUND_CONFLICT');
    expect(sql22).toContain('REFUND_CURRENCY_MISMATCH');
    expect(sql22).toContain("UPPER(COALESCE(NULLIF(trim(r.refund_currency), ''), v_order_currency)) = v_order_currency");

    const sql23 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0023_'))!), 'utf8');
    // F4: Durable financial reconciliation records + strict non-lowering backfill
    expect(sql23).toContain('CREATE TABLE IF NOT EXISTS public.financial_reconciliation_records');
    expect(sql23).toContain('REVOKE ALL ON TABLE public.financial_reconciliation_records FROM PUBLIC, anon, authenticated');
    expect(sql23).toContain('GRANT ALL ON TABLE public.financial_reconciliation_records TO service_role');
    expect(sql23).toContain('backfill_legacy_refund_discrepancy');
    expect(sql23).toContain('backfill_over_refund_discrepancy');
    // F5-A / F5-B / F5-C: Webhook lifecycle & quarantine/resolve hardening
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.begin_webhook_processing');
    expect(sql23).toContain('p_allow_quarantined_retry boolean DEFAULT false');
    expect(sql23).toContain("'quarantined'");
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.complete_webhook_processing');
    expect(sql23).toContain('p_resolved_action text DEFAULT NULL');
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.fail_webhook_processing');
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.defer_webhook_processing');
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.resolve_unresolved_webhook_event_atomic');
    expect(sql23).toContain('UNVERIFIED_ORDER_ASSOCIATION');
    // F3 & FX/over-refund SQL protection
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.finalize_order_refund_atomic');
    expect(sql23).toContain('CREATE OR REPLACE FUNCTION public.record_webhook_refund_atomic');
    expect(sql23).toContain('EXCEPTION WHEN unique_violation');
    expect(sql23).toContain('over_refund_blocked');
    const sql23Flat = sql23.replace(/\s+/g, ' ');
    expect(sql23Flat).toContain('GRANT EXECUTE ON FUNCTION public.begin_webhook_processing( text, text, text, jsonb, boolean ) TO service_role');
    expect(sql23Flat).toContain('GRANT EXECUTE ON FUNCTION public.complete_webhook_processing( text, text, text, uuid ) TO service_role');

    const sql24 = readFileSync(join(migrationsDir, files.find((f) => f.startsWith('0024_'))!), 'utf8');
    expect(sql24).not.toMatch(/DELETE\s+FROM\s+public\.order_refunds/i);
    expect(sql24).toContain("'merged'");
    expect(sql24).toContain('refund_backfill_evaluated_at');
    expect(sql24).toContain('CREATE TABLE IF NOT EXISTS public.provider_refund_ledger');
    expect(sql24).toContain('REVOKE ALL ON TABLE public.provider_refund_ledger FROM PUBLIC, anon, authenticated');
    expect(sql24).toContain('GRANT ALL ON TABLE public.provider_refund_ledger TO service_role');
    expect(sql24).toContain('CREATE OR REPLACE FUNCTION public.extract_webhook_order_identifiers');
    expect(sql24).toContain('GREATEST(v_processed_sub, v_legacy_sub) + v_inflight_sub');
    expect(sql24).toContain('GRANT EXECUTE ON FUNCTION public.reserve_order_refund_atomic(text, text, numeric, text, bigint, text, text, uuid) TO service_role');
    expect(sql24).toContain('GRANT EXECUTE ON FUNCTION public.finalize_order_refund_atomic(uuid, text, text, text, text, jsonb) TO service_role');
    expect(sql24).toContain('GRANT EXECUTE ON FUNCTION public.record_webhook_refund_atomic(text, text, text, text, text, bigint, numeric, uuid, text, text, jsonb) TO service_role');
  });
});

describe.runIf(HAS_LIVE_TEST_DB)('Supabase Postgres RPC integration tests (staging DB)', () => {
  it('enforces adjust_inventory_atomic signature (p_actor_user_id) and stable return contract', async () => {
    const missingRes = await restCall('rpc/adjust_inventory_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_product_id: `nonexistent-test-prod-${Date.now()}`,
        p_variant_id: null,
        p_sku: null,
        p_delta: -1,
        p_reason: 'vitest integration check',
        p_reference_id: `vitest-${Date.now()}`,
        p_actor_user_id: null,
        p_actor_role: 'admin',
        p_movement_type: 'manual_adjustment',
      }),
    });
    expect(missingRes.ok).toBe(true);
    const rows = (await missingRes.json()) as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      ok: false,
      error_code: 'PRODUCT_NOT_FOUND',
    });
  });

  it('supports two-phase webhook lifecycle: begin -> fail -> retry -> complete -> duplicate', async () => {
    const eventId = `evt_int_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // 1. First claim succeeds
    const begin1 = await restCall('rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true, step: 1 },
      }),
    });
    expect(begin1.ok).toBe(true);
    const begin1Rows = (await begin1.json()) as Array<{ outcome?: string }>;
    expect(begin1Rows[0]?.outcome).toBe('claimed');

    // 2. Simulated downstream failure marks event failed so retry is allowed
    const failRes = await restCall('rpc/fail_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_error: 'simulated transient error',
      }),
    });
    expect(failRes.ok).toBe(true);

    // 3. Gateway retry re-claims cleanly
    const begin2 = await restCall('rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true, step: 2 },
      }),
    });
    expect(begin2.ok).toBe(true);
    const begin2Rows = (await begin2.json()) as Array<{ outcome?: string }>;
    expect(begin2Rows[0]?.outcome).toBe('claimed');

    // 4. Completion marks event processed
    const completeRes = await restCall('rpc/complete_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
      }),
    });
    expect(completeRes.ok).toBe(true);

    // 5. Subsequent delivery is rejected as duplicate
    const begin3 = await restCall('rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true, step: 3 },
      }),
    });
    expect(begin3.ok).toBe(true);
    const begin3Rows = (await begin3.json()) as Array<{ outcome?: string }>;
    expect(begin3Rows[0]?.outcome).toBe('duplicate');
  });

  it('returns IST-bucketed admin analytics matching the Worker/UI contract', async () => {
    const now = new Date();
    const from = new Date(now.getTime() - 30 * 86400_000);
    const res = await restCall('rpc/get_admin_analytics', {
      method: 'POST',
      body: JSON.stringify({
        p_from: from.toISOString(),
        p_to: now.toISOString(),
        p_granularity: 'day',
      }),
    });
    expect(res.ok).toBe(true);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data).toBeTruthy();
    expect(data.timezone).toBe('Asia/Kolkata');
    expect(data.kpis).toBeTruthy();
    expect(data.previousKpis).toBeTruthy();
    expect(Array.isArray(data.series)).toBe(true);
    expect(Array.isArray(data.byCategory)).toBe(true);
    expect(Array.isArray(data.topProducts)).toBe(true);
    expect(Array.isArray(data.byStatus)).toBe(true);
    expect(Array.isArray(data.byPaymentMethod)).toBe(true);
    expect(Array.isArray(data.lowStock)).toBe(true);
  });

  it('enforces atomic concurrent stock deduction and order idempotency in Postgres', async () => {
    const stamp = Date.now();
    const prodId = `int-stock-prod-${stamp}`;
    const orderNum1 = `MKT-INT-A-${stamp}`;
    const orderNum2 = `MKT-INT-B-${stamp}`;
    const idemKey = `idem-int-${stamp}`;

    try {
      // Seed temporary test product with stock_quantity = 1
      const seedRes = await restCall('products', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          id: prodId,
          slug: prodId,
          name: 'Integration Test Product',
          category_slug: 'rice',
          status: 'published',
          availability: 'in_stock',
          in_stock: true,
          stock_quantity: 1,
          low_stock_threshold: 1,
          payload: { id: prodId, slug: prodId, name: 'Integration Test Product', variants: [] },
        }),
      });
      expect(seedRes.ok).toBe(true);

      const baseBody = {
        p_idempotency_key: idemKey,
        p_request_hash: 'hash-consistent',
        p_order_number: orderNum1,
        p_user_id: null,
        p_customer_name: 'Staging Test Buyer',
        p_customer_email: 'staging@example.com',
        p_customer_phone: '+91 90000 00001',
        p_company_name: null,
        p_gstin: null,
        p_delivery_address: 'Rampur, UP 244927',
        p_delivery_instructions: null,
        p_payment_method: 'cod',
        p_payment_provider: 'cod',
        p_payment_status: 'pending',
        p_fulfillment_status: 'pending',
        p_shipping_method: 'domestic_standard',
        p_shipping_label: 'Standard Domestic Shipping',
        p_promo_code: null,
        p_subtotal_inr: 1000,
        p_discount_inr: 0,
        p_shipping_inr: 0,
        p_total_inr: 1050,
        p_gateway_order_id: null,
        p_gateway_payment_id: null,
        p_transaction_ref: null,
        p_guest_access_token_hash: 'a'.repeat(64),
        p_payload: {
          orderNumber: orderNum1,
          currency: 'INR',
          taxINR: 50,
          customer: { city: 'Rampur', state: 'UP', postalCode: '244927' },
        },
        p_items: [
          {
            productId: prodId,
            variantId: 'v-int-1',
            sku: 'SKU-INT-1',
            productName: 'Integration Test Product',
            variantLabel: '1 kg',
            sellingUnit: 'per kg',
            categoryName: 'Rice',
            quantity: 1,
            unitPriceINR: 1000,
            lineTotalINR: 1000,
          },
        ],
        p_inventory_mode: 'deduct_now',
      };

      const raceBody = {
        ...baseBody,
        p_idempotency_key: `${idemKey}-race`,
        p_order_number: orderNum2,
        p_payload: {
          ...baseBody.p_payload,
          orderNumber: orderNum2,
        },
      };

      // Race 2 different orders for the single unit in stock
      const [r1, r2] = await Promise.all([
        restCall('rpc/create_order_atomic', {
          method: 'POST',
          body: JSON.stringify(baseBody),
        }),
        restCall('rpc/create_order_atomic', {
          method: 'POST',
          body: JSON.stringify(raceBody),
        }),
      ]);

      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      expect(successes.length).toBe(1);
      expect(failures.length).toBe(1);

      // Replay the winning order with same idempotency key & same hash -> was_duplicate=true
      const winningBody = r1.ok ? baseBody : raceBody;
      const replay = await restCall('rpc/create_order_atomic', {
        method: 'POST',
        body: JSON.stringify(winningBody),
      });
      expect(replay.ok).toBe(true);
      const replayRows = (await replay.json()) as Array<{ was_duplicate?: boolean; conflict?: boolean }>;
      expect(replayRows[0]?.was_duplicate).toBe(true);
      expect(replayRows[0]?.conflict).toBe(false);

      // Replay the winning order with same idempotency key & DIFFERENT hash -> conflict=true
      const conflict = await restCall('rpc/create_order_atomic', {
        method: 'POST',
        body: JSON.stringify({ ...winningBody, p_request_hash: 'hash-different' }),
      });
      expect(conflict.ok).toBe(true);
      const conflictRows = (await conflict.json()) as Array<{ conflict?: boolean }>;
      expect(conflictRows[0]?.conflict).toBe(true);
    } finally {
      // Clean up temporary staging test records
      await restCall(`orders?order_number=in.(${orderNum1},${orderNum2})`, { method: 'DELETE' });
      await restCall(`products?id=eq.${encodeURIComponent(prodId)}`, { method: 'DELETE' });
    }
  });

  it('claims due email_outbox rows atomically via claim_due_email_outbox', async () => {
    const eventKey = `int_test_email:${Date.now()}`;
    try {
      const ins = await restCall('email_outbox', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          event_key: eventKey,
          event_type: 'order_received',
          order_number: 'MKT-INT-OUTBOX',
          recipient_email: 'staging-outbox@example.com',
          subject: 'Integration Test Outbox',
          html_body: '<p>Test</p>',
          text_body: 'Test',
          status: 'pending',
          attempt_count: 0,
          max_attempts: 5,
          next_retry_at: new Date(Date.now() - 60_000).toISOString(),
        }),
      });
      expect(ins.ok).toBe(true);

      const claimRes = await restCall('rpc/claim_due_email_outbox', {
        method: 'POST',
        body: JSON.stringify({ p_limit: 5 }),
      });
      expect(claimRes.ok).toBe(true);
      const claimed = (await claimRes.json()) as Array<{ event_key?: string; attempt_count?: number }>;
      const match = claimed.find((row) => row.event_key === eventKey);
      expect(match).toBeTruthy();
      expect(match?.attempt_count).toBe(1);
    } finally {
      await restCall(`email_outbox?event_key=eq.${encodeURIComponent(eventKey)}`, {
        method: 'DELETE',
      });
    }
  });

  it('supports unresolved webhook deferral and replay lifecycle via defer_webhook_processing', async () => {
    const eventId = `evt_defer_int_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const begin1 = await restCall('rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true },
      }),
    });
    expect(begin1.ok).toBe(true);
    const b1Rows = (await begin1.json()) as Array<{ outcome?: string }>;
    expect(b1Rows[0]?.outcome).toBe('claimed');

    const deferRes = await restCall('rpc/defer_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_error: 'Order missing — deferred',
        p_next_retry_at: new Date(Date.now() - 1000).toISOString(),
        p_order_number: 'MKT-INT-MISSING',
      }),
    });
    expect(deferRes.ok).toBe(true);

    const begin2 = await restCall('rpc/begin_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true },
      }),
    });
    expect(begin2.ok).toBe(true);
    const b2Rows = (await begin2.json()) as Array<{ outcome?: string }>;
    expect(b2Rows[0]?.outcome).toBe('claimed');

    const completeRes = await restCall('rpc/complete_webhook_processing', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
      }),
    });
    expect(completeRes.ok).toBe(true);
  });

  it('D2: handles zero-amount, positive-amount, matched-pending, and duplicate refund webhooks safely in Postgres without CHECK violations', async () => {
    const stamp = Date.now();
    const orderNumber = `MKT-D2-INT-${stamp}`;
    try {
      const insOrder = await restCall('orders', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          order_number: orderNumber,
          is_guest: true,
          customer_name: 'D2 Integration Buyer',
          customer_email: 'd2-int@example.com',
          customer_phone: '+91 90000 00002',
          delivery_address: { city: 'Rampur', state: 'UP', postalCode: '244927' },
          payment_method: 'razorpay',
          payment_provider: 'razorpay',
          payment_status: 'paid',
          fulfillment_status: 'delivered',
          currency: 'INR',
          subtotal_inr: 1000,
          discount_inr: 0,
          tax_inr: 0,
          shipping_inr: 0,
          total_inr: 1000,
          provider_currency: 'INR',
          provider_amount_subunits: 100000,
          payload: { orderNumber },
        }),
      });
      expect(insOrder.ok).toBe(true);

      // 1. Unmatched zero-amount failed event -> ignored cleanly, no CHECK violation
      const zFail = await restCall('rpc/record_webhook_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: 'razorpay',
          p_gateway_refund_id: `rfnd_zfail_${stamp}`,
          p_status: 'failed',
          p_refund_currency: 'INR',
          p_refund_amount_subunits: 0,
          p_amount_inr: 0,
        }),
      });
      expect(zFail.ok).toBe(true);
      const [zFailRow] = (await zFail.json()) as Array<{ ok: boolean; code: string; refund_id: string | null }>;
      expect(zFailRow.ok).toBe(true);
      expect(zFailRow.code).toBe('UNMATCHED_ZERO_AMOUNT_FAILED_IGNORED');
      expect(zFailRow.refund_id).toBeNull();

      // 2. Unmatched zero-amount processed event -> ignored cleanly, no CHECK violation
      const zProc = await restCall('rpc/record_webhook_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: 'razorpay',
          p_gateway_refund_id: `rfnd_zproc_${stamp}`,
          p_status: 'processed',
          p_refund_currency: 'INR',
          p_refund_amount_subunits: 0,
          p_amount_inr: 0,
        }),
      });
      expect(zProc.ok).toBe(true);
      const [zProcRow] = (await zProc.json()) as Array<{ ok: boolean; code: string; refund_id: string | null }>;
      expect(zProcRow.ok).toBe(true);
      expect(zProcRow.code).toBe('UNMATCHED_ZERO_AMOUNT_PROCESSED_IGNORED');
      expect(zProcRow.refund_id).toBeNull();

      // 3. Positive-amount processed event -> created and updates order to partially_refunded
      const posProc = await restCall('rpc/record_webhook_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: 'razorpay',
          p_gateway_refund_id: `rfnd_pos_${stamp}`,
          p_status: 'processed',
          p_refund_currency: 'INR',
          p_refund_amount_subunits: 40000,
          p_amount_inr: 400,
        }),
      });
      expect(posProc.ok).toBe(true);
      const [posProcRow] = (await posProc.json()) as Array<{
        ok: boolean;
        code: string;
        cumulative_refunded_inr: number;
        order_payment_status: string;
      }>;
      expect(posProcRow.ok).toBe(true);
      expect(posProcRow.code).toBe('CREATED');
      expect(posProcRow.cumulative_refunded_inr).toBe(400);
      expect(posProcRow.order_payment_status).toBe('partially_refunded');

      // 4. Duplicate replay -> UNCHANGED, no double counting
      const dupProc = await restCall('rpc/record_webhook_refund_atomic', {
        method: 'POST',
        body: JSON.stringify({
          p_order_number: orderNumber,
          p_provider: 'razorpay',
          p_gateway_refund_id: `rfnd_pos_${stamp}`,
          p_status: 'processed',
          p_refund_currency: 'INR',
          p_refund_amount_subunits: 40000,
          p_amount_inr: 400,
        }),
      });
      expect(dupProc.ok).toBe(true);
      const [dupProcRow] = (await dupProc.json()) as Array<{
        ok: boolean;
        code: string;
        cumulative_refunded_inr: number;
      }>;
      expect(dupProcRow.ok).toBe(true);
      expect(dupProcRow.code).toBe('UNCHANGED');
      expect(dupProcRow.cumulative_refunded_inr).toBe(400);
    } finally {
      await restCall(`order_refunds?order_number=eq.${encodeURIComponent(orderNumber)}`, { method: 'DELETE' });
      await restCall(`orders?order_number=eq.${encodeURIComponent(orderNumber)}`, { method: 'DELETE' });
    }
  });
});
