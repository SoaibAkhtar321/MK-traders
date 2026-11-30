'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  PackageCheck,
  RefreshCw,
  Save,
  Search,
  Send,
  Truck,
} from 'lucide-react';
import { useStore } from '../../context/StoreContext';
import {
  createManualShipment,
  fetchAdminShippingStatus,
  patchAdminOrderFulfillment,
} from '../../services/paymentGateway';
import {
  DemoOrderRecord,
  FulfillmentStatus,
  PaymentStatus,
  ShippingProviderStatus,
} from '../../types/store';

interface AdminOrdersTabProps {
  adminToken: string;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
}

const FULFILLMENT_OPTIONS: { value: FulfillmentStatus; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'packed', label: 'Packed' },
  { value: 'shipped', label: 'Shipped' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
];

const PAYMENT_STATUS_OPTIONS: { value: PaymentStatus; label: string }[] = [
  { value: 'paid', label: 'Paid (Verified)' },
  { value: 'sandbox_paid', label: 'Paid (Sandbox)' },
  { value: 'pending', label: 'Payment Pending' },
  { value: 'failed', label: 'Failed' },
  { value: 'refunded', label: 'Refunded' },
];

function getStatusBadgeClasses(status: FulfillmentStatus): string {
  switch (status) {
    case 'delivered':
      return 'bg-[#173F32] text-white';
    case 'shipped':
      return 'bg-[#1F4E5F] text-white';
    case 'packed':
      return 'bg-[#5B451B] text-white';
    case 'confirmed':
      return 'bg-[#2C5A46] text-white';
    case 'cancelled':
      return 'bg-[#8F2420] text-white';
    default:
      return 'bg-[#EFE8D8] text-[#141914] border border-[#CFC4AE]';
  }
}

