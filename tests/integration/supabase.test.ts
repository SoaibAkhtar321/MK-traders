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

describe.runIf(HAS_LIVE_TEST_DB)('Supabase Postgres RPC integration tests', () => {
  it('enforces single adjust_inventory_atomic signature and stable return contract', async () => {
    const missingRes = await restCall('rpc/adjust_inventory_atomic', {
      method: 'POST',
      body: JSON.stringify({
        p_product_id: 'nonexistent-test-prod',
        p_delta: -1,
        p_reason: 'vitest integration check',
        p_actor_id: null,
        p_actor_role: 'admin',
        p_reference_id: `vitest-${Date.now()}`,
        p_variant_id: null,
        p_sku: null,
      }),
    });
    expect(missingRes.ok).toBe(true);
    const rows = (await missingRes.json()) as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      ok: false,
      error_code: 'PRODUCT_NOT_FOUND',
    });
  });

  it('prevents duplicate webhook processing using claim_webhook_event / complete_webhook_event', async () => {
    const eventId = `evt_int_${Date.now()}`;
    const claim1 = await restCall('rpc/claim_webhook_event', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true },
      }),
    });
    expect(claim1.ok).toBe(true);

    const complete = await restCall('rpc/complete_webhook_event', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
      }),
    });
    expect(complete.ok).toBe(true);

    const claim2 = await restCall('rpc/claim_webhook_event', {
      method: 'POST',
      body: JSON.stringify({
        p_provider: 'razorpay',
        p_event_id: eventId,
        p_event_type: 'payment.captured',
        p_payload: { test: true },
      }),
    });
    expect(claim2.ok).toBe(true);
    const body = (await claim2.json()) as Array<{ status?: string; outcome?: string }>;
    const statusOrOutcome = body[0]?.outcome || body[0]?.status;
    expect(['duplicate', 'completed', 'processed']).toContain(statusOrOutcome);
  });

  it('returns payment-based admin analytics from get_admin_analytics RPC', async () => {
    const res = await restCall('rpc/get_admin_analytics', {
      method: 'POST',
      body: JSON.stringify({ p_days: 30 }),
    });
    expect(res.ok).toBe(true);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data).toBeTruthy();
  });
});
