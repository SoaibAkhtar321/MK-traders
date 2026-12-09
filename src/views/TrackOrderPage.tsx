'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  MapPin,
  Package,
  Search,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { ResilientImage } from '../components/ResilientImage';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { usePageMeta } from '../hooks/usePageMeta';
import { consumeTrackingHandoff } from '../lib/handoff';
import { formatLockedOrderTotal } from '../config/currency';
import {
  fetchGuestOrderTracking,
  uploadBankTransferProof,
  type TrackedOrderDetails,
} from '../services/paymentGateway';

const FULFILLMENT_STEPS = [
  { key: 'pending', label: 'Placed' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'packed', label: 'Packed' },
  { key: 'shipped', label: 'Shipped' },
  { key: 'delivered', label: 'Delivered' },
] as const;

function getStepIndex(status: string): number {
  const idx = FULFILLMENT_STEPS.findIndex((s) => s.key === status);
  return idx === -1 ? 0 : idx;
}

function formatStatus(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function TrackOrderPage() {
  usePageMeta({
    title: 'Track Order | MK Traders',
    description:
      'Securely track your MK Traders order status using your order reference number and private guest access code.',
  });

  const router = useRouter();
  const searchParams = useSearchParams();
  const { formatPrice, orderHistory } = useStore();
  const { accessToken } = useAuth();

  const urlOrderParam = searchParams?.get('order') || '';

  const [orderNumber, setOrderNumber] = useState(urlOrderParam);
  const [guestToken, setGuestToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tracked, setTracked] = useState<TrackedOrderDetails | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofWireRef, setProofWireRef] = useState('');
  const [proofUploading, setProofUploading] = useState(false);
  const [proofFeedback, setProofFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const handoffConsumedRef = useRef(false);

  // Security hygiene: immediately strip any accidentally pasted ?token= parameter from the browser URL
  useEffect(() => {
    if (searchParams?.has('token')) {
      const cleanOrder = searchParams.get('order');
      router.replace(cleanOrder ? `/track-order?order=${encodeURIComponent(cleanOrder)}` : '/track-order');
    }
  }, [searchParams, router]);

  const performLookup = useCallback(
    async (ordNum: string, token: string) => {
      const trimmedOrd = ordNum.trim();
      const trimmedTok = token.trim();
      if (!trimmedOrd) {
        setError('Please enter your Order Reference (e.g. MKT-2026-A1B2C3).');
        return;
      }
      if (!trimmedTok && !accessToken) {
        setError(
          'Enter the Private Access Code from your order confirmation to view protected order details.',
        );
        return;
      }

      setLoading(true);
      setError('');
      const res = await fetchGuestOrderTracking(trimmedOrd, trimmedTok, accessToken || undefined);
      setLoading(false);

      if (!res.ok) {
        setTracked(null);
        setError(res.error);
        return;
      }
      setTracked(res.order);
    },
    [accessToken],
  );

  // Auto-lookup when arriving directly from OrderConfirmation/Account via single-use client handoff
  useEffect(() => {
    if (!handoffConsumedRef.current) {
      handoffConsumedRef.current = true;
      const handoff = consumeTrackingHandoff();
      if (handoff?.orderNumber) {
        setOrderNumber(handoff.orderNumber);
        setGuestToken(handoff.guestAccessToken || '');
        if (handoff.guestAccessToken) {
          performLookup(handoff.orderNumber, handoff.guestAccessToken);
          return;
        }
      }
    }
    if (urlOrderParam && accessToken) {
      performLookup(urlOrderParam, '');
    }
  }, [urlOrderParam, accessToken, performLookup]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performLookup(orderNumber, guestToken);
  };

  const localRecentOrders = orderHistory.filter((o) => Boolean(o.guestAccessToken)).slice(0, 3);

  return (
    <div className="bg-[#F8F6F1] min-h-[75vh] py-8 sm:py-14 pb-24 md:pb-16">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 space-y-6">
        <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 shadow-sm">
          <div className="flex items-start justify-between gap-4 flex-wrap mb-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#8A6A34]">
                Protected Guest &amp; Customer Order Tracking
              </p>
              <h1 className="font-serif text-2xl sm:text-3xl text-[#141914] mt-1">
                Track Your Order
              </h1>
              <p className="text-xs sm:text-sm text-[#4A5248] mt-1">
                Every guest order is protected by a private access code so unauthorized visitors cannot inspect your order details using only an order number.
              </p>
            </div>
            <ShieldCheck className="w-7 h-7 text-[#173F32] shrink-0" />
          </div>

          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <label htmlFor="track-order-num" className="block text-xs font-semibold text-[#232A22] mb-1">
                Order Reference
              </label>
              <div className="relative">
                <Package className="w-4 h-4 text-[#626A60] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="track-order-num"
                  type="text"
                  required
                  value={orderNumber}
                  onChange={(e) => setOrderNumber(e.target.value)}
                  placeholder="MKT-2026-A1B2C3"
                  className="w-full h-11 pl-9 pr-3 rounded-lg border border-[#D4CBB8] text-sm font-mono text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div className="sm:col-span-5">
              <label htmlFor="track-order-token" className="block text-xs font-semibold text-[#232A22] mb-1">
                Private Access Code
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-[#626A60] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="track-order-token"
                  type="password"
                  autoComplete="off"
                  value={guestToken}
                  onChange={(e) => setGuestToken(e.target.value)}
                  placeholder="Paste private access code"
                  className="w-full h-11 pl-9 pr-3 rounded-lg border border-[#D4CBB8] text-sm font-mono text-[#141914] focus:outline-none focus:border-[#173F32]"
                />
              </div>
            </div>

            <div className="sm:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={loading}
                className="w-full h-11 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
              >
                <Search className="w-4 h-4" />
                <span>{loading ? '...' : 'Track'}</span>
              </button>
            </div>
          </form>

          {error && (
            <div
              role="alert"
              className="mt-4 p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {localRecentOrders.length > 0 && !tracked && (
            <div className="mt-5 pt-4 border-t border-[#E8E1D3]">
              <p className="text-xs font-semibold text-[#4A5248] mb-2">
                Recent orders placed on this browser:
              </p>
              <div className="flex flex-wrap gap-2">
                {localRecentOrders.map((ord) => (
                  <button
                    key={ord.orderNumber}
                    type="button"
                    onClick={() => {
                      setOrderNumber(ord.orderNumber);
                      setGuestToken(ord.guestAccessToken || '');
                      performLookup(ord.orderNumber, ord.guestAccessToken || '');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[#D4CBB8] bg-[#FAF7F0] hover:bg-[#F1EAD9] text-xs font-mono text-[#173F32] font-semibold transition-colors cursor-pointer"
                  >
                    {ord.orderNumber}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {tracked && (
          <div className="bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8 shadow-sm space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E8E1D3]">
              <div>
                <p className="text-xs uppercase tracking-wider text-[#5B6158] font-semibold">
                  Verified Order Status
                </p>
                <h2 className="font-mono text-xl font-bold text-[#141914] mt-0.5">
                  {tracked.orderNumber}
                </h2>
                <p className="text-xs text-[#5B6158] mt-1">
                  {tracked.isGuestOrder ? 'Guest Checkout Order' : 'Registered Account Order'}
                  {tracked.createdAt
                    ? ` · Placed ${new Date(tracked.createdAt).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}`
                    : ''}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <span className="px-2.5 py-1 rounded text-xs font-semibold bg-[#EFF7F1] text-[#173F32] border border-[#C6E2CE]">
                  Fulfilment: {formatStatus(tracked.fulfillmentStatus)}
                </span>
                <span className="px-2.5 py-1 rounded text-xs font-semibold bg-[#FBF5E8] text-[#7A591C] border border-[#E6D4AA]">
                  Payment: {formatStatus(tracked.paymentStatus)}
                </span>
              </div>
            </div>

            {tracked.fulfillmentStatus === 'cancelled' ? (
              <div className="p-4 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-sm text-[#9E2A2B] font-medium">
                This order has been cancelled. Contact MK Traders support if you need assistance.
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {FULFILLMENT_STEPS.map((step, idx) => {
                  const activeIdx = getStepIndex(tracked.fulfillmentStatus);
                  const reached = idx <= activeIdx;
                  return (
                    <div key={step.key} className="text-center min-w-0">
                      <div
                        className={`h-2 rounded-full mb-1.5 sm:mb-2 ${
                          reached ? 'bg-[#173F32]' : 'bg-[#E5DEC9]'
                        }`}
                      />
                      <p
                        className={`text-[10.5px] sm:text-[11px] font-semibold truncate ${
                          reached ? 'text-[#173F32]' : 'text-[#7A8077]'
                        }`}
                      >
                        {step.label}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-4 rounded-lg bg-[#FAF8F3] border border-[#E8E1D3]">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173F32] mb-1.5">
                  <Truck className="w-4 h-4" />
                  Courier &amp; Payment Details
                </div>
                {tracked.paymentLabel && (
                  <p className="text-xs text-[#141914] font-medium mb-1">{tracked.paymentLabel}</p>
                )}
                {tracked.courierName || tracked.trackingNumber ? (
                  <div className="text-xs text-[#141914] space-y-1">
                    {tracked.courierName && (
                      <p>
                        Courier: <strong>{tracked.courierName}</strong>
                      </p>
                    )}
                    {tracked.trackingNumber && (
                      <p className="font-mono">
                        Tracking #: <strong>{tracked.trackingNumber}</strong>
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[#5B6158]">
                    Courier tracking details will appear here once MK Traders dispatches your parcel.
                  </p>
                )}
              </div>

              <div className="p-4 rounded-lg bg-[#FAF8F3] border border-[#E8E1D3]">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#173F32] mb-1.5">
                  <MapPin className="w-4 h-4" />
                  Delivery Destination
                </div>
                {tracked.customerName && (
                  <p className="text-xs font-bold text-[#141914]">{tracked.customerName}</p>
                )}
                {(tracked.deliveryDestination.houseBuilding || tracked.deliveryDestination.streetArea) && (
                  <p className="text-xs text-[#262D25] mt-0.5">
                    {[tracked.deliveryDestination.houseBuilding, tracked.deliveryDestination.streetArea]
                      .filter(Boolean)
                      .join(', ')}
                  </p>
                )}
                <p className="text-xs text-[#141914] font-medium mt-0.5">
                  {[
                    tracked.deliveryDestination.city,
                    tracked.deliveryDestination.state,
                    tracked.deliveryDestination.postalCode,
                    tracked.deliveryDestination.country,
                  ]
                    .filter(Boolean)
                    .join(', ') || 'Destination recorded'}
                </p>
                {tracked.shippingLabel && (
                  <p className="text-[11px] text-[#5B6158] mt-1">{tracked.shippingLabel}</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5B6158] mb-3">
                Order Items ({tracked.items.length})
              </h3>
              <div className="divide-y divide-[#EAE4D6] border border-[#EAE4D6] rounded-lg overflow-hidden">
                {tracked.items.map((item) => (
                  <div
                    key={`${item.productId}-${item.variantId}`}
                    className="p-3.5 flex items-center gap-3 text-sm bg-white"
                  >
                    {item.imageSrc && (
                      <div className="w-12 h-12 shrink-0 rounded bg-[#ECE4D5] border border-[#DED6C6] overflow-hidden">
                        <ResilientImage
                          src={item.imageSrc}
                          alt={item.imageAlt || item.productName}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-[#141914] truncate">{item.productName}</p>
                      <p className="text-xs text-[#5B6158]">
                        {item.variantLabel}
                        {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                        {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {formatPrice(item.unitPriceINR)} × {item.quantity}
                      </p>
                      {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                        <p className="text-[11px] text-[#5B6158] mt-0.5">
                          {formatAttributesSnapshotEntries(item.attributesSnapshot)
                            .map((a) => `${a.label}: ${a.displayValue}`)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="font-semibold text-[#141914] tabular-nums shrink-0">
                      {formatPrice(item.unitPriceINR * item.quantity)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-[#E8E1D3] text-sm">
              <div className="flex items-center gap-2 text-xs text-[#4A5248]">
                <CheckCircle2 className="w-4 h-4 text-[#173F32]" />
                <span>
                  Confirmed order total
                  {tracked.fxRate && (tracked.providerCurrency || tracked.currency) !== 'INR'
                    ? ` · Exchange rate ${tracked.fxRate}`
                    : ''}
                </span>
              </div>
              <div className="text-right">
                <p className="text-xs text-[#5B6158]">
                  Order Total ({tracked.providerCurrency || tracked.currency || 'INR'})
                </p>
                <p className="text-lg font-bold text-[#141914] tabular-nums">
                  {formatLockedOrderTotal(tracked)}
                </p>
                {(tracked.providerCurrency || tracked.currency || 'INR') !== 'INR' && (
                  <p className="text-[11px] text-[#5B6158] tabular-nums">
                    Base INR {Number(tracked.totalINR || 0).toLocaleString('en-IN')}
                  </p>
                )}
              </div>
            </div>

            {tracked.disputeStatus && tracked.disputeStatus !== 'none' && (
              <div className="p-3.5 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B]">
                <strong>Dispute Notice:</strong> Status is currently{' '}
                <span className="uppercase font-bold">{tracked.disputeStatus.replace(/_/g, ' ')}</span>. Please contact MK Traders support with your order reference.
              </div>
            )}

            {tracked.paymentMethod === 'bank_transfer' && tracked.paymentStatus === 'pending' && (
              <div className="p-4 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#141914]">
                    Bank Transfer / SWIFT Remittance Proof
                  </h3>
                  <p className="text-xs text-[#4A5248] mt-0.5">
                    {tracked.paymentProofUploadedAt
                      ? `Receipt uploaded on ${new Date(tracked.paymentProofUploadedAt).toLocaleString('en-IN')}. Verification is pending.`
                      : 'Upload your UTR or SWIFT wire receipt (JPG, PNG, WebP, or PDF, max 5 MB) for manual accounts verification.'}
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={proofWireRef}
                    onChange={(e) => setProofWireRef(e.target.value)}
                    placeholder="UTR / SWIFT reference (optional)"
                    className="h-9 px-3 rounded-lg bg-white border border-[#D4CBB8] text-xs text-[#141914]"
                  />
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                    className="h-9 px-2 py-1 rounded-lg bg-white border border-[#D4CBB8] text-xs text-[#141914]"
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
                        tracked.orderNumber,
                        proofFile,
                        { accessToken, guestAccessToken: guestToken.trim() || null },
                        proofWireRef,
                      );
                      setProofUploading(false);
                      if (!res.ok) {
                        setProofFeedback({ ok: false, text: res.error });
                      } else {
                        setProofFeedback({ ok: true, text: res.message });
                        setProofFile(null);
                        setTracked((prev) =>
                          prev
                            ? {
                                ...prev,
                                paymentProofKey: res.proofKey,
                                paymentProofUploadedAt: new Date().toISOString(),
                              }
                            : prev,
                        );
                      }
                    }}
                    className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] disabled:opacity-50 cursor-pointer"
                  >
                    {proofUploading ? 'Uploading...' : 'Upload Transfer Proof'}
                  </button>
                  {proofFeedback && (
                    <span className={`text-xs font-medium ${proofFeedback.ok ? 'text-[#173F32]' : 'text-[#8F2420]'}`}>
                      {proofFeedback.text}
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="pt-2 flex flex-wrap gap-3 justify-between items-center text-xs text-[#5B6158]">
              <Link href="/shop" className="text-[#173F32] font-semibold hover:underline">
                Continue Shopping
              </Link>
              <Link href="/contact" className="text-[#173F32] font-semibold hover:underline">
                Need help with this order? Contact Support
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
