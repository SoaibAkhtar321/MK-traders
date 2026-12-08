'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  MessageCircle,
  Phone,
  Send,
} from 'lucide-react';
import { buildTelHref, buildWhatsAppEnquiryUrl } from '../config/business';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { enquiryService, type TradeEnquiryReceipt } from '../services/storeServices';
import type { Product } from '../types/store';
import { TurnstileWidget, isTurnstileClientConfigured } from './TurnstileWidget';

interface ProductBulkEnquiryCardProps {
  product: Product;
  variantSummary: string;
  sellingUnit: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ProductBulkEnquiryCard({
  product,
  variantSummary,
  sellingUnit,
}: ProductBulkEnquiryCardProps) {
  const { businessSettings, region, openQuoteModal } = useStore();
  const { profile, accessToken } = useAuth();

  const [requestedQuantity, setRequestedQuantity] = useState('');
  const [packagingRequirement, setPackagingRequirement] = useState('');
  const [customerName, setCustomerName] = useState(profile?.fullName || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [email, setEmail] = useState(profile?.email || '');
  const [message, setMessage] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<TradeEnquiryReceipt | null>(null);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    if (profile) {
      setCustomerName((prev) => prev || profile.fullName || '');
      setPhone((prev) => prev || profile.phone || '');
      setEmail((prev) => prev || profile.email || '');
    }
  }, [profile]);

  // Reset confirmation when navigating to a different product
  useEffect(() => {
    setReceipt(null);
    setFieldErrors({});
    setSubmitError('');
  }, [product.id]);

