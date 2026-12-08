'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ExternalLink, Mail, MapPin, MessageSquare, Navigation, Phone } from 'lucide-react';
import {
  AnimatedSuccessMark,
  RevealBlock,
  TactileButton,
} from '../components/MotionPrimitives';
import { SeoHead } from '../components/SeoHead';
import {
  TurnstileWidget,
  isTurnstileClientConfigured,
} from '../components/TurnstileWidget';
import {
  BUSINESS_CONFIG,
  INTERNATIONAL_COUNTRIES,
  buildGoogleMapsDirectionsUrl,
  buildGoogleMapsEmbedUrl,
  buildGoogleMapsPlaceUrl,
  buildTelHref,
  buildWhatsAppChatUrl,
  resolveShowroomLocation,
} from '../config/business';
import { LEGAL_POLICY_VERSION } from '../config/legal';
import { sanitizeBusinessValue } from '../lib/seo';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { CATEGORIES } from '../data/categories';
import { useSearchParamUpdater } from '../lib/navigation';
import { enquiryService, TradeEnquiryReceipt } from '../services/storeServices';

type EnquiryTab = 'wholesale' | 'international' | 'general';

export function ContactPage() {
  const { businessSettings } = useStore();
  const { accessToken } = useAuth();
  const searchParams = useSearchParams();
  const setSearchParams = useSearchParamUpdater();
  const tabParam = searchParams?.get('tab') || searchParams?.get('type');
  const initialTab: EnquiryTab =
    tabParam === 'general' || tabParam === 'international' ? tabParam : 'wholesale';

  const [activeTab, setActiveTab] = useState<EnquiryTab>(initialTab);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [company, setCompany] = useState('');
  const [country, setCountry] = useState(
    initialTab === 'international' ? 'United Arab Emirates' : 'India'
  );
  const [destinationPort, setDestinationPort] = useState('');
  const [incoterms, setIncoterms] = useState('FOB India');
  const [categoryInterest, setCategoryInterest] = useState(
    searchParams?.get('category') || 'rice'
  );
  const [estimatedQuantity, setEstimatedQuantity] = useState('');
  const [packagingPreference, setPackagingPreference] = useState('Bulk Sacks / Master Cartons');
  const [message, setMessage] = useState(() => {
    const prod = searchParams?.get('product');
    return prod ? `Requesting quotation & supply details for: ${prod}\n` : '';
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<TradeEnquiryReceipt | null>(null);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);

  useEffect(() => {
    if (tabParam === 'wholesale' || tabParam === 'international' || tabParam === 'general') {
      setActiveTab(tabParam);
      if (tabParam === 'international' && country === 'India') {
        setCountry('United Arab Emirates');
      }
    }
  }, [tabParam, country]);

  const handleTabChange = (tab: EnquiryTab) => {
    setActiveTab(tab);
    setReceipt(null);
    setErrors({});
    setSubmitError('');
    const next = new URLSearchParams(searchParams?.toString() || '');
    next.set('tab', tab);
    setSearchParams(next);
    if (tab === 'international' && country === 'India') {
      setCountry('United Arab Emirates');
    } else if (tab !== 'international' && !country) {
      setCountry('India');
    }
  };

  const validate = () => {
    const nextErrors: Record<string, string> = {};
    if (!name.trim() || name.trim().length < 2) nextErrors.name = 'Please enter your full name.';
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = 'Please enter a valid email address.';
    }
    const phoneDigits = phone.replace(/\D/g, '');
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      nextErrors.phone = 'Please enter a valid phone or WhatsApp number (7–15 digits).';
    }
    if ((activeTab === 'wholesale' || activeTab === 'international') && !company.trim()) {
      nextErrors.company = 'Business or company name is required for trade enquiries.';
    }
    if ((activeTab === 'wholesale' || activeTab === 'international') && !estimatedQuantity.trim()) {
      nextErrors.estimatedQuantity = 'Please enter an estimated quantity or volume.';
    }
    if (activeTab === 'international' && !destinationPort.trim()) {
      nextErrors.destinationPort = 'Please specify a target destination port or city.';
    }
    if (!message.trim() || message.trim().length < 10) {
      nextErrors.message = 'Please describe your product or volume requirement (at least 10 characters).';
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    if (!validate()) return;
    if (isTurnstileClientConfigured() && !turnstileToken) {
      setSubmitError('Please complete the human verification challenge before submitting.');
      return;
    }
    setSubmitting(true);
    const res = await enquiryService.submitBulkEnquiry(
      {
        type: activeTab,
        name,
        email,
        phone,
        company: company || undefined,
        country: country || undefined,
        destinationPort: activeTab === 'international' ? destinationPort : undefined,
        incoterms: activeTab === 'international' ? incoterms : undefined,
        categoryInterest: activeTab !== 'general' ? categoryInterest : undefined,
        estimatedQuantity: activeTab !== 'general' ? estimatedQuantity : undefined,
        packagingPreference: activeTab !== 'general' ? packagingPreference : undefined,
        message,
        turnstileToken,
        marketingConsent,
        policyVersion: LEGAL_POLICY_VERSION,
        consentSource: activeTab === 'general' ? 'contact_form' : 'bulk_enquiry',
      },
      accessToken,
    );
    setSubmitting(false);
    if (!res.ok) {
      setTurnstileResetKey((k) => k + 1);
      if (res.fieldErrors) {
        const mapped: Record<string, string> = { ...res.fieldErrors };
        if (mapped.customerName && !mapped.name) mapped.name = mapped.customerName;
        if (mapped.requestedQuantity && !mapped.estimatedQuantity) {
          mapped.estimatedQuantity = mapped.requestedQuantity;
        }
        setErrors((prev) => ({ ...prev, ...mapped }));
      }
      setSubmitError(res.error || 'Could not submit your enquiry right now. Please try again.');
      return;
    }
    setReceipt(res.receipt);
  };

  const resetForm = () => {
    setReceipt(null);
    setName('');
    setEmail('');
    setPhone('');
    setCompany('');
    setDestinationPort('');
    setEstimatedQuantity('');
    setMessage('');
    setMarketingConsent(false);
    setErrors({});
    setSubmitError('');
  };

  return (
    <>
      <SeoHead
        title="Bulk Quotation & Trade Enquiries | MK Traders India"
        description="Request wholesale pricing or international export quotations from MK Traders for Indian rice, natural honey, spices and masala, and handcrafted brass utensils."
        path="/contact"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'Contact & Trade Desk', path: '/contact' },
        ]}
      />

      {/* Dark Evergreen Hero Banner */}
      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-14 lg:py-20">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-4 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">Contact &amp; Enquiries</span>
          </nav>

          <RevealBlock className="max-w-3xl">
            <p className="eyebrow-label text-[#F0D89B] mb-2">Trade &amp; Quotation Desk</p>
            <h1 className="font-serif text-4xl sm:text-5xl font-semibold text-white mb-4">
              Contact MK Traders
            </h1>
            <p className="text-sm sm:text-base text-[#F8F5EE] leading-relaxed">
              Submit a wholesale bulk enquiry for domestic Indian distribution, request an international FOB / CIF export quotation, or connect with our general trade desk.
            </p>
          </RevealBlock>
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-[#F6F1E7]">
        <div className="mk-container grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Interactive B2B Multi-Desk Form */}
          <div className="lg:col-span-8 bg-white border border-[#DED6C6]">
            <div className="grid grid-cols-1 sm:grid-cols-3 border-b border-[#DED6C6]" role="tablist">
              {(
                [
                  { id: 'wholesale', label: 'Wholesale & Bulk Enquiry' },
                  { id: 'international', label: 'International Export Desk' },
                  { id: 'general', label: 'General Contact' },
                ] as { id: EnquiryTab; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === t.id}
                  onClick={() => handleTabChange(t.id)}
                  className={`py-4 px-4 text-xs font-semibold text-center border-b-2 transition-colors cursor-pointer ${
                    activeTab === t.id
                      ? 'border-[#173F32] bg-[#F6F1E7] text-[#173F32]'
                      : 'border-transparent text-[#262D25] hover:text-[#252821]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="p-6 sm:p-8">
              {receipt ? (
                <div className="py-10 text-center space-y-5">
                  <AnimatedSuccessMark className="w-14 h-14 mx-auto" />
                  <div>
                    <p className="eyebrow-label text-[#6B4C1A] mb-1">Enquiry Recorded</p>
                    <h2 className="font-serif text-3xl font-semibold text-[#252821]">
                      Reference #{receipt.referenceId}
                    </h2>
                  </div>
                  <p className="text-sm text-[#262D25] max-w-md mx-auto leading-relaxed">
                    Your{' '}
                    {receipt.type === 'international'
                      ? 'international buyer export quotation request'
                      : receipt.type === 'wholesale'
                      ? 'wholesale bulk enquiry'
                      : 'message'}{' '}
                    has been received by the MK Traders trade desk. Quote reference alerts and follow-ups will be sent to your submitted email and phone number.
                  </p>
                  <div className="pt-4 flex flex-wrap justify-center gap-3">
                    <TactileButton
                      type="button"
                      onClick={resetForm}
                      className="px-6 py-3 bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                    >
                      Submit Another Enquiry
                    </TactileButton>
                    <Link
                      href="/shop"
                      className="px-6 py-3 border border-[#DED6C6] text-xs font-semibold text-[#252821] hover:border-[#173F32]"
                    >
                      Browse Product Range
                    </Link>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} noValidate className="space-y-5">
                  <div className="pb-4 border-b border-[#DED6C6]">
                    <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-[#252821]">
                      {activeTab === 'wholesale' && 'Wholesale & Bulk Quotation Form'}
                      {activeTab === 'international' && 'International Buyer & Export Enquiry'}
                      {activeTab === 'general' && 'General Trade Contact'}
                    </h2>
                    <p className="text-xs text-[#262D25] mt-1">
                      {activeTab === 'wholesale' &&
                        'For Indian wholesalers, distributors, supermarkets, catering kitchens, and corporate buyers.'}
                      {activeTab === 'international' &&
                        'For global importers requesting FOB / CIF pricing, packaging configurations, and freight estimates.'}
                      {activeTab === 'general' &&
                        'General questions regarding MK Traders products, packaging, or partnership opportunities.'}
                    </p>
                  </div>

                  {submitError && (
                    <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                      {submitError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="enq-company" className="block text-xs font-semibold text-[#252821] mb-1.5">
                        Business / Company Name {activeTab !== 'general' ? '*' : '(Optional)'}
                      </label>
                      <input
                        id="enq-company"
                        type="text"
                        value={company}
                        onChange={(e) => setCompany(e.target.value)}
                        placeholder="Company or distributor name"
                        className="w-full px-4 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.company && <p className="text-xs text-red-700 mt-1">{errors.company}</p>}
                    </div>

                    <div>
                      <label htmlFor="enq-name" className="block text-xs font-semibold text-[#252821] mb-1.5">
                        Buyer / Contact Name *
                      </label>
                      <input
                        id="enq-name"
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Full name"
                        className="w-full px-4 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.name && <p className="text-xs text-red-700 mt-1">{errors.name}</p>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="enq-email" className="block text-xs font-semibold text-[#252821] mb-1.5">
                        Email Address *
                      </label>
                      <input
                        id="enq-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="procurement@company.com"
                        className="w-full px-4 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.email && <p className="text-xs text-red-700 mt-1">{errors.email}</p>}
                    </div>

                    <div>
                      <label htmlFor="enq-phone" className="block text-xs font-semibold text-[#252821] mb-1.5">
                        Phone / WhatsApp *
                      </label>
                      <input
                        id="enq-phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 / Country Code"
                        className="w-full px-4 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                      />
                      {errors.phone && <p className="text-xs text-red-700 mt-1">{errors.phone}</p>}
                    </div>
                  </div>

                  {activeTab !== 'general' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-[#DED6C6]">
                      <div>
                        <label htmlFor="enq-cat" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Product Category
                        </label>
                        <select
                          id="enq-cat"
                          value={categoryInterest}
                          onChange={(e) => setCategoryInterest(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm cursor-pointer focus:bg-white focus:border-[#173F32] focus:outline-none"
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
                        <label htmlFor="enq-qty" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Estimated Quantity / Volume *
                        </label>
                        <input
                          id="enq-qty"
                          type="text"
                          value={estimatedQuantity}
                          onChange={(e) => setEstimatedQuantity(e.target.value)}
                          placeholder="e.g., 500 kg / 10 MT"
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                        />
                        {errors.estimatedQuantity && (
                          <p className="text-xs text-red-700 mt-1">{errors.estimatedQuantity}</p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="enq-pack" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Packaging Format
                        </label>
                        <select
                          id="enq-pack"
                          value={packagingPreference}
                          onChange={(e) => setPackagingPreference(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm cursor-pointer focus:bg-white focus:border-[#173F32] focus:outline-none"
                        >
                          <option>Bulk Sacks / Master Cartons</option>
                          <option>Retail Packs (100g – 5kg)</option>
                          <option>Private Label / Custom Packing</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {activeTab === 'international' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label htmlFor="enq-country" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Destination Country
                        </label>
                        <select
                          id="enq-country"
                          value={country}
                          onChange={(e) => setCountry(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm cursor-pointer focus:bg-white focus:border-[#173F32] focus:outline-none"
                        >
                          {INTERNATIONAL_COUNTRIES.map((c) => (
                            <option key={c.code} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="enq-port" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Destination Port / City *
                        </label>
                        <input
                          id="enq-port"
                          type="text"
                          value={destinationPort}
                          onChange={(e) => setDestinationPort(e.target.value)}
                          placeholder="e.g., Jebel Ali / Felixstowe"
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                        />
                        {errors.destinationPort && (
                          <p className="text-xs text-red-700 mt-1">{errors.destinationPort}</p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="enq-incoterms" className="block text-xs font-semibold text-[#252821] mb-1.5">
                          Preferred Trade Terms
                        </label>
                        <select
                          id="enq-incoterms"
                          value={incoterms}
                          onChange={(e) => setIncoterms(e.target.value)}
                          className="w-full px-3.5 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm cursor-pointer focus:bg-white focus:border-[#173F32] focus:outline-none"
                        >
                          <option>FOB India</option>
                          <option>CIF Destination Port</option>
                          <option>EXW (Ex-Works)</option>
                          <option>Air Cargo / Courier Quote</option>
                        </select>
                      </div>
                    </div>
                  )}

                  <div>
                    <label htmlFor="enq-msg" className="block text-xs font-semibold text-[#252821] mb-1.5">
                      Product Specifications &amp; Delivery Notes *
                    </label>
                    <textarea
                      id="enq-msg"
                      rows={4}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="Specify product varieties, pack sizes, target delivery schedule, or any compliance documentation required..."
                      className="w-full px-4 py-2.5 bg-[#F6F1E7] border border-[#DED6C6] text-sm focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
                    />
                    {errors.message && <p className="text-xs text-red-700 mt-1">{errors.message}</p>}
                  </div>

                  <TurnstileWidget
                    action="contact_enquiry"
                    resetKey={turnstileResetKey}
                    onToken={setTurnstileToken}
                  />

                  <div className="space-y-3 pt-1">
                    <label className="flex items-start gap-2.5 text-xs text-[#3C463F] cursor-pointer">
                      <input
                        id="contact-marketing-consent"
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

                    <p className="text-xs text-[#4A5248] leading-relaxed">
                      By submitting this form, you understand that we will use your contact and
                      enquiry details to respond to your request in accordance with our{' '}
                      <Link
                        href="/privacy-policy"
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
                    className="px-8 py-3.5 bg-[#173F32] text-white text-sm font-semibold hover:bg-[#102B24] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {submitting
                      ? 'Submitting Enquiry...'
                      : activeTab === 'international'
                      ? 'Submit International Export Enquiry'
                      : activeTab === 'wholesale'
                      ? 'Request Wholesale Quotation'
                      : 'Send Message'}
                  </TactileButton>
                </form>
              )}
            </div>
          </div>

          {/* Direct Contact Sidebar */}
          <aside className="lg:col-span-4 space-y-6">
            <div className="bg-[#102B24] text-[#F6F1E7] border border-[#C4A46A]/30 p-7 space-y-5">
              <div>
                <p className="eyebrow-label text-[#F0D89B] mb-1">Official Trade Contact</p>
                <h2 className="font-serif text-2xl font-semibold text-white">
                  Direct Trade Desk
                </h2>
              </div>

              <div className="space-y-4 text-sm">
                <div className="flex items-start gap-3">
                  <Mail className="w-4 h-4 text-[#F0D89B] shrink-0 mt-1" />
                  <div className="min-w-0">
                    <p className="text-xs text-[#EAF1EC]">Domestic Wholesale &amp; Sales</p>
                    <a
                      href={`mailto:${businessSettings.salesEmail}`}
                      className="font-medium text-white hover:text-[#F0D89B] transition-colors break-all inline-block"
                    >
                      {businessSettings.salesEmail}
                    </a>
                    <p className="text-xs text-[#EAF1EC] mt-2">International Export Desk</p>
                    <a
                      href={`mailto:${businessSettings.exportEmail}`}
                      className="font-medium text-white hover:text-[#F0D89B] transition-colors break-all inline-block"
                    >
                      {businessSettings.exportEmail}
                    </a>
                  </div>
                </div>

                <div className="flex items-start gap-3 pt-3 border-t border-[#F6F1E7]/12">
                  <Phone className="w-4 h-4 text-[#F0D89B] shrink-0 mt-1" />
                  <div>
                    <p className="text-xs text-[#EAF1EC]">Official Telephone (Click to Call)</p>
                    <a
                      href={buildTelHref(businessSettings.phoneNumber)}
                      className="font-medium text-white hover:text-[#F0D89B] transition-colors"
                    >
                      {businessSettings.phoneNumber}
                    </a>
                  </div>
                </div>

                <div className="flex items-start gap-3 pt-3 border-t border-[#F6F1E7]/12">
                  <MessageSquare className="w-4 h-4 text-[#F0D89B] shrink-0 mt-1" />
                  <div className="space-y-2">
                    <div>
                      <p className="text-xs text-[#EAF1EC]">WhatsApp Business Desk</p>
                      <a
                        href={buildTelHref(businessSettings.whatsappNumber)}
                        className="font-medium text-white hover:text-[#F0D89B] transition-colors"
                      >
                        {businessSettings.whatsappNumber}
                      </a>
                    </div>
                    <a
                      href={buildWhatsAppChatUrl(businessSettings.whatsappNumber)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#25D366] hover:bg-[#1FB858] text-[#0B2214] text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F0D89B]"
                    >
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Chat on WhatsApp</span>
                    </a>
                  </div>
                </div>

                <div className="flex items-start gap-3 pt-3 border-t border-[#F6F1E7]/12">
                  <MapPin className="w-4 h-4 text-[#F0D89B] shrink-0 mt-1" />
                  <div>
                    <p className="text-xs text-[#EAF1EC]">Registered Office</p>
                    <p className="text-[#F8F5EE] leading-relaxed">
                      {businessSettings.address}
                    </p>
                    <p className="text-xs text-[#EAF1EC] mt-2">
                      {businessSettings.businessHours}
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-[#F6F1E7]/12 space-y-1 text-xs">
                  <p className="text-[11px] uppercase tracking-[0.12em] text-[#F0D89B] font-semibold mb-1.5">
                    Verified Trade Registrations
                  </p>
                  <p className="text-[#F8F5EE] font-mono">
                    GSTIN: {BUSINESS_CONFIG.credentialsPlaceholders.gstin}
                  </p>
                  <p className="text-[#F8F5EE] font-mono">
                    IEC: {BUSINESS_CONFIG.credentialsPlaceholders.iec}
                  </p>
                  <p className="text-[#F8F5EE] font-mono">
                    Udyam: {BUSINESS_CONFIG.credentialsPlaceholders.msme}
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-white border border-[#DED6C6] p-6 text-xs text-[#262D25] leading-relaxed">
              <p className="font-semibold text-[#252821] mb-1.5">
                How International Quotations Work
              </p>
              <p>
                Specify your target destination port, product categories, and estimated volume. MK Traders responds with confirmed pricing, packing list specifications, and realistic freight timelines—never automated guesswork.
              </p>
            </div>
          </aside>
        </div>

        {/* Visit Our Showroom Section & Lazy-Loaded Google Maps Embed */}
        {(() => {
          const showroom = resolveShowroomLocation(businessSettings);
          const embedUrl = buildGoogleMapsEmbedUrl(showroom.latitude, showroom.longitude, 17);
          const directionsUrl = buildGoogleMapsDirectionsUrl(showroom.latitude, showroom.longitude);
          const placeUrl = buildGoogleMapsPlaceUrl(showroom.latitude, showroom.longitude);
          const verifiedAddress = sanitizeBusinessValue(businessSettings.address);
          const hours = sanitizeBusinessValue(businessSettings.businessHours);

          return (
            <section
              id="visit-showroom"
              aria-labelledby="visit-showroom-heading"
              className="mk-container mt-10 lg:mt-14"
            >
              <div className="bg-white border border-[#DED6C6] p-5 sm:p-8 lg:p-10 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
                <div className="lg:col-span-5 space-y-4 min-w-0">
                  <div>
                    <p className="eyebrow-label text-[#785926] mb-1">Showroom &amp; Location</p>
                    <h2
                      id="visit-showroom-heading"
                      className="font-serif text-3xl sm:text-4xl font-semibold text-[#252821]"
                    >
                      Visit our showroom
                    </h2>
                  </div>

                  <div className="space-y-2.5 text-sm text-[#262D25]">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-[#5B6158]">
                        Showroom Label
                      </p>
                      <p className="font-semibold text-[#141914] mt-0.5">{showroom.label}</p>
                    </div>

                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-[#5B6158]">
                        Verified Coordinates
                      </p>
                      <p className="font-mono text-xs sm:text-sm text-[#141914] mt-0.5 tabular-nums">
                        {showroom.latText}, {showroom.lngText}
                      </p>
                    </div>

                    {verifiedAddress && (
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-[#5B6158]">
                          Registered Office Address
                        </p>
                        <p className="text-sm text-[#262D25] leading-relaxed mt-0.5">
                          {verifiedAddress}
                        </p>
                      </div>
                    )}

                    {hours && (
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-[#5B6158]">
                          Visiting &amp; Trade Hours
                        </p>
                        <p className="text-sm text-[#262D25] mt-0.5">{hours}</p>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 flex flex-wrap gap-2.5">
                    <a
                      href={directionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#173F32] hover:bg-[#102B24] text-white text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173F32]"
                    >
                      <Navigation className="w-4 h-4 text-[#F0D89B] shrink-0" aria-hidden="true" />
                      <span>Get directions</span>
                    </a>

                    <a
                      href={placeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-[#173F32] bg-white hover:bg-[#EDF3EF] text-[#173F32] text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173F32]"
                    >
                      <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Open in Google Maps</span>
                    </a>
                  </div>

                  <div className="pt-3 border-t border-[#ECE6DA] flex flex-wrap items-center gap-3 text-xs">
                    <a
                      href={buildTelHref(businessSettings.phoneNumber)}
                      className="inline-flex items-center gap-1.5 font-semibold text-[#173F32] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173F32]"
                    >
                      <Phone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Call {businessSettings.phoneNumber}</span>
                    </a>
                    <a
                      href={buildWhatsAppChatUrl(businessSettings.whatsappNumber)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-semibold text-[#173F32] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173F32]"
                    >
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Chat on WhatsApp</span>
                    </a>
                  </div>
                </div>

                <div className="lg:col-span-7 min-w-0">
                  <div className="w-full h-[260px] sm:h-[340px] lg:h-[380px] rounded-xl overflow-hidden border border-[#DED6C6] bg-[#F2ECE0]">
                    <iframe
                      title={`${showroom.label} Location Map`}
                      src={embedUrl}
                      loading="lazy"
                      referrerPolicy="no-referrer-when-downgrade"
                      className="w-full h-full border-0"
                    />
                  </div>
                </div>
              </div>
            </section>
          );
        })()}
      </section>
    </>
  );
}
