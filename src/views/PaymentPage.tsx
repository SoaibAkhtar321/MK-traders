'use client';

import { useEffect, useMemo, useState } from 'react';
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
  isClientDemoPromosEnabled,
} from '../config/business';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { storeOrderConfirmationHandoff } from '../lib/handoff';
import {
  DEFAULT_PAYMENT_CONFIG,
  createPaymentOrder,
  fetchPaymentGatewayConfig,
  loadRazorpayCheckoutScript,
  verifyPaymentOrder,
} from '../services/paymentGateway';
import { paymentSandboxService } from '../services/storeServices';
import {
  DemoOrderRecord,
  PaymentGatewayPublicConfig,
  PaymentMethodId,
} from '../types/store';

const ONLINE_PAYMENT_TABS: { id: PaymentMethodId; label: string; subtitle: string }[] = [
  { id: 'upi', label: 'UPI', subtitle: 'GPay / PhonePe / Paytm / BHIM' },
  { id: 'card', label: 'Debit / Credit Card', subtitle: 'Visa / Mastercard / RuPay' },
  { id: 'netbanking', label: 'Net Banking', subtitle: 'Indian Corporate & Retail Banks' },
  { id: 'international_card', label: 'International Cards', subtitle: 'Global Multi-Currency Cards' },
  { id: 'bank_transfer', label: 'Bank Transfer', subtitle: 'NEFT / RTGS / SWIFT Wire' },
];

