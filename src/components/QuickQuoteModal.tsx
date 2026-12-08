'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { MessageCircle, Phone, X } from 'lucide-react';
import {
  INTERNATIONAL_COUNTRIES,
  buildTelHref,
  buildWhatsAppChatUrl,
} from '../config/business';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import { CATEGORIES } from '../data/categories';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { enquiryService, TradeEnquiryReceipt } from '../services/storeServices';
import { AnimatedSuccessMark, EASE_EDITORIAL, TactileButton } from './MotionPrimitives';
import { TurnstileWidget, isTurnstileClientConfigured } from './TurnstileWidget';

export function QuickQuoteModal() {
  const { quoteModal, closeQuoteModal, businessSettings } = useStore();
  const { accessToken, profile } = useAuth();
  const prefersReduced = useReducedMotion();

  const [buyerType, setBuyerType] = useState<'wholesale' | 'international'>('wholesale');
  const [businessName, setBusinessName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('India');
  const [category, setCategory] = useState('rice');
  const [quantity, setQuantity] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<TradeEnquiryReceipt | null>(null);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    if (quoteModal.isOpen) {
      setReceipt(null);
      setErrors({});
      setMarketingConsent(false);
      if (profile) {
        setContactName((prev) => prev || profile.fullName || '');
        setEmail((prev) => prev || profile.email || '');
        setPhone((prev) => prev || profile.phone || '');
        setBusinessName((prev) => prev || profile.companyName || '');
      }
      if (quoteModal.categorySlug) {
        setCategory(quoteModal.categorySlug);
      }
      if (quoteModal.productName) {
        setNotes(`Requesting bulk pricing and specifications for: ${quoteModal.productName}`);
      } else {
        setNotes('');
      }
      if (quoteModal.defaultType) {
        setBuyerType(quoteModal.defaultType);
        setCountry(quoteModal.defaultType === 'international' ? 'United Arab Emirates' : 'India');
      }
    }
  }, [quoteModal, profile]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};
    if (!businessName.trim()) nextErrors.businessName = 'Business or company name is required.';
    if (!contactName.trim()) nextErrors.contactName = 'Your full name is required.';
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = 'Please enter a valid business email.';
    }
    if (!phone.trim() || phone.trim().length < 7) {
      nextErrors.phone = 'Please enter a contact phone or WhatsApp number.';
    }
    if (!quantity.trim()) {
      nextErrors.quantity = 'Please enter an estimated quantity or volume.';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    if (isTurnstileClientConfigured() && !turnstileToken) {
      setErrors({ form: 'Please complete the human verification challenge before submitting.' });
      return;
    }

    setSubmitting(true);
    const res = await enquiryService.submitBulkEnquiry(
      {
        type: buyerType,
        name: contactName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        company: businessName.trim(),
        country,
        categoryInterest: category,
        productName: quoteModal.productName,
        estimatedQuantity: quantity.trim(),
        message: notes.trim() || `Quick quotation request for ${category} (${quantity.trim()}).`,
        turnstileToken,
        marketingConsent,
        policyVersion: LEGAL_POLICY_VERSION,
        consentSource: 'bulk_enquiry',
      },
      accessToken,
    );
    setSubmitting(false);

    if (!res.ok) {
      setTurnstileResetKey((k) => k + 1);
      setErrors({
        ...(res.fieldErrors || {}),
        form: res.error,
      });
      return;
    }

    setReceipt(res.receipt);
  };

  return (
    <AnimatePresence>
      {quoteModal.isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Request Bulk Quotation"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={closeQuoteModal}
            className="fixed inset-0 bg-[#102B24]/65 backdrop-blur-[2px]"
          />

          <motion.div
            initial={prefersReduced ? { opacity: 0 } : { x: '100%' }}
            animate={prefersReduced ? { opacity: 1 } : { x: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { x: '100%' }}
            transition={{ duration: 0.36, ease: EASE_EDITORIAL }}
            className="relative z-10 w-full max-w-lg h-full bg-[#F6F1E7] border-l border-[#DED6C6] flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="bg-[#102B24] text-[#F6F1E7] px-6 py-5 flex items-center justify-between border-b border-[#C4A46A]/25">
              <div>
                <p className="eyebrow-label text-[#F0D89B] mb-1">B2B Quotation Desk</p>
                <h2 className="font-serif text-2xl font-semibold text-white">
                  Request Bulk Quotation
                </h2>
              </div>
              <button
                type="button"
                onClick={closeQuoteModal}
                aria-label="Close quotation form"
                className="p-2 text-[#F8F5EE] hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6">
              {receipt ? (
                <div className="py-12 text-center space-y-5">
                  <AnimatedSuccessMark className="w-14 h-14 mx-auto" />
                  <div>
                    <p className="eyebrow-label text-[#6B4C1A] mb-1">Enquiry Logged</p>
                    <h3 className="font-serif text-3xl font-semibold text-[#252821]">
                      Reference #{receipt.referenceId}
                    </h3>
                  </div>
                  <p className="text-sm text-[#262D25] max-w-sm mx-auto leading-relaxed">
                    Thank you, <strong>{contactName}</strong>. Your bulk quotation request for{' '}
                    <strong>{businessName}</strong> has been recorded with volume{' '}
                    <strong>{quantity}</strong>. Our trade desk prepares tailored pricing and freight quotes directly.
                  </p>
                  <div className="pt-4 flex flex-col sm:flex-row gap-3 justify-center">
                    <TactileButton
                      type="button"
                      onClick={closeQuoteModal}
                      className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors cursor-pointer"
                    >
                      Continue Exploring
                    </TactileButton>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-4">
                  {errors.form && (
                    <div className="p-3 rounded-lg bg-[#FDF2F2] border border-[#F2C6C6] text-xs text-[#9E2A2B]">
                      {errors.form}
                    </div>
                  )}
                  {/* Trade Channel Toggle */}
                  <div className="grid grid-cols-2 gap-2 p-1 bg-[#ECE4D5] border border-[#DED6C6]">
                    <button
                      type="button"
                      onClick={() => {
                        setBuyerType('wholesale');
                        setCountry('India');
                      }}
                      className={`py-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                        buyerType === 'wholesale'
                          ? 'bg-[#173F32] text-white'
                          : 'text-[#252821] hover:text-[#173F32]'
                      }`}
                    >
                      Domestic Wholesale
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBuyerType('international');
                        if (country === 'India') setCountry('United Arab Emirates');
                      }}
                      className={`py-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                        buyerType === 'international'
                          ? 'bg-[#173F32] text-white'
                          : 'text-[#252821] hover:text-[#173F32]'
                      }`}
                    >
                      International Export
                    </button>
                  </div>

                  {quoteModal.productName && (
                    <div className="p-3.5 bg-white border border-[#DED6C6] text-xs">
                      <span className="text-[#262D25]">Selected Product: </span>
                      <strong className="text-[#252821]">{quoteModal.productName}</strong>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="qq-biz" className="block text-xs font-semibold text-[#252821] mb-1">
                        Business / Company Name *
                      </label>
                      <input
                        id="qq-biz"
                        type="text"
                        value={businessName}
                        onChange={(e) => setBusinessName(e.target.value)}
                        placeholder="Company or distributor"
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.businessName && (
                        <p className="text-xs text-red-700 mt-1">{errors.businessName}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="qq-name" className="block text-xs font-semibold text-[#252821] mb-1">
                        Contact Person *
                      </label>
                      <input
                        id="qq-name"
                        type="text"
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="Full name"
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.contactName && (
                        <p className="text-xs text-red-700 mt-1">{errors.contactName}</p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="qq-email" className="block text-xs font-semibold text-[#252821] mb-1">
                        Business Email *
                      </label>
                      <input
                        id="qq-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="procurement@company.com"
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.email && <p className="text-xs text-red-700 mt-1">{errors.email}</p>}
                    </div>

                    <div>
                      <label htmlFor="qq-phone" className="block text-xs font-semibold text-[#252821] mb-1">
                        Phone / WhatsApp *
                      </label>
                      <input
                        id="qq-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 / Country Code"
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.phone && <p className="text-xs text-red-700 mt-1">{errors.phone}</p>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="qq-cat" className="block text-xs font-semibold text-[#252821] mb-1">
                        Product Category
                      </label>
                      <select
                        id="qq-cat"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm cursor-pointer focus:border-[#173F32] focus:outline-none"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name}
                          </option>
                        ))}
                        <option value="multi">Multiple Categories</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="qq-country" className="block text-xs font-semibold text-[#252821] mb-1">
                        Destination Country
                      </label>
                      <select
                        id="qq-country"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm cursor-pointer focus:border-[#173F32] focus:outline-none"
                      >
                        <option value="India">India (Domestic)</option>
                        {INTERNATIONAL_COUNTRIES.map((c) => (
                          <option key={c.code} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="qq-qty" className="block text-xs font-semibold text-[#252821] mb-1">
                      Estimated Quantity / Volume *
                    </label>
                    <input
                      id="qq-qty"
                      type="text"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder="e.g., 500 kg, 10 MT, 200 cartons, or 1x20ft FCL"
                      className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                    />
                    {errors.quantity && (
                      <p className="text-xs text-red-700 mt-1">{errors.quantity}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="qq-notes" className="block text-xs font-semibold text-[#252821] mb-1">
                      Packaging, Grade &amp; Delivery Requirements
                    </label>
                    <textarea
                      id="qq-notes"
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Specify pack weight (e.g., 25 kg sacks / retail jars), private label needs, or target port..."
                      className="w-full px-3.5 py-2.5 bg-white border border-[#DED6C6] text-sm focus:border-[#173F32] focus:outline-none transition-colors"
                    />
                  </div>

                  <TurnstileWidget
                    action="quick_quote"
                    resetKey={turnstileResetKey}
                    onToken={setTurnstileToken}
                  />

                  <div className="space-y-2.5 pt-1">
                    <label className="flex items-start gap-2 text-xs text-[#3C463F] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={marketingConsent}
                        onChange={(e) => setMarketingConsent(e.target.checked)}
                        className="mt-0.5 rounded border-[#C4B89F] text-[#173F32] focus:ring-[#173F32]"
                      />
                      <span className="leading-relaxed">
                        I would like to receive promotional updates and offers from MK Traders.{' '}
                        <span className="text-[#6B746D]">(Optional)</span>
                      </span>
                    </label>

                    <p className="text-[11px] text-[#4A5248] leading-relaxed">
                      By submitting this request, you understand that we will use your details to
                      prepare and respond to your trade quotation in accordance with our{' '}
                      <Link
                        href="/privacy-policy"
                        onClick={closeQuoteModal}
                        className="text-[#173F32] font-semibold underline underline-offset-2"
                      >
                        Privacy Policy
                      </Link>
                      .
                    </p>
                  </div>

                  <TactileButton
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 px-6 bg-[#173F32] text-white text-sm font-semibold hover:bg-[#102B24] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {submitting ? 'Submitting Trade Enquiry...' : 'Submit Quotation Request'}
                  </TactileButton>

                  <div className="pt-3 border-t border-[#DED6C6] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <a
                      href={buildTelHref(businessSettings.phoneNumber)}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#173F32] hover:underline"
                    >
                      <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{businessSettings.phoneNumber}</span>
                    </a>
                    <a
                      href={buildWhatsAppChatUrl(
                        businessSettings.whatsappNumber,
                        quoteModal.productName
                          ? `Hello ${businessSettings.brandName}, I need a bulk quote for ${quoteModal.productName}.`
                          : `Hello ${businessSettings.brandName}, I need a bulk trade quotation.`,
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#25D366] hover:bg-[#1FB858] text-[#0B2214] font-bold"
                    >
                      <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Chat on WhatsApp</span>
                    </a>
                  </div>
                </form>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
