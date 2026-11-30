import type { DemoOrderRecord } from '../types/store';

/**
 * Ephemeral, single-use handoff store replacing React Router's `location.state`.
 *
 * Security rule: Guest access tokens are NEVER placed in URL query strings or browser history.
 * They are passed via in-memory / sessionStorage handoff and cleared immediately upon consumption.
 */

const ORDER_CONFIRMATION_HANDOFF_KEY = 'mk_traders_order_handoff_v1';
const TRACK_ORDER_HANDOFF_KEY = 'mk_traders_track_handoff_v1';

export interface TrackingHandoffPayload {
  orderNumber: string;
  guestAccessToken?: string;
}

let memoryOrderHandoff: DemoOrderRecord | null = null;
let memoryTrackHandoff: TrackingHandoffPayload | null = null;

export function storeOrderConfirmationHandoff(order: DemoOrderRecord): void {
  memoryOrderHandoff = order;
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(ORDER_CONFIRMATION_HANDOFF_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage quota errors; in-memory fallback remains available
  }
}

export function consumeOrderConfirmationHandoff(): DemoOrderRecord | null {
  if (memoryOrderHandoff) {
    const payload = memoryOrderHandoff;
    memoryOrderHandoff = null;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem(ORDER_CONFIRMATION_HANDOFF_KEY);
      } catch {
        // Ignore
      }
    }
    return payload;
  }

  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(ORDER_CONFIRMATION_HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(ORDER_CONFIRMATION_HANDOFF_KEY);
    return JSON.parse(raw) as DemoOrderRecord;
  } catch {
    return null;
  }
}

export function storeTrackingHandoff(payload: TrackingHandoffPayload): void {
  memoryTrackHandoff = payload;
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(TRACK_ORDER_HANDOFF_KEY, JSON.stringify(payload));
  } catch {
    // Ignore
  }
}

export function consumeTrackingHandoff(): TrackingHandoffPayload | null {
  if (memoryTrackHandoff) {
    const payload = memoryTrackHandoff;
    memoryTrackHandoff = null;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem(TRACK_ORDER_HANDOFF_KEY);
      } catch {
        // Ignore
      }
    }
    return payload;
  }

  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(TRACK_ORDER_HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(TRACK_ORDER_HANDOFF_KEY);
    return JSON.parse(raw) as TrackingHandoffPayload;
  } catch {
    return null;
  }
}