export function PaymentPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isDirectBuyNow = searchParams?.get('mode') === 'buy-now';

  const { isAuthenticated, profile, accessToken } = useAuth();
  const {
    businessSettings,
    reconciledCartItems,
    directCheckoutItem,
    subtotalINR,
    discountINR,
    promoCode,
    region,
    checkoutDraft,
    setLastOrder,
    clearCart,
    clearDirectCheckout,
    formatPrice,
  } = useStore();

  const [gatewayConfig, setGatewayConfig] = useState<PaymentGatewayPublicConfig>(
    DEFAULT_PAYMENT_CONFIG,
  );
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethodId>('upi');
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [wireRef, setWireRef] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const bankTransferConfigured = areBankTransferDetailsConfigured();

  useEffect(() => {
    let active = true;
    fetchPaymentGatewayConfig().then((cfg) => {
      if (!active) return;
      setGatewayConfig(cfg);
      if (cfg.mode !== 'live' && bankTransferConfigured) {
        setSelectedMethod('bank_transfer');
      }
    });
    return () => {
      active = false;
    };
  }, [bankTransferConfigured]);

  const availableTabs = useMemo(() => {
    const enabled = ONLINE_PAYMENT_TABS.filter((tab) => {
      if (tab.id === 'bank_transfer' && !bankTransferConfigured) return false;
      return gatewayConfig.enabledMethods[tab.id] !== false;
    });
    return enabled.length > 0
      ? enabled
      : ONLINE_PAYMENT_TABS.filter((t) => t.id !== 'bank_transfer');
  }, [gatewayConfig.enabledMethods, bankTransferConfigured]);

  const availableCartItems = useMemo(
    () => reconciledCartItems.filter((r) => !r.isUnavailable).map((r) => r.item),
    [reconciledCartItems],
  );
  const activeItems = isDirectBuyNow && directCheckoutItem ? [directCheckoutItem] : availableCartItems;
  const activeSubtotalINR =
    isDirectBuyNow && directCheckoutItem
      ? directCheckoutItem.unitPriceINR * directCheckoutItem.quantity
      : subtotalINR;

  const promoInfo =
    promoCode && isClientDemoPromosEnabled()
      ? BUSINESS_CONFIG.demoPromoCodes[promoCode]
      : undefined;
  const activeDiscountINR =
    isDirectBuyNow && directCheckoutItem
      ? promoInfo
        ? Math.round((activeSubtotalINR * promoInfo.percentOff) / 100)
        : 0
      : discountINR;

  const checkoutPath = isDirectBuyNow ? '/checkout?mode=buy-now' : '/checkout';

  if (!checkoutDraft || activeItems.length === 0) {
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

  const isIndia = checkoutDraft.customer.countryCode === 'IN';
  const discountedSubtotalINR = Math.max(0, activeSubtotalINR - activeDiscountINR);
  const shippingINR: number | null = isIndia
    ? paymentSandboxService.calculateDomesticShipping(
        activeSubtotalINR,
        checkoutDraft.shippingMethod === 'domestic_express'
          ? 'domestic_express'
          : 'domestic_standard',
      )
    : null;
  const gstPercent = BUSINESS_CONFIG.domesticShipping.estimatedGstPercent;
  const taxINR = isIndia ? Math.round((discountedSubtotalINR * gstPercent) / 100) : 0;
  const finalPayableINR = discountedSubtotalINR + (shippingINR ?? 0) + taxINR;
  const activeTabInfo = availableTabs.find((t) => t.id === selectedMethod) || availableTabs[0];

  const shippingLabel =
    checkoutDraft.shippingMethod === 'domestic_express'
      ? 'Priority Express Parcel (India)'
      : checkoutDraft.shippingMethod === 'domestic_standard'
      ? 'Standard Domestic Courier (India)'
      : 'International Export Freight (Quoted Separately)';

  const completeVerifiedOrder = (order: DemoOrderRecord) => {
    paymentSandboxService.persistDemoOrder(order);
    setLastOrder(order);
    if (isDirectBuyNow) {
      clearDirectCheckout();
    } else {
      clearCart();
    }
    storeOrderConfirmationHandoff(order);
    router.push('/order-confirmation');
  };

  const isOnlineGatewayLive = gatewayConfig.mode === 'live';
  const isSelectedMethodAvailable =
    (selectedMethod === 'bank_transfer' && bankTransferConfigured) || isOnlineGatewayLive;

  const handlePayNow = async () => {
    if (!isSelectedMethodAvailable) {
      setErrorBanner(
        'Online payment gateway setup is pending. Return to checkout to place your order via Cash on Delivery.',
      );
      return;
    }

    if (!isAuthenticated && isTurnstileClientConfigured() && !turnstileToken) {
      setErrorBanner('Please complete the human verification challenge before continuing.');
      return;
    }

    setErrorBanner(null);
    setStatusMessage(
      selectedMethod === 'bank_transfer'
        ? 'Recording bank transfer order...'
        : 'Creating secure payment session...',
    );
    setIsProcessing(true);

    const createRes = await createPaymentOrder(
      {
        items: activeItems,
        customer: checkoutDraft.customer,
        currency: region.currency,
        shippingMethod: checkoutDraft.shippingMethod,
        shippingLabel,
        paymentMethod: selectedMethod,
        paymentLabel: activeTabInfo.label,
        orderNotes: checkoutDraft.orderNotes,
        discountINR: activeDiscountINR,
        promoCode: activeDiscountINR > 0 ? promoCode : null,
        shippingINR,
        taxINR,
        isGuestOrder: !isAuthenticated,
        userId: profile?.id || null,
        turnstileToken: !isAuthenticated ? turnstileToken : undefined,
      },
      accessToken,
    );

    if (!createRes.ok) {
      if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
      setIsProcessing(false);
      setStatusMessage(null);
      setErrorBanner(createRes.error);
      return;
    }

    const orderSession = createRes.data;

    // 1. Live Razorpay Checkout Popup Flow
    if (
      orderSession.mode === 'live' &&
      orderSession.provider === 'razorpay' &&
      orderSession.razorpayKeyId &&
      selectedMethod !== 'bank_transfer'
    ) {
      setStatusMessage('Loading Razorpay Checkout...');
      const loaded = await loadRazorpayCheckoutScript();
      if (!loaded || !window.Razorpay) {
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
            setIsProcessing(false);
            setStatusMessage(null);
            setErrorBanner('Payment window closed before completion. You can retry anytime.');
          },
        },
        handler: async (response: Record<string, string>) => {
          setStatusMessage('Verifying payment signature with server...');
          const verifyRes = await verifyPaymentOrder({
            gatewayOrderId: orderSession.gatewayOrderId,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          });
          setIsProcessing(false);
          setStatusMessage(null);
          if (!verifyRes.verified || !verifyRes.order) {
            setErrorBanner(verifyRes.error || 'Razorpay signature verification failed.');
            return;
          }
          completeVerifiedOrder(verifyRes.order);
        },
      });

      rzp.on('payment.failed', (resp: Record<string, unknown>) => {
        setIsProcessing(false);
        setStatusMessage(null);
        const errObj = resp.error as { description?: string } | undefined;
        setErrorBanner(errObj?.description || 'Payment failed in Razorpay Checkout.');
      });

      rzp.open();
      return;
    }

    // 2. Live Stripe / Cashfree Verification
    if (
      orderSession.mode === 'live' &&
      (orderSession.provider === 'stripe' || orderSession.provider === 'cashfree') &&
      selectedMethod !== 'bank_transfer'
    ) {
      setStatusMessage(`Verifying ${orderSession.provider.toUpperCase()} payment status...`);
      const verifyRes = await verifyPaymentOrder({
        gatewayOrderId: orderSession.gatewayOrderId,
      });
      setIsProcessing(false);
      setStatusMessage(null);
      if (!verifyRes.verified || !verifyRes.order) {
        setErrorBanner(
          verifyRes.error ||
            `Your ${orderSession.provider.toUpperCase()} payment session awaits completion.`,
        );
        return;
      }
      completeVerifiedOrder(verifyRes.order);
      return;
    }

    // 3. Direct Bank Transfer Recording (paymentStatus stays strictly 'pending')
    if (selectedMethod === 'bank_transfer') {
      const verifyRes = await verifyPaymentOrder({
        gatewayOrderId: orderSession.gatewayOrderId,
        wireReference: wireRef.trim() || undefined,
      });

      setIsProcessing(false);
      setStatusMessage(null);

      if (!verifyRes.verified || !verifyRes.order) {
        setErrorBanner(verifyRes.error || 'Could not record bank transfer order.');
        return;
      }

      const orderWithToken: DemoOrderRecord = verifyRes.guestAccessToken
        ? { ...verifyRes.order, guestAccessToken: verifyRes.guestAccessToken }
        : verifyRes.order;

      completeVerifiedOrder(orderWithToken);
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

      {/* Honest Test-Mode / Live Gateway Status Banner */}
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
                <>
                  <strong>Live Payment Gateway Active ({gatewayConfig.activeProvider}):</strong>{' '}
                  All payment signatures are verified server-side.
                </>
              ) : (
                <>
                  <strong>Test / Setup Mode:</strong> Live UPI, Card, and Net Banking keys are not active on the server. Unpaid orders are never marked as paid. Use Cash on Delivery at checkout to complete your order.
                </>
              )}
            </p>
          </div>
          <Link
            href={checkoutPath}
            className="inline-flex items-center gap-1 text-xs font-bold text-[#173F32] underline whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Use Cash on Delivery</span>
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
                  <p className="text-sm font-bold">Payment Failed or Abandoned</p>
                  <p className="text-xs mt-0.5 text-red-900">{errorBanner}</p>
                  <p className="text-[11px] mt-1 text-red-800">
                    No charge is confirmed until verified by the payment gateway. Any temporary stock hold releases automatically if abandoned.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Link
                  href={checkoutPath}
                  className="px-3.5 py-2 bg-white border border-red-300 text-xs font-bold text-red-900 hover:bg-red-100 whitespace-nowrap rounded-lg"
                >
                  Switch to COD
                </Link>
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  className="px-4 py-2 bg-[#8F2420] text-white text-xs font-bold hover:bg-[#741C19] whitespace-nowrap cursor-pointer rounded-lg"
                >
                  Try Again
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-7 bg-white border border-[#DED6C6] rounded-xl overflow-hidden">
              <div className="grid grid-cols-2 sm:grid-cols-5 border-b border-[#DED6C6]">
                {availableTabs.map((tab) => {
                  const active = selectedMethod === tab.id;
                  const disabledPending = !isOnlineGatewayLive && tab.id !== 'bank_transfer';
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
                      } ${disabledPending ? 'opacity-65' : ''}`}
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
                    {selectedMethod === 'international_card' && <Globe className="w-5 h-5 text-[#173F32]" />}
                    {selectedMethod === 'bank_transfer' && <Building2 className="w-5 h-5 text-[#173F32]" />}
                    <div>
                      <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                        {activeTabInfo.label}
                      </h2>
                      <p className="text-xs text-[#2E352D]">{activeTabInfo.subtitle}</p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#173F32]">
                    <Lock className="w-3.5 h-3.5" />
                    <span>{isOnlineGatewayLive ? 'Live Gateway' : 'Pending Setup'}</span>
                  </span>
                </div>

                {!isOnlineGatewayLive && selectedMethod !== 'bank_transfer' ? (
                  <div className="p-5 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3">
                    <p className="text-sm font-bold text-[#141914]">
                      Online Payment Gateway Setup Pending
                    </p>
                    <p className="text-xs text-[#4A5248] leading-relaxed">
                      Live UPI, Credit/Debit Card, and Net Banking processing will become active once merchant credentials (Razorpay / Stripe / Cashfree) are configured on the server. MK Traders never simulates successful online payments.
                    </p>
                    <div className="pt-1 flex flex-wrap gap-3">
                      <Link
                        href={checkoutPath}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24]"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Return to Checkout for Cash on Delivery</span>
                      </Link>
                      {bankTransferConfigured && (
                        <button
                          type="button"
                          onClick={() => setSelectedMethod('bank_transfer')}
                          className="px-4 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-white cursor-pointer"
                        >
                          Use Bank Transfer (NEFT / RTGS)
                        </button>
                      )}
                    </div>
                  </div>
                ) : selectedMethod === 'bank_transfer' && bankTransferConfigured ? (
                  <div className="space-y-4">
                    <div className="p-4 bg-[#F8F6F1] border border-[#DED6C6] rounded-lg space-y-2 text-xs">
                      <p className="font-bold text-[#141914]">
                        Beneficiary Details (NEFT / RTGS / SWIFT)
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
                        Transfer Reference / UTR Number (Optional)
                      </label>
                      <input
                        id="pay-wire-ref"
                        type="text"
                        value={wireRef}
                        onChange={(e) => setWireRef(e.target.value)}
                        placeholder="Enter UTR or wire reference for verification"
                        className="w-full h-11 px-3.5 bg-[#F8F6F1] border border-[#D4CBB9] text-sm text-[#141914] rounded-lg focus:bg-white focus:border-[#173F32] focus:outline-none"
                      />
                    </div>

                    <p className="text-xs text-[#4A5248]">
                      Your order will be created with Payment Status set to <strong>Pending</strong> until MK Traders verifies the transfer.
                    </p>
                  </div>
                ) : selectedMethod === 'bank_transfer' ? (
                  <div className="p-5 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] space-y-3 text-xs text-[#4A5248]">
                    <p className="text-sm font-bold text-[#141914]">Direct Bank Transfer Not Configured</p>
                    <p>
                      Direct NEFT / RTGS / SWIFT details have not been published yet. Return to checkout for Cash on Delivery or contact MK Traders on {businessSettings.phoneNumber} for wholesale invoice instructions.
                    </p>
                  </div>
                ) : (
                  <p className="p-4 bg-[#F4F8F5] border border-[#C6E2CE] rounded-lg text-xs text-[#173F32] leading-relaxed">
                    Clicking Pay Securely opens the live hosted {gatewayConfig.activeProvider.toUpperCase()} checkout modal. Card and UPI credentials are entered exclusively inside the gateway popup.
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
                    <TactileButton
                      type="button"
                      disabled={isProcessing}
                      onClick={handlePayNow}
                      className="w-full py-3.5 px-6 bg-[#173F32] text-white text-sm font-bold rounded-lg hover:bg-[#102B24] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {isProcessing
                        ? statusMessage || 'Processing...'
                        : selectedMethod === 'bank_transfer'
                        ? `Place Bank Transfer Order (${formatPrice(finalPayableINR)})`
                        : `Pay ${formatPrice(finalPayableINR)} Securely`}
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
                    {formatPrice(activeSubtotalINR)}
                  </dd>
                </div>

                {activeDiscountINR > 0 && (
                  <div className="flex justify-between text-[#173F32]">
                    <dt className="font-medium">Discount ({promoCode})</dt>
                    <dd className="tabular-nums font-semibold">
                      -{formatPrice(activeDiscountINR)}
                    </dd>
                  </div>
                )}

                <div className="flex justify-between">
                  <dt className="text-[#2E352D]">Shipping</dt>
                  <dd className="tabular-nums font-semibold text-[#141914]">
                    {shippingINR === null
                      ? 'Quoted Separately'
                      : shippingINR === 0
                      ? 'Free'
                      : formatPrice(shippingINR)}
                  </dd>
                </div>

                {isIndia && gstPercent > 0 && (
                  <div className="flex justify-between">
                    <dt className="text-[#2E352D]">GST ({gstPercent}%)</dt>
                    <dd className="tabular-nums font-semibold text-[#141914]">
                      {formatPrice(taxINR)}
                    </dd>
                  </div>
                )}

                <div className="pt-3 border-t border-[#DED6C6] flex justify-between items-baseline">
                  <dt className="font-bold text-[#141914]">Payable Total</dt>
                  <dd className="text-2xl font-bold text-[#141914] tabular-nums">
                    {formatPrice(finalPayableINR)}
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
