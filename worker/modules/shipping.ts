import { assertProductionPersistence } from '../lib/env';
import { jsonError, jsonResponse, parseJsonBody, safeDecodeURIComponent } from '../lib/http';
import { recordAuditLog, recordOrderEvent } from '../lib/state';
import type { Env, FulfillmentStatusValue } from '../types';
import { requireAdmin } from './auth';
import { sendOrderNotification } from './notifications';
import {
  ORDER_STALE_WRITE_CODE,
  findOrderByNumber,
  stripSensitiveOrderFields,
  updateAuthoritativeOrder,
} from './orders';
import { dispatchCustomerOrderPush } from './push';

/**
 * Shipping Provider Abstraction (Manual Admin Fulfillment active by default;
 * Shiprocket / external carrier adapter interface ready for API credentials).
 *
 * All shipment lookups and updates are persisted to Supabase (never memory-only)
 * and never fabricate tracking numbers or courier events.
 */

const SHIPPING_LIFECYCLE_STATUSES = new Set<FulfillmentStatusValue>([
  'packed',
  'shipped',
  'delivered',
  'failed_delivery',
  'returned',
]);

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
    env.SHIPROCKET_EMAIL?.trim() && env.SHIPROCKET_PASSWORD?.trim(),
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

  // Record manual shipment/tracking details & persist atomically to database
  if (
    pathname.startsWith('/api/admin/orders/') &&
    pathname.endsWith('/shipment') &&
    request.method === 'POST'
  ) {
    const guard = await requireAdmin(request, env, 'orders:manage');
    if (!guard.authorized) return guard.response;

    const prodGuard = assertProductionPersistence(env);
    if (prodGuard) return prodGuard;

    const decodedOrderNumber = safeDecodeURIComponent(
      pathname.slice('/api/admin/orders/'.length, -'/shipment'.length),
    );
    const orderNumber = decodedOrderNumber ? decodedOrderNumber.trim() : '';
    if (!orderNumber) {
      return jsonError('Order number is required.', 400, 'MISSING_ORDER_NUMBER');
    }

    const order = await findOrderByNumber(env, orderNumber);
    if (!order) {
      return jsonError('Order not found.', 404, 'ORDER_NOT_FOUND');
    }

    const parsed = await parseJsonBody<{
      courierName?: unknown;
      trackingNumber?: unknown;
      fulfillmentStatus?: unknown;
      outForDelivery?: unknown;
      notes?: unknown;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const courierName =
      typeof parsed.data.courierName === 'string' ? parsed.data.courierName.trim().slice(0, 120) : '';
    const trackingNumber =
      typeof parsed.data.trackingNumber === 'string'
        ? parsed.data.trackingNumber.trim().slice(0, 120)
        : '';

    const requestedStatus =
      typeof parsed.data.fulfillmentStatus === 'string' && parsed.data.fulfillmentStatus.trim()
        ? (parsed.data.fulfillmentStatus.trim() as FulfillmentStatusValue)
        : 'shipped';

    if (!SHIPPING_LIFECYCLE_STATUSES.has(requestedStatus)) {
      return jsonError(
        'Invalid shipment status. Allowed: packed, shipped, delivered, failed_delivery, returned.',
        400,
        'INVALID_SHIPMENT_STATUS',
      );
    }

    if (requestedStatus === 'shipped' && (!courierName || !trackingNumber)) {
      return jsonError(
        'Enter a real courier name and tracking number to mark an order shipped.',
        400,
        'MISSING_SHIPMENT_DETAILS',
      );
    }

    const prevStatus = String(order.fulfillmentStatus || 'pending');
    const updated: Record<string, unknown> = {
      ...order,
      courierName: courierName || order.courierName || null,
      trackingNumber: trackingNumber || order.trackingNumber || null,
      fulfillmentStatus: requestedStatus,
      fulfillmentNotes:
        typeof parsed.data.notes === 'string'
          ? parsed.data.notes.trim().slice(0, 500)
          : order.fulfillmentNotes,
      updatedAt: new Date().toISOString(),
    };

    const persisted = await updateAuthoritativeOrder(env, updated);
    if (!persisted.ok) {
      return jsonError(
        persisted.error || 'Failed to persist shipment update.',
        persisted.stale ? 409 : 503,
        persisted.stale ? ORDER_STALE_WRITE_CODE : 'SHIPMENT_PERSISTENCE_FAILED',
      );
    }

    await recordOrderEvent(env, {
      orderNumber,
      eventType: 'shipment_updated',
      title: `Shipment updated: ${prevStatus} → ${requestedStatus}${courierName ? ` (${courierName})` : ''}`,
      details: {
        fromStatus: prevStatus,
        toStatus: requestedStatus,
        courierName: updated.courierName,
        trackingNumber: updated.trackingNumber,
      },
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
    });

    await recordAuditLog(env, {
      actorUserId: guard.actor.id,
      actorRole: guard.actor.role,
      action: 'shipment_recorded',
      entityType: 'order',
      entityId: orderNumber,
      changes: {
        fromStatus: prevStatus,
        toStatus: requestedStatus,
        courierName: updated.courierName,
        trackingNumber: updated.trackingNumber,
      },
    });

    const customerObj = (updated.customer || {}) as Record<string, unknown>;
    const recipient = String(customerObj.email || '');
    const customerName = String(customerObj.fullName || 'Customer');
    if (recipient) {
      if (requestedStatus === 'shipped' && prevStatus !== 'shipped') {
        await sendOrderNotification(env, 'order_shipped', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
          courierName: String(updated.courierName || ''),
          trackingNumber: String(updated.trackingNumber || ''),
        });
      } else if (requestedStatus === 'delivered' && prevStatus !== 'delivered') {
        await sendOrderNotification(env, 'order_delivered', recipient, {
          orderNumber,
          customerName,
          totalINR: Number(updated.totalINR) || 0,
        });
      }
    }

    const orderOwnerId = typeof updated.userId === 'string' ? updated.userId : null;
    const isOutForDelivery = parsed.data.outForDelivery === true;
    if (isOutForDelivery && requestedStatus === 'shipped') {
      await dispatchCustomerOrderPush(env, {
        event: 'out_for_delivery',
        userId: orderOwnerId,
        orderNumber,
        courierName: String(updated.courierName || ''),
        eventKeySuffix: `ofd_${String(updated.trackingNumber || 'today')}`,
      });
    } else if (requestedStatus === 'packed' && prevStatus !== 'packed') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_processing',
        userId: orderOwnerId,
        orderNumber,
        eventKeySuffix: 'packed',
      });
    } else if (requestedStatus === 'shipped' && prevStatus !== 'shipped') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_shipped',
        userId: orderOwnerId,
        orderNumber,
        courierName: String(updated.courierName || ''),
        eventKeySuffix: String(updated.trackingNumber || 'shipped'),
      });
    } else if (requestedStatus === 'delivered' && prevStatus !== 'delivered') {
      await dispatchCustomerOrderPush(env, {
        event: 'order_delivered',
        userId: orderOwnerId,
        orderNumber,
      });
    }

    return jsonResponse({
      ok: true,
      provider: getShippingProviderStatus(env).activeProvider,
      order: stripSensitiveOrderFields(updated),
    });
  }

  return null;
}
