'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileText,
  MessageSquarePlus,
  PackageCheck,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Truck,
  X,
} from 'lucide-react';
import { BUSINESS_CONFIG } from '../../config/business';
import { formatAttributesSnapshotEntries } from '../../config/categoryAttributes';
import { useStore } from '../../context/StoreContext';
import {
  addAdminOrderNote,
  bulkUpdateAdminOrderStatus,
  createManualShipment,
  downloadAdminCsvExport,
  fetchAdminOrderDetails,
  fetchAdminShippingStatus,
  patchAdminOrderFulfillment,
  processAdminOrderRefund,
} from '../../services/paymentGateway';
import {
  DemoOrderRecord,
  FulfillmentStatus,
  OrderInternalNote,
  OrderRefundRecord,
  OrderTimelineEvent,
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
  { value: 'abandoned', label: 'Abandoned' },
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

function isPlaceholderDetail(val?: string): boolean {
  if (!val) return true;
  const v = val.trim().toLowerCase();
  if (!v) return true;
  return (
    v.includes('example.com') ||
    v.includes('00000 00000') ||
    v.includes('placeholder') ||
    v.includes('update in admin')
  );
}

interface OrderDetailsBundle {
  loading: boolean;
  events: OrderTimelineEvent[];
  notes: OrderInternalNote[];
  refunds: OrderRefundRecord[];
}

export function AdminOrdersTab({ adminToken, onRefresh, refreshing }: AdminOrdersTabProps) {
  const { orderHistory, businessSettings, updateOrderFulfillment, formatPrice, showToast } =
    useStore();

  const [statusFilter, setStatusFilter] = useState<'all' | FulfillmentStatus>('all');
  const [query, setQuery] = useState('');
  const [expandedOrder, setExpandedOrder] = useState<string | null>(null);
  const [savingOrder, setSavingOrder] = useState<string | null>(null);
  const [dispatchingOrder, setDispatchingOrder] = useState<string | null>(null);
  const [shippingStatus, setShippingStatus] = useState<ShippingProviderStatus | null>(null);
  const [exporting, setExporting] = useState(false);

  // Bulk selection state
  const [selectedOrders, setSelectedOrders] = useState<string[]>([]);
  const [bulkUpdating, setBulkUpdating] = useState(false);

  // Per-order timeline / internal notes / refunds cache
  const [detailsByOrder, setDetailsByOrder] = useState<Record<string, OrderDetailsBundle>>({});
  const [noteInputByOrder, setNoteInputByOrder] = useState<Record<string, string>>({});
  const [savingNoteOrder, setSavingNoteOrder] = useState<string | null>(null);

  // Refund form state per order
  const [refundAmountByOrder, setRefundAmountByOrder] = useState<Record<string, string>>({});
  const [refundReasonByOrder, setRefundReasonByOrder] = useState<Record<string, string>>({});
  const [refundRestockByOrder, setRefundRestockByOrder] = useState<Record<string, boolean>>({});
  const [refundSubmittingOrder, setRefundSubmittingOrder] = useState<string | null>(null);

  // Printable GST Invoice / Packing Slip modal (in-app, no window.open)
  const [printModal, setPrintModal] = useState<{
    order: DemoOrderRecord;
    docType: 'invoice' | 'packing_slip';
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetchAdminShippingStatus(adminToken).then((status) => {
      if (active) setShippingStatus(status);
    });
    return () => {
      active = false;
    };
  }, [adminToken]);

  const loadOrderDetails = async (orderNumber: string) => {
    setDetailsByOrder((prev) => ({
      ...prev,
      [orderNumber]: {
        loading: true,
        events: prev[orderNumber]?.events || [],
        notes: prev[orderNumber]?.notes || [],
        refunds: prev[orderNumber]?.refunds || [],
      },
    }));
    const res = await fetchAdminOrderDetails(adminToken, orderNumber);
    setDetailsByOrder((prev) => ({
      ...prev,
      [orderNumber]: {
        loading: false,
        events: res.ok ? res.events : prev[orderNumber]?.events || [],
        notes: res.ok ? res.notes : prev[orderNumber]?.notes || [],
        refunds: res.ok ? res.refunds : prev[orderNumber]?.refunds || [],
      },
    }));
  };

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
    setRefundAmountByOrder((prev) =>
      prev[order.orderNumber] !== undefined
        ? prev
        : { ...prev, [order.orderNumber]: String(order.totalINR) },
    );
    setRefundRestockByOrder((prev) =>
      prev[order.orderNumber] !== undefined ? prev : { ...prev, [order.orderNumber]: true },
    );
    void loadOrderDetails(order.orderNumber);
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
    const res = await patchAdminOrderFulfillment(adminToken, order.orderNumber, payload);
    updateOrderFulfillment(order.orderNumber, payload);
    setDrafts((prev) => ({ ...prev, [order.orderNumber]: payload }));
    setSavingOrder(null);

    if (res.ok) {
      showToast(`Order #${order.orderNumber} updated to "${payload.fulfillmentStatus}".`);
      void loadOrderDetails(order.orderNumber);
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
      void loadOrderDetails(order.orderNumber);
    } else {
      showToast(`Shipment recorded locally via ${courierName} (${trackingNumber}).`);
    }
  };

  const handleAddInternalNote = async (orderNumber: string) => {
    const text = (noteInputByOrder[orderNumber] || '').trim();
    if (text.length < 2) {
      showToast('Enter a note before saving.');
      return;
    }
    setSavingNoteOrder(orderNumber);
    const res = await addAdminOrderNote(adminToken, orderNumber, text);
    setSavingNoteOrder(null);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    setNoteInputByOrder((prev) => ({ ...prev, [orderNumber]: '' }));
    setDetailsByOrder((prev) => ({
      ...prev,
      [orderNumber]: {
        loading: false,
        events: prev[orderNumber]?.events || [],
        notes: [res.note, ...(prev[orderNumber]?.notes || [])],
        refunds: prev[orderNumber]?.refunds || [],
      },
    }));
    showToast('Internal order note saved.');
  };

  const handleIssueRefund = async (order: DemoOrderRecord) => {
    const rawAmount = (refundAmountByOrder[order.orderNumber] || '').trim();
    const parsedAmount = rawAmount ? Number(rawAmount) : order.totalINR;
    const reason = (refundReasonByOrder[order.orderNumber] || '').trim();
    const restock = refundRestockByOrder[order.orderNumber] ?? true;

    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > order.totalINR) {
      showToast(`Enter a valid refund amount between 1 and ${order.totalINR}.`);
      return;
    }
    if (reason.length < 4) {
      showToast('Enter a clear refund reason (minimum 4 characters).');
      return;
    }

    setRefundSubmittingOrder(order.orderNumber);
    const res = await processAdminOrderRefund(adminToken, order.orderNumber, {
      amountINR: parsedAmount,
      reason,
      restock,
    });
    setRefundSubmittingOrder(null);

    if (!res.ok) {
      showToast(res.error);
      return;
    }

    updateOrderFulfillment(order.orderNumber, {
      paymentStatus: 'refunded',
      fulfillmentStatus: res.order.fulfillmentStatus || 'cancelled',
    });
    setRefundReasonByOrder((prev) => ({ ...prev, [order.orderNumber]: '' }));
    showToast(`Refund processed for #${order.orderNumber} (${formatPrice(parsedAmount)}).`);
    void loadOrderDetails(order.orderNumber);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    const res = await downloadAdminCsvExport(adminToken, 'orders');
    setExporting(false);
    if (res.ok) {
      showToast(`Downloaded ${res.filename}.`);
    } else {
      showToast(res.error);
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

  const allVisibleSelected =
    filteredOrders.length > 0 &&
    filteredOrders.every((o) => selectedOrders.includes(o.orderNumber));

  const toggleOrderSelection = (orderNumber: string) => {
    setSelectedOrders((prev) =>
      prev.includes(orderNumber) ? prev.filter((id) => id !== orderNumber) : [...prev, orderNumber],
    );
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(filteredOrders.map((o) => o.orderNumber));
      setSelectedOrders((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const merged = new Set([...selectedOrders, ...filteredOrders.map((o) => o.orderNumber)]);
      setSelectedOrders(Array.from(merged));
    }
  };

  const handleBulkStatusUpdate = async (nextStatus: FulfillmentStatus) => {
    if (selectedOrders.length === 0) return;
    setBulkUpdating(true);
    const res = await bulkUpdateAdminOrderStatus(adminToken, selectedOrders, nextStatus);
    setBulkUpdating(false);
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    for (const orderNum of selectedOrders) {
      updateOrderFulfillment(orderNum, { fulfillmentStatus: nextStatus });
    }
    showToast(`Updated ${res.updatedCount} order(s) to "${nextStatus}".`);
    setSelectedOrders([]);
  };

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

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exporting}
              className="h-10 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5 text-[#F0D89B]" />
              <span>{exporting ? 'Exporting...' : 'Export Orders CSV'}</span>
            </button>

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
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              ['all', 'pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'] as const
            ).map((st) => {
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
            })}
          </div>

          {filteredOrders.length > 0 && (
            <label className="inline-flex items-center gap-2 text-xs font-bold text-[#141914] cursor-pointer">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                className="accent-[#173F32] w-4 h-4"
              />
              <span>Select all visible ({filteredOrders.length})</span>
            </label>
          )}
        </div>

        {/* Bulk Actions Bar */}
        {selectedOrders.length > 0 && (
          <div className="p-3 rounded-lg bg-[#EDF3EF] border border-[#173F32]/30 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#173F32]">
              {selectedOrders.length} order(s) selected
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { st: 'confirmed', label: 'Confirm' },
                  { st: 'packed', label: 'Mark Packed' },
                  { st: 'shipped', label: 'Mark Shipped' },
                  { st: 'delivered', label: 'Mark Delivered' },
                  { st: 'cancelled', label: 'Cancel Selected' },
                ] as const
              ).map((action) => (
                <button
                  key={action.st}
                  type="button"
                  disabled={bulkUpdating}
                  onClick={() => handleBulkStatusUpdate(action.st)}
                  className={`h-8 px-2.5 rounded-md text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                    action.st === 'cancelled'
                      ? 'bg-[#8F2420] text-white hover:bg-[#751B18]'
                      : 'bg-[#173F32] text-white hover:bg-[#102B24]'
                  }`}
                >
                  {action.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedOrders([])}
                className="h-8 px-2.5 rounded-md border border-[#CFC6B4] bg-white text-[#141914] text-[11px] font-bold cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Orders List */}
      {filteredOrders.length === 0 ? (
        <div className="bg-white rounded-xl border border-[#DFD7C8] p-10 text-center space-y-2">
          <PackageCheck className="w-10 h-10 text-[#173F32] mx-auto" strokeWidth={1.5} />
          <h3 className="text-base font-bold text-[#141914]">
            {orderHistory.length === 0 ? 'No Orders Placed Yet' : 'No Orders Match Your Filter'}
          </h3>
          <p className="text-xs text-[#2E352D] max-w-md mx-auto">
            Orders completed via Checkout &amp; Payment will appear here for fulfillment, GST invoice printing, refunds, and dispatch tracking.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredOrders.map((order) => {
            const st = order.fulfillmentStatus || 'pending';
            const isOpen = expandedOrder === order.orderNumber;
            const draft = drafts[order.orderNumber];
            const itemCount = order.items.reduce((s, i) => s + i.quantity, 0);
            const details = detailsByOrder[order.orderNumber];
            const isSelected = selectedOrders.includes(order.orderNumber);

            return (
              <div
                key={order.orderNumber}
                className={`bg-white rounded-xl border overflow-hidden ${
                  isSelected ? 'border-[#173F32] ring-1 ring-[#173F32]/25' : 'border-[#DFD7C8]'
                }`}
              >
                {/* Order Summary Row */}
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={`Select order ${order.orderNumber}`}
                      checked={isSelected}
                      onChange={() => toggleOrderSelection(order.orderNumber)}
                      className="accent-[#173F32] w-4 h-4 mt-1 shrink-0 cursor-pointer"
                    />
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
                        <span
                          className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                            order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned'
                              ? 'bg-red-50 border-red-300 text-red-900'
                              : 'bg-[#F8F6F1] border-[#D8D0C0] text-[#141914]'
                          }`}
                        >
                          {order.paymentStatus === 'paid'
                            ? 'Paid (Live)'
                            : order.paymentStatus === 'sandbox_paid'
                            ? 'Paid (Sandbox)'
                            : order.paymentStatus === 'refunded'
                            ? 'Refunded'
                            : order.paymentStatus === 'failed'
                            ? 'Payment Failed'
                            : order.paymentStatus === 'abandoned'
                            ? 'Payment Abandoned'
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
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <div className="text-left lg:text-right mr-1">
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
                      onClick={() => setPrintModal({ order, docType: 'invoice' })}
                      className="h-9 px-3 rounded-lg border border-[#CFC6B4] bg-white hover:border-[#173F32] text-[#141914] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[#173F32]" />
                      <span>Invoice / Slip</span>
                    </button>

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

                {/* Expanded Order Details + Fulfillment Controls + Timeline + Notes + Refunds */}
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
                                <div>
                                  {item.variantLabel}
                                  {item.selectedSize ? ` · ${item.selectedSize}` : ''}
                                  {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {item.sku}
                                </div>
                                {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                                  <div className="text-[10.5px] text-[#4A5248] mt-0.5">
                                    {formatAttributesSnapshotEntries(item.attributesSnapshot)
                                      .map((a) => `${a.label}: ${a.displayValue}`)
                                      .join(' · ')}
                                  </div>
                                )}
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
                          Fulfillment Summary Note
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
                              : 'Dispatch Shipment'}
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

                    {/* Timeline, Internal Notes & Refunds Grid */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
                      {/* Order Timeline */}
                      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 space-y-3">
                        <h4 className="font-bold text-[#141914] flex items-center gap-1.5 pb-2 border-b border-[#EFEAE0]">
                          <Clock className="w-4 h-4 text-[#173F32]" />
                          <span>Order Timeline</span>
                        </h4>
                        {details?.loading ? (
                          <p className="text-[#2E352D]">Loading timeline...</p>
                        ) : !details || details.events.length === 0 ? (
                          <div className="space-y-2 text-[#2E352D]">
                            <p className="font-semibold text-[#141914]">Order Placed</p>
                            <p className="text-[11px] tabular-nums">
                              {new Date(order.createdAt).toLocaleString()}
                            </p>
                          </div>
                        ) : (
                          <ol className="space-y-3 max-h-60 overflow-y-auto pr-1">
                            {details.events.map((ev) => (
                              <li
                                key={ev.id}
                                className="pl-3 border-l-2 border-[#173F32]/40 space-y-0.5"
                              >
                                <p className="font-bold text-[#141914]">{ev.title}</p>
                                <p className="text-[11px] text-[#2E352D] tabular-nums">
                                  {new Date(ev.createdAt).toLocaleString()} · {ev.actorRole}
                                </p>
                              </li>
                            ))}
                          </ol>
                        )}
                      </div>

                      {/* Internal Staff Notes */}
                      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 space-y-3">
                        <h4 className="font-bold text-[#141914] flex items-center gap-1.5 pb-2 border-b border-[#EFEAE0]">
                          <MessageSquarePlus className="w-4 h-4 text-[#173F32]" />
                          <span>Internal Notes</span>
                        </h4>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={noteInputByOrder[order.orderNumber] || ''}
                            onChange={(e) =>
                              setNoteInputByOrder((prev) => ({
                                ...prev,
                                [order.orderNumber]: e.target.value,
                              }))
                            }
                            placeholder="Add staff-only note..."
                            className="flex-1 h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                          />
                          <button
                            type="button"
                            disabled={savingNoteOrder === order.orderNumber}
                            onClick={() => handleAddInternalNote(order.orderNumber)}
                            className="h-9 px-3 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            Add
                          </button>
                        </div>

                        <div className="space-y-2 max-h-48 overflow-y-auto">
                          {details?.notes && details.notes.length > 0 ? (
                            details.notes.map((n) => (
                              <div
                                key={n.id}
                                className="p-2.5 rounded-lg bg-[#FAF8F4] border border-[#E6E0D4] space-y-1"
                              >
                                <p className="text-[#141914]">{n.note}</p>
                                <p className="text-[10.5px] text-[#454D43] tabular-nums">
                                  {n.actorEmail || 'Admin'} ·{' '}
                                  {new Date(n.createdAt).toLocaleString()}
                                </p>
                              </div>
                            ))
                          ) : (
                            <p className="text-[11.5px] text-[#454D43]">
                              No internal notes added yet.
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Gateway Refunds */}
                      <div className="bg-white rounded-xl border border-[#DFD7C8] p-4 space-y-3">
                        <h4 className="font-bold text-[#141914] flex items-center gap-1.5 pb-2 border-b border-[#EFEAE0]">
                          <RotateCcw className="w-4 h-4 text-[#8F2420]" />
                          <span>Refunds ({order.paymentProvider || order.paymentMethod})</span>
                        </h4>

                        {details?.refunds && details.refunds.length > 0 && (
                          <div className="space-y-1.5">
                            {details.refunds.map((rf) => (
                              <div
                                key={rf.id}
                                className="p-2 rounded-lg bg-[#FAF2E1]/70 border border-[#DFD7C8] space-y-0.5"
                              >
                                <div className="flex items-center justify-between font-bold">
                                  <span className="text-[#141914]">
                                    {formatPrice(rf.amountINR)} ({rf.provider})
                                  </span>
                                  <span className="uppercase text-[10px] text-[#173F32]">
                                    {rf.status}
                                  </span>
                                </div>
                                <p className="text-[11px] text-[#2E352D]">{rf.reason}</p>
                                {rf.gatewayRefundId && (
                                  <p className="text-[10.5px] font-mono text-[#454D43]">
                                    ID: {rf.gatewayRefundId}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="space-y-2 pt-1">
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[11px] font-bold text-[#141914] mb-0.5">
                                Amount (INR)
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={order.totalINR}
                                value={refundAmountByOrder[order.orderNumber] ?? String(order.totalINR)}
                                onChange={(e) =>
                                  setRefundAmountByOrder((prev) => ({
                                    ...prev,
                                    [order.orderNumber]: e.target.value,
                                  }))
                                }
                                className="w-full h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs tabular-nums font-bold text-[#141914]"
                              />
                            </div>
                            <div className="flex items-end pb-1.5">
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#141914] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={refundRestockByOrder[order.orderNumber] ?? true}
                                  onChange={(e) =>
                                    setRefundRestockByOrder((prev) => ({
                                      ...prev,
                                      [order.orderNumber]: e.target.checked,
                                    }))
                                  }
                                  className="accent-[#173F32] w-3.5 h-3.5"
                                />
                                <span>Restock items</span>
                              </label>
                            </div>
                          </div>

                          <input
                            type="text"
                            value={refundReasonByOrder[order.orderNumber] || ''}
                            onChange={(e) =>
                              setRefundReasonByOrder((prev) => ({
                                ...prev,
                                [order.orderNumber]: e.target.value,
                              }))
                            }
                            placeholder="Refund reason (required)..."
                            className="w-full h-9 px-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB9] text-xs text-[#141914]"
                          />

                          <button
                            type="button"
                            disabled={
                              refundSubmittingOrder === order.orderNumber ||
                              order.paymentStatus === 'refunded'
                            }
                            onClick={() => handleIssueRefund(order)}
                            className="w-full h-9 px-3 rounded-lg bg-[#8F2420] hover:bg-[#741C19] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {refundSubmittingOrder === order.orderNumber
                              ? 'Processing Refund...'
                              : order.paymentStatus === 'refunded'
                              ? 'Order Already Refunded'
                              : 'Issue Refund via Gateway'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* In-App Printable GST Invoice & Packing Slip Modal (Zero window.open) */}
      {printModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 print:static print:bg-white print:p-0">
          <div className="bg-white rounded-2xl border border-[#DFD7C8] max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl print:max-w-none print:max-h-none print:border-0 print:shadow-none">
            <div className="px-5 py-3.5 bg-[#FAF8F4] border-b border-[#DFD7C8] flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div className="inline-flex rounded-lg bg-white border border-[#CFC6B4] p-0.5">
                <button
                  type="button"
                  onClick={() => setPrintModal({ ...printModal, docType: 'invoice' })}
                  className={`h-8 px-3 rounded-md text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    printModal.docType === 'invoice'
                      ? 'bg-[#173F32] text-white'
                      : 'text-[#141914]'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Tax Invoice (GST)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintModal({ ...printModal, docType: 'packing_slip' })}
                  className={`h-8 px-3 rounded-md text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    printModal.docType === 'packing_slip'
                      ? 'bg-[#173F32] text-white'
                      : 'text-[#141914]'
                  }`}
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  <span>Packing Slip</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="h-8 px-3.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#F0D89B]" />
                  <span>Print / Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintModal(null)}
                  className="w-8 h-8 rounded-lg border border-[#CFC6B4] bg-white flex items-center justify-center text-[#141914] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 sm:p-8 overflow-y-auto space-y-6 text-xs text-[#141914] print:overflow-visible print:p-4">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b-2 border-[#173F32]">
                <div>
                  <h2 className="font-serif text-xl font-bold text-[#173F32]">
                    {businessSettings.brandName || 'MK Traders'}
                  </h2>
                  {!isPlaceholderDetail(businessSettings.address) && (
                    <p className="text-[#2E352D] mt-0.5 max-w-sm">{businessSettings.address}</p>
                  )}
                  {!isPlaceholderDetail(businessSettings.salesEmail) && (
                    <p className="text-[#2E352D]">{businessSettings.salesEmail}</p>
                  )}
                  {!isPlaceholderDetail(businessSettings.phoneNumber) && (
                    <p className="text-[#2E352D]">{businessSettings.phoneNumber}</p>
                  )}
                  <p className="text-[#141914] font-mono text-[11px] mt-1">
                    GSTIN: {BUSINESS_CONFIG.credentialsPlaceholders.gstin} · IEC:{' '}
                    {BUSINESS_CONFIG.credentialsPlaceholders.iec}
                  </p>
                </div>

                <div className="text-left sm:text-right">
                  <p className="text-sm font-bold uppercase tracking-wider text-[#173F32]">
                    {printModal.docType === 'invoice' ? 'Tax Invoice' : 'Packing Slip'}
                  </p>
                  <p className="font-bold tabular-nums mt-1">
                    Order #{printModal.order.orderNumber}
                  </p>
                  <p className="text-[#2E352D] tabular-nums">
                    Date: {new Date(printModal.order.createdAt).toLocaleDateString('en-IN')}
                  </p>
                  {printModal.order.trackingNumber && (
                    <p className="font-mono text-[11px] mt-0.5">
                      AWB: {printModal.order.trackingNumber}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-lg border border-[#DFD7C8] space-y-0.5">
                  <p className="text-[10.5px] font-bold uppercase text-[#173F32]">
                    {printModal.docType === 'invoice' ? 'Bill To / Ship To' : 'Ship To'}
                  </p>
                  <p className="font-bold">{printModal.order.customer.fullName}</p>
                  {printModal.order.customer.companyName && (
                    <p>{printModal.order.customer.companyName}</p>
                  )}
                  <p>{printModal.order.customer.addressLine1}</p>
                  {printModal.order.customer.addressLine2 && (
                    <p>{printModal.order.customer.addressLine2}</p>
                  )}
                  <p>
                    {printModal.order.customer.city}, {printModal.order.customer.state}{' '}
                    {printModal.order.customer.postalCode}
                  </p>
                  <p>{printModal.order.customer.countryName}</p>
                  <p className="pt-1 text-[#2E352D]">
                    Phone: {printModal.order.customer.phone} · {printModal.order.customer.email}
                  </p>
                  {printModal.order.customer.gstOrTaxId && (
                    <p className="font-semibold">
                      Buyer GSTIN / Tax ID: {printModal.order.customer.gstOrTaxId}
                    </p>
                  )}
                </div>

                <div className="p-3.5 rounded-lg border border-[#DFD7C8] space-y-1">
                  <p className="text-[10.5px] font-bold uppercase text-[#173F32]">
                    Dispatch &amp; Payment Summary
                  </p>
                  <p>
                    <strong>Shipping:</strong> {printModal.order.shippingLabel}
                  </p>
                  <p>
                    <strong>Payment:</strong> {printModal.order.paymentLabel}
                  </p>
                  <p>
                    <strong>Payment Status:</strong>{' '}
                    <span className="uppercase">{printModal.order.paymentStatus || 'pending'}</span>
                  </p>
                  {printModal.order.courierName && (
                    <p>
                      <strong>Courier:</strong> {printModal.order.courierName}
                    </p>
                  )}
                </div>
              </div>

              <table className="w-full text-left border-collapse border border-[#DFD7C8]">
                <thead className="bg-[#FAF8F4] border-b border-[#DFD7C8]">
                  <tr>
                    <th className="py-2 px-3 font-bold">#</th>
                    <th className="py-2 px-3 font-bold">Item &amp; Pack Size</th>
                    <th className="py-2 px-3 font-bold">SKU</th>
                    <th className="py-2 px-3 font-bold text-center">Qty</th>
                    {printModal.docType === 'invoice' && (
                      <>
                        <th className="py-2 px-3 font-bold text-right">Unit Price</th>
                        <th className="py-2 px-3 font-bold text-right">Amount</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFEAE0]">
                  {printModal.order.items.map((item, i) => (
                    <tr key={`${item.variantId}-${i}`}>
                      <td className="py-2 px-3 tabular-nums">{i + 1}</td>
                      <td className="py-2 px-3">
                        <p className="font-semibold">{item.productName}</p>
                        <p className="text-[11px] text-[#2E352D]">
                          {item.variantLabel}
                          {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                          {item.selectedColor ? ` · ${item.selectedColor}` : ''}
                        </p>
                        {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                          <p className="text-[10px] text-[#454D43] mt-0.5">
                            {formatAttributesSnapshotEntries(item.attributesSnapshot)
                              .map((a) => `${a.label}: ${a.displayValue}`)
                              .join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px]">{item.sku}</td>
                      <td className="py-2 px-3 text-center font-bold tabular-nums">
                        {item.quantity}
                      </td>
                      {printModal.docType === 'invoice' && (
                        <>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {formatPrice(item.unitPriceINR)}
                          </td>
                          <td className="py-2 px-3 text-right font-bold tabular-nums">
                            {formatPrice(item.unitPriceINR * item.quantity)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>

              {printModal.docType === 'invoice' ? (
                <div className="flex justify-end">
                  <div className="w-full sm:w-72 space-y-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[#2E352D]">Subtotal</span>
                      <span className="tabular-nums font-semibold">
                        {formatPrice(printModal.order.subtotalINR)}
                      </span>
                    </div>
                    {printModal.order.discountINR > 0 && (
                      <div className="flex justify-between text-[#173F32]">
                        <span>Discount</span>
                        <span className="tabular-nums font-semibold">
                          -{formatPrice(printModal.order.discountINR)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-[#2E352D]">Shipping</span>
                      <span className="tabular-nums font-semibold">
                        {printModal.order.shippingINR === null
                          ? 'Quoted Separately'
                          : printModal.order.shippingINR === 0
                          ? 'Free'
                          : formatPrice(printModal.order.shippingINR)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#2E352D]">
                        GST ({businessSettings.gstPercent ?? 5}%)
                      </span>
                      <span className="tabular-nums font-semibold">
                        {formatPrice(printModal.order.taxINR)}
                      </span>
                    </div>
                    <div className="flex justify-between pt-2 border-t border-[#173F32] text-sm font-bold text-[#173F32]">
                      <span>Grand Total</span>
                      <span className="tabular-nums">{formatPrice(printModal.order.totalINR)}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-lg bg-[#FAF8F4] border border-[#DFD7C8] flex flex-wrap justify-between gap-4">
                  <span>
                    <strong>Total Units Packed:</strong>{' '}
                    {printModal.order.items.reduce((s, i) => s + i.quantity, 0)}
                  </span>
                  <span>
                    <strong>Checked &amp; Sealed By:</strong> ________________________
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
