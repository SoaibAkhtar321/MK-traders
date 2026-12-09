'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  Check,
  Copy,
  KeyRound,
  Mail,
  MessageCircle,
  Phone,
  Printer,
  RefreshCw,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { AnimatedSuccessMark } from '../components/MotionPrimitives';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import {
  buildTelHref,
  buildWhatsAppChatUrl,
  formatMoney,
  getRegionByCurrency,
} from '../config/business';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { consumeOrderConfirmationHandoff, storeTrackingHandoff } from '../lib/handoff';
import { formatLockedOrderTotal } from '../config/currency';
import {
  fetchOrderStatusFromServer,
  uploadBankTransferProof,
} from '../services/paymentGateway';
import type { DemoOrderRecord, FulfillmentStatus, PaymentStatus } from '../types/store';

function formatStatusLabel(value?: string): string {
  if (!value) return 'Pending';
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function OrderConfirmationPage() {
  const router = useRouter();
  const [handoffOrder, setHandoffOrder] = useState<DemoOrderRecord | null>(null);
  const { lastOrder, businessSettings, updateOrderFulfillment, showToast } = useStore();
  const { isAuthenticated, accessToken } = useAuth();
  const [copiedField, setCopiedField] = useState<'order' | 'token' | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofWireRef, setProofWireRef] = useState('');
  const [proofUploading, setProofUploading] = useState(false);
  const [proofFeedback, setProofFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [statusSyncNote, setStatusSyncNote] = useState<string | null>(null);
  const [liveStatusPatch, setLiveStatusPatch] = useState<{
    paymentStatus?: PaymentStatus;
    fulfillmentStatus?: FulfillmentStatus;
    courierName?: string | null;
    trackingNumber?: string | null;
  } | null>(null);

  useEffect(() => {
    const received = consumeOrderConfirmationHandoff();
    if (received) {
      setHandoffOrder(received);
    }
  }, []);

  const baseOrder = handoffOrder || lastOrder;
  const order: DemoOrderRecord | null = baseOrder
    ? {
        ...baseOrder,
        paymentStatus: liveStatusPatch?.paymentStatus ?? baseOrder.paymentStatus,
        fulfillmentStatus: liveStatusPatch?.fulfillmentStatus ?? baseOrder.fulfillmentStatus,
        courierName: liveStatusPatch?.courierName ?? baseOrder.courierName,
        trackingNumber: liveStatusPatch?.trackingNumber ?? baseOrder.trackingNumber,
      }
    : null;

  if (!order) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <SeoHead
          title="Order Confirmation | MK Traders"
          description="Complete checkout or track an existing MK Traders order using your reference and private access code."
          path="/order-confirmation"
          noIndex
        />
        <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#252821] mb-3">
          No Recent Order Found
        </h1>
        <p className="text-sm text-[#262D25] mb-8">
          Complete checkout to view your order confirmation, or track an existing order using your order reference and private access code.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/track-order"
            className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24]"
          >
            Track an Order
          </Link>
          <Link
            href="/shop"
            className="px-6 py-3 border border-[#173F32] text-[#173F32] text-xs font-semibold rounded-lg hover:bg-[#ECE4D5]"
          >
            Continue Shopping
          </Link>
        </div>
      </section>
    );
  }

  const orderRegion = getRegionByCurrency(order.currency);
  const fmt = (inr: number) => formatMoney(inr, orderRegion);
  const isExportEnquiry = order.status === 'export_enquiry_logged';
  const paymentStatusLabel = formatStatusLabel(order.paymentStatus || 'pending');
  const fulfillmentStatusLabel = formatStatusLabel(order.fulfillmentStatus || 'pending');

  const handleCopy = async (field: 'order' | 'token', value: string) => {
    try {
      if (!navigator.clipboard?.writeText) {
        showToast('Clipboard access unavailable — please copy manually.');
        return;
      }
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      showToast(field === 'order' ? 'Order reference copied.' : 'Private access code copied.');
      setTimeout(() => setCopiedField(null), 2200);
    } catch {
      showToast('Could not copy automatically — please copy manually.');
    }
  };

  const whatsappHelpUrl = buildWhatsAppChatUrl(
    businessSettings.whatsappNumber,
    `Hello MK Traders, I have a question regarding my order ${order.orderNumber}.`,
  );

  return (
    <>
      <SeoHead
        title={`Order ${order.orderNumber} Confirmed | MK Traders`}
        description="Order confirmation and protected guest tracking details for MK Traders."
        path="/order-confirmation"
        noIndex
      />

      <section className="py-8 sm:py-12 pb-24 md:pb-16 bg-[#F8F6F1]">
        <div className="mk-container-narrow">
          <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-10 space-y-7">
            {/* Header Banner */}
            <div className="pb-6 border-b border-[#DED6C6] flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 sm:gap-4">
                <AnimatedSuccessMark className="w-11 h-11 sm:w-12 sm:h-12 shrink-0" />
                <div>
                  <p className="eyebrow-label text-[#785926] mb-1">
                    {isExportEnquiry
                      ? 'Export Quote Order Recorded'
                      : order.paymentStatus === 'paid'
                      ? 'Payment Received & Order Confirmed'
                      : 'Order Placed Successfully'}
                  </p>
                  <h1 className="font-serif text-2xl sm:text-4xl font-semibold text-[#141914] break-all">
                    Order #{order.orderNumber}
                  </h1>
                  <p className="text-xs sm:text-sm text-[#2E352D] mt-1.5 leading-relaxed">
                    {isExportEnquiry
                      ? 'Your international order has been recorded. MK Traders will prepare your export freight quotation and proforma invoice.'
                      : order.paymentMethod === 'cod'
                      ? 'Your Cash on Delivery order has been recorded. Keep the payable amount ready upon delivery.'
                      : 'Your order has been received and logged with MK Traders for fulfilment.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 border border-[#CFC6B4] rounded-lg text-xs font-bold text-[#141914] hover:border-[#173F32] whitespace-nowrap shrink-0 cursor-pointer print:hidden"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Receipt</span>
              </button>
            </div>

            {/* Separate Payment Status & Order Fulfilment Status Badges */}
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B6158]">
                      Payment Status
                    </p>
                    <p className="text-sm font-bold text-[#141914] mt-0.5">
                      {paymentStatusLabel}
                    </p>
                    <p className="text-[11px] text-[#4A5248] mt-0.5">{order.paymentLabel}</p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded text-xs font-bold shrink-0 ${
                      order.paymentStatus === 'paid'
                        ? 'bg-[#EFF7F1] text-[#173F32] border border-[#C6E2CE]'
                        : 'bg-[#FAF4E8] text-[#7A591C] border border-[#E6D4AA]'
                    }`}
                  >
                    {paymentStatusLabel}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5DEC9] flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5B6158]">
                      Order Fulfilment Status
                    </p>
                    <p className="text-sm font-bold text-[#141914] mt-0.5">
                      {fulfillmentStatusLabel}
                    </p>
                    <p className="text-[11px] text-[#4A5248] mt-0.5">{order.shippingLabel}</p>
                  </div>
                  <span className="px-2.5 py-1 rounded text-xs font-bold bg-[#EFF7F1] text-[#173F32] border border-[#C6E2CE] shrink-0">
                    {fulfillmentStatusLabel}
                  </span>
                </div>
              </div>

              {(order.guestAccessToken || accessToken) && (
                <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
                  <span className="text-[11px] text-[#4A5248]">
                    {statusSyncNote ||
                      (order.paymentStatus === 'pending'
                        ? 'Waiting on bank transfer or payment confirmation? Refresh to check the latest status.'
                        : 'Order status is up to date.')}
                  </span>
                  <button
                    type="button"
                    disabled={refreshingStatus}
                    onClick={async () => {
                      setRefreshingStatus(true);
                      setStatusSyncNote(null);
                      const fresh = await fetchOrderStatusFromServer(
                        order.orderNumber,
                        order.guestAccessToken || undefined,
                        accessToken || undefined,
                      );
                      setRefreshingStatus(false);
                      if (!fresh) {
                        setStatusSyncNote('Could not refresh order status right now. Please try again shortly.');
                        return;
                      }
                      setLiveStatusPatch({
                        paymentStatus: fresh.paymentStatus,
                        fulfillmentStatus: fresh.fulfillmentStatus,
                        courierName: fresh.courierName,
                        trackingNumber: fresh.trackingNumber,
                      });
                      updateOrderFulfillment(order.orderNumber, {
                        paymentStatus: fresh.paymentStatus,
                        fulfillmentStatus: fresh.fulfillmentStatus,
                        courierName: fresh.courierName || undefined,
                        trackingNumber: fresh.trackingNumber || undefined,
                      });
                      setStatusSyncNote(
                        `Status last checked at ${new Date().toLocaleTimeString('en-IN')}.`,
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#CFC6B4] bg-white text-[11px] font-semibold text-[#173F32] hover:border-[#173F32] disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingStatus ? 'animate-spin' : ''}`} />
                    <span>{refreshingStatus ? 'Checking...' : 'Refresh Status'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Protected Guest Order Tracking Box — NEVER puts access token in any URL */}
            <div className="p-4 sm:p-5 rounded-xl bg-[#F4F8F5] border border-[#C6E2CE] space-y-3.5 print:hidden">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[#173F32]">
                  <KeyRound className="w-4 h-4 shrink-0" />
                  <h2 className="text-sm font-bold">Protected Guest Order Access</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    storeTrackingHandoff({
                      orderNumber: order.orderNumber,
                      guestAccessToken: order.guestAccessToken || '',
                    });
                    router.push('/track-order');
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                >
                  <span>Track Order Status</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <p className="text-xs text-[#2E4A3B] leading-relaxed">
                Save your <strong>Order Reference</strong> and <strong>Private Access Code</strong> below to check fulfilment status anytime without logging in. For your security, your private access code is never placed in public URLs.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-white border border-[#C6E2CE] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[#4A5248]">
                      Order Reference
                    </span>
                    <code className="text-xs font-mono font-bold text-[#141914] break-all">
                      {order.orderNumber}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy('order', order.orderNumber)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#173F32]/30 text-[11px] font-semibold text-[#173F32] hover:bg-[#E7F0EA] shrink-0 cursor-pointer"
                  >
                    {copiedField === 'order' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedField === 'order' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                {order.guestAccessToken && (
                  <div className="p-3 rounded-lg bg-white border border-[#C6E2CE] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="block text-[10.5px] font-semibold uppercase tracking-wider text-[#4A5248]">
                        Private Access Code
                      </span>
                      <code className="text-xs font-mono font-bold text-[#141914] break-all">
                        {order.guestAccessToken}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('token', order.guestAccessToken || '')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#173F32]/30 text-[11px] font-semibold text-[#173F32] hover:bg-[#E7F0EA] shrink-0 cursor-pointer"
                    >
                      {copiedField === 'token' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedField === 'token' ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Customer, Address & Timestamp */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-sm pb-6 border-b border-[#DED6C6]">
              <div>
                <h2 className="font-serif text-lg font-semibold text-[#141914] mb-2">
                  Customer Details
                </h2>
                <p className="text-[#141914] font-semibold">{order.customer.fullName}</p>
                {order.customer.companyName && (
                  <p className="text-[#2E352D] text-xs mt-0.5">{order.customer.companyName}</p>
                )}
                {order.customer.gstOrTaxId && (
                  <p className="text-[#2E352D] text-xs font-mono">GSTIN: {order.customer.gstOrTaxId}</p>
                )}
                <p className="text-[#2E352D] text-xs mt-1">{order.customer.phone}</p>
                {order.customer.email && (
                  <p className="text-[#2E352D] text-xs">{order.customer.email}</p>
                )}
              </div>

              <div>
                <h2 className="font-serif text-lg font-semibold text-[#141914] mb-2">
                  Delivery Address
                </h2>
                <p className="text-[#2E352D] text-xs leading-relaxed">
                  {order.customer.houseBuilding || order.customer.addressLine1}
                </p>
                {(order.customer.streetArea || order.customer.addressLine2) && (
                  <p className="text-[#2E352D] text-xs leading-relaxed">
                    {order.customer.streetArea || order.customer.addressLine2}
                  </p>
                )}
                {order.customer.landmark && (
                  <p className="text-[#2E352D] text-xs">Landmark: {order.customer.landmark}</p>
                )}
                <p className="text-[#2E352D] text-xs mt-0.5">
                  {order.customer.city}, {order.customer.state} — {order.customer.postalCode}
                </p>
                <p className="text-[#141914] font-semibold text-xs mt-0.5">
                  {order.customer.countryName}
                </p>
                {order.customer.deliveryInstructions && (
                  <p className="text-[#4A5248] text-xs mt-1">
                    Instructions: {order.customer.deliveryInstructions}
                  </p>
                )}
              </div>

              <div>
                <h2 className="font-serif text-lg font-semibold text-[#141914] mb-2">
                  Order Metadata
                </h2>
                <p className="text-xs text-[#2E352D]">
                  <strong>Order Date:</strong>{' '}
                  <span className="tabular-nums">
                    {new Date(order.createdAt).toLocaleString('en-IN')}
                  </span>
                </p>
                <p className="text-xs text-[#2E352D] mt-1">
                  <strong>Checkout Mode:</strong>{' '}
                  {order.isGuestOrder === false ? 'Customer Account' : 'Guest Checkout'}
                </p>
                {order.trackingNumber && (
                  <p className="text-xs text-[#141914] mt-1.5 tabular-nums">
                    <strong>Tracking:</strong>{' '}
                    {order.courierName ? `${order.courierName} — ` : ''}
                    {order.trackingNumber}
                  </p>
                )}
                {order.orderNotes && (
                  <p className="text-xs text-[#4A5248] mt-1.5">
                    <strong>Notes:</strong> {order.orderNotes}
                  </p>
                )}
              </div>
            </div>

            {/* Itemized Order Summary */}
            <div>
              <h2 className="font-serif text-2xl font-semibold text-[#252821] mb-4">
                Order Items
              </h2>
              <div className="divide-y divide-[#DED6C6] border border-[#DED6C6] rounded-xl overflow-hidden">
                {order.items.map((item) => (
                  <div
                    key={`${item.productId}-${item.variantId}`}
                    className="p-3.5 sm:p-4 flex items-center gap-3.5 bg-white"
                  >
                    <div className="w-14 h-14 shrink-0 rounded-lg bg-[#ECE4D5] border border-[#DED6C6] overflow-hidden">
                      <ResilientImage
                        src={item.imageSrc}
                        alt={item.imageAlt}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-sm text-[#141914] leading-snug">
                        {item.productName}
                      </p>
                      <p className="text-xs text-[#4A5248] mt-0.5">
                        {item.variantLabel}
                        {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                        {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {fmt(item.unitPriceINR)} × {item.quantity}
                      </p>
                      {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                        <p className="text-[11px] text-[#5B6158] mt-0.5">
                          {formatAttributesSnapshotEntries(item.attributesSnapshot)
                            .map((a) => `${a.label}: ${a.displayValue}`)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="font-bold text-sm text-[#141914] tabular-nums shrink-0">
                      {fmt(item.unitPriceINR * item.quantity)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Totals Breakdown */}
            <div className="flex justify-end">
              <dl className="w-full max-w-sm space-y-2.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[#262D25]">Subtotal</dt>
                  <dd className="tabular-nums font-medium">{fmt(order.subtotalINR)}</dd>
                </div>
                {order.discountINR > 0 && (
                  <div className="flex justify-between text-[#173F32]">
                    <dt>Discount ({order.promoCode})</dt>
                    <dd className="tabular-nums font-medium">-{fmt(order.discountINR)}</dd>
                  </div>
                )}
                <div className="flex justify-between">
                  <dt className="text-[#262D25]">Shipping</dt>
                  <dd className="tabular-nums font-medium">
                    {order.shippingINR === null
                      ? order.customer.countryCode === 'IN'
                        ? 'Confirmed on dispatch'
                        : 'Quoted Separately'
                      : order.shippingINR === 0
                      ? 'Free'
                      : fmt(order.shippingINR)}
                  </dd>
                </div>
                {order.taxINR > 0 && (
                  <div className="flex justify-between">
                    <dt className="text-[#262D25]">GST</dt>
                    <dd className="tabular-nums font-medium">{fmt(order.taxINR)}</dd>
                  </div>
                )}
                <div className="pt-3 border-t border-[#DED6C6] flex justify-between items-baseline">
                  <dt className="font-bold text-[#141914]">
                    Total ({order.providerCurrency || order.currency})
                  </dt>
                  <dd className="text-right">
                    <span className="block text-2xl font-bold text-[#141914] tabular-nums">
                      {formatLockedOrderTotal(order)}
                    </span>
                    {(order.providerCurrency || order.currency) !== 'INR' && (
                      <span className="block text-[11px] text-[#4A5248] mt-0.5">
                        Base INR {Number(order.totalINR || 0).toLocaleString('en-IN')}
                        {order.fxRate ? ` · Exchange rate ${order.fxRate}` : ''}
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </div>

            {order.paymentMethod === 'bank_transfer' && order.paymentStatus === 'pending' && (
              <div className="p-4 sm:p-5 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3 print:hidden">
                <div>
                  <h2 className="text-sm font-bold text-[#141914]">
                    Upload Bank Transfer / SWIFT Payment Proof
                  </h2>
                  <p className="text-xs text-[#4A5248] mt-0.5">
                    Attach your UTR / MT103 wire receipt (JPG, PNG, WebP, or PDF up to 5 MB). Payment remains Pending until MK Traders verifies settlement.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={proofWireRef}
                    onChange={(e) => setProofWireRef(e.target.value)}
                    placeholder="UTR / SWIFT reference number (optional)"
                    className="h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-xs text-[#141914]"
                  />
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                    className="h-10 px-2 py-1.5 rounded-lg bg-white border border-[#D4CBB8] text-xs text-[#141914]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={!proofFile || proofUploading}
                    onClick={async () => {
                      if (!proofFile) return;
                      setProofUploading(true);
                      setProofFeedback(null);
                      const res = await uploadBankTransferProof(
                        order.orderNumber,
                        proofFile,
                        { accessToken, guestAccessToken: order.guestAccessToken || null },
                        proofWireRef,
                      );
                      setProofUploading(false);
                      if (!res.ok) {
                        setProofFeedback({ ok: false, text: res.error });
                      } else {
                        setProofFeedback({ ok: true, text: res.message });
                        setProofFile(null);
                      }
                    }}
                    className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-50 cursor-pointer"
                  >
                    {proofUploading ? 'Uploading Receipt...' : 'Submit Transfer Proof'}
                  </button>
                  {proofFeedback && (
                    <span className={`text-xs font-medium ${proofFeedback.ok ? 'text-[#173F32]' : 'text-[#8F2420]'}`}>
                      {proofFeedback.text}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* MK Traders Support Contact Box */}
            <div className="p-4 sm:p-5 rounded-xl bg-[#FAF8F3] border border-[#DED6C6] space-y-3">
              <div className="flex items-center gap-2 text-[#173F32]">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <h2 className="text-sm font-bold text-[#141914]">
                  MK Traders Support &amp; Order Assistance
                </h2>
              </div>
              <div className="flex flex-wrap gap-3 text-xs">
                <a
                  href={buildTelHref(businessSettings.phoneNumber)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#DED6C6] text-[#141914] font-semibold hover:border-[#173F32]"
                >
                  <Phone className="w-3.5 h-3.5 text-[#173F32]" />
                  <span>{businessSettings.phoneNumber}</span>
                </a>
                <a
                  href={whatsappHelpUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#DED6C6] text-[#141914] font-semibold hover:border-[#173F32]"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-[#173F32]" />
                  <span>Chat on WhatsApp</span>
                </a>
                <a
                  href={`mailto:${businessSettings.salesEmail}?subject=${encodeURIComponent(`Order ${order.orderNumber}`)}`}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#DED6C6] text-[#141914] font-semibold hover:border-[#173F32]"
                >
                  <Mail className="w-3.5 h-3.5 text-[#173F32]" />
                  <span>{businessSettings.salesEmail}</span>
                </a>
              </div>
            </div>

            {/* Optional Post-Order Account Creation for Guests */}
            {!isAuthenticated && (
              <div className="p-4 sm:p-5 rounded-xl bg-[#FAF7F0] border border-[#E2D6BE] flex flex-col sm:flex-row sm:items-center justify-between gap-4 print:hidden">
                <div className="flex items-start gap-3">
                  <UserPlus className="w-5 h-5 text-[#8A6A34] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-bold text-[#141914]">
                      Optional: Create an Account to Manage Future Orders
                    </h3>
                    <p className="text-xs text-[#2E352D] mt-0.5 leading-relaxed">
                      No account was required to place this order. If you create an account, you can link this guest order anytime under{' '}
                      <strong>My Account → My Orders</strong> using your Order Reference and Private Access Code.
                    </p>
                  </div>
                </div>
                <Link
                  href={`/signup?${new URLSearchParams({
                    ...(order.customer.fullName ? { name: order.customer.fullName } : {}),
                    ...(order.customer.email ? { email: order.customer.email } : {}),
                    ...(order.customer.phone ? { phone: order.customer.phone } : {}),
                  }).toString()}`}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#173F32] hover:text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Create Account</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            )}

            <div className="pt-5 border-t border-[#DED6C6] flex flex-wrap items-center justify-between gap-4 print:hidden">
              <Link
                href="/shop"
                className="inline-flex items-center gap-2 px-6 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24] transition-colors"
              >
                <span>Continue Shopping</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link href="/contact" className="text-xs font-semibold text-[#173F32] hover:underline">
                Contact MK Traders Desk
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
