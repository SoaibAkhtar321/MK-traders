'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Banknote,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Edit3,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  UserCheck,
  Zap,
} from 'lucide-react';
import { TactileButton } from '../components/MotionPrimitives';
import { ResilientImage } from '../components/ResilientImage';
import { SeoHead } from '../components/SeoHead';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../components/TurnstileWidget';
import {
  BUSINESS_CONFIG,
  INDIAN_STATES,
  INTERNATIONAL_COUNTRIES,
  REGIONS,
  areBankTransferDetailsConfigured,
  isClientDemoPromosEnabled,
} from '../config/business';
import { formatAttributesSnapshotEntries } from '../config/categoryAttributes';
import {
  COUNTRY_SUGGESTED_CURRENCY,
  formatCurrencyMinorUnits,
  getCountryAddressRule,
  validatePostalCodeForCountry,
} from '../config/currency';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { storeOrderConfirmationHandoff } from '../lib/handoff';
import {
  createGuestOrder,
  fetchAuthoritativeOrderQuote,
  type AuthoritativeOrderQuoteResponse,
} from '../services/paymentGateway';
import { paymentSandboxService } from '../services/storeServices';
import {
  BillingAddress,
  CustomerAddress,
  PaymentMethodId,
  ShippingMethodId,
} from '../types/store';

type CheckoutStep = 1 | 2 | 3;

const INDIA_MOBILE_REGEX = /^[6-9][0-9]{9}$/;

function normalizeMobileDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `mkt_${crypto.randomUUID()}`;
  }
  return `mkt_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function CheckoutPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isDirectBuyNow = searchParams?.get('mode') === 'buy-now';

  const { isAuthenticated, profile, accessToken } = useAuth();
  const {
    businessSettings,
    reconciledCartItems,
    hasUnavailableCartItems,
    directCheckoutItem,
    promoCode,
    applyPromoCode,
    removePromoCode,
    region,
    setRegionByCurrency,
    account,
    savedAddresses,
    addSavedAddress,
    checkoutDraft,
    setCheckoutDraft,
    setLastOrder,
    clearCart,
    clearDirectCheckout,
    formatPrice,
  } = useStore();

  const availableCartItems = useMemo(
    () => reconciledCartItems.filter((r) => !r.isUnavailable).map((r) => r.item),
    [reconciledCartItems],
  );

  const activeItems = useMemo(
    () => (isDirectBuyNow && directCheckoutItem ? [directCheckoutItem] : availableCartItems),
    [isDirectBuyNow, directCheckoutItem, availableCartItems],
  );

  const defaultAddr = savedAddresses.find((a) => a.isDefault) || savedAddresses[0];
  const [step, setStep] = useState<CheckoutStep>(1);
  const [showBusinessFields, setShowBusinessFields] = useState(
    Boolean(checkoutDraft?.customer.companyName || checkoutDraft?.customer.gstOrTaxId),
  );
  const [saveAddressForFuture, setSaveAddressForFuture] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  const [customer, setCustomer] = useState<CustomerAddress>(() => {
    const base = checkoutDraft?.customer;
    if (base) {
      return {
        ...base,
        houseBuilding: base.houseBuilding || base.addressLine1 || '',
        streetArea: base.streetArea || base.addressLine2 || '',
      };
    }
    return {
      fullName: profile?.fullName || account?.fullName || defaultAddr?.fullName || '',
      email: profile?.email || account?.email || '',
      phone: profile?.phone || account?.phone || defaultAddr?.phone || '',
      companyName: profile?.companyName || account?.companyName || '',
      gstOrTaxId: '',
      houseBuilding: defaultAddr?.addressLine1 || '',
      streetArea: defaultAddr?.addressLine2 || '',
      addressLine1: defaultAddr?.addressLine1 || '',
      addressLine2: defaultAddr?.addressLine2 || '',
      landmark: defaultAddr?.landmark || '',
      deliveryInstructions: '',
      city: defaultAddr?.city || '',
      state: defaultAddr?.state || (region.isDomestic ? 'Maharashtra' : ''),
      postalCode: defaultAddr?.postalCode || '',
      countryCode: defaultAddr?.countryCode || (region.isDomestic ? 'IN' : region.countryCode),
      countryName: defaultAddr?.countryName || (region.isDomestic ? 'India' : region.countryName),
    };
  });

  const isIndia = customer.countryCode === 'IN';
  const addressRule = getCountryAddressRule(customer.countryCode);
  const [billingSameAsShipping, setBillingSameAsShipping] = useState(
    !checkoutDraft?.billingAddress,
  );
  const [billingAddress, setBillingAddress] = useState<BillingAddress>(
    () =>
      checkoutDraft?.billingAddress || {
        fullName: '',
        addressLine1: '',
        addressLine2: '',
        city: '',
        state: '',
        postalCode: '',
        countryCode: customer.countryCode,
        countryName: customer.countryName,
      },
  );
  const [shippingMethod, setShippingMethod] = useState<ShippingMethodId>(
    checkoutDraft?.shippingMethod || (isIndia ? 'domestic_standard' : 'international_quote'),
  );
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<PaymentMethodId>(
    checkoutDraft?.selectedPaymentMethod || (isIndia ? 'cod' : 'bank_transfer'),
  );
  const [orderNotes, setOrderNotes] = useState(checkoutDraft?.orderNotes || '');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [promoInput, setPromoInput] = useState('');
  const [promoMsg, setPromoMsg] = useState<{ ok: boolean; message: string } | null>(null);

  // Authoritative backend order quote
  const [quote, setQuote] = useState<AuthoritativeOrderQuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  // Stable idempotency key per checkout intent (prevents duplicate orders on double-click/retry)
  const idempotencyKeyRef = useRef<string>(createIdempotencyKey());
  const itemsFingerprint = useMemo(
    () =>
      activeItems
        .map((i) => `${i.productId}:${i.variantId}:${i.quantity}:${i.selectedSize || ''}:${i.selectedColor || ''}`)
        .join('|'),
    [activeItems],
  );

  useEffect(() => {
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [itemsFingerprint, shippingMethod, customer.countryCode, promoCode, selectedPaymentMethod]);

  // Fetch authoritative server-verified pricing & payment availability whenever order changes
  useEffect(() => {
    if (activeItems.length === 0) {
      setQuote(null);
      return;
    }

    let cancelled = false;
    setQuoteLoading(true);
    setQuoteError(null);

    fetchAuthoritativeOrderQuote({
      items: activeItems.map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        quantity: i.quantity,
        selectedSize: i.selectedSize,
        selectedColor: i.selectedColor,
      })),
      shippingMethod: isIndia ? shippingMethod : 'international_quote',
      countryCode: customer.countryCode,
      currency: isIndia ? 'INR' : region.currency,
      promoCode,
    }).then((res) => {
      if (cancelled) return;
      setQuoteLoading(false);
      if (!res.ok) {
        setQuote(null);
        setQuoteError(res.error);
        return;
      }
      setQuote(res.data);
      // Sync default payment method with genuinely configured backend availability
      if (customer.countryCode !== 'IN') {
        const intlOnlineActive = Boolean(
          res.data.paymentAvailability.internationalOnlinePaymentsConfigured,
        );
        const intlInfo = res.data.paymentAvailability.capabilities?.international;
        const paypalSupportsCurr =
          Boolean(intlInfo?.paypal) &&
          (!intlInfo?.paypalCurrencies?.length ||
            intlInfo.paypalCurrencies.includes(region.currency));
        const cardSupported = Boolean(intlInfo?.cardsViaRazorpay);
        setSelectedPaymentMethod((prev) => {
          if (prev === 'paypal' && paypalSupportsCurr) return 'paypal';
          if (prev === 'international_card' && cardSupported) return 'international_card';
          if (intlOnlineActive) {
            if (cardSupported) return 'international_card';
            if (paypalSupportsCurr) return 'paypal';
          }
          return 'bank_transfer';
        });
      } else if (res.data.paymentAvailability.codAvailableForOrder) {
        setSelectedPaymentMethod((prev) =>
          prev === 'upi' || prev === 'card' || prev === 'netbanking'
            ? res.data.paymentAvailability.onlinePaymentsConfigured
              ? prev
              : 'cod'
            : prev === 'bank_transfer' || prev === 'international_card' || prev === 'paypal'
            ? 'cod'
            : prev,
        );
      } else if (res.data.paymentAvailability.onlinePaymentsConfigured) {
        setSelectedPaymentMethod('upi');
      } else if (areBankTransferDetailsConfigured()) {
        setSelectedPaymentMethod('bank_transfer');
      } else {
        setSelectedPaymentMethod('cod');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeItems, itemsFingerprint, isIndia, shippingMethod, customer.countryCode, region.currency, promoCode]);

  if (!isDirectBuyNow && hasUnavailableCartItems) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <AlertCircle className="w-10 h-10 text-[#9E2A2B] mx-auto mb-3" />
        <h1 className="font-serif text-3xl font-semibold text-[#252821] mb-3">
          Action Needed in Your Cart
        </h1>
        <p className="text-sm text-[#262D25] mb-7 max-w-md mx-auto">
          One or more items in your cart are out of stock or no longer available. Please review your cart before checkout.
        </p>
        <Link
          href="/cart"
          className="inline-flex items-center gap-2 px-7 py-3.5 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24]"
        >
          <span>Return to Cart</span>
          <ArrowRight className="w-4 h-4" />
        </Link>
      </section>
    );
  }

  if (activeItems.length === 0) {
    return (
      <section className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#252821] mb-3">
          {isDirectBuyNow ? 'Direct Buy Now Session Empty' : 'Your Shopping Cart Is Empty'}
        </h1>
        <p className="text-sm text-[#262D25] mb-8">
          {isDirectBuyNow
            ? 'Select a product, pack option, and quantity to purchase directly via Buy Now.'
            : 'Add products to your shopping cart before proceeding to checkout.'}
        </p>
        <Link
          href="/shop"
          className="inline-block px-7 py-3.5 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24]"
        >
          Continue Shopping
        </Link>
      </section>
    );
  }

  const updateField = (field: keyof CustomerAddress, value: string) => {
    setCustomer((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'houseBuilding' || field === 'streetArea') {
        next.addressLine1 = [next.houseBuilding, next.streetArea].filter(Boolean).join(', ');
        next.addressLine2 = next.streetArea || '';
      }
      return next;
    });
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (submitError) setSubmitError(null);
  };

  const handleCountryChange = (code: string) => {
    if (code === 'IN') {
      setCustomer((prev) => ({
        ...prev,
        countryCode: 'IN',
        countryName: 'India',
        state: INDIAN_STATES.includes(prev.state) ? prev.state : 'Maharashtra',
      }));
      setShippingMethod('domestic_standard');
    } else {
      const found = INTERNATIONAL_COUNTRIES.find((c) => c.code === code);
      setCustomer((prev) => ({
        ...prev,
        countryCode: code,
        countryName: found ? found.name : 'International',
        state: INDIAN_STATES.includes(prev.state) ? '' : prev.state,
      }));
      setShippingMethod('international_quote');
    }
  };

  const validateStep1 = (): boolean => {
    const nextErrors: Record<string, string> = {};
    if (customer.fullName.trim().length < 2) {
      nextErrors.fullName = 'Please enter your full name.';
    }
    const mobileDigits = normalizeMobileDigits(customer.phone);
    if (isIndia) {
      if (!INDIA_MOBILE_REGEX.test(mobileDigits)) {
        nextErrors.phone = 'Enter a valid 10-digit Indian mobile number.';
      }
    } else if (mobileDigits.length < 7 || mobileDigits.length > 15) {
      nextErrors.phone = 'Enter a valid contact phone number.';
    }
    const trimmedEmail = customer.email.trim();
    if (trimmedEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        nextErrors.email = 'Please enter a valid email address.';
      }
    } else if (!isIndia) {
      nextErrors.email = 'Email address is required for international export quotes.';
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const validateStep2 = (): boolean => {
    const nextErrors: Record<string, string> = {};
    const pin = customer.postalCode.trim();
    const postalCheck = validatePostalCodeForCountry(pin, customer.countryCode);
    if (!postalCheck.valid) {
      nextErrors.postalCode = postalCheck.error || 'Please enter a valid postal code.';
    }
    if (!customer.state.trim()) {
      nextErrors.state = isIndia
        ? 'Please select your state.'
        : `${addressRule.stateLabel} is required.`;
    }
    if (customer.city.trim().length < 2) nextErrors.city = 'City or town is required.';
    if (!(customer.houseBuilding || '').trim()) {
      nextErrors.houseBuilding = 'House, flat, or building number is required.';
    }
    if (!(customer.streetArea || '').trim()) {
      nextErrors.streetArea = 'Street, locality, or area is required.';
    }
    if (!billingSameAsShipping) {
      if (billingAddress.fullName.trim().length < 2) {
        nextErrors.billingFullName = 'Billing recipient name is required.';
      }
      if (billingAddress.addressLine1.trim().length < 3) {
        nextErrors.billingAddressLine1 = 'Billing street address is required.';
      }
      if (billingAddress.city.trim().length < 2) {
        nextErrors.billingCity = 'Billing city is required.';
      }
      const billingPostal = validatePostalCodeForCountry(
        billingAddress.postalCode,
        billingAddress.countryCode,
      );
      if (!billingPostal.valid) {
        nextErrors.billingPostalCode = billingPostal.error || 'Invalid billing postal code.';
      }
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleContinueFromStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (validateStep1()) {
      setStep(2);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleContinueFromStep2 = (e: React.FormEvent) => {
    e.preventDefault();
    if (validateStep2()) {
      const normalizedAddress: CustomerAddress = {
        ...customer,
        addressLine1: [customer.houseBuilding, customer.streetArea].filter(Boolean).join(', '),
        addressLine2: customer.streetArea || '',
      };
      setCustomer(normalizedAddress);
      if (saveAddressForFuture) {
        addSavedAddress({
          label: customer.companyName ? 'Business' : 'Delivery',
          fullName: normalizedAddress.fullName,
          phone: normalizedAddress.phone,
          addressLine1: normalizedAddress.houseBuilding || normalizedAddress.addressLine1,
          addressLine2: normalizedAddress.streetArea || normalizedAddress.addressLine2,
          landmark: normalizedAddress.landmark,
          city: normalizedAddress.city,
          state: normalizedAddress.state,
          postalCode: normalizedAddress.postalCode,
          countryCode: normalizedAddress.countryCode,
          countryName: normalizedAddress.countryName,
          isDefault: savedAddresses.length === 0,
        });
        setSaveAddressForFuture(false);
      }
      setStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Fallback client display figures while server quote loads (authoritative server quote takes priority)
  const localSubtotal = activeItems.reduce((sum, i) => sum + i.unitPriceINR * i.quantity, 0);
  const displayItems = quote ? quote.items : activeItems;
  const displaySubtotalINR = quote ? quote.pricing.subtotalINR : localSubtotal;
  const displayVolumeSavingsINR = quote ? quote.pricing.volumeSavingsINR : 0;
  const displayDiscountINR = quote ? quote.pricing.discountINR : 0;
  const displayShippingINR = quote
    ? quote.pricing.shippingINR
    : isIndia
    ? paymentSandboxService.calculateDomesticShipping(
        localSubtotal,
        shippingMethod === 'domestic_express' ? 'domestic_express' : 'domestic_standard',
      )
    : null;
  const displayTaxRate = quote
    ? quote.pricing.taxRatePercent
    : isIndia
    ? BUSINESS_CONFIG.domesticShipping.estimatedGstPercent
    : 0;
  const displayTaxINR = quote
    ? quote.pricing.taxINR
    : isIndia
    ? Math.round((Math.max(0, displaySubtotalINR - displayDiscountINR) * displayTaxRate) / 100)
    : 0;
  const displayTotalINR = quote
    ? quote.pricing.totalINR
    : Math.max(0, displaySubtotalINR - displayDiscountINR) + (displayShippingINR ?? 0) + displayTaxINR;

  const paymentAvailability = quote?.paymentAvailability;
  const codAvailable = Boolean(paymentAvailability?.codAvailableForOrder);
  const onlineConfigured = Boolean(paymentAvailability?.onlinePaymentsConfigured);
  const internationalOnlineConfigured = Boolean(
    paymentAvailability?.internationalOnlinePaymentsConfigured,
  );
  const intlCaps = paymentAvailability?.capabilities?.international;
  const suggestedCurrency = COUNTRY_SUGGESTED_CURRENCY[customer.countryCode] || null;
  const showCurrencySuggestion =
    Boolean(suggestedCurrency) &&
    suggestedCurrency !== region.currency &&
    REGIONS.some((r) => r.currency === suggestedCurrency);

  const canPlaceDirectOrder =
    !quoteLoading &&
    !quoteError &&
    Boolean(quote) &&
    ((isIndia && selectedPaymentMethod === 'cod' && codAvailable) ||
      (!isIndia && selectedPaymentMethod === 'bank_transfer') ||
      (!isIndia &&
        (selectedPaymentMethod === 'international_card' || selectedPaymentMethod === 'paypal') &&
        internationalOnlineConfigured) ||
      (isIndia && selectedPaymentMethod === 'upi' && onlineConfigured));

  const handlePlaceOrder = async () => {
    setSubmitError(null);
    if (!validateStep1()) {
      setStep(1);
      return;
    }
    if (!validateStep2()) {
      setStep(2);
      return;
    }
    if (!acceptedTerms) {
      setSubmitError(
        'Please agree to the Terms and Conditions and Privacy Policy before placing your order.',
      );
      return;
    }

    const normalizedCustomer: CustomerAddress = {
      ...customer,
      addressLine1: [customer.houseBuilding, customer.streetArea].filter(Boolean).join(', '),
      addressLine2: customer.streetArea || '',
    };
    const resolvedBilling: BillingAddress | null = billingSameAsShipping ? null : billingAddress;

    // If a live online gateway IS configured and customer chose online payment, hand off to /payment
    if (
      (isIndia && selectedPaymentMethod === 'upi' && onlineConfigured) ||
      (!isIndia &&
        (selectedPaymentMethod === 'international_card' || selectedPaymentMethod === 'paypal') &&
        internationalOnlineConfigured)
    ) {
      setCheckoutDraft({
        customer: normalizedCustomer,
        billingAddress: resolvedBilling,
        shippingMethod: isIndia ? shippingMethod : 'international_quote',
        selectedPaymentMethod,
        orderNotes,
        isGuestOrder: !isAuthenticated,
        acceptedTerms: true,
        marketingConsent,
        policyVersion: LEGAL_POLICY_VERSION,
      });
      router.push(isDirectBuyNow ? '/payment?mode=buy-now' : '/payment');
      return;
    }

    if (isIndia && !codAvailable) {
      setSubmitError(
        paymentAvailability?.codUnavailableReason ||
          'Checkout payment setup is pending. Please contact MK Traders to complete this order.',
      );
      return;
    }

    if (!isAuthenticated && isTurnstileClientConfigured() && !turnstileToken) {
      setSubmitError('Please complete the human verification challenge before placing your guest order.');
      return;
    }

    setIsSubmitting(true);
    const res = await createGuestOrder(
      {
        items: activeItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
          selectedSize: i.selectedSize,
          selectedColor: i.selectedColor,
        })),
        customer: normalizedCustomer,
        billingAddress: resolvedBilling,
        currency: isIndia ? 'INR' : region.currency,
        shippingMethod: isIndia ? shippingMethod : 'international_quote',
        paymentMethod: isIndia ? 'cod' : 'bank_transfer',
        promoCode: promoCode || null,
        orderNotes,
        turnstileToken: !isAuthenticated ? turnstileToken : undefined,
        acceptedTerms: true,
        marketingConsent,
        policyVersion: LEGAL_POLICY_VERSION,
      },
      idempotencyKeyRef.current,
      accessToken,
    );
    setIsSubmitting(false);

    if (!res.ok) {
      if (!isAuthenticated) setTurnstileResetKey((k) => k + 1);
      if (res.fieldErrors) {
        setErrors(res.fieldErrors);
        const step1Fields = ['fullName', 'phone', 'email'];
        if (Object.keys(res.fieldErrors).some((f) => step1Fields.includes(f))) {
          setStep(1);
        } else {
          setStep(2);
        }
      }
      setSubmitError(res.error);
      return;
    }

    const confirmedOrder = {
      ...res.data.order,
      guestAccessToken: res.data.guestAccessToken || res.data.order.guestAccessToken,
    };

    paymentSandboxService.persistDemoOrder(confirmedOrder);
    setLastOrder(confirmedOrder);

    if (isDirectBuyNow) {
      clearDirectCheckout();
    } else {
      clearCart();
    }

    // Regenerate idempotency key after order completion
    idempotencyKeyRef.current = createIdempotencyKey();

    // Pass confirmed order via single-use client handoff (never expose token in URL)
    storeOrderConfirmationHandoff(confirmedOrder);
    router.push('/order-confirmation');
  };

  const steps = [
    { num: 1 as CheckoutStep, short: '1. Contact', label: '01. Contact Details' },
    { num: 2 as CheckoutStep, short: '2. Address', label: '02. Delivery Address' },
    { num: 3 as CheckoutStep, short: '3. Review', label: '03. Review & Place Order' },
  ];

  const primaryActionLabel =
    step === 1
      ? 'Continue to Address'
      : step === 2
      ? 'Review Order'
      : isSubmitting
      ? 'Placing Order...'
      : !isIndia &&
        (selectedPaymentMethod === 'international_card' || selectedPaymentMethod === 'paypal') &&
        internationalOnlineConfigured
      ? 'Continue to International Payment'
      : !isIndia
      ? 'Submit Export Quote / Wire Order'
      : selectedPaymentMethod === 'upi' && onlineConfigured
      ? 'Continue to Live Payment'
      : codAvailable
      ? `Place Cash on Delivery Order (${formatPrice(displayTotalINR)})`
      : 'Payment Setup Pending';

  return (
    <>
      <SeoHead
        title={isDirectBuyNow ? 'Direct Buy Now Checkout | MK Traders' : 'Guest Checkout | MK Traders'}
        description="Complete guest checkout on MK Traders without creating an account. Server-verified pricing and protected order tracking."
        path="/checkout"
        noIndex
      />

      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-7 sm:py-10">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-2.5 flex items-center gap-2">
            {isDirectBuyNow && directCheckoutItem ? (
              <Link href={`/product/${directCheckoutItem.productSlug}`} className="hover:text-[#F0D89B] truncate max-w-[200px]">
                {directCheckoutItem.productName}
              </Link>
            ) : (
              <Link href="/cart" className="hover:text-[#F0D89B]">Shopping Cart</Link>
            )}
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">
              {isDirectBuyNow ? 'Buy Now Checkout' : 'Guest Checkout'}
            </span>
          </nav>

          <div className="flex flex-wrap items-center gap-2.5 mb-4">
            <h1 className="font-serif text-2xl sm:text-4xl font-semibold text-white">
              {isDirectBuyNow ? 'Direct Buy Now Checkout' : 'Guest Checkout'}
            </h1>
            {isDirectBuyNow && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#C4A46A]/20 border border-[#C4A46A]/40 text-[#F0D89B] text-[11px] font-semibold">
                <Zap className="w-3.5 h-3.5" />
                <span>Direct Single-Item Order</span>
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5 sm:gap-2">
            {steps.map((s) => {
              const isCompleted = step > s.num;
              const isCurrent = step === s.num;
              return (
                <button
                  key={s.num}
                  type="button"
                  onClick={() => {
                    if (s.num < step) setStep(s.num);
                  }}
                  disabled={s.num > step}
                  className={`inline-flex items-center justify-center sm:justify-start gap-1.5 px-2.5 sm:px-4 py-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors ${
                    isCurrent
                      ? 'bg-[#C4A46A] text-[#102B24]'
                      : isCompleted
                      ? 'bg-[#173F32] border border-[#C4A46A]/50 text-[#F0D89B] cursor-pointer'
                      : 'bg-[#173F32]/50 border border-[#F6F1E7]/15 text-[#EAF1EC] cursor-not-allowed'
                  }`}
                >
                  {isCompleted && <Check className="w-3.5 h-3.5 shrink-0" />}
                  <span className="sm:hidden truncate">{s.short}</span>
                  <span className="hidden sm:inline whitespace-nowrap">{s.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="py-7 sm:py-12 pb-36 md:pb-16 bg-[#F6F1E7]">
        <div className="mk-container grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-9 items-start">
          {/* Left Column: Checkout Steps */}
          <div className="lg:col-span-7 bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-8">
            {submitError && (
              <div
                role="alert"
                className="mb-5 p-4 rounded-xl bg-[#FDF2F2] border border-[#F2C6C6] text-xs sm:text-sm text-[#8F2424] flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            {/* STEP 1: CONTACT DETAILS */}
            {step === 1 && (
              <form id="checkout-step-1" onSubmit={handleContinueFromStep1} noValidate className="space-y-5">
                {!isAuthenticated ? (
                  <div className="p-4 rounded-xl bg-[#FAF7F0] border border-[#DFD5C0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4 h-4 text-[#173F32] shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-[#141914]">
                          Continue as Guest — No Login Required
                        </p>
                        <p className="text-[11.5px] text-[#4A5248] mt-0.5">
                          Place your order in seconds and receive a private order reference and access code.
                        </p>
                      </div>
                    </div>
                    <Link
                      href={`/login?redirect=${encodeURIComponent(isDirectBuyNow ? '/checkout?mode=buy-now' : '/checkout')}`}
                      className="text-xs font-semibold text-[#173F32] hover:underline whitespace-nowrap shrink-0"
                    >
                      Already have an account? Sign In
                    </Link>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-[#EFF7F1] border border-[#C6E2CE] flex items-center gap-2 text-xs text-[#173F32] min-w-0">
                    <UserCheck className="w-4 h-4 shrink-0" />
                    <span className="min-w-0 break-words">
                      Signed in as <strong>{profile?.fullName}</strong> ({profile?.email})
                    </span>
                  </div>
                )}

                <div className="pb-3.5 border-b border-[#DED6C6]">
                  <h2 className="font-serif text-2xl font-semibold text-[#252821]">
                    Contact Details
                  </h2>
                  <p className="text-xs text-[#4A5248] mt-1">
                    Used for delivery coordination and order confirmation.
                  </p>
                </div>

                <div>
                  <label htmlFor="chk-name" className="block text-xs font-semibold text-[#252821] mb-1.5">
                    Full Name *
                  </label>
                  <input
                    id="chk-name"
                    type="text"
                    autoComplete="name"
                    value={customer.fullName}
                    onChange={(e) => updateField('fullName', e.target.value)}
                    placeholder="e.g., Rajesh Verma"
                    className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                      errors.fullName ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                    }`}
                  />
                  {errors.fullName && <p className="text-xs text-[#9E2A2B] mt-1">{errors.fullName}</p>}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="chk-phone" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      Mobile Number *
                    </label>
                    <input
                      id="chk-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={customer.phone}
                      onChange={(e) => updateField('phone', e.target.value)}
                      placeholder={isIndia ? '98765 43210' : '+44 7700 900077'}
                      className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                        errors.phone ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                      }`}
                    />
                    {errors.phone && <p className="text-xs text-[#9E2A2B] mt-1">{errors.phone}</p>}
                  </div>

                  <div>
                    <label htmlFor="chk-email" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      Email Address {isIndia ? '(Optional)' : '*'}
                    </label>
                    <input
                      id="chk-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      value={customer.email}
                      onChange={(e) => updateField('email', e.target.value)}
                      placeholder="name@example.com"
                      className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                        errors.email ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                      }`}
                    />
                    {errors.email && <p className="text-xs text-[#9E2A2B] mt-1">{errors.email}</p>}
                  </div>
                </div>

                {/* Collapsible Optional Business / GST Fields */}
                <div className="pt-2 border-t border-[#EAE2D3]">
                  <button
                    type="button"
                    onClick={() => setShowBusinessFields((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#173F32] hover:underline cursor-pointer"
                  >
                    {showBusinessFields ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    <span>Add Business / GST Invoice Details (Optional)</span>
                  </button>

                  {showBusinessFields && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3.5">
                      <div>
                        <label htmlFor="chk-company" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Company / Shop Name
                        </label>
                        <input
                          id="chk-company"
                          type="text"
                          value={customer.companyName}
                          onChange={(e) => updateField('companyName', e.target.value)}
                          placeholder="For trade or GST invoice"
                          className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label htmlFor="chk-gst" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          GSTIN / Tax ID
                        </label>
                        <input
                          id="chk-gst"
                          type="text"
                          value={customer.gstOrTaxId}
                          onChange={(e) => updateField('gstOrTaxId', e.target.value.toUpperCase())}
                          placeholder="22AAAAA0000A1Z5"
                          className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm font-mono focus:bg-white focus:border-[#173F32] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-3 hidden md:flex justify-end">
                  <TactileButton
                    type="submit"
                    className="inline-flex items-center gap-2 px-7 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24] transition-colors cursor-pointer"
                  >
                    <span>Continue to Delivery Address</span>
                    <ArrowRight className="w-4 h-4" />
                  </TactileButton>
                </div>
              </form>
            )}

            {/* STEP 2: DELIVERY ADDRESS */}
            {step === 2 && (
              <form id="checkout-step-2" onSubmit={handleContinueFromStep2} noValidate className="space-y-4 sm:space-y-5">
                <div className="pb-3.5 border-b border-[#DED6C6]">
                  <h2 className="font-serif text-2xl font-semibold text-[#252821]">
                    Delivery Address
                  </h2>
                  <p className="text-xs text-[#4A5248] mt-1">
                    Enter your complete address so our courier partner can deliver smoothly.
                  </p>
                </div>

                {savedAddresses.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-[#FAF7F1] border border-[#DED6C6] space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B4C1A]">
                      Saved Addresses
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {savedAddresses.map((addr) => (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() =>
                            setCustomer((prev) => ({
                              ...prev,
                              houseBuilding: addr.addressLine1,
                              streetArea: addr.addressLine2 || addr.addressLine1,
                              addressLine1: addr.addressLine1,
                              addressLine2: addr.addressLine2 || '',
                              landmark: addr.landmark || '',
                              city: addr.city,
                              state: addr.state,
                              postalCode: addr.postalCode,
                              countryCode: addr.countryCode,
                              countryName: addr.countryName,
                            }))
                          }
                          className="p-2.5 text-left bg-white border border-[#DED6C6] rounded-lg hover:border-[#173F32] text-xs transition-colors cursor-pointer"
                        >
                          <span className="font-bold text-[#173F32] block">{addr.label}</span>
                          <span className="text-[#262D25] line-clamp-1">
                            {addr.addressLine1}, {addr.city} {addr.postalCode}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="chk-country" className="block text-xs font-semibold text-[#252821] mb-1.5">
                    Destination Country *
                  </label>
                  <select
                    id="chk-country"
                    value={customer.countryCode}
                    onChange={(e) => handleCountryChange(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none cursor-pointer"
                  >
                    <option value="IN">India (Domestic Delivery)</option>
                    <optgroup label="International Destinations (Export Freight Quote)">
                      {INTERNATIONAL_COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {showCurrencySuggestion && suggestedCurrency && (
                  <div className="p-3.5 rounded-xl bg-[#EDF5F0] border border-[#C6E2CE] flex flex-wrap items-center justify-between gap-2.5 text-xs text-[#173F32]">
                    <span>
                      Shipping to <strong>{customer.countryName}</strong>? You can switch display &amp; checkout currency to{' '}
                      <strong>{suggestedCurrency}</strong> (optional — never forced).
                    </span>
                    <button
                      type="button"
                      onClick={() => setRegionByCurrency(suggestedCurrency)}
                      className="px-3 py-1.5 rounded-lg bg-[#173F32] text-white text-[11px] font-semibold hover:bg-[#102B24] cursor-pointer shrink-0"
                    >
                      Switch to {suggestedCurrency}
                    </button>
                  </div>
                )}

                {/* PIN Code, State, City row first for fast Indian mobile checkout */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label htmlFor="chk-pin" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      {addressRule.postalLabel} {addressRule.postalRequired ? '*' : '(Optional)'}
                    </label>
                    <input
                      id="chk-pin"
                      type="text"
                      inputMode={isIndia ? 'numeric' : 'text'}
                      maxLength={isIndia ? 6 : 16}
                      autoComplete="postal-code"
                      value={customer.postalCode}
                      onChange={(e) =>
                        updateField(
                          'postalCode',
                          isIndia ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value,
                        )
                      }
                      placeholder={addressRule.postalPlaceholder}
                      className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                        errors.postalCode ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                      }`}
                    />
                    {errors.postalCode && (
                      <p className="text-xs text-[#9E2A2B] mt-1">{errors.postalCode}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="chk-city" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      City / Town *
                    </label>
                    <input
                      id="chk-city"
                      type="text"
                      autoComplete="address-level2"
                      value={customer.city}
                      onChange={(e) => updateField('city', e.target.value)}
                      placeholder={isIndia ? 'e.g., Mumbai' : 'City or town'}
                      className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                        errors.city ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                      }`}
                    />
                    {errors.city && <p className="text-xs text-[#9E2A2B] mt-1">{errors.city}</p>}
                  </div>

                  <div>
                    <label htmlFor="chk-state" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      {addressRule.stateLabel} *
                    </label>
                    {isIndia ? (
                      <select
                        id="chk-state"
                        value={customer.state}
                        onChange={(e) => updateField('state', e.target.value)}
                        className={`w-full h-11 px-3 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none cursor-pointer ${
                          errors.state ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                        }`}
                      >
                        {INDIAN_STATES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="chk-state"
                        type="text"
                        value={customer.state}
                        onChange={(e) => updateField('state', e.target.value)}
                        placeholder={addressRule.stateLabel}
                        className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                          errors.state ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                        }`}
                      />
                    )}
                    {errors.state && <p className="text-xs text-[#9E2A2B] mt-1">{errors.state}</p>}
                  </div>
                </div>

                <div>
                  <label htmlFor="chk-house" className="block text-xs font-semibold text-[#252821] mb-1.5">
                    House / Flat / Building Number *
                  </label>
                  <input
                    id="chk-house"
                    type="text"
                    autoComplete="address-line1"
                    value={customer.houseBuilding || ''}
                    onChange={(e) => updateField('houseBuilding', e.target.value)}
                    placeholder="Flat 4B, Shree Krishna Heights / Shop No. 12"
                    className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                      errors.houseBuilding ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                    }`}
                  />
                  {errors.houseBuilding && (
                    <p className="text-xs text-[#9E2A2B] mt-1">{errors.houseBuilding}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="chk-street" className="block text-xs font-semibold text-[#252821] mb-1.5">
                    Street / Road / Area / Colony *
                  </label>
                  <input
                    id="chk-street"
                    type="text"
                    autoComplete="address-line2"
                    value={customer.streetArea || ''}
                    onChange={(e) => updateField('streetArea', e.target.value)}
                    placeholder="MG Road, Andheri West"
                    className={`w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border text-sm text-[#141914] focus:bg-white focus:outline-none ${
                      errors.streetArea ? 'border-[#9E2A2B]' : 'border-[#D4CBB8] focus:border-[#173F32]'
                    }`}
                  />
                  {errors.streetArea && (
                    <p className="text-xs text-[#9E2A2B] mt-1">{errors.streetArea}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="chk-landmark" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      Landmark (Optional)
                    </label>
                    <input
                      id="chk-landmark"
                      type="text"
                      value={customer.landmark || ''}
                      onChange={(e) => updateField('landmark', e.target.value)}
                      placeholder="Near railway station, temple, or school"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="chk-instructions" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      Delivery Instructions (Optional)
                    </label>
                    <input
                      id="chk-instructions"
                      type="text"
                      value={customer.deliveryInstructions || ''}
                      onChange={(e) => updateField('deliveryInstructions', e.target.value)}
                      placeholder="Call on arrival, shop hours, gate code"
                      className="w-full h-11 px-3.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Optional Separate Billing Address */}
                <div className="pt-2 border-t border-[#EAE2D3] space-y-3">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#252821] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={billingSameAsShipping}
                      onChange={(e) => setBillingSameAsShipping(e.target.checked)}
                      className="accent-[#173F32]"
                    />
                    <span>Billing address is the same as delivery address</span>
                  </label>

                  {!billingSameAsShipping && (
                    <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#DED6C6] space-y-3">
                      <p className="text-xs font-bold uppercase tracking-wider text-[#252821]">
                        Billing Address
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="chk-bill-name" className="block text-xs font-semibold text-[#252821] mb-1">
                            Billing Full Name / Company *
                          </label>
                          <input
                            id="chk-bill-name"
                            type="text"
                            value={billingAddress.fullName}
                            onChange={(e) =>
                              setBillingAddress((prev) => ({ ...prev, fullName: e.target.value }))
                            }
                            className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                          />
                          {errors.billingFullName && (
                            <p className="text-xs text-[#9E2A2B] mt-1">{errors.billingFullName}</p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="chk-bill-country" className="block text-xs font-semibold text-[#252821] mb-1">
                            Billing Country *
                          </label>
                          <select
                            id="chk-bill-country"
                            value={billingAddress.countryCode}
                            onChange={(e) => {
                              const code = e.target.value;
                              const name =
                                code === 'IN'
                                  ? 'India'
                                  : INTERNATIONAL_COUNTRIES.find((c) => c.code === code)?.name ||
                                    'International';
                              setBillingAddress((prev) => ({
                                ...prev,
                                countryCode: code,
                                countryName: name,
                              }));
                            }}
                            className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                          >
                            <option value="IN">India</option>
                            {INTERNATIONAL_COUNTRIES.map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div>
                        <label htmlFor="chk-bill-line1" className="block text-xs font-semibold text-[#252821] mb-1">
                          Billing Street Address *
                        </label>
                        <input
                          id="chk-bill-line1"
                          type="text"
                          value={billingAddress.addressLine1}
                          onChange={(e) =>
                            setBillingAddress((prev) => ({ ...prev, addressLine1: e.target.value }))
                          }
                          className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                        />
                        {errors.billingAddressLine1 && (
                          <p className="text-xs text-[#9E2A2B] mt-1">{errors.billingAddressLine1}</p>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor="chk-bill-city" className="block text-xs font-semibold text-[#252821] mb-1">
                            City *
                          </label>
                          <input
                            id="chk-bill-city"
                            type="text"
                            value={billingAddress.city}
                            onChange={(e) =>
                              setBillingAddress((prev) => ({ ...prev, city: e.target.value }))
                            }
                            className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                          />
                          {errors.billingCity && (
                            <p className="text-xs text-[#9E2A2B] mt-1">{errors.billingCity}</p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="chk-bill-state" className="block text-xs font-semibold text-[#252821] mb-1">
                            State / Province
                          </label>
                          <input
                            id="chk-bill-state"
                            type="text"
                            value={billingAddress.state}
                            onChange={(e) =>
                              setBillingAddress((prev) => ({ ...prev, state: e.target.value }))
                            }
                            className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label htmlFor="chk-bill-pin" className="block text-xs font-semibold text-[#252821] mb-1">
                            Postal Code
                          </label>
                          <input
                            id="chk-bill-pin"
                            type="text"
                            value={billingAddress.postalCode}
                            onChange={(e) =>
                              setBillingAddress((prev) => ({ ...prev, postalCode: e.target.value }))
                            }
                            className="w-full h-10 px-3 rounded-lg bg-white border border-[#D4CBB8] text-sm focus:border-[#173F32] focus:outline-none"
                          />
                          {errors.billingPostalCode && (
                            <p className="text-xs text-[#9E2A2B] mt-1">{errors.billingPostalCode}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-[#252821] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={saveAddressForFuture}
                    onChange={(e) => setSaveAddressForFuture(e.target.checked)}
                    className="accent-[#173F32]"
                  />
                  <span>Save this address on this browser for faster checkout next time</span>
                </label>

                <div className="pt-3 hidden md:flex items-center justify-between gap-4">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="px-5 py-2.5 border border-[#DED6C6] rounded-lg text-xs font-semibold text-[#252821] hover:border-[#173F32] cursor-pointer"
                  >
                    Back
                  </button>
                  <TactileButton
                    type="submit"
                    className="inline-flex items-center gap-2 px-7 py-3 bg-[#173F32] text-white text-xs font-semibold rounded-lg hover:bg-[#102B24] transition-colors cursor-pointer"
                  >
                    <span>Review Order &amp; Payment</span>
                    <ArrowRight className="w-4 h-4" />
                  </TactileButton>
                </div>
              </form>
            )}

            {/* STEP 3: ADDRESS REVIEW, SHIPPING, HONEST PAYMENT METHOD & PLACE ORDER */}
            {step === 3 && (
              <div className="space-y-6">
                <div className="pb-3.5 border-b border-[#DED6C6]">
                  <h2 className="font-serif text-2xl font-semibold text-[#252821]">
                    Review &amp; Place Order
                  </h2>
                  <p className="text-xs text-[#4A5248] mt-1">
                    Verify your delivery address, shipping option, and payment method before placing your order.
                  </p>
                </div>

                {/* Delivery Address Review Card with Edit button */}
                <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#DED6C6] flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <MapPin className="w-4 h-4 text-[#173F32] shrink-0 mt-0.5" />
                    <div className="text-xs text-[#262D25] space-y-0.5">
                      <p className="font-bold text-[#141914] text-sm">{customer.fullName}</p>
                      <p>
                        {customer.houseBuilding}
                        {customer.streetArea ? `, ${customer.streetArea}` : ''}
                      </p>
                      {customer.landmark && <p>Landmark: {customer.landmark}</p>}
                      <p>
                        {customer.city}, {customer.state} — {customer.postalCode}, {customer.countryName}
                      </p>
                      <p className="text-[#4A5248] pt-0.5">
                        Phone: <strong className="text-[#141914]">{customer.phone}</strong>
                        {customer.email ? ` · ${customer.email}` : ''}
                      </p>
                      {customer.deliveryInstructions && (
                        <p className="text-[#4A5248]">Note: {customer.deliveryInstructions}</p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#D4CBB8] bg-white text-xs font-semibold text-[#173F32] hover:border-[#173F32] shrink-0 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                </div>

                {/* Shipping Method Selection (No fabricated delivery dates) */}
                {isIndia ? (
                  <div className="space-y-2.5">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#252821]">
                      Domestic Shipping Option
                    </p>

                    <label className="flex items-start justify-between gap-3 p-4 rounded-xl border border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white">
                      <div className="flex items-start gap-3">
                        <input
                          type="radio"
                          name="shipping-method"
                          checked={shippingMethod === 'domestic_standard'}
                          onChange={() => setShippingMethod('domestic_standard')}
                          className="mt-1 accent-[#173F32]"
                        />
                        <div>
                          <span className="block text-sm font-semibold text-[#141914]">
                            Standard Domestic Courier (India)
                          </span>
                          <span className="block text-xs text-[#4A5248] mt-0.5">
                            Free on orders above {formatPrice(BUSINESS_CONFIG.domesticShipping.freeThresholdINR)}. Dispatch timeline confirmed upon packing.
                          </span>
                        </div>
                      </div>
                      <span className="text-sm font-semibold text-[#141914] tabular-nums shrink-0">
                        {displaySubtotalINR >= BUSINESS_CONFIG.domesticShipping.freeThresholdINR
                          ? 'Free'
                          : formatPrice(BUSINESS_CONFIG.domesticShipping.standardRateINR)}
                      </span>
                    </label>

                    <label className="flex items-start justify-between gap-3 p-4 rounded-xl border border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white">
                      <div className="flex items-start gap-3">
                        <input
                          type="radio"
                          name="shipping-method"
                          checked={shippingMethod === 'domestic_express'}
                          onChange={() => setShippingMethod('domestic_express')}
                          className="mt-1 accent-[#173F32]"
                        />
                        <div>
                          <span className="block text-sm font-semibold text-[#141914]">
                            Priority Express Parcel (India)
                          </span>
                          <span className="block text-xs text-[#4A5248] mt-0.5">
                            Priority warehouse handling and express courier dispatch.
                          </span>
                        </div>
                      </div>
                      <span className="text-sm font-semibold text-[#141914] tabular-nums shrink-0">
                        {formatPrice(BUSINESS_CONFIG.domesticShipping.expressRateINR)}
                      </span>
                    </label>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-[#6B4C1A] shrink-0 mt-0.5" />
                    <div className="text-xs text-[#262D25] leading-relaxed">
                      <p className="font-bold text-[#141914] text-sm">
                        International Export Order ({customer.countryName})
                      </p>
                      <p className="mt-1">
                        International freight is quoted separately based on actual carton weight and destination port. Submitting logs your order reference with payment status pending export proforma invoice.
                      </p>
                    </div>
                  </div>
                )}

                {/* Honest Payment Method Section */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#252821]">
                      Payment Method
                    </p>
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#173F32]">
                      <Lock className="w-3 h-3" />
                      <span>Server-Verified Total</span>
                    </span>
                  </div>

                  {isIndia ? (
                    <div className="space-y-2.5">
                      {/* Cash on Delivery Option */}
                      <label
                        className={`flex items-start justify-between gap-3 p-4 rounded-xl border transition-colors ${
                          codAvailable
                            ? 'border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white'
                            : 'border-[#E5DDD0] bg-[#F6F3EC] opacity-75 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="radio"
                            name="payment-method"
                            disabled={!codAvailable}
                            checked={selectedPaymentMethod === 'cod' && codAvailable}
                            onChange={() => setSelectedPaymentMethod('cod')}
                            className="mt-1 accent-[#173F32]"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Banknote className="w-4 h-4 text-[#173F32]" />
                              <span className="text-sm font-semibold text-[#141914]">
                                Cash on Delivery (COD)
                              </span>
                              {codAvailable && (
                                <span className="px-2 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10.5px] font-bold">
                                  Available
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#4A5248] mt-1">
                              {codAvailable
                                ? 'Pay in cash or UPI upon delivery. Payment status stays Pending until collected.'
                                : paymentAvailability?.codUnavailableReason ||
                                  'Cash on Delivery is unavailable for this order.'}
                            </p>
                          </div>
                        </div>
                      </label>

                      {/* Online Payment Option (Honest Status) */}
                      <label
                        className={`flex items-start justify-between gap-3 p-4 rounded-xl border transition-colors ${
                          onlineConfigured
                            ? 'border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white'
                            : 'border-[#E5DDD0] bg-[#F6F3EC] opacity-80 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="radio"
                            name="payment-method"
                            disabled={!onlineConfigured}
                            checked={selectedPaymentMethod === 'upi' && onlineConfigured}
                            onChange={() => setSelectedPaymentMethod('upi')}
                            className="mt-1 accent-[#173F32]"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <CreditCard className="w-4 h-4 text-[#173F32]" />
                              <span className="text-sm font-semibold text-[#141914]">
                                Online Payment (UPI / Cards / Net Banking)
                              </span>
                              {onlineConfigured ? (
                                <span className="px-2 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10.5px] font-bold">
                                  Live
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-[#FAF4E8] border border-[#E5D4B3] text-[#7A591C] text-[10.5px] font-bold">
                                  Payment Setup Pending
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#4A5248] mt-1">
                              {onlineConfigured
                                ? 'Pay securely via our configured live payment gateway.'
                                : 'Live online payment gateway activation (Razorpay) is scheduled for the upcoming payments phase. Use Cash on Delivery for immediate guest ordering.'}
                            </p>
                          </div>
                        </div>
                      </label>

                      {!codAvailable && !onlineConfigured && (
                        <div className="p-4 rounded-xl bg-[#FAF4E8] border border-[#E5D4B3] text-xs text-[#6B4C1A] space-y-1.5">
                          <p className="font-bold text-[#141914]">Checkout Payment Setup Pending</p>
                          <p>
                            Neither Cash on Delivery nor a live online payment gateway is available for this order total. Contact MK Traders directly on{' '}
                            <a
                              href={`tel:${businessSettings.phoneNumber.replace(/[^+\d]/g, '')}`}
                              className="font-bold text-[#173F32] underline"
                            >
                              {businessSettings.phoneNumber}
                            </a>{' '}
                            or via our wholesale desk to complete your order.
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {/* International Card Payment (Razorpay Multi-Currency 3DS2) */}
                      {intlCaps?.cardsViaRazorpay && (
                        <label className="flex items-start justify-between gap-3 p-4 rounded-xl border border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white">
                          <div className="flex items-start gap-3">
                            <input
                              type="radio"
                              name="payment-method"
                              checked={selectedPaymentMethod === 'international_card'}
                              onChange={() => setSelectedPaymentMethod('international_card')}
                              className="mt-1 accent-[#173F32]"
                            />
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <CreditCard className="w-4 h-4 text-[#173F32]" />
                                <span className="text-sm font-semibold text-[#141914]">
                                  International Debit / Credit Card ({intlCaps.enabledCardNetworks?.join(' / ') || 'Visa / Mastercard'})
                                </span>
                                <span className="px-2 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10.5px] font-bold">
                                  {region.currency}
                                </span>
                              </div>
                              <p className="text-xs text-[#4A5248] mt-1">
                                Pay securely in {region.currency} with 3D Secure 2 (3DS2) verification via Razorpay International. Server locks your final currency and amount on the next screen.
                              </p>
                            </div>
                          </div>
                        </label>
                      )}

                      {/* PayPal International Checkout */}
                      {intlCaps?.paypal && (() => {
                        const paypalSupportedForCurr =
                          !intlCaps.paypalCurrencies?.length ||
                          intlCaps.paypalCurrencies.includes(region.currency);
                        return (
                          <label
                            className={`flex items-start justify-between gap-3 p-4 rounded-xl border ${
                              paypalSupportedForCurr
                                ? 'border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white'
                                : 'border-[#E5DDD0] bg-[#F6F3EC] opacity-75 cursor-not-allowed'
                            }`}
                          >
                            <div className="flex items-start gap-3">
                              <input
                                type="radio"
                                name="payment-method"
                                disabled={!paypalSupportedForCurr}
                                checked={selectedPaymentMethod === 'paypal' && paypalSupportedForCurr}
                                onChange={() => setSelectedPaymentMethod('paypal')}
                                className="mt-1 accent-[#173F32]"
                              />
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <CreditCard className="w-4 h-4 text-[#173F32]" />
                                  <span className="text-sm font-semibold text-[#141914]">
                                    PayPal
                                  </span>
                                  <span className="px-2 py-0.5 rounded bg-[#EFF7F1] border border-[#C6E2CE] text-[#173F32] text-[10.5px] font-bold">
                                    {region.currency}
                                  </span>
                                </div>
                                <p className="text-xs text-[#4A5248] mt-1">
                                  {paypalSupportedForCurr
                                    ? `Pay via PayPal balance or linked international cards in ${region.currency}.`
                                    : `PayPal does not process ${region.currency}. Switch your currency selector to ${intlCaps.paypalCurrencies?.join(', ') || 'USD / EUR / GBP / SGD / AUD / CAD / JPY'} or pay by International Card.`}
                                </p>
                              </div>
                            </div>
                          </label>
                        );
                      })()}

                      {/* Export Proforma Invoice / SWIFT Wire Transfer (Always available for international buyers) */}
                      <label className="flex items-start justify-between gap-3 p-4 rounded-xl border border-[#DED6C6] bg-[#FAF8F3] cursor-pointer has-[:checked]:border-[#173F32] has-[:checked]:bg-white">
                        <div className="flex items-start gap-3">
                          <input
                            type="radio"
                            name="payment-method"
                            checked={selectedPaymentMethod === 'bank_transfer'}
                            onChange={() => setSelectedPaymentMethod('bank_transfer')}
                            className="mt-1 accent-[#173F32]"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Building2 className="w-4 h-4 text-[#173F32]" />
                              <span className="text-sm font-semibold text-[#141914]">
                                Export Proforma Invoice / SWIFT Wire Transfer
                              </span>
                              <span className="px-2 py-0.5 rounded bg-[#FAF4E8] border border-[#E5D4B3] text-[#7A591C] text-[10.5px] font-bold">
                                Manual Verification
                              </span>
                            </div>
                            <p className="text-xs text-[#4A5248] mt-1">
                              Your international order is logged with payment status Pending until MK Traders issues your confirmed export freight quote and verifies SWIFT wire settlement.
                            </p>
                          </div>
                        </div>
                      </label>

                      <p className="text-[11px] text-[#4A5248] px-1 leading-relaxed">
                        Cash on Delivery, UPI, and Indian Net Banking are only available for domestic India orders. Destination customs duties, import VAT/GST, and card-issuer FX charges are borne by the buyer unless stated on a confirmed proforma invoice.
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="chk-notes" className="block text-xs font-semibold text-[#252821] mb-1.5">
                    Order or Packaging Notes (Optional)
                  </label>
                  <textarea
                    id="chk-notes"
                    rows={2}
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="Packaging requests, wholesale notes, or preferred delivery timing..."
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none"
                  />
                </div>

                <div className="p-4 rounded-xl bg-[#FAF8F4] border border-[#DED6C6] space-y-3">
                  <p className="text-xs text-[#3C463F] leading-relaxed">
                    Your contact, billing, and delivery details are used strictly to verify pricing,
                    process your order, issue invoices, and coordinate delivery in accordance with
                    our{' '}
                    <Link href="/privacy-policy" className="text-[#173F32] font-semibold underline underline-offset-2">
                      Privacy Policy
                    </Link>
                    .
                  </p>

                  <label className="flex items-start gap-2.5 text-xs text-[#141914] cursor-pointer">
                    <input
                      id="checkout-accept-terms"
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      required
                      className="mt-0.5 rounded border-[#B8AE9A] text-[#173F32] focus:ring-[#173F32]"
                    />
                    <span className="leading-relaxed">
                      I agree to the{' '}
                      <Link href="/terms" className="text-[#173F32] font-semibold underline underline-offset-2">
                        Terms and Conditions
                      </Link>{' '}
                      and acknowledge the{' '}
                      <Link href="/privacy-policy" className="text-[#173F32] font-semibold underline underline-offset-2">
                        Privacy Policy
                      </Link>{' '}
                      (including{' '}
                      <Link href="/shipping-policy" className="text-[#173F32] hover:underline">
                        Shipping
                      </Link>{' '}
                      &amp;{' '}
                      <Link href="/returns-policy" className="text-[#173F32] hover:underline">
                        Returns
                      </Link>
                      ) for this order. <span className="text-[#9E2A2B] font-semibold">*</span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 text-xs text-[#3C463F] cursor-pointer">
                    <input
                      id="checkout-marketing-consent"
                      type="checkbox"
                      checked={marketingConsent}
                      onChange={(e) => setMarketingConsent(e.target.checked)}
                      className="mt-0.5 rounded border-[#B8AE9A] text-[#173F32] focus:ring-[#173F32]"
                    />
                    <span className="leading-relaxed">
                      I would like to receive promotional updates and offers from MK Traders.{' '}
                      <span className="text-[#6B746D]">(Optional)</span>
                    </span>
                  </label>
                </div>

                {!isAuthenticated && (
                  <TurnstileWidget
                    action="guest_checkout"
                    resetKey={turnstileResetKey}
                    onToken={setTurnstileToken}
                  />
                )}

                <div className="pt-4 border-t border-[#DED6C6] hidden md:flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="px-5 py-2.5 border border-[#DED6C6] rounded-lg text-xs font-semibold text-[#252821] hover:border-[#173F32] cursor-pointer"
                  >
                    Back to Address
                  </button>

                  <TactileButton
                    type="button"
                    disabled={isSubmitting || !canPlaceDirectOrder}
                    onClick={handlePlaceOrder}
                    className="inline-flex items-center gap-2 px-7 py-3.5 bg-[#173F32] text-white text-xs sm:text-sm font-semibold rounded-lg hover:bg-[#102B24] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{primaryActionLabel}</span>
                    {!isSubmitting && <ArrowRight className="w-4 h-4" />}
                  </TactileButton>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Authoritative Backend Order Summary */}
          <aside className="lg:col-span-5 bg-white border border-[#DED6C6] rounded-xl p-5 sm:p-7 space-y-5">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#DED6C6]">
              <div>
                <h2 className="font-serif text-2xl font-semibold text-[#252821]">
                  Order Summary
                </h2>
                {isDirectBuyNow && availableCartItems.length > 0 && (
                  <p className="text-[11px] text-[#4A5248] mt-0.5">
                    Buy Now order — your existing cart ({availableCartItems.length}{' '}
                    {availableCartItems.length === 1 ? 'item' : 'items'}) stays untouched.
                  </p>
                )}
              </div>
              {isDirectBuyNow && directCheckoutItem ? (
                <Link
                  href={`/product/${directCheckoutItem.productSlug}`}
                  className="text-xs font-semibold text-[#173F32] hover:underline shrink-0"
                >
                  Change
                </Link>
              ) : (
                <Link href="/cart" className="text-xs font-semibold text-[#173F32] hover:underline shrink-0">
                  Edit Cart
                </Link>
              )}
            </div>

            {quoteError && (
              <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#8F2424]">
                {quoteError}
              </div>
            )}

            <ul className="divide-y divide-[#EAE2D3] max-h-72 overflow-y-auto pr-1">
              {displayItems.map((item) => (
                <li key={`${item.productId}-${item.variantId}`} className="py-3 flex items-center gap-3 text-sm">
                  <div className="w-12 h-12 shrink-0 rounded-md bg-[#ECE4D5] border border-[#DED6C6] overflow-hidden">
                    <ResilientImage
                      src={item.imageSrc}
                      alt={item.imageAlt}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-[#141914] text-xs sm:text-sm truncate">
                      {item.productName}
                    </p>
                    <p className="text-[11px] text-[#4A5248]">
                      {item.variantLabel}
                      {item.selectedSize ? ` · Size ${item.selectedSize}` : ''}
                      {item.selectedColor ? ` · ${item.selectedColor}` : ''} · {formatPrice(item.unitPriceINR)} × {item.quantity}
                    </p>
                    {formatAttributesSnapshotEntries(item.attributesSnapshot).length > 0 && (
                      <p className="text-[10.5px] text-[#5B6158] mt-0.5 line-clamp-2">
                        {formatAttributesSnapshotEntries(item.attributesSnapshot)
                          .slice(0, 4)
                          .map((a) => `${a.label}: ${a.displayValue}`)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                  <span className="font-semibold text-[#141914] text-xs sm:text-sm tabular-nums shrink-0">
                    {formatPrice(item.unitPriceINR * item.quantity)}
                  </span>
                </li>
              ))}
            </ul>

            {/* Promo Code Input (shown when promo codes are enabled or one is active) */}
            {(isClientDemoPromosEnabled() || promoCode) && (
              <div className="pt-3 border-t border-[#DED6C6] space-y-2">
                {promoCode ? (
                  <div className="flex items-center justify-between px-3 py-2 bg-[#EFF7F1] border border-[#C6E2CE] rounded-lg text-xs">
                    <span className="font-semibold text-[#173F32]">Promo Applied: {promoCode}</span>
                    <button
                      type="button"
                      onClick={() => {
                        removePromoCode();
                        setPromoMsg(null);
                      }}
                      className="text-[#9E2A2B] font-semibold hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value)}
                      placeholder="Have a promo code?"
                      className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[#F8F6F1] border border-[#D4CBB8] text-xs focus:bg-white focus:border-[#173F32] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const res = applyPromoCode(promoInput);
                        setPromoMsg(res);
                        if (res.ok) setPromoInput('');
                      }}
                      className="px-3.5 h-9 border border-[#173F32] text-[#173F32] rounded-lg text-xs font-semibold hover:bg-[#173F32] hover:text-white transition-colors cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                )}
                {promoMsg && (
                  <p className={`text-[11px] ${promoMsg.ok ? 'text-[#173F32]' : 'text-[#9E2A2B]'}`}>
                    {promoMsg.message}
                  </p>
                )}
              </div>
            )}

            <dl className="space-y-2.5 text-sm pt-3 border-t border-[#DED6C6]">
              {displayVolumeSavingsINR > 0 && (
                <div className="flex justify-between text-[#173F32]">
                  <dt className="font-medium">Volume Tier Savings</dt>
                  <dd className="tabular-nums font-semibold">-{formatPrice(displayVolumeSavingsINR)}</dd>
                </div>
              )}

              <div className="flex justify-between">
                <dt className="text-[#262D25]">Subtotal</dt>
                <dd className="tabular-nums font-medium">{formatPrice(displaySubtotalINR)}</dd>
              </div>

              {displayDiscountINR > 0 && (
                <div className="flex justify-between text-[#173F32]">
                  <dt>Discount ({promoCode})</dt>
                  <dd className="tabular-nums font-medium">-{formatPrice(displayDiscountINR)}</dd>
                </div>
              )}

              <div className="flex justify-between">
                <dt className="text-[#262D25]">Shipping ({customer.countryName})</dt>
                <dd className="tabular-nums font-medium text-right">
                  {displayShippingINR === null ? (
                    <span className="text-xs text-[#6B4C1A]">Quoted Separately</span>
                  ) : displayShippingINR === 0 ? (
                    <span className="text-[#173F32] font-semibold">Free</span>
                  ) : (
                    formatPrice(displayShippingINR)
                  )}
                </dd>
              </div>

              {isIndia && displayTaxRate > 0 && (
                <div className="flex justify-between">
                  <dt className="text-[#262D25]">GST ({displayTaxRate}%)</dt>
                  <dd className="tabular-nums font-medium">{formatPrice(displayTaxINR)}</dd>
                </div>
              )}

              <div className="pt-3 border-t border-[#DED6C6] flex justify-between items-baseline">
                <dt className="font-bold text-[#141914]">Total Payable</dt>
                <dd className="text-right">
                  <span className="block text-xl sm:text-2xl font-bold text-[#141914] tabular-nums">
                    {quoteLoading
                      ? 'Verifying...'
                      : !isIndia &&
                        quote?.pricing.presentmentCurrency &&
                        quote.pricing.presentmentCurrency !== 'INR' &&
                        typeof quote.pricing.presentmentTotalSubunits === 'number'
                      ? formatCurrencyMinorUnits(
                          quote.pricing.presentmentTotalSubunits,
                          quote.pricing.presentmentCurrency,
                        )
                      : formatPrice(displayTotalINR)}
                  </span>
                  {!isIndia &&
                    quote?.pricing.presentmentCurrency &&
                    quote.pricing.presentmentCurrency !== 'INR' && (
                      <span className="block text-[11px] text-[#4A5248] mt-0.5">
                        Base INR {displayTotalINR.toLocaleString('en-IN')} ·{' '}
                        {quote.pricing.isIndicative
                          ? 'Indicative rate (locked at payment)'
                          : `Server FX (${quote.pricing.fxRateSource || 'live'})`}
                      </span>
                    )}
                </dd>
              </div>
            </dl>

            <div className="flex items-center gap-2 text-[11px] text-[#4A5248] pt-2 border-t border-[#EAE2D3]">
              <ShieldCheck className="w-4 h-4 text-[#173F32] shrink-0" />
              <span>
                {quoteLoading
                  ? 'Recalculating authoritative order totals on server...'
                  : 'All prices, taxes, FX conversions, and stock are verified on the server before order confirmation.'}
              </span>
            </div>
          </aside>
        </div>
      </section>

      {/* Mobile Sticky Bottom Action Bar (above 56px bottom nav) */}
      <div className="md:hidden fixed left-0 right-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-30 bg-white border-t border-[#DED6C6] px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] text-[#4A5248] font-medium">
              Step {step} of 3 · Total
            </p>
            <p className="text-base font-bold text-[#141914] tabular-nums leading-tight">
              {quoteLoading
                ? 'Verifying...'
                : !isIndia &&
                  quote?.pricing.presentmentCurrency &&
                  quote.pricing.presentmentCurrency !== 'INR' &&
                  typeof quote.pricing.presentmentTotalSubunits === 'number'
                ? formatCurrencyMinorUnits(
                    quote.pricing.presentmentTotalSubunits,
                    quote.pricing.presentmentCurrency,
                  )
                : formatPrice(displayTotalINR)}
            </p>
          </div>
          {step === 1 && (
            <button
              type="submit"
              form="checkout-step-1"
              className="px-4 py-3 bg-[#173F32] text-white text-xs font-bold rounded-lg hover:bg-[#102B24] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <span>Delivery Address</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
          {step === 2 && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="px-3 py-3 border border-[#DED6C6] text-[#141914] text-xs font-bold rounded-lg cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                form="checkout-step-2"
                className="px-4 py-3 bg-[#173F32] text-white text-xs font-bold rounded-lg hover:bg-[#102B24] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Review Order</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {step === 3 && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="px-3 py-3 border border-[#DED6C6] text-[#141914] text-xs font-bold rounded-lg cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                disabled={isSubmitting || !canPlaceDirectOrder}
                onClick={handlePlaceOrder}
                className="px-4 py-3 bg-[#173F32] text-white text-xs font-bold rounded-lg hover:bg-[#102B24] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isSubmitting ? 'Placing...' : isIndia ? 'Place Order' : 'Submit Quote'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
