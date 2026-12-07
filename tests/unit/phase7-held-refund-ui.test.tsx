// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminPaymentsTab } from '../../src/components/admin/AdminPaymentsTab';
import { DEFAULT_PAYMENT_CONFIG } from '../../src/services/paymentGateway';
import type { HeldRefundReservationRecord } from '../../src/types/store';

const showToastMock = vi.fn();

vi.mock('../../src/context/StoreContext', () => ({
  useStore: () => ({
    showToast: showToastMock,
  }),
}));

const HELD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RESOLVED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const SAMPLE_HELD_ITEM: HeldRefundReservationRecord = {
  refundId: HELD_ID,
  orderNumber: 'MKT-2026-HELD-1',
  provider: 'razorpay',
  status: 'unknown',
  heldForReview: true,
  amountINR: 600,
  refundCurrency: 'INR',
  refundAmountSubunits: 60000,
  gatewayRefundId: null,
  conflictCode: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
  owningOrderNumber: 'MKT-2026-OWNER-9',
  owningRefundId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  claimedGatewayRefundId: 'rfnd_owned_9',
  errorMessage: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT: reservation HELD for review',
  heldAt: '2026-12-07T06:00:00Z',
  createdAt: '2026-12-07T05:58:00Z',
  updatedAt: '2026-12-07T06:00:00Z',
  resolution: null,
  auditHistory: [
    {
      id: 'audit-prev-1',
      refundId: HELD_ID,
      orderNumber: 'MKT-2026-HELD-1',
      provider: 'razorpay',
      idempotencyKey: 'idem-old',
      action: 'confirm_processed',
      outcome: 'rejected',
      outcomeCode: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
      actorUserId: '11111111-1111-4111-8111-111111111111',
      actorRole: 'admin',
      priorStatus: 'unknown',
      newStatus: 'unknown',
      gatewayRefundId: 'rfnd_owned_9',
      notes: 'Earlier colliding attempt',
      reconciliationRecordIds: [],
      createdAt: '2026-12-07T06:05:00Z',
    },
  ],
};

const SAMPLE_RESOLVED_ITEM: HeldRefundReservationRecord = {
  ...SAMPLE_HELD_ITEM,
  refundId: RESOLVED_ID,
  orderNumber: 'MKT-2026-RESOLVED-2',
  status: 'processed',
  heldForReview: false,
  gatewayRefundId: 'rfnd_verified_2',
  errorMessage: null,
  resolution: {
    action: 'confirm_processed',
    actor: '11111111-1111-4111-8111-111111111111',
    actorRole: 'super_admin',
    idempotencyKey: 'idem-res-2',
    notes: 'Confirmed in Razorpay',
    at: '2026-12-07T06:15:00Z',
  },
  auditHistory: [
    {
      id: 'audit-res-2',
      refundId: RESOLVED_ID,
      orderNumber: 'MKT-2026-RESOLVED-2',
      provider: 'razorpay',
      idempotencyKey: 'idem-res-2',
      action: 'confirm_processed',
      outcome: 'resolved',
      outcomeCode: 'RESOLVED',
      actorUserId: '11111111-1111-4111-8111-111111111111',
      actorRole: 'super_admin',
      priorStatus: 'unknown',
      newStatus: 'processed',
      gatewayRefundId: 'rfnd_verified_2',
      notes: 'Confirmed in Razorpay',
      reconciliationRecordIds: ['recon-1'],
      createdAt: '2026-12-07T06:15:00Z',
    },
  ],
};