export function AdminOrdersTab({ adminToken, onRefresh, refreshing }: AdminOrdersTabProps) {
  const { orderHistory, updateOrderFulfillment, formatPrice, showToast } = useStore();

  const [statusFilter, setStatusFilter] = useState<'all' | FulfillmentStatus>('all');
  const [query, setQuery] = useState('');
  const [expandedOrder, setExpandedOrder] = useState<string | null>(null);
  const [savingOrder, setSavingOrder] = useState<string | null>(null);
  const [dispatchingOrder, setDispatchingOrder] = useState<string | null>(null);
  const [shippingStatus, setShippingStatus] = useState<ShippingProviderStatus | null>(null);

  useEffect(() => {
    let active = true;
    fetchAdminShippingStatus(adminToken).then((status) => {
      if (active) setShippingStatus(status);
    });
    return () => {
      active = false;
    };
  }, [adminToken]);

  // Per-order editable draft state
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        fulfillmentStatus: FulfillmentStatus;
        paymentStatus: PaymentStatus;
        courierName: string;
        trackingNumber: string;
        fulfillmentNotes: string;
      }
    >
  >({});

  const openOrderEditor = (order: DemoOrderRecord) => {
    if (expandedOrder === order.orderNumber) {
      setExpandedOrder(null);
      return;
    }
    setExpandedOrder(order.orderNumber);
    setDrafts((prev) => ({
      ...prev,
      [order.orderNumber]: {
        fulfillmentStatus: order.fulfillmentStatus || 'pending',
        paymentStatus:
          order.paymentStatus ||
          (order.status === 'confirmed_live'
            ? 'paid'
            : order.status === 'confirmed_demo'
            ? 'sandbox_paid'
            : 'pending'),
        courierName: order.courierName || '',
        trackingNumber: order.trackingNumber || '',
        fulfillmentNotes: order.fulfillmentNotes || '',
      },
    }));
  };

  const updateDraft = (
    orderNumber: string,
    patch: Partial<{
      fulfillmentStatus: FulfillmentStatus;
      paymentStatus: PaymentStatus;
      courierName: string;
      trackingNumber: string;
      fulfillmentNotes: string;
    }>,
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [orderNumber]: {
        fulfillmentStatus: prev[orderNumber]?.fulfillmentStatus || 'pending',
        paymentStatus: prev[orderNumber]?.paymentStatus || 'pending',
        courierName: prev[orderNumber]?.courierName || '',
        trackingNumber: prev[orderNumber]?.trackingNumber || '',
        fulfillmentNotes: prev[orderNumber]?.fulfillmentNotes || '',
        ...patch,
      },
    }));
  };

  const handleSaveFulfillment = async (
    order: DemoOrderRecord,
    overrideStatus?: FulfillmentStatus,
  ) => {
    const currentDraft = drafts[order.orderNumber] || {
      fulfillmentStatus: order.fulfillmentStatus || 'pending',
      paymentStatus: order.paymentStatus || 'pending',
      courierName: order.courierName || '',
      trackingNumber: order.trackingNumber || '',
      fulfillmentNotes: order.fulfillmentNotes || '',
    };

    const payload = {
      ...currentDraft,
      fulfillmentStatus: overrideStatus || currentDraft.fulfillmentStatus,
    };

    setSavingOrder(order.orderNumber);
    // Sync to backend when order exists on server
    const res = await patchAdminOrderFulfillment(adminToken, order.orderNumber, payload);
    // Always update StoreContext so customer tracking & admin table stay in sync immediately
    updateOrderFulfillment(order.orderNumber, payload);
    setDrafts((prev) => ({ ...prev, [order.orderNumber]: payload }));
    setSavingOrder(null);

    if (res.ok) {
      showToast(`Order #${order.orderNumber} updated to "${payload.fulfillmentStatus}".`);
    } else {
      showToast(`Order #${order.orderNumber} updated locally to "${payload.fulfillmentStatus}".`);
    }
  };

  const handleDispatchShipment = async (order: DemoOrderRecord) => {
    const currentDraft = drafts[order.orderNumber];
    const courierName = (currentDraft?.courierName || order.courierName || '').trim();
    const trackingNumber = (currentDraft?.trackingNumber || order.trackingNumber || '').trim();
    const notes = (currentDraft?.fulfillmentNotes || order.fulfillmentNotes || '').trim();

    if (!courierName || !trackingNumber) {
      showToast('Enter both Courier Partner and Tracking / AWB Number before dispatching.');
      return;
    }

    setDispatchingOrder(order.orderNumber);
    const res = await createManualShipment(adminToken, order.orderNumber, {
      courierName,
      trackingNumber,
      notes: notes || undefined,
    });
    setDispatchingOrder(null);

    const nextPatch = {
      fulfillmentStatus: 'shipped' as FulfillmentStatus,
      courierName,
      trackingNumber,
      fulfillmentNotes: notes,
    };
    updateOrderFulfillment(order.orderNumber, nextPatch);
    setDrafts((prev) => ({
      ...prev,
      [order.orderNumber]: {
        paymentStatus: prev[order.orderNumber]?.paymentStatus || order.paymentStatus || 'pending',
        ...nextPatch,
      },
    }));

    if (res.ok) {
      showToast(`Shipment dispatched via ${courierName} (${trackingNumber}).`);
    } else {
      showToast(`Shipment recorded locally via ${courierName} (${trackingNumber}).`);
    }
  };

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      all: orderHistory.length,
      pending: 0,
      confirmed: 0,
      packed: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
    };
    for (const o of orderHistory) {
      const st = o.fulfillmentStatus || 'pending';
      map[st] = (map[st] || 0) + 1;
    }
    return map;
  }, [orderHistory]);

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orderHistory.filter((o) => {
      const st = o.fulfillmentStatus || 'pending';
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (!q) return true;
      return (
        o.orderNumber.toLowerCase().includes(q) ||
        o.customer.fullName.toLowerCase().includes(q) ||
        o.customer.email.toLowerCase().includes(q) ||
        o.customer.city.toLowerCase().includes(q) ||
        (o.trackingNumber || '').toLowerCase().includes(q)
      );
    });
  }, [orderHistory, statusFilter, query]);

  return (
    <div className="space-y-5">
      {/* Shipping Integration Readiness Banner */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[#141914]">
          <Truck className="w-4 h-4 text-[#173F32] shrink-0" />
          <span>
            <strong>Shipping Integration:</strong>{' '}
            {shippingStatus?.shiprocketConfigured
              ? 'Shiprocket API credentials configured'
              : 'Manual Courier & AWB Dispatch active (Shiprocket API ready — credentials pending)'}
          </span>
        </div>
        <span className="px-2.5 py-0.5 rounded bg-[#EDF3EF] text-[#173F32] font-bold text-[11px] uppercase">
          {shippingStatus?.activeProvider || 'manual'}
        </span>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 text-[#2E352D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search order #, buyer name, city, or tracking #..."
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43] focus:bg-white focus:border-[#173F32] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="h-10 px-3.5 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-xs font-bold text-[#141914] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Syncing...' : 'Refresh Orders'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'] as const).map(
            (st) => {
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`h-8 px-3 rounded-lg text-xs font-bold capitalize transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#173F32] text-white'
                      : 'bg-[#F8F6F1] border border-[#DDD4C4] text-[#141914] hover:border-[#173F32]'
                  }`}
                >
                  {st} ({counts[st] || 0})
                </button>
              );
            },
          )}
        </div>
      </div>

      {/* Orders List */}
      {filteredOrders.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <PackageCheck className="w-10 h-10 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <h3 className="text-base font-bold text-[#141914]">
            {orderHistory.length === 0 ? 'No Orders Placed Yet' : 'No Orders Match Your Filter'}
          </h3>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Orders completed via Checkout &amp; Payment (both live gateway and sandbox test orders) will appear here for fulfillment and dispatch tracking.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredOrders.map((order) => {
            const st = order.fulfillmentStatus || 'pending';
            const isOpen = expandedOrder === order.orderNumber;
            const draft = drafts[order.orderNumber];
            const itemCount = order.items.reduce((s, i) => s + i.quantity, 0);

            return (
              <div
                key={order.orderNumber}
                className="bg-white rounded-xl border border-[#DFD7C8] overflow-hidden"
              >
                {/* Order Summary Row */}
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#173F32] tabular-nums">
                        #{order.orderNumber}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wide ${getStatusBadgeClasses(
                          st,
                        )}`}
                      >
                        {st}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#F8F6F1] border border-[#D8D0C0] text-[11px] font-semibold text-[#141914]">
                        {order.paymentStatus === 'paid'
                          ? 'Paid (Live)'
                          : order.paymentStatus === 'sandbox_paid'
                          ? 'Paid (Sandbox)'
                          : order.paymentStatus === 'refunded'
                          ? 'Refunded'
                          : 'Payment Pending'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                          order.isGuestOrder === false || order.userId
                            ? 'bg-[#EDF3EF] text-[#173F32]'
                            : 'bg-[#F3EFE6] text-[#2E352D]'
                        }`}
                      >
                        {order.isGuestOrder === false || order.userId ? 'Registered' : 'Guest'}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-[#141914]">
                      {order.customer.fullName}
                      {order.customer.companyName ? ` · ${order.customer.companyName}` : ''} —{' '}
                      <span className="font-normal text-[#2E352D]">
                        {order.customer.city}, {order.customer.state} ({order.customer.countryName})
                      </span>
                    </p>
                    <p className="text-[11.5px] text-[#2E352D] tabular-nums">
                      {new Date(order.createdAt).toLocaleString()} · {itemCount}{' '}
                      {itemCount === 1 ? 'unit' : 'units'} · {order.paymentLabel}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="text-left lg:text-right">
                      <p className="text-base font-bold text-[#141914] tabular-nums">
                        {formatPrice(order.totalINR)}
                      </p>
                      {order.trackingNumber && (
                        <p className="text-[11px] font-semibold text-[#173F32] tabular-nums">
                          {order.courierName ? `${order.courierName}: ` : 'AWB: '}
                          {order.trackingNumber}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => openOrderEditor(order)}
                      className="h-9 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>{isOpen ? 'Close' : 'Manage & Fulfill'}</span>
                      {isOpen ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Expanded Order Details + Fulfillment Controls */}
                {isOpen && draft && (
                  <div className="border-t border-[#E6E0D4] bg-[#FAF8F4] p-4 sm:p-6 space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                      <div className="bg-white p-3.5 rounded-lg border border-[#E6E0D4] space-y-1">
                        <p className="font-bold text-[#173F32] uppercase tracking-wider text-[10.5px]">
                          Customer Contact
                        </p>
                        <p className="font-bold text-[#141914]">{order.customer.fullName}</p>
                        {order.customer.companyName && (
                          <p className="text-[#2E352D]">{order.customer.companyName}</p>
                        )}
                        <p className="text-[#2E352D]">{order.customer.email}</p>
                        <p className="text-[#2E352D]">{order.customer.phone}</p>
                        {order.customer.gstOrTaxId && (
                          <p className="text-[#141914] font-medium">
                            GST/Tax ID: {order.customer.gstOrTaxId}
                          </p>
                        )}
                      </div>

                      <div className="bg-white p-3.5 rounded-lg border border-[#E6E0D4] space-y-1">
                        <p className="font-bold text-[#173F32] uppercase tracking-wider text-[10.5px]">
                          Delivery Address
                        </p>
                        <p className="text-[#141914]">{order.customer.addressLine1}</p>
                        {order.customer.addressLine2 && (
                          <p className="text-[#2E352D]">{order.customer.addressLine2}</p>
                        )}
                        {order.customer.landmark && (
                          <p className="text-[#2E352D]">Landmark: {order.customer.landmark}</p>
                        )}
                        <p className="text-[#141914]">
                          {order.customer.city}, {order.customer.state} {order.customer.postalCode}
                        </p>
                        <p className="font-semibold text-[#141914]">{order.customer.countryName}</p>
                        {order.customer.deliveryInstructions && (
                          <p className="text-[#2E352D] pt-1">
                            <strong>Delivery Note:</strong> {order.customer.deliveryInstructions}
                          </p>
                        )}
                      </div>

                      <div className="bg-white p-3.5 rounded-lg border border-[#E6E0D4] space-y-1">
                        <p className="font-bold text-[#173F32] uppercase tracking-wider text-[10.5px]">
                          Shipping &amp; Payment Ref
                        </p>
                        <p className="font-semibold text-[#141914]">{order.shippingLabel}</p>
                        <p className="text-[#2E352D]">{order.paymentLabel}</p>
                        {order.transactionRef && (
                          <p className="font-mono text-[11px] text-[#141914]">
                            Ref: {order.transactionRef}
                          </p>
                        )}
                        {order.orderNotes && (
                          <p className="text-[#2E352D] pt-1">
                            <strong>Buyer Notes:</strong> {order.orderNotes}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Itemized Table */}
                    <div className="bg-white rounded-lg border border-[#E6E0D4] overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-[#F4F0E7] border-b border-[#E6E0D4] text-[#141914]">
                          <tr>
                            <th className="py-2.5 px-3 font-bold">Product</th>
                            <th className="py-2.5 px-3 font-bold">Variant / SKU</th>
                            <th className="py-2.5 px-3 font-bold text-center">Qty</th>
                            <th className="py-2.5 px-3 font-bold text-right">Line Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFEAE0]">
                          {order.items.map((item) => (
                            <tr key={item.variantId}>
                              <td className="py-2.5 px-3 font-semibold text-[#141914]">
                                {item.productName}
                              </td>
                              <td className="py-2.5 px-3 text-[#2E352D]">
                                {item.variantLabel}
                                {item.selectedSize ? ` · ${item.selectedSize}` : ''}
                                {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {item.sku}
                              </td>
                              <td className="py-2.5 px-3 text-center font-semibold tabular-nums text-[#141914]">
                                {item.quantity}
                              </td>
                              <td className="py-2.5 px-3 text-right font-bold tabular-nums text-[#141914]">
                                {formatPrice(item.unitPriceINR * item.quantity)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Fulfillment Editor */}
                    <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EFEAE0]">
                        <h4 className="text-sm font-bold text-[#141914] flex items-center gap-2">
                          <Truck className="w-4 h-4 text-[#173F32]" />
                          <span>Order Fulfillment &amp; Dispatch Controls</span>
                        </h4>

                        {/* Quick Step Buttons */}
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              { st: 'confirmed', label: 'Confirm' },
                              { st: 'packed', label: 'Mark Packed' },
                              { st: 'shipped', label: 'Mark Shipped' },
                              { st: 'delivered', label: 'Mark Delivered' },
                            ] as const
                          ).map((btn) => (
                            <button
                              key={btn.st}
                              type="button"
                              disabled={savingOrder === order.orderNumber}
                              onClick={() => handleSaveFulfillment(order, btn.st)}
                              className="h-8 px-2.5 rounded-md border border-[#173F32] bg-white hover:bg-[#173F32] hover:text-white text-[#173F32] text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {btn.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-[#141914] mb-1">
                            Fulfillment Status
                          </label>
                          <select
                            value={draft.fulfillmentStatus}
                            onChange={(e) =>
                              updateDraft(order.orderNumber, {
                                fulfillmentStatus: e.target.value as FulfillmentStatus,
                              })
                            }
                            className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                          >
                            {FULFILLMENT_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-[#141914] mb-1">
                            Payment Status
                          </label>
                          <select
                            value={draft.paymentStatus}
                            onChange={(e) =>
                              updateDraft(order.orderNumber, {
                                paymentStatus: e.target.value as PaymentStatus,
                              })
                            }
                            className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-semibold text-[#141914] cursor-pointer"
                          >
                            {PAYMENT_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-[#141914] mb-1">
                            Courier / Transport Partner
                          </label>
                          <input
                            type="text"
                            value={draft.courierName}
                            onChange={(e) =>
                              updateDraft(order.orderNumber, { courierName: e.target.value })
                            }
                            placeholder="e.g., BlueDart / Delhivery / VRL"
                            className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43]"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-[#141914] mb-1">
                            Tracking / AWB / LR Number
                          </label>
                          <input
                            type="text"
                            value={draft.trackingNumber}
                            onChange={(e) =>
                              updateDraft(order.orderNumber, { trackingNumber: e.target.value })
                            }
                            placeholder="e.g., BD904512871IN"
                            className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs font-mono text-[#141914] placeholder:text-[#454D43]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#141914] mb-1">
                          Internal Fulfillment / Packing Notes
                        </label>
                        <input
                          type="text"
                          value={draft.fulfillmentNotes}
                          onChange={(e) =>
                            updateDraft(order.orderNumber, { fulfillmentNotes: e.target.value })
                          }
                          placeholder="Batch number, carton count, dispatch date, or special packing remarks..."
                          className="w-full h-10 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914] placeholder:text-[#454D43]"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <button
                          type="button"
                          disabled={
                            dispatchingOrder === order.orderNumber ||
                            savingOrder === order.orderNumber
                          }
                          onClick={() => handleDispatchShipment(order)}
                          className="h-10 px-4 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>
                            {dispatchingOrder === order.orderNumber
                              ? 'Dispatching...'
                              : 'Dispatch Shipment (Manual / Shiprocket)'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={savingOrder === order.orderNumber}
                          onClick={() => handleSaveFulfillment(order)}
                          className="h-10 px-5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {savingOrder === order.orderNumber ? (
                            <CheckCircle2 className="w-4 h-4 animate-pulse" />
                          ) : (
                            <Save className="w-4 h-4 text-[#F0D89B]" />
                          )}
                          <span>
                            {savingOrder === order.orderNumber
                              ? 'Saving...'
                              : 'Save Fulfillment Details'}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
