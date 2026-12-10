'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronDown, HelpCircle, MessageSquare, PhoneCall } from 'lucide-react';
import { buildTelHref, buildWhatsAppChatUrl } from '../config/business';
import { useStore } from '../context/StoreContext';

interface HomepageFaqEntry {
  id: string;
  question: string;
  answer: string;
  link?: { label: string; href: string };
}

export function HomepageFaqSection() {
  const { businessSettings } = useStore();
  const [openId, setOpenId] = useState<string>('moq');

  const phoneDisplay = businessSettings.phoneNumber;
  const emailDisplay = businessSettings.salesEmail;
  const hoursDisplay = businessSettings.businessHours;

  const faqItems: HomepageFaqEntry[] = [
    {
      id: 'moq',
      question: 'What are the Minimum Order Quantities (MOQ)?',
      answer:
        'There is no high minimum for household orders — individual retail packs across Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware can be ordered directly online starting from a single pack or unit. For wholesale bags, bulk containers, and export consignments, minimum trade quantities depend on the product category and packaging format.',
      link: { label: 'Shop All Products', href: '/shop' },
    },
    {
      id: 'bulk-wholesale',
      question: 'How do bulk and wholesale orders work?',
      answer:
        'Retailers, wholesalers, caterers, contractors, and institutional buyers can purchase larger pack sizes directly on the storefront or consolidate multiple categories into one commercial order. We provide trade-grade bulk packaging (such as 25 kg–50 kg bags, bulk honey containers, and contractor cartons) along with GST invoicing for registered B2B buyers.',
      link: { label: 'Bulk Orders Guide', href: '/bulk-orders' },
    },
    {
      id: 'international-shipping',
      question: 'Do you support international shipping and export orders?',
      answer:
        'Yes. MK Traders operates with registered IEC credentials and supplies overseas importers and diaspora trade buyers. We never auto-charge international freight without confirmed carrier tariffs — submit your destination country, port, products, and volume to receive an accurate air cargo or sea freight quote under EXW, FOB India, or CIF terms.',
      link: { label: 'Shipping & Export Policy', href: '/shipping-policy' },
    },
    {
      id: 'quotations',
      question: 'How can I request a commercial or custom quotation?',
      answer:
        'Send us your required items, pack sizes, estimated quantities, and delivery city or destination port through our Bulk Orders enquiry form, the bulk enquiry option on any product page, or directly via phone and WhatsApp. Our trade desk responds with current availability, volume pricing, and dispatch timelines.',
      link: { label: 'Request a Quote', href: '/bulk-orders' },
    },
    {
      id: 'payment-methods',
      question: 'Which payment methods are accepted at checkout?',
      answer:
        'Available payment options depend on your delivery region and active checkout configuration. Eligible domestic India orders support Cash on Delivery (up to the active COD limit shown at checkout) as well as enabled online payment methods (UPI, Cards, Netbanking). International and trade orders use enabled online gateways or verified Bank Transfer / Proforma Invoice settlement. MK Traders never stores raw card numbers, CVV codes, or UPI PINs.',
      link: { label: 'Terms & Payment Info', href: '/terms' },
    },
    {
      id: 'order-tracking',
      question: 'How do I track my order after placing it?',
      answer:
        'Signed-in customers can view real-time order status and history anytime in My Account. Guest shoppers can check their shipment on the Track Order page using their Order Number and the private guest tracking token displayed at order confirmation.',
      link: { label: 'Track an Order', href: '/track-order' },
    },
    {
      id: 'samples',
      question: 'Can bulk buyers order product samples before placing a wholesale order?',
      answer:
        'Yes. Commercial buyers evaluating our rice varieties, raw natural honey, spices, apparel fabrics, metalware, or gate hardware can start by ordering standard retail packs directly from the catalog or contacting our trade desk to confirm sample availability and dispatch charges before committing to a bulk lot.',
      link: { label: 'Contact Trade Desk', href: '/contact' },
    },
    {
      id: 'contact',
      question: 'How can I contact MK Traders directly?',
      answer: `Reach our team during business hours (${hoursDisplay}) by phone or WhatsApp at ${phoneDisplay}, by email at ${emailDisplay}, or through our Contact Us page. Our physical trading desk is located at Village Lalpur Kalan, Tehsil Tanda, District Rampur, Uttar Pradesh – 244927, India.`,
      link: { label: 'Contact Us', href: '/contact' },
    },
  ];

  const toggleItem = (id: string) => {
    setOpenId((prev) => (prev === id ? '' : id));
  };

  return (
    <section
      id="homepage-faq"
      aria-labelledby="homepage-faq-heading"
      className="bg-[#F2EDE3] border-t border-[#E0D8C8] py-12 sm:py-16"
    >
      <div className="mk-container">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* Left Column: Clear Section Header & Direct Support Card */}
          <div className="lg:col-span-4 space-y-5 lg:sticky lg:top-28">
            <div className="space-y-2.5">
              <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#6B4C1A]">
                <HelpCircle className="w-3.5 h-3.5 text-[#C4A46A]" aria-hidden="true" />
                <span>Frequently Asked Questions</span>
              </div>
              <h2
                id="homepage-faq-heading"
                className="font-serif text-2xl sm:text-3xl font-bold text-[#141914] leading-tight text-balance"
              >
                Answers for Retail Shoppers &amp; Wholesale Buyers
              </h2>
              <p className="text-xs sm:text-sm text-[#3A433A] leading-relaxed">
                Quick details on minimum order quantities, bulk quotations, international dispatch,
                payments, samples, and tracking your MK Traders orders.
              </p>
            </div>

            <div className="rounded-xl bg-[#102B24] text-white p-5 border border-[#1E4A3B] space-y-3.5">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[#F0D89B]">
                Need a custom quote or direct help?
              </p>
              <p className="text-xs text-[#DCE7E0] leading-relaxed">
                Speak directly with our Rampur trade desk for wholesale pack rates, export freight
                quotes, or product availability.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <a
                  href={buildTelHref(businessSettings.phoneNumber)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C4A46A] hover:bg-[#D4B67D] text-[#102B24] text-xs font-bold transition-colors"
                >
                  <PhoneCall className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Call Desk</span>
                </a>
                <a
                  href={buildWhatsAppChatUrl(
                    businessSettings.whatsappNumber,
                    'Hello MK Traders, I have a question regarding products and bulk ordering.',
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/20 text-white text-xs font-semibold transition-colors"
                >
                  <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>WhatsApp</span>
                </a>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href="/faq"
                className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#173F32] hover:text-[#102B24] underline underline-offset-4 decoration-[#C4A46A] transition-colors"
              >
                <span>View Full FAQ Library</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
              <span className="text-[#C7BEB0]" aria-hidden="true">
                ·
              </span>
              <Link
                href="/contact"
                className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#2E352D] hover:text-[#173F32] transition-colors"
              >
                <span>Contact Us</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* Right Column: Accessible Accordion */}
          <div className="lg:col-span-8">
            <div className="bg-white rounded-2xl border border-[#DFD7C8] divide-y divide-[#EDE7DC] shadow-sm overflow-hidden">
              {faqItems.map((item) => {
                const isOpen = openId === item.id;
                const buttonId = `homepage-faq-btn-${item.id}`;
                const panelId = `homepage-faq-panel-${item.id}`;

                return (
                  <div key={item.id} className="transition-colors">
                    <h3 className="m-0">
                      <button
                        type="button"
                        id={buttonId}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        onClick={() => toggleItem(item.id)}
                        className={`w-full flex items-center justify-between gap-4 px-5 sm:px-6 py-4 sm:py-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#173F32] ${
                          isOpen ? 'bg-[#FAF8F3]' : 'hover:bg-[#FCFBF8]'
                        }`}
                      >
                        <span className="text-sm sm:text-[15px] font-semibold text-[#141914] leading-snug">
                          {item.question}
                        </span>
                        <span
                          className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center border transition-all duration-200 ${
                            isOpen
                              ? 'bg-[#173F32] border-[#173F32] text-white rotate-180'
                              : 'bg-[#F8F6F1] border-[#DED6C6] text-[#173F32]'
                          }`}
                          aria-hidden="true"
                        >
                          <ChevronDown className="w-4 h-4" />
                        </span>
                      </button>
                    </h3>

                    <div
                      id={panelId}
                      role="region"
                      aria-labelledby={buttonId}
                      hidden={!isOpen}
                      className="px-5 sm:px-6 pb-5 pt-1 bg-[#FAF8F3]"
                    >
                      <p className="text-xs sm:text-sm text-[#2E352D] leading-relaxed">
                        {item.answer}
                      </p>
                      {item.link && (
                        <div className="mt-3">
                          <Link
                            href={item.link.href}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#173F32] hover:text-[#102B24] underline underline-offset-4 decoration-[#C4A46A]"
                          >
                            <span>{item.link.label}</span>
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