function setupFetchMock(
  heldHandler: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith('/api/admin/payments/held-refunds')) {
      return heldHandler(url, init);
    }
    if (url.startsWith('/api/admin/payments/checklist')) {
      return new Response(
        JSON.stringify({
          mode: 'live',
          activeProvider: 'razorpay',
          preferredProvider: 'auto',
          onlinePaymentsConfigured: true,
          providers: {},
          checks: {
            supabaseConfigured: true,
            sessionSecretConfigured: true,
            turnstileConfigured: true,
            emailConfigured: true,
            cronReconcileConfigured: true,
            razorpayKeyId: true,
            razorpayKeySecret: true,
            razorpayWebhookSecret: true,
            razorpayInternationalEnabled: false,
            paypalClientId: false,
            paypalClientSecret: false,
            paypalWebhookId: false,
            stripePublishableKey: false,
            stripeSecretKey: false,
            stripeWebhookSecret: false,
            stripeIndiaEligible: false,
            cashfreeClientId: false,
            cashfreeClientSecret: false,
            cashfreeWebhookSecret: false,
            cashfreeProductionMode: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.startsWith('/api/admin/payments/ledger')) {
      return new Response(JSON.stringify({ payments: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('/api/admin/payments/disputes')) {
      return new Response(JSON.stringify({ disputes: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.startsWith('/api/admin/payments/unresolved-webhooks')) {
      return new Response(
        JSON.stringify({
          items: [],
          pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
          source: 'supabase',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });
}

function renderTab() {
  return render(
    React.createElement(AdminPaymentsTab, {
      adminToken: 'admin-jwt-token',
      gatewayConfig: DEFAULT_PAYMENT_CONFIG,
      onGatewayChange: vi.fn(),
      onRefresh: vi.fn().mockResolvedValue(undefined),
      refreshing: false,
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  showToastMock.mockReset();
});

describe('Phase 7 — AdminPaymentsTab Held Refund Reservations UI', () => {
  it('renders held refund reservation details, conflict metadata, and append-only resolution history', async () => {
    setupFetchMock(() =>
      new Response(
        JSON.stringify({
          items: [SAMPLE_HELD_ITEM],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          source: 'supabase',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    renderTab();

    expect(await screen.findByText('Held Refund Reservations')).toBeInTheDocument();
    expect(await screen.findByText('MKT-2026-HELD-1')).toBeInTheDocument();
    expect(screen.getByText('HELD FOR REVIEW')).toBeInTheDocument();
    expect(screen.getByText('MKT-2026-OWNER-9')).toBeInTheDocument();
    expect(screen.getByText('Resolution History')).toBeInTheDocument();
    expect(screen.getByText(/Earlier colliding attempt/)).toBeInTheDocument();
  });

  it('submits confirm_processed with notes + verified gateway ID (no client actor fields) and displays explicit Resolved outcome', async () => {
    let resolved = false;
    let capturedPostBody: Record<string, unknown> | null = null;
    let capturedIdemHeader: string | null = null;

    setupFetchMock((url, init) => {
      if (url.includes('/resolve') && init?.method === 'POST') {
        capturedPostBody = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        capturedIdemHeader = new Headers(init.headers).get('Idempotency-Key');
        resolved = true;
        return new Response(
          JSON.stringify({
            ok: true,
            outcome: 'resolved',
            code: 'RESOLVED',
            message: 'Held refund reservation confirmed as processed and reconciled.',
            idempotentReplay: false,
            refundId: HELD_ID,
            orderNumber: 'MKT-2026-HELD-1',
            refundStatus: 'processed',
            action: 'confirm_processed',
            gatewayRefundId: 'rfnd_real_verified',
            cumulativeRefundedSubunits: 60000,
            cumulativeRefundedINR: 600,
            orderPaymentStatus: 'partially_refunded',
            auditId: 'audit-new-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          items: resolved ? [] : [SAMPLE_HELD_ITEM],
          pagination: { page: 1, limit: 25, total: resolved ? 0 : 1, totalPages: 1 },
          source: 'supabase',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderTab();
    await screen.findByText('MKT-2026-HELD-1');

    fireEvent.change(screen.getByLabelText('Resolution notes for MKT-2026-HELD-1'), {
      target: { value: 'Confirmed in Razorpay settlement report' },
    });
    fireEvent.change(screen.getByLabelText('Gateway refund ID for MKT-2026-HELD-1'), {
      target: { value: 'rfnd_real_verified' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Processed' }));

    await waitFor(() => {
      expect(screen.getByTestId('held-refund-last-result')).toHaveTextContent(
        /Resolved:.*confirmed as processed/i,
      );
    });

    expect(capturedPostBody).not.toBeNull();
    expect(capturedPostBody!.action).toBe('confirm_processed');
    expect(capturedPostBody!.gatewayRefundId).toBe('rfnd_real_verified');
    expect(capturedPostBody!.notes).toBe('Confirmed in Razorpay settlement report');
    expect(capturedPostBody!.actorUserId).toBeUndefined();
    expect(capturedPostBody!.actorRole).toBeUndefined();
    expect(capturedIdemHeader).toBeTruthy();
    expect(capturedPostBody!.idempotencyKey).toBe(capturedIdemHeader);
  });

  it('reuses the exact same Idempotency-Key when retrying after a transient failure and surfaces Already Resolved cleanly', async () => {
    const seenIdemKeys: string[] = [];
    let attempt = 0;

    setupFetchMock((url, init) => {
      if (url.includes('/resolve') && init?.method === 'POST') {
        attempt += 1;
        seenIdemKeys.push(new Headers(init.headers).get('Idempotency-Key') || '');
        if (attempt === 1) {
          return new Response(
            JSON.stringify({
              ok: false,
              outcome: 'failed',
              code: 'HELD_REFUND_RPC_UNAVAILABLE',
              message: 'Temporary database timeout.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            outcome: 'already_resolved',
            code: 'ALREADY_RESOLVED',
            message: 'Held refund reservation was already resolved with identical parameters (idempotent replay).',
            idempotentReplay: true,
            refundId: HELD_ID,
            orderNumber: 'MKT-2026-HELD-1',
            refundStatus: 'failed',
            action: 'release',
            gatewayRefundId: null,
            cumulativeRefundedSubunits: 0,
            cumulativeRefundedINR: 0,
            orderPaymentStatus: 'paid',
            auditId: 'audit-replay-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          items: [SAMPLE_HELD_ITEM],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          source: 'supabase',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderTab();
    await screen.findByText('MKT-2026-HELD-1');

    fireEvent.change(screen.getByLabelText('Resolution notes for MKT-2026-HELD-1'), {
      target: { value: 'Verified no refund created' },
    });

    // Attempt 1 fails with 503
    fireEvent.click(screen.getByRole('button', { name: 'Release Hold' }));
    await waitFor(() => {
      expect(screen.getByTestId('held-refund-last-result')).toHaveTextContent(
        /Failed \(HELD_REFUND_RPC_UNAVAILABLE\)/i,
      );
    });

    // Attempt 2 retries and returns already_resolved with exact same Idempotency-Key
    fireEvent.click(screen.getByRole('button', { name: 'Release Hold' }));
    await waitFor(() => {
      expect(screen.getByTestId('held-refund-last-result')).toHaveTextContent(
        /Already Resolved:/i,
      );
    });

    expect(seenIdemKeys).toHaveLength(2);
    expect(seenIdemKeys[0]).toBeTruthy();
    expect(seenIdemKeys[1]).toBe(seenIdemKeys[0]);
  });

  it('displays explicit conflict error states, load error banner with retry, and switches to Resolved history queue', async () => {
    let failFirstLoad = true;

    setupFetchMock((url, init) => {
      if (url.includes('/resolve') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: false,
            outcome: 'conflict',
            code: 'CROSS_ORDER_GATEWAY_REFUND_CONFLICT',
            message: 'Gateway refund ID already belongs to a different order; reservation remains held.',
            idempotentReplay: false,
            refundId: HELD_ID,
            orderNumber: 'MKT-2026-HELD-1',
            refundStatus: 'unknown',
            action: 'confirm_processed',
            gatewayRefundId: null,
            cumulativeRefundedSubunits: 0,
            cumulativeRefundedINR: 0,
            orderPaymentStatus: 'paid',
            auditId: 'audit-conflict-1',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (failFirstLoad) {
        failFirstLoad = false;
        return new Response(
          JSON.stringify({ error: 'Held refund store temporarily unavailable.', code: 'HELD_REFUNDS_UNAVAILABLE' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('queue=resolved')) {
        return new Response(
          JSON.stringify({
            items: [SAMPLE_RESOLVED_ITEM],
            pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
            source: 'supabase',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          items: [SAMPLE_HELD_ITEM],
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
          source: 'supabase',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    renderTab();

    // Load failure state shown with Retry button
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Held refund store temporarily unavailable.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('MKT-2026-HELD-1');

    // Trigger conflict response
    fireEvent.change(screen.getByLabelText('Resolution notes for MKT-2026-HELD-1'), {
      target: { value: 'Testing colliding ID' },
    });
    fireEvent.change(screen.getByLabelText('Gateway refund ID for MKT-2026-HELD-1'), {
      target: { value: 'rfnd_owned_9' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Processed' }));

    await waitFor(() => {
      expect(screen.getByTestId('held-refund-last-result')).toHaveTextContent(
        /Conflict \(CROSS_ORDER_GATEWAY_REFUND_CONFLICT\)/i,
      );
    });

    // Switch to Resolved queue and inspect resolution history
    const resolvedButtons = screen.getAllByRole('button', { name: 'Resolved' });
    fireEvent.click(resolvedButtons[0]);
    expect(await screen.findByText('MKT-2026-RESOLVED-2')).toBeInTheDocument();
    expect(screen.getByText(/Confirmed in Razorpay/)).toBeInTheDocument();
  });
});
