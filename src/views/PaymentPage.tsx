'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CreditCard,
  Globe,
  Landmark,
  Lock,
  ShieldCheck,
  Smartphone,
  Zap,
} from 'lucide-react';
import { TactileButton } from '../components/MotionPrimitives';
import { SeoHead } from '../components/SeoHead';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../components/TurnstileWidget';
import {
  BUSINESS_CONFIG,
  areBankTransferDetailsConfigured,
} from '../config/business';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { storeOrderConfirmationHandoff } from '../lib/handoff';
import { formatCurrencyMinorUnits } from '../config/currency';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import {
  DEFAULT_PAYMENT_CONFIG,
  buildOrderQuoteCacheKey,
  createPaymentOrder,
  fetchAuthoritativeOrderQuote,
  fetchPaymentGatewayConfig,
  loadRazorpayCheckoutScript,
  recoverPaymentOrderStatus,
  verifyPaymentOrder,
  type AuthoritativeOrderQuoteResponse,
} from '../services/paymentGateway';
import { paymentSandboxService } from '../services/storeServices';
import {
  DemoOrderRecord,
  PaymentGatewayPublicConfig,
  PaymentMethodId,
} from '../types/store';

const PENDING_PAYMENT_STORAGE_KEY = 'mk_pending_payment_attempt';

interface PersistedPendingPaymentAttempt {
  fingerprint: string;
  idempotencyKey: string;
  orderNumber?: string;
  gatewayOrderId?: string;
  guestAccessToken?: string;
  verificationProof?: {
    gatewayOrderId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  } | null;
  updatedAt: number;
}

function readPersistedPendingAttempt(): PersistedPendingPaymentAttempt | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedPendingPaymentAttempt;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.idempotencyKey !== 'string') {
      return null;
    }
    // Discard stale attempts older than 2 hours
    if (typeof parsed.updatedAt === 'number' && Date.now() - parsed.updatedAt > 2 * 60 * 60 * 1000) {
      window.sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedPendingAttempt(attempt: PersistedPendingPaymentAttempt | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!attempt) {
      window.sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(PENDING_PAYMENT_STORAGE_KEY, JSON.stringify(attempt));
    }
  } catch {
    // Ignore storage quota errors
  }
}

const DOMESTIC_PAYMENT_TABS: { id: PaymentMethodId; label: string; subtitle: string }[] = [
  { id: 'upi', label: 'UPI', subtitle: 'GPay / PhonePe / Paytm / BHIM (INR)' },
  { id: 'card', label: 'Debit / Credit Card', subtitle: 'Visa / Mastercard / RuPay (INR)' },
  { id: 'netbanking', label: 'Net Banking', subtitle: 'Indian Corporate & Retail Banks (INR)' },
  { id: 'bank_transfer', label: 'Bank Transfer', subtitle: 'NEFT / RTGS Domestic Transfer' },
];

const INTERNATIONAL_PAYMENT_TABS: { id: PaymentMethodId; label: string; subtitle: string }[] = [
  {
    id: 'international_card',
    label: 'International Card',
    subtitle: 'Global Visa / Mastercard (3DS2 Verified)',
  },
  { id: 'paypal', label: 'PayPal', subtitle: 'PayPal Balance & Linked International Cards' },
  {
    id: 'bank_transfer',
    label: 'SWIFT / Wire Transfer',
    subtitle: 'International Bank Wire (Manual Verification)',
  },
];

function generatePaymentIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pay_${crypto.randomUUID()}`;
  }
  return `pay_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function PaymentPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isDirectBuyNow = searchParams?.get('mode') === 'buy-now';
  const paypalReturnFlag = searchParams?.get('paypal_return') === '1';
  const paypalCancelFlag =
    searchParams?.get('paypal_cancel') === '1' || searchParams?.get('paypal_cancelled') === '1';
  const paypalTokenParam = searchParams?.get('token') || '';

  const { isAuthenticated, profile, accessToken } = useAuth();
  const {
    hasHydrated,
    businessSettings,
    reconciledCartItems,
    directCheckoutItem,
    subtotalINR,
    region,
    checkoutDraft,
    setLastOrder,
    clearCart,
    clearDirectCheckout,
    formatPrice,
  } = useStore();

  const isIndia = (checkoutDraft?.customer.countryCode || 'IN') === 'IN';
  const [gatewayConfig, setGatewayConfig] = useState<PaymentGatewayPublicConfig>(
    DEFAULT_PAYMENT_CONFIG,
  );
  const [serverQuote, setServerQuote] = useState<AuthoritativeOrderQuoteResponse | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethodId>(
    checkoutDraft?.selectedPaymentMethod || (isIndia ? 'upi' : 'international_card'),
  );
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [wireRef, setWireRef] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [pendingRazorpayVerification, setPendingRazorpayVerification] = useState<{
    gatewayOrderId: string;
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  } | null>(null);
  const [recoverableOrder, setRecoverableOrder] = useState<{
    orderNumber: string;
    gatewayOrderId: string;
    guestAccessToken?: string;
  } | null>(null);

  const paymentIdempotencyKeyRef = useRef<string | null>(null);
  const lastFetchedQuoteKeyRef = useRef<string | null>(null);
  const hasAutoSelectedMethodRef = useRef(false);
  const hasAttemptedAutoRecoveryRef = useRef(false);

  const bankTransferConfigured =
    areBankTransferDetailsConfigured() || Boolean(gatewayConfig.bankTransferConfigured);

  useEffect(() => {
    let active = true;
    fetchPaymentGatewayConfig().then((cfg) => {
      if (!active) return;
      setGatewayConfig(cfg);
      if (hasAutoSelectedMethodRef.current) return;
      hasAutoSelectedMethodRef.current = true;
      const bankTransferReady =
        areBankTransferDetailsConfigured() || Boolean(cfg.bankTransferConfigured);
      if (checkoutDraft?.selectedPaymentMethod) {
        setSelectedMethod(checkoutDraft.selectedPaymentMethod);
        return;
      }
      if (isIndia) {
        if (cfg.mode !== 'live' && bankTransferReady) {
          setSelectedMethod('bank_transfer');
        }
      } else {
        const intlCaps = cfg.capabilities?.international;
        if (intlCaps?.cardsViaRazorpay) {
          setSelectedMethod('international_card');
        } else if (intlCaps?.paypal) {
          setSelectedMethod('paypal');
        } else if (intlCaps?.bankTransferSwift || bankTransferReady) {
          setSelectedMethod('bank_transfer');
        } else {
          setSelectedMethod('international_card');
        }
      }
    });
    return () => {
      active = false;
    };
  }, [isIndia, checkoutDraft?.selectedPaymentMethod]);

  const availableTabs = useMemo(() => {
    const caps = gatewayConfig.capabilities;
    if (isIndia) {
      const enabled = DOMESTIC_PAYMENT_TABS.filter((tab) => {
        if (tab.id === 'bank_transfer' && !bankTransferConfigured) return false;
        return gatewayConfig.enabledMethods[tab.id] !== false;
      });
      return enabled.length > 0
        ? enabled
        : DOMESTIC_PAYMENT_TABS.filter((t) => t.id !== 'bank_transfer');
    }

    // International buyers NEVER see Indian-only methods (UPI, Netbanking, COD)
    const intlCaps = caps?.international;
    const networks = intlCaps?.enabledCardNetworks?.length
      ? intlCaps.enabledCardNetworks.join(' / ')
      : 'Visa / Mastercard';

    const tabs: { id: PaymentMethodId; label: string; subtitle: string }[] = [];
    if (intlCaps?.cardsViaRazorpay) {
      tabs.push({
        id: 'international_card',
        label: 'International Card',
        subtitle: `${networks} · 3DS2 Protected`,
      });
    }
    if (intlCaps?.paypal) {
      tabs.push({
        id: 'paypal',
        label: 'PayPal',
        subtitle: 'PayPal Balance & Linked International Cards',
      });
    }
    if (intlCaps?.bankTransferSwift || bankTransferConfigured) {
      tabs.push({
        id: 'bank_transfer',
        label: 'SWIFT / Wire Transfer',
        subtitle: 'International Bank Wire (Manual Verification)',
      });
    }
    if (tabs.length === 0) {
      // Honest single tab showing activation pending & export proforma guidance
      tabs.push(INTERNATIONAL_PAYMENT_TABS[0]);
    }
    return tabs;
  }, [gatewayConfig, bankTransferConfigured, isIndia]);

  useEffect(() => {
    if (!availableTabs.some((t) => t.id === selectedMethod) && availableTabs[0]) {
      setSelectedMethod(availableTabs[0].id);
    }
  }, [availableTabs, selectedMethod]);

  const availableCartItems = useMemo(
    () => reconciledCartItems.filter((r) => !r.isUnavailable).map((r) => r.item),
    [reconciledCartItems],
  );
  const activeItems = useMemo(
    () => (isDirectBuyNow && directCheckoutItem ? [directCheckoutItem] : availableCartItems),
    [isDirectBuyNow, directCheckoutItem, availableCartItems],
  );
  const activeSubtotalINR =
    isDirectBuyNow && directCheckoutItem
      ? directCheckoutItem.unitPriceINR * directCheckoutItem.quantity
      : subtotalINR;

  const checkoutPath = isDirectBuyNow ? '/checkout?mode=buy-now' : '/checkout';

  const normalizedShippingMethod = isIndia ? 'domestic_standard' : 'international_quote';
  const normalizedCountryCode = (checkoutDraft?.customer.countryCode || 'IN').trim().toUpperCase();
  const normalizedQuoteCurrency = isIndia ? 'INR' : region.currency;

  const quotePayloadKey = useMemo(() => {
    if (!checkoutDraft || activeItems.length === 0) return '';
    return buildOrderQuoteCacheKey({
      items: activeItems,
      shippingMethod: normalizedShippingMethod,
      countryCode: normalizedCountryCode,
      currency: normalizedQuoteCurrency,
    });
  }, [
    checkoutDraft,
    activeItems,
    normalizedShippingMethod,
    normalizedCountryCode,
    normalizedQuoteCurrency,
  ]);

  const paymentAttemptFingerprint = JSON.stringify({
    items: activeItems.map((i) => [
      i.productId,
      i.variantId,
      i.quantity,
      i.selectedSize || '',
      i.selectedColor || '',
    ]),
    method: selectedMethod,
    currency: normalizedQuoteCurrency,
    shippingMethod: normalizedShippingMethod,
    postalCode: checkoutDraft?.customer.postalCode || '',
  });

  useEffect(() => {
    const saved = readPersistedPendingAttempt();
    if (saved && saved.fingerprint === paymentAttemptFingerprint) {
      paymentIdempotencyKeyRef.current = saved.idempotencyKey;
      if (saved.orderNumber && saved.gatewayOrderId) {
        setRecoverableOrder({
          orderNumber: saved.orderNumber,
          gatewayOrderId: saved.gatewayOrderId,
          guestAccessToken: saved.guestAccessToken,
        });
      }
      if (saved.verificationProof) {
        setPendingRazorpayVerification(saved.verificationProof);
      }
    } else {
      paymentIdempotencyKeyRef.current = generatePaymentIdempotencyKey();
      setRecoverableOrder(null);
    }
  }, [paymentAttemptFingerprint]);

  const completeVerifiedOrder = (order: DemoOrderRecord, guestAccessToken?: string) => {
    const mergedOrder: DemoOrderRecord = guestAccessToken
      ? { ...order, guestAccessToken }
      : order;
    setPendingRazorpayVerification(null);
    setRecoverableOrder(null);
    writePersistedPendingAttempt(null);
    paymentIdempotencyKeyRef.current = generatePaymentIdempotencyKey();
    paymentSandboxService.persistDemoOrder(mergedOrder);
    setLastOrder(mergedOrder);
    if (isDirectBuyNow) {
      clearDirectCheckout();
    } else {
      clearCart();
    }
    storeOrderConfirmationHandoff(mergedOrder);
    router.push('/order-confirmation');
  };

  // Auto-recover payment status on mount if browser reloaded or lost connection after payment
  useEffect(() => {
    if (!hasHydrated || hasAttemptedAutoRecoveryRef.current) return;
    const saved = readPersistedPendingAttempt();
    if (!saved || (!saved.orderNumber && !saved.gatewayOrderId)) return;
    if (!saved.guestAccessToken && !accessToken) return;
    hasAttemptedAutoRecoveryRef.current = true;

    let active = true;
    (async () => {
      if (saved.verificationProof) {
        const vRes = await verifyPaymentOrder(saved.verificationProof, accessToken);
        if (!active) return;
        if (vRes.verified && vRes.order) {
          completeVerifiedOrder(vRes.order, vRes.guestAccessToken || saved.guestAccessToken);
          return;
        }
      }
      const rec = await recoverPaymentOrderStatus(
        {
          orderNumber: saved.orderNumber,
          gatewayOrderId: saved.gatewayOrderId,
          accessToken: saved.guestAccessToken,
        },
        accessToken,
      );
      if (!active) return;
      if (rec.ok && rec.order && (rec.paymentStatus === 'paid' || rec.paymentStatus === 'partially_refunded')) {
        completeVerifiedOrder(rec.order, saved.guestAccessToken);
      }
    })();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasHydrated, accessToken]);

  useEffect(() => {
    if (!quotePayloadKey) {
      lastFetchedQuoteKeyRef.current = null;
      setServerQuote(null);
      return;
    }
    if (lastFetchedQuoteKeyRef.current === quotePayloadKey) {
      return;
    }

    const controller = new AbortController();
    let active = true;

    fetchAuthoritativeOrderQuote(
      {
        items: activeItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
          selectedSize: i.selectedSize,
          selectedColor: i.selectedColor,
        })),
        shippingMethod: normalizedShippingMethod,
        countryCode: normalizedCountryCode,
        currency: normalizedQuoteCurrency,
      },
      { signal: controller.signal },
    ).then((res) => {
      if (!active) return;
      if (!res.ok && res.aborted) return;
      if (res.ok) {
        lastFetchedQuoteKeyRef.current = quotePayloadKey;
        setServerQuote(res.data);
      } else if (res.status === 429) {
        setErrorBanner(res.error);
      }
    });

    return () => {
      active = false;
      controller.abort();
    };
    // Intentionally keyed on canonical quotePayloadKey to prevent duplicate quote loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotePayloadKey]);

  // Handle PayPal approval redirect return (?paypal_return=1&token=<PAYPAL_ORDER_ID>)
  useEffect(() => {
    if (paypalCancelFlag) {
      setErrorBanner(
        'PayPal checkout was cancelled before capture. No charge has been taken and you can retry anytime.',
      );
      return;
    }
    if (!paypalReturnFlag || !paypalTokenParam) return;
    let active = true;
    setIsProcessing(true);
    setStatusMessage('Confirming your PayPal payment...');
    verifyPaymentOrder({ gatewayOrderId: paypalTokenParam }, accessToken).then((verifyRes) => {
      if (!active) return;
      setIsProcessing(false);
      setStatusMessage(null);
      if (!verifyRes.verified || !verifyRes.order) {
        setErrorBanner(
          verifyRes.error || 'PayPal capture verification failed. Please retry or contact support.',
        );
        return;
      }
      completeVerifiedOrder(verifyRes.order, verifyRes.guestAccessToken);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paypalReturnFlag, paypalCancelFlag, paypalTokenParam, accessToken]);

  if (!hasHydrated) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <p className="text-sm text-[#2E352D]">Restoring checkout session...</p>
      </section>
    );
  }

  if (!checkoutDraft || activeItems.length === 0) {
    if (paypalReturnFlag || paypalCancelFlag) {
      return (
        <section className="max-w-3xl mx-auto px-4 py-20 text-center space-y-4">
          <h1 className="font-serif text-3xl font-semibold text-[#141914]">
            {paypalCancelFlag
              ? 'PayPal Checkout Cancelled'
              : isProcessing
              ? 'Verifying Your PayPal Payment...'
              : 'PayPal Verification Notice'}
          </h1>
          <p className="text-sm text-[#2E352D]">
            {errorBanner ||
              statusMessage ||
              'Confirming capture with PayPal and locking your order.'}
          </p>
          {!isProcessing && (
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <Link
                href={checkoutPath}
                className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24]"
              >
                Return to Checkout
              </Link>
              <Link
                href="/track-order"
                className="px-6 py-3 border border-[#173F32] text-[#173F32] text-xs font-semibold rounded-lg hover:bg-[#ECE4D5]"
              >
                Track Existing Order
              </Link>
            </div>
          )}
        </section>
      );
    }
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#141914] mb-3">
          Checkout Session Required
        </h1>
        <p className="text-sm text-[#2E352D] mb-8">
          Select your products and enter your delivery address at checkout first.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/shop"
            className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24]"
          >
            Explore Products
          </Link>
          <Link
            href={checkoutPath}
            className="px-6 py-3 border border-[#173F32] text-[#173F32] text-xs font-semibold rounded-lg hover:bg-[#ECE4D5]"
          >
            Return to Checkout
          </Link>
        </div>
      </section>
    );
  }

  const shippingINR: number | null = null;
  const gstPercent = BUSINESS_CONFIG.domesticShipping.estimatedGstPercent;
  const taxINR = isIndia ? Math.round((activeSubtotalINR * gstPercent) / 100) : 0;
  const finalPayableINR = activeSubtotalINR + taxINR;
  const activeTabInfo = availableTabs.find((t) => t.id === selectedMethod) || availableTabs[0];

  const shippingLabel = isIndia
    ? 'Domestic Delivery (India)'
    : 'International Export Freight (Quoted Separately)';

  const intlCaps = gatewayConfig.capabilities?.international;
  const isLivePaymentMode = Boolean(
    gatewayConfig.livePaymentsEnabled ?? gatewayConfig.mode === 'live',
  );
  const isTestCheckoutMode =
    Boolean(gatewayConfig.testCheckoutAllowed ?? gatewayConfig.mode === 'test') &&
    !isLivePaymentMode;
  const isDomesticOnlineAvailable = Boolean(
    gatewayConfig.onlinePaymentsAvailable ??
      gatewayConfig.onlinePaymentsConfigured ??
      (isLivePaymentMode || isTestCheckoutMode),
  );
  const isInternationalCardAvailable = Boolean(intlCaps?.cardsViaRazorpay);
  const paypalSupportedForCurrency =
    Boolean(intlCaps?.paypal) &&
    (!intlCaps?.paypalCurrencies?.length || intlCaps.paypalCurrencies.includes(region.currency));
  const isPayPalAvailable = paypalSupportedForCurrency;

  const isSelectedMethodAvailable = (() => {
    if (selectedMethod === 'bank_transfer') {
      return isIndia
        ? bankTransferConfigured
        : Boolean(intlCaps?.bankTransferSwift || bankTransferConfigured);
    }
    if (selectedMethod === 'paypal') {
      return !isIndia && isPayPalAvailable;
    }
    if (selectedMethod === 'international_card') {
      return !isIndia && isInternationalCardAvailable;
    }
    return isIndia && isDomesticOnlineAvailable;
  })();

  const formattedPayableDisplay =
    !isIndia &&
    serverQuote?.pricing.presentmentCurrency &&
    serverQuote.pricing.presentmentCurrency !== 'INR' &&
    typeof serverQuote.pricing.presentmentTotalSubunits === 'number'
      ? formatCurrencyMinorUnits(
          serverQuote.pricing.presentmentTotalSubunits,
          serverQuote.pricing.presentmentCurrency,
        )
      : formatPrice(serverQuote?.pricing.totalINR ?? finalPayableINR);

  const isOnlineGatewayAvailable = isIndia
    ? isDomesticOnlineAvailable
    : isInternationalCardAvailable || isPayPalAvailable;
  const isOnlineGatewayLive = isOnlineGatewayAvailable && isLivePaymentMode;
  const isOnlineGatewayTest = isOnlineGatewayAvailable && isTestCheckoutMode;

  const handleCheckPendingPaymentStatus = async () => {
    if (!recoverableOrder) return;
    setErrorBanner(null);
    setIsProcessing(true);
    setStatusMessage('Checking authoritative payment status with server...');
    const rec = await recoverPaymentOrderStatus(
      {
        orderNumber: recoverableOrder.orderNumber,
        gatewayOrderId: recoverableOrder.gatewayOrderId,
        accessToken: recoverableOrder.guestAccessToken,
      },
      accessToken,
    );
    setIsProcessing(false);
    setStatusMessage(null);
    if (!rec.ok) {
      setErrorBanner(rec.error || 'Could not check payment status right now. Please try again.');
      return;
    }
    if (rec.order && (rec.paymentStatus === 'paid' || rec.paymentStatus === 'partially_refunded')) {
      completeVerifiedOrder(rec.order, recoverableOrder.guestAccessToken);
      return;
    }
    if (rec.paymentStatus === 'failed' || rec.paymentStatus === 'abandoned') {
      writePersistedPendingAttempt(null);
      setRecoverableOrder(null);
      paymentIdempotencyKeyRef.current = generatePaymentIdempotencyKey();
      setErrorBanner('Previous payment attempt was not completed. You may safely retry payment now.');
      return;
    }
    setErrorBanner(
      `Order ${recoverableOrder.orderNumber} is currently pending payment confirmation. If money was deducted, wait a moment and click "Check Payment Status" again — do not pay twice.`,
    );
  };

  const handleRetryRazorpayVerification = async () => {
    if (!pendingRazorpayVerification) return;
    setErrorBanner(null);
    setIsProcessing(true);
    setStatusMessage('Confirming your Razorpay payment...');
    const verifyRes = await verifyPaymentOrder(pendingRazorpayVerification, accessToken);
    if (verifyRes.verified && verifyRes.order) {
      setIsProcessing(false);
      setStatusMessage(null);
      completeVerifiedOrder(verifyRes.order, verifyRes.guestAccessToken || recoverableOrder?.guestAccessToken);
      return;
    }
    // Fallback to authoritative server reconciliation if browser proof check hit a transient issue
    if (recoverableOrder) {
      const rec = await recoverPaymentOrderStatus(
        {
          orderNumber: recoverableOrder.orderNumber,
          gatewayOrderId: recoverableOrder.gatewayOrderId,
          accessToken: recoverableOrder.guestAccessToken,
        },
        accessToken,
      );
      if (rec.ok && rec.order && rec.paymentStatus === 'paid') {
        setIsProcessing(false);
        setStatusMessage(null);
        completeVerifiedOrder(rec.order, recoverableOrder.guestAccessToken);
        return;
      }
    }
    setIsProcessing(false);
    setStatusMessage(null);
    setErrorBanner(
      verifyRes.error ||
        'Payment verification is still pending. Please wait a moment and click Retry Verification again, or contact support with your payment ID.',
    );
  };

  const handlePayNow = async () => {
    if (!isSelectedMethodAvailable) {
      setErrorBanner(
        isIndia
          ? 'Online payment gateway setup is pending. Return to checkout to place your order via Cash on Delivery.'
          : 'International online payment activation is pending for this method. Request an export proforma quotation or use SWIFT bank transfer when configured.',
      );
      return;
    }

    if (!isAuthenticated && isTurnstileClientConfigured() && !turnstileToken) {
      setErrorBanner('Please complete the human verification challenge before continuing.');
      return;
    }

    setErrorBanner(null);
    setPendingRazorpayVerification(null);
    setStatusMessage(
      selectedMethod === 'bank_transfer'
        ? 'Recording bank transfer order...'
        : selectedMethod === 'paypal'
        ? 'Creating secure PayPal checkout session...'
        : 'Creating secure payment session...',
    );
    setIsProcessing(true);

    const requestedCurrency = isIndia ? 'INR' : region.currency;

    if (!paymentIdempotencyKeyRef.current) {
      paymentIdempotencyKeyRef.current = generatePaymentIdempotencyKey();
    }

    if (!checkoutDraft?.acceptedTerms) {
      setErrorBanner(
        'Please return to Checkout and accept the Terms and Conditions and Privacy Policy before paying.',
      );
      return;
    }

    const createRes = await createPaymentOrder(
      {
        items: activeItems,
        customer: checkoutDraft.customer,
        billingAddress: checkoutDraft.billingAddress ?? null,
        currency: requestedCurrency,
        shippingMethod: normalizedShippingMethod,
        shippingLabel,
        paymentMethod: selectedMethod,
        paymentLabel: activeTabInfo.label,
        orderNotes: checkoutDraft.orderNotes,
        discountINR: 0,
        promoCode: null,
        shippingINR: null,
        taxINR,
        isGuestOrder: !isAuthenticated,
        userId: profile?.id || null,
        turnstileToken: !isAuthenticated ? turnstileToken : undefined,
        acceptedTerms: true,
        marketingConsent: false,
        policyVersion: checkoutDraft.policyVersion || LEGAL_POLICY_VERSION,
      },
      accessToken,
      paymentIdempotencyKeyRef.current,
    );

    if (!createRes.ok) {
      if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
      setIsProcessing(false);
      setStatusMessage(null);
      setErrorBanner(createRes.error);
      return;
    }

    const orderSession = createRes.data;

    // Persist pending order + idempotency key so browser drops or refreshes can recover without double-paying
    if (orderSession.orderNumber && orderSession.gatewayOrderId && paymentIdempotencyKeyRef.current) {
      const nextRecoverable = {
        orderNumber: orderSession.orderNumber,
        gatewayOrderId: orderSession.gatewayOrderId,
        guestAccessToken: orderSession.guestAccessToken,
      };
      setRecoverableOrder(nextRecoverable);
      writePersistedPendingAttempt({
        fingerprint: paymentAttemptFingerprint,
        idempotencyKey: paymentIdempotencyKeyRef.current,
        orderNumber: orderSession.orderNumber,
        gatewayOrderId: orderSession.gatewayOrderId,
        guestAccessToken: orderSession.guestAccessToken,
        verificationProof: null,
        updatedAt: Date.now(),
      });
    }

    const isExecutableSession = orderSession.mode === 'live' || orderSession.mode === 'test';

    // 0. PayPal Hosted Checkout Redirect Flow (Live or Non-Prod Test)
    if (
      isExecutableSession &&
      orderSession.provider === 'paypal' &&
      orderSession.paypalApproveUrl &&
      selectedMethod === 'paypal'
    ) {
      setStatusMessage('Redirecting to PayPal for secure payment authorization...');
      window.location.assign(orderSession.paypalApproveUrl);
      return;
    }

    // 1. Razorpay Checkout Popup Flow (Live or Non-Prod Test — Domestic INR & International Multi-Currency)
    if (
      isExecutableSession &&
      orderSession.provider === 'razorpay' &&
      orderSession.razorpayKeyId &&
      selectedMethod !== 'bank_transfer'
    ) {
      setStatusMessage('Loading Razorpay Checkout...');
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
        if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
        setIsProcessing(false);
        setStatusMessage(null);
        setErrorBanner(
          'Could not load Razorpay Checkout script. Check your internet connection and retry.',
        );
        return;
      }

      const rzp = new window.Razorpay({
        key: orderSession.razorpayKeyId,
        amount: orderSession.amountSubunits,
        currency: orderSession.currency,
        name: businessSettings.brandName,
        description: `Order ${orderSession.orderNumber}`,
        order_id: orderSession.gatewayOrderId,
        prefill: {
          name: checkoutDraft.customer.fullName,
          email: checkoutDraft.customer.email,
          contact: checkoutDraft.customer.phone,
        },
        theme: { color: '#173F32' },
        modal: {
          ondismiss: () => {
            if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
            setIsProcessing(false);
            setStatusMessage(null);
            setErrorBanner(
              'Payment window closed before completion. If you already completed payment in your UPI/bank app, click "Check Payment Status" before trying again.',
            );
          },
        },
        handler: async (response: Record<string, string>) => {
          const verificationProof = {
            gatewayOrderId: orderSession.gatewayOrderId,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          };
          // Save verification proof immediately before network call so browser drop can recover
          writePersistedPendingAttempt({
            fingerprint: paymentAttemptFingerprint,
            idempotencyKey: paymentIdempotencyKeyRef.current || generatePaymentIdempotencyKey(),
            orderNumber: orderSession.orderNumber,
            gatewayOrderId: orderSession.gatewayOrderId,
            guestAccessToken: orderSession.guestAccessToken,
            verificationProof,
            updatedAt: Date.now(),
          });
          setStatusMessage('Confirming your payment...');
          const verifyRes = await verifyPaymentOrder(verificationProof, accessToken);
          setIsProcessing(false);
          setStatusMessage(null);
          if (!verifyRes.verified || !verifyRes.order) {
            if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
            setPendingRazorpayVerification(verificationProof);
            setErrorBanner(
              verifyRes.error ||
                'Razorpay authorized your payment, but confirmation did not complete. Click "Retry Verification" below — do not pay again.',
            );
            return;
          }
          completeVerifiedOrder(
            verifyRes.order,
            verifyRes.guestAccessToken || orderSession.guestAccessToken,
          );
        },
      });

      rzp.on('payment.failed', (resp: Record<string, unknown>) => {
        if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
        setIsProcessing(false);
        setStatusMessage(null);
        const errObj = resp.error as { description?: string } | undefined;
        setErrorBanner(errObj?.description || 'Payment failed in Razorpay Checkout.');
      });

      rzp.open();
      return;
    }

    // 2. Stripe / Cashfree Verification (Live or Non-Prod Test)
    if (
      isExecutableSession &&
      (orderSession.provider === 'stripe' || orderSession.provider === 'cashfree') &&
      selectedMethod !== 'bank_transfer'
    ) {
      setStatusMessage(`Verifying ${orderSession.provider.toUpperCase()} payment status...`);
      const verifyRes = await verifyPaymentOrder(
        { gatewayOrderId: orderSession.gatewayOrderId },
        accessToken,
      );
      setIsProcessing(false);
      setStatusMessage(null);
      if (!verifyRes.verified || !verifyRes.order) {
        if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
        setErrorBanner(
          verifyRes.error ||
            `Your ${orderSession.provider.toUpperCase()} payment session awaits completion.`,
        );
        return;
      }
      completeVerifiedOrder(verifyRes.order, verifyRes.guestAccessToken);
      return;
    }

    // 3. Direct Bank Transfer Recording (paymentStatus stays strictly 'pending')
    if (selectedMethod === 'bank_transfer') {
      const verifyRes = await verifyPaymentOrder(
        {
          gatewayOrderId: orderSession.gatewayOrderId,
          wireReference: wireRef.trim() || undefined,
        },
        accessToken,
      );

      setIsProcessing(false);
      setStatusMessage(null);

      if (!verifyRes.verified || !verifyRes.order) {
        if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
        setErrorBanner(verifyRes.error || 'Could not record bank transfer order.');
        return;
      }

      completeVerifiedOrder(verifyRes.order, verifyRes.guestAccessToken);
      return;
    }

    setIsProcessing(false);
    setStatusMessage(null);
    setErrorBanner('Online payment gateway setup is pending.');
  };

  return (
    <>
      <SeoHead
        title="Payment | MK Traders"
        description="Complete payment for your MK Traders order."
        path="/payment"
        noIndex
      />

      {/* Honest Live / Test-Mode / Unavailable Gateway Status Banner */}
      <div
        className={
          isOnlineGatewayLive
            ? 'bg-[#EDF3EF] border-b border-[#CFE0D5]'
            : 'bg-[#FAF2E1] border-b border-[#D7B97F]'
        }
      >
        <div className="mk-container py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#141914]">
          <div className="flex items-start sm:items-center gap-2.5">
            {isOnlineGatewayLive ? (
              <ShieldCheck className="w-4 h-4 text-[#173F32] shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[#8A5A12] shrink-0 mt-0.5 sm:mt-0" />
            )}
            <p className="font-medium">
              {isOnlineGatewayLive ? (
                isIndia ? (
                  <>
                    <strong>Secure Online Payment Active:</strong>{' '}
                    Complete your order safely in INR.
                  </>
                ) : (
                  <>
                    <strong>International Online Checkout Active:</strong>{' '}
                    Your currency ({region.currency}) and final amount are confirmed before payment.
                  </>
                )
              ) : isOnlineGatewayTest ? (
                <>
                  <strong>Test Checkout Mode Active:</strong>{' '}
                  This environment uses gateway test credentials for verification only — real customer payments are not charged here.
                </>
              ) : isIndia ? (
                <>
                  <strong>Online Payments Currently Unavailable:</strong> Online UPI, Card, and Net Banking payments are not yet active. Please use Cash on Delivery at checkout to complete your order.
                </>
              ) : (
                <>
                  <strong>International Online Payments Currently Unavailable:</strong> Online card and PayPal payments are not yet active for international orders. Please request an Export Proforma Quotation or use SWIFT Bank Transfer.
                </>
              )}
            </p>
          </div>
          <Link
            href={checkoutPath}
            className="inline-flex items-center gap-1 text-xs font-bold text-[#173F32] underline whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{isIndia ? 'Use Cash on Delivery' : 'Return to Checkout'}</span>
          </Link>
        </div>
      </div>

      {/* Header Band */}
      <section className="bg-[#102B24] text-white border-b border-[#C4A46A]/30">
        <div className="mk-container py-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <nav aria-label="Breadcrumb" className="text-xs text-[#E5EDE7] mb-2 flex items-center gap-2">
              <Link href={checkoutPath} className="hover:text-[#F0D89B]">
                Checkout
              </Link>
              <span aria-hidden="true">/</span>
              <span className="text-white font-semibold">Payment</span>
            </nav>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-white">
                Payment Options
              </h1>
              {isDirectBuyNow && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#C4A46A]/25 border border-[#C4A46A]/55 text-[#F0D89B] text-[11px] font-bold">
                  <Zap className="w-3.5 h-3.5" />
                  <span>Direct Buy Now</span>
                </span>
              )}
            </div>
          </div>

          <Link href={checkoutPath} className="text-xs font-bold text-[#F0D89B] hover:underline">
            ← Return to Checkout
          </Link>
        </div>
      </section>

      <section className="py-10 pb-28 md:pb-14 bg-[#F8F6F1]">
        <div className="mk-container">
          {errorBanner && (
            <div
              role="alert"
              className="mb-6 p-4 bg-red-50 border border-red-300 text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold">
                    {pendingRazorpayVerification
                      ? 'Payment Captured — Verification Retry Needed'
                      : 'Payment Failed or Abandoned'}
                  </p>
                  <p className="text-xs mt-0.5 text-red-900">{errorBanner}</p>
                  <p className="text-[11px] mt-1 text-red-800">
                    {pendingRazorpayVerification
                      ? `Payment reference ${pendingRazorpayVerification.razorpay_payment_id} is saved. Click Retry Confirmation below instead of paying again.`
                      : 'You are only charged once your payment is confirmed.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {pendingRazorpayVerification ? (
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleRetryRazorpayVerification}
                    className="px-4 py-2 bg-[#173F32] text-white text-xs font-bold hover:bg-[#102B24] disabled:opacity-60 whitespace-nowrap cursor-pointer rounded-lg"
                  >
                    {isProcessing ? 'Verifying...' : 'Retry Verification'}
                  </button>
                ) : (
                  <>
                    {recoverableOrder && (
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={handleCheckPendingPaymentStatus}
                        className="px-4 py-2 bg-[#173F32] text-white text-xs font-bold hover:bg-[#102B24] disabled:opacity-60 whitespace-nowrap cursor-pointer rounded-lg"
                      >
                        {isProcessing ? 'Checking...' : 'Check Payment Status'}
                      </button>
                    )}
                    <Link
                      href={checkoutPath}
                      className="px-3.5 py-2 bg-white border border-red-300 text-xs font-bold text-red-900 hover:bg-red-100 whitespace-nowrap rounded-lg"
                    >
                      {isIndia ? 'Switch to COD' : 'Back to Checkout'}
                    </Link>
                    <button
                      type="button"
                      onClick={() => setErrorBanner(null)}
                      className="px-4 py-2 bg-[#8F2420] text-white text-xs font-bold hover:bg-[#741C19] whitespace-nowrap cursor-pointer rounded-lg"
                    >
                      Try Again
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {!errorBanner && recoverableOrder && (
            <div className="mb-6 p-4 bg-[#FAF4E8] border border-[#D7B97F] text-[#141914] flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl">
              <div className="text-xs">
                <p className="font-bold text-sm">
                  Pending Payment Session Found ({recoverableOrder.orderNumber})
                </p>
                <p className="text-[#4A5248] mt-0.5">
                  If you already authorized payment before a disconnect or refresh, check your order status before paying again.
                </p>
              </div>
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleCheckPendingPaymentStatus}
                className="px-4 py-2 bg-[#173F32] text-white text-xs font-bold hover:bg-[#102B24] disabled:opacity-60 whitespace-nowrap cursor-pointer rounded-lg shrink-0"
              >
                {isProcessing ? 'Checking...' : 'Check Payment Status'}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-7 bg-white border border-[#DED6C6] rounded-xl overflow-hidden">
              <div
                className={`grid border-b border-[#DED6C6] ${
                  availableTabs.length === 1
                    ? 'grid-cols-1'
                    : availableTabs.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : availableTabs.length === 3
                    ? 'grid-cols-1 sm:grid-cols-3'
                    : 'grid-cols-2 sm:grid-cols-4'
                }`}
              >
                {availableTabs.map((tab) => {
                  const active = selectedMethod === tab.id;
                  const tabEnabled =
                    tab.id === 'bank_transfer'
                      ? bankTransferConfigured
                      : tab.id === 'paypal'
                      ? isPayPalAvailable
                      : tab.id === 'international_card'
                      ? isInternationalCardAvailable
                      : isDomesticOnlineAvailable;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setSelectedMethod(tab.id);
                        setErrorBanner(null);
                      }}
                      className={`px-3 py-3.5 text-xs font-bold text-center border-b-2 transition-colors cursor-pointer ${
                        active
                          ? 'border-[#173F32] bg-[#F8F6F1] text-[#173F32]'
                          : 'border-transparent text-[#2E352D] hover:text-[#141914] hover:bg-[#FAF8F4]'
                      } ${!tabEnabled ? 'opacity-65' : ''}`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="p-5 sm:p-8 space-y-6">
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#DED6C6]">
                  <div className="flex items-center gap-3">
                    {selectedMethod === 'upi' && <Smartphone className="w-5 h-5 text-[#173F32]" />}
                    {selectedMethod === 'card' && <CreditCard className="w-5 h-5 text-[#173F32]" />}
                    {selectedMethod === 'netbanking' && <Landmark className="w-5 h-5 text-[#173F32]" />}
                    {(selectedMethod === 'international_card' || selectedMethod === 'paypal') && (
                      <Globe className="w-5 h-5 text-[#173F32]" />
                    )}
                    {selectedMethod === 'bank_transfer' && <Building2 className="w-5 h-5 text-[#173F32]" />}
                    <div>
                      <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                        {activeTabInfo.label}
                      </h2>
                      <p className="text-xs text-[#2E352D]">{activeTabInfo.subtitle}</p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                      isSelectedMethodAvailable && selectedMethod !== 'bank_transfer' && isTestCheckoutMode
                        ? 'text-[#8A5A12]'
                        : 'text-[#173F32]'
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>
                      {!isSelectedMethodAvailable
                        ? 'Unavailable'
                        : selectedMethod !== 'bank_transfer' && isTestCheckoutMode
                        ? 'Test Mode'
                        : 'Active'}
                    </span>
                  </span>
                </div>

                {!isSelectedMethodAvailable && selectedMethod !== 'bank_transfer' ? (
                  <div className="p-5 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3">
                    <p className="text-sm font-bold text-[#141914]">
                      {isIndia
                        ? 'Online Payment Gateway Setup Pending'
                        : 'International Online Payment Activation Pending'}
                    </p>
                    <p className="text-xs text-[#4A5248] leading-relaxed">
                      {isIndia
                        ? 'Online UPI, Credit/Debit Card, and Net Banking payments are currently being set up and will be available soon.'
                        : 'Online international card and PayPal payments are currently being set up. You can submit an Export Proforma Quotation or contact our export desk directly.'}
                    </p>
                    <div className="pt-1 flex flex-wrap gap-3">
                      <Link
                        href={checkoutPath}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>
                          {isIndia
                            ? 'Return to Checkout for Cash on Delivery'
                            : 'Return to Checkout (Export Quote)'}
                        </span>
                      </Link>
                      {!isIndia && (
                        <Link
                          href="/contact?tab=international"
                          className="px-4 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-white"
                        >
                          Contact Export Desk
                        </Link>
                      )}
                      {bankTransferConfigured && (
                        <button
                          type="button"
                          onClick={() => setSelectedMethod('bank_transfer')}
                          className="px-4 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-white cursor-pointer"
                        >
                          {isIndia
                            ? 'Use Bank Transfer (NEFT / RTGS)'
                            : 'Use International SWIFT Wire'}
                        </button>
                      )}
                    </div>
                  </div>
                ) : selectedMethod === 'bank_transfer' && bankTransferConfigured ? (
                  <div className="space-y-4">
                    <div className="p-4 bg-[#F8F6F1] border border-[#DED6C6] rounded-lg space-y-2 text-xs">
                      <p className="font-bold text-[#141914]">
                        {isIndia
                          ? 'Beneficiary Details (NEFT / RTGS)'
                          : 'International SWIFT / Wire Beneficiary Details'}
                      </p>
                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        <div>
                          <dt className="text-[#2E352D]">Beneficiary</dt>
                          <dd className="font-semibold text-[#141914]">
                            {BUSINESS_CONFIG.bankTransferPlaceholders.accountName}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#2E352D]">Bank Name</dt>
                          <dd className="font-semibold text-[#141914]">
                            {BUSINESS_CONFIG.bankTransferPlaceholders.bankName}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#2E352D]">Account Number</dt>
                          <dd className="font-semibold text-[#141914]">
                            {BUSINESS_CONFIG.bankTransferPlaceholders.accountNumber}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[#2E352D]">IFSC / SWIFT</dt>
                          <dd className="font-semibold text-[#141914]">
                            {BUSINESS_CONFIG.bankTransferPlaceholders.ifscCode}
                            {!BUSINESS_CONFIG.bankTransferPlaceholders.swiftCode.includes('[Insert')
                              ? ` / ${BUSINESS_CONFIG.bankTransferPlaceholders.swiftCode}`
                              : ''}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div>
                      <label htmlFor="pay-wire-ref" className="block text-xs font-bold text-[#141914] mb-1.5">
                        {isIndia
                          ? 'Transfer Reference / UTR Number (Optional)'
                          : 'SWIFT / Wire Reference Number (Optional — can also be uploaded after placing order)'}
                      </label>
                      <input
                        id="pay-wire-ref"
                        type="text"
                        value={wireRef}
                        onChange={(e) => setWireRef(e.target.value)}
                        placeholder={isIndia ? 'Enter UTR number' : 'Enter SWIFT MT103 / wire reference'}
                        className="w-full h-11 px-3.5 bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] rounded-lg focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <p className="text-xs text-[#4A5248]">
                      Your order will be created with Payment Status set to <strong>Pending</strong> until MK Traders manually verifies receipt of funds. Uploading transfer proof never auto-marks an order as paid.
                    </p>
                  </div>
                ) : selectedMethod === 'bank_transfer' ? (
                  <div className="p-5 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3 text-xs text-[#4A5248]">
                    <p className="text-sm font-bold text-[#141914]">Direct Bank Transfer Not Configured</p>
                    <p>
                      Direct NEFT / RTGS / SWIFT details have not been published yet. Return to checkout or contact MK Traders on{' '}
                      <a
                        href={`tel:${businessSettings.phoneNumber.replace(/[^+\d]/g, '')}`}
                        className="font-semibold text-[#173F32] underline"
                      >
                        {businessSettings.phoneNumber}
                      </a>{' '}
                      for proforma invoice banking instructions.
                    </p>
                  </div>
                ) : selectedMethod === 'paypal' ? (
                  <div className="space-y-3">
                    <p className="p-4 bg-[#F4F8F5] border border-[#C6E2CE] rounded-lg text-xs text-[#173F32] leading-relaxed">
                      Clicking Continue to PayPal redirects you to PayPal&apos;s secure checkout in{' '}
                      <strong>{region.currency}</strong>. Your order is confirmed as soon as payment completes.
                    </p>
                    <p className="text-[11px] text-[#4A5248] leading-relaxed">
                      PayPal availability applies to international (non-INR) orders only. Your card issuer or PayPal may apply currency conversion fees.
                    </p>
                  </div>
                ) : selectedMethod === 'international_card' ? (
                  <div className="space-y-3">
                    <p className="p-4 bg-[#F4F8F5] border border-[#C6E2CE] rounded-lg text-xs text-[#173F32] leading-relaxed">
                      Clicking Pay Securely opens Razorpay&apos;s secure international card checkout in{' '}
                      <strong>{region.currency}</strong> ({intlCaps?.enabledCardNetworks?.join(', ') || 'Visa, Mastercard'}). Your card details are entered directly in Razorpay&apos;s secure checkout window.
                    </p>
                    <p className="text-[11px] text-[#4A5248] leading-relaxed">
                      Display amounts are indicative until confirmed when payment begins. Your issuing bank may apply foreign transaction fees, and destination import duties or VAT/GST are borne by the buyer unless stated on an export proforma invoice.
                    </p>
                  </div>
                ) : (
                  <p className="p-4 bg-[#F4F8F5] border border-[#C6E2CE] rounded-lg text-xs text-[#173F32] leading-relaxed">
                    Clicking Pay Securely opens the secure checkout window in INR. Card and UPI details are entered directly inside the payment window.
                  </p>
                )}

                {isSelectedMethodAvailable && (
                  <div className="pt-4 border-t border-[#DED6C6] space-y-4">
                    {!isAuthenticated && (
                      <TurnstileWidget
                        action="guest_payment"
                        resetKey={turnstileResetKey}
                        onToken={setTurnstileToken}
                      />
                    )}
                    <p className="text-[11px] text-[#4A5248] leading-relaxed">
                      By completing payment, you confirm your acceptance of MK Traders&apos;{' '}
                      <Link href="/terms" className="text-[#173F32] font-semibold underline underline-offset-2">
                        Terms &amp; Conditions
                      </Link>{' '}
                      and{' '}
                      <Link href="/privacy-policy" className="text-[#173F32] font-semibold underline underline-offset-2">
                        Privacy Policy
                      </Link>
                      . Payment credentials are handled exclusively by the active payment gateway — MK Traders never stores card numbers or UPI PINs.
                    </p>
                    <TactileButton
                      type="button"
                      disabled={isProcessing}
                      onClick={handlePayNow}
                      className="w-full py-3.5 px-6 bg-[#173F32] text-white text-sm font-bold rounded-lg hover:bg-[#102B24] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {isProcessing
                        ? statusMessage || 'Processing...'
                        : selectedMethod === 'bank_transfer'
                        ? `Place ${isIndia ? 'Bank Transfer' : 'SWIFT Wire'} Order (${formattedPayableDisplay})`
                        : selectedMethod === 'paypal'
                        ? `Continue to PayPal (${formattedPayableDisplay})`
                        : `Pay ${formattedPayableDisplay} Securely`}
                    </TactileButton>
                  </div>
                )}
              </div>
            </div>

            <aside className="lg:col-span-5 bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-7 space-y-5">
              <h2 className="font-serif text-2xl font-semibold text-[#141914] pb-4 border-b border-[#DED6C6]">
                Order Summary
              </h2>

              <div className="text-xs text-[#2E352D] space-y-1 pb-4 border-b border-[#DED6C6]">
                <p className="font-bold text-[#141914]">Delivering To</p>
                <p className="font-medium text-[#141914]">{checkoutDraft.customer.fullName}</p>
                <p>
                  {checkoutDraft.customer.houseBuilding || checkoutDraft.customer.addressLine1}
                  {checkoutDraft.customer.streetArea ? `, ${checkoutDraft.customer.streetArea}` : ''}
                </p>
                <p>
                  {checkoutDraft.customer.city}, {checkoutDraft.customer.state}{' '}
                  {checkoutDraft.customer.postalCode}, {checkoutDraft.customer.countryName}
                </p>
                <p>{checkoutDraft.customer.phone}</p>
              </div>

              <ul className="divide-y divide-[#EFEAE0] text-xs pb-3 border-b border-[#DED6C6]">
                {activeItems.map((item) => (
                  <li key={`${item.productId}-${item.variantId}`} className="py-2 flex justify-between gap-3">
                    <span className="text-[#141914] font-medium truncate">
                      {item.productName} ({item.variantLabel}) × {item.quantity}
                    </span>
                    <span className="font-bold text-[#141914] tabular-nums shrink-0">
                      {formatPrice(item.unitPriceINR * item.quantity)}
                    </span>
                  </li>
                ))}
              </ul>

              <dl className="space-y-2.5 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[#2E352D]">Subtotal</dt>
                  <dd className="tabular-nums font-semibold text-[#141914]">
                    {formatPrice(serverQuote?.pricing.subtotalINR ?? activeSubtotalINR)}
                  </dd>
                </div>

                <div className="flex justify-between">
                  <dt className="text-[#2E352D]">Shipping</dt>
                  <dd className="tabular-nums font-semibold text-[#141914]">
                    {isIndia ? 'Confirmed on dispatch' : 'Quoted Separately'}
                  </dd>
                </div>

                {isIndia && gstPercent > 0 && (
                  <div className="flex justify-between">
                    <dt className="text-[#2E352D]">GST ({serverQuote?.pricing.taxRatePercent ?? gstPercent}%)</dt>
                    <dd className="tabular-nums font-semibold text-[#141914]">
                      {formatPrice(serverQuote?.pricing.taxINR ?? taxINR)}
                    </dd>
                  </div>
                )}

                <div className="pt-3 border-t border-[#DED6C6] flex justify-between items-baseline">
                  <dt className="font-bold text-[#141914]">Payable Total</dt>
                  <dd className="text-right">
                    <span className="block text-2xl font-bold text-[#141914] tabular-nums">
                      {formattedPayableDisplay}
                    </span>
                    {!isIndia &&
                      serverQuote?.pricing.presentmentCurrency &&
                      serverQuote.pricing.presentmentCurrency !== 'INR' && (
                        <span className="block text-[11px] text-[#4A5248] mt-0.5">
                          Base INR {(serverQuote.pricing.totalINR ?? finalPayableINR).toLocaleString('en-IN')}
                        </span>
                      )}
                  </dd>
                </div>
              </dl>
            </aside>
          </div>
        </div>
      </section>
    </>
  );
}