  const telHref = buildTelHref(businessSettings.phoneNumber);
  const whatsappVariantInfo = [
    variantSummary,
    requestedQuantity.trim() ? `Qty: ${requestedQuantity.trim()}` : '',
    packagingRequirement.trim() ? `Packaging: ${packagingRequirement.trim()}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
  const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://mktraders.in')
    .trim()
    .replace(/\/+$/, '');
  const productUrl = `${siteOrigin}/product/${product.slug}`;
  const whatsappHref = buildWhatsAppEnquiryUrl(
    businessSettings.whatsappNumber,
    product.name,
    {
      variantLabel: whatsappVariantInfo || undefined,
      productUrl,
    },
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    const nextErrors: Record<string, string> = {};

    const qtyClean = requestedQuantity.trim();
    const nameClean = customerName.trim();
    const phoneClean = phone.trim();
    const emailClean = email.trim();
    const phoneDigits = phoneClean.replace(/\D/g, '');

    if (!qtyClean) {
      nextErrors.requestedQuantity = 'Please enter your requested bulk quantity.';
    }
    if (nameClean.length < 2) {
      nextErrors.customerName = 'Please enter your full name.';
    }
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      nextErrors.phone = 'Enter a valid mobile or WhatsApp number (7–15 digits).';
    }
    if (emailClean && !EMAIL_REGEX.test(emailClean)) {
      nextErrors.email = 'Enter a valid email address or leave it optional.';
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    if (isTurnstileClientConfigured() && !turnstileToken) {
      setSubmitError('Please complete the human verification challenge before submitting.');
      return;
    }

    setSubmitting(true);
    const result = await enquiryService.submitBulkEnquiry(
      {
        type: region.isDomestic ? 'wholesale' : 'international',
        name: nameClean,
        phone: phoneClean,
        email: emailClean,
        country: region.isDomestic ? 'India' : region.countryName,
        categoryInterest: product.category,
        productId: product.id,
        productSlug: product.slug,
        productName: product.name,
        variantLabel: variantSummary,
        estimatedQuantity: qtyClean,
        packagingPreference: packagingRequirement.trim() || undefined,
        message:
          message.trim() ||
          `Bulk enquiry for ${product.name} (${variantSummary}) — Quantity: ${qtyClean}${
            packagingRequirement.trim() ? `, Packaging: ${packagingRequirement.trim()}` : ''
          }.`,
        turnstileToken,
        marketingConsent,
        policyVersion: LEGAL_POLICY_VERSION,
        consentSource: 'product_enquiry',
      },
      accessToken,
    );
    setSubmitting(false);

    if (!result.ok) {
      setTurnstileResetKey((k) => k + 1);
      if (result.fieldErrors) setFieldErrors(result.fieldErrors);
      setSubmitError(result.error);
      return;
    }

    setReceipt(result.receipt);
    setFieldErrors({});
  };

  return (
    <div
      id="bulk-enquiry"
      className="rounded-2xl bg-[#102B24] text-[#F6F1E7] border border-[#C4A46A]/35 p-5 sm:p-6 space-y-4"
    >
      <div className="space-y-1.5">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#F0D89B]">
          Wholesale &amp; Bulk Orders
        </p>
        <h2 className="font-serif text-xl sm:text-2xl font-semibold text-white">
          {businessSettings.bulkEnquiryHeading || 'Interested in Bulk Buying?'}
        </h2>
        <p className="text-xs sm:text-sm text-[#F2F7F3] leading-relaxed">
          {businessSettings.bulkEnquiryDescription}
        </p>
      </div>

      {/* Official MK Traders Trade Desk Contact Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#173F32] border border-[#C4A46A]/25 text-xs">
        <div>
          <span className="text-[#EAF1EC] block text-[11px]">
            Official {businessSettings.brandName} Trade Desk
          </span>
          <a
            href={telHref}
            className="font-bold text-white text-sm tracking-wide hover:text-[#F0D89B] transition-colors"
          >
            {businessSettings.phoneNumber}
          </a>
        </div>
        <span className="text-[11px] text-[#EAF1EC]">{businessSettings.businessHours}</span>
      </div>

      {/* Direct WhatsApp + Call Now Buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="h-11 px-4 rounded-xl bg-[#25D366] hover:bg-[#1FB858] text-[#0B2214] text-xs sm:text-sm font-bold transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <MessageCircle className="w-4 h-4 shrink-0" />
          <span>Chat on WhatsApp</span>
        </a>

        <a
          href={telHref}
          className="h-11 px-4 rounded-xl bg-[#C4A46A] hover:bg-[#D4B67D] text-[#102B24] text-xs sm:text-sm font-bold transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Phone className="w-4 h-4 shrink-0" />
          <span>Call Trade Desk</span>
        </a>
      </div>

      {/* Product-Linked Bulk Enquiry Form */}
      <div className="rounded-xl bg-white text-[#141914] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#EFEAE0]">
          <div>
            <h3 className="text-sm font-bold text-[#141914]">
              Submit Bulk Enquiry for This Product
            </h3>
            <p className="text-[11px] text-[#2E352D] mt-0.5">
              Linked to: <strong>{product.name}</strong> ({variantSummary})
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              openQuoteModal({
                productName: `${product.name} (${variantSummary})`,
                categorySlug: product.category,
                defaultType: 'international',
              })
            }
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#173F32] hover:underline cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Export / Container Quote</span>
          </button>
        </div>

        {receipt ? (
          <div className="p-4 rounded-xl bg-[#EFF7F1] border border-[#BFE0C9] space-y-3">
            <div className="flex items-start gap-2.5 text-[#173F32]">
              <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold">Bulk Enquiry Submitted</p>
                <p className="text-xs text-[#2E4A3B] mt-0.5">
                  Reference ID:{' '}
                  <code className="font-mono font-bold bg-white px-1.5 py-0.5 rounded">
                    {receipt.referenceId}
                  </code>
                </p>
              </div>
            </div>
            <p className="text-xs text-[#2E4A3B] leading-relaxed">
              Thank you, <strong>{customerName}</strong>. Our wholesale team has logged your request for{' '}
              <strong>{requestedQuantity}</strong> of <strong>{product.name}</strong> and will contact you on{' '}
              <strong>{phone}</strong>.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#25D366] text-[#0B2214] text-xs font-bold hover:bg-[#1FB858]"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Share on WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  setReceipt(null);
                  setRequestedQuantity('');
                  setPackagingRequirement('');
                  setMessage('');
                }}
                className="px-3.5 py-2 rounded-lg border border-[#173F32]/30 text-[#173F32] text-xs font-semibold hover:bg-white cursor-pointer"
              >
                Send Another Enquiry
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-3">
            {submitError && (
              <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="bulk-qty"
                  className="block text-xs font-semibold text-[#141914] mb-1"
                >
                  Requested Quantity *
                </label>
                <input
                  id="bulk-qty"
                  type="text"
                  required
                  value={requestedQuantity}
                  onChange={(e) => setRequestedQuantity(e.target.value)}
                  placeholder={`e.g. 50 ${sellingUnit}, 500 kg, 20 cartons`}
                  className="w-full h-10 px-3 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
                {fieldErrors.requestedQuantity && (
                  <p className="text-[11px] text-[#9E2A2B] mt-1">{fieldErrors.requestedQuantity}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="bulk-packaging"
                  className="block text-xs font-semibold text-[#141914] mb-1"
                >
                  Unit / Packaging Requirement
                </label>
                <input
                  id="bulk-packaging"
                  type="text"
                  value={packagingRequirement}
                  onChange={(e) => setPackagingRequirement(e.target.value)}
                  placeholder="e.g. 25 kg sacks, retail packs, private label"
                  className="w-full h-10 px-3 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="bulk-name"
                  className="block text-xs font-semibold text-[#141914] mb-1"
                >
                  Your Name *
                </label>
                <input
                  id="bulk-name"
                  type="text"
                  required
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Full name"
                  className="w-full h-10 px-3 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
                {fieldErrors.customerName && (
                  <p className="text-[11px] text-[#9E2A2B] mt-1">{fieldErrors.customerName}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="bulk-phone"
                  className="block text-xs font-semibold text-[#141914] mb-1"
                >
                  Phone / WhatsApp *
                </label>
                <input
                  id="bulk-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full h-10 px-3 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
                {fieldErrors.phone && (
                  <p className="text-[11px] text-[#9E2A2B] mt-1">{fieldErrors.phone}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="bulk-email"
                  className="block text-xs font-semibold text-[#141914] mb-1"
                >
                  Email (Optional)
                </label>
                <input
                  id="bulk-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="buyer@company.com"
                  className="w-full h-10 px-3 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
                {fieldErrors.email && (
                  <p className="text-[11px] text-[#9E2A2B] mt-1">{fieldErrors.email}</p>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="bulk-message"
                className="block text-xs font-semibold text-[#141914] mb-1"
              >
                Message / Delivery City or Port
              </label>
              <textarea
                id="bulk-message"
                rows={2}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Share your delivery city, target timeline, or custom grading needs..."
                className="w-full px-3 py-2 rounded-lg bg-[#FAF8F4] border border-[#D8D0C0] text-xs text-[#141914] focus:bg-white focus:border-[#173F32] focus:outline-none"
              />
            </div>

            <TurnstileWidget
              action="bulk_enquiry"
              resetKey={turnstileResetKey}
              onToken={setTurnstileToken}
            />

            <div className="space-y-2.5 pt-1">
              <label className="flex items-start gap-2 text-[11px] text-[#3C463F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={marketingConsent}
                  onChange={(e) => setMarketingConsent(e.target.checked)}
                  className="mt-0.5 rounded border-[#C4B89F] text-[#173F32] focus:ring-[#173F32]"
                />
                <span className="leading-relaxed">
                  I would like to receive promotional updates and seasonal bulk offers from MK Traders.{' '}
                  <span className="text-[#6B746D]">(Optional)</span>
                </span>
              </label>

              <p className="text-[11px] text-[#4A5248] leading-relaxed">
                By submitting this enquiry, you understand that we will use your details to respond
                to your wholesale request in accordance with our{' '}
                <Link
                  href="/privacy-policy"
                  className="text-[#173F32] font-semibold underline underline-offset-2"
                >
                  Privacy Policy
                </Link>
                .
              </p>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 rounded-xl bg-[#173F32] hover:bg-[#102B24] text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Submitting Bulk Enquiry...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4 text-[#F0D89B]" />
                  <span>Submit Bulk Enquiry</span>
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
