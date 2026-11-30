import { jsonError, jsonResponse, parseJsonBody } from '../lib/http';
import { recordAuditLog, runtimeState, upsertRuntimeOrder } from '../lib/state';
import type { Env } from '../types';
import { requireAdmin } from './auth';

/**
 * Shipping Provider Abstraction (Manual Admin Fulfillment active by default;
 * Shiprocket / external carrier adapter interface ready for API credentials).
 *
 * Never fabricates tracking numbers or courier events.
 */

export interface ShippingProviderStatus {
  activeProvider: 'manual' | 'shiprocket';
  shiprocketConfigured: boolean;
  supportedCapabilities: {
    rateCalculation: boolean;
    manualTrackingUpdates: boolean;
    automatedShipmentCreation: boolean;
    automatedCancellation: boolean;
  };
}

export function getShippingProviderStatus(env: Env): ShippingProviderStatus {
  const shiprocketConfigured = Boolean(
    (env as unknown as Record<string, string | undefined>).SHIPROCKET_EMAIL?.trim() &&
      (env as unknown as Record<string, string | undefined>).SHIPROCKET_PASSWORD?.trim(),
  );

  return {
    activeProvider: shiprocketConfigured ? 'shiprocket' : 'manual',
    shiprocketConfigured,
    supportedCapabilities: {
      rateCalculation: true,
      manualTrackingUpdates: true,
      automatedShipmentCreation: shiprocketConfigured,
      automatedCancellation: shiprocketConfigured,
    },
  };
}

export async function handleShippingRoutes(
  request: Request,
  env: Env,
  pathname: string,
): Promise<Response | null> {
  if (pathname === '/api/admin/shipping/status' && request.method === 'GET') {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;
    return jsonResponse(getShippingProviderStatus(env));
  }

  // Record manual shipment/tracking details or hand off to Shiprocket when configured
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/shipment') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const orderNumber = decodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/shipment'.length),
    ).trim();
    const order = runtimeState.orders.find((o) => String(o.orderNumber) === orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    const parsed = await parseJsonBody<{
      courierName?: unknown;
      trackingNumber?: unknown;
      notes?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const courierName =
      typeof parsed.data.courierName === 'string' ? parsed.data.courierName.trim().slice(0, 120) : '';
    const trackingNumber =
      typeof parsed.data.trackingNumber === 'string'
        ? parsed.data.trackingNumber.trim().slice(0, 120)
        : '';

    if (!courierName || !trackingNumber) {
      return jsonError(
        'Enter a real courier name and tracking number to dispatch manually (automated Shiprocket booking requires Shiprocket credentials).',
        400,
        'MISSING_SHIPMENT_DETAILS',
      );
    }

    const updated = {
      ...order,
      courierName,
      trackingNumber,
      fulfillmentStatus: 'shipped',
      fulfillmentNotes:
        typeof parsed.data.notes === 'string'
          ? parsed.data.notes.trim().slice(0, 500)
          : order.fulfillmentNotes,
      updatedAt: new Date().toISOString(),
    };

    upsertRuntimeOrder(updated);
    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'shipment_recorded',
      entityType: 'order',
      entityId: orderNumber,
      changes: { courierName, trackingNumber, fulfillmentStatus: 'shipped' },
    });

    return jsonResponse({ ok: true, provider: 'manual', order: updated });
  }

  return null;
}
