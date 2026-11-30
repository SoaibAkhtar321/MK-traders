'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChevronDown } from 'lucide-react';
import { EASE_EDITORIAL, TactileButton } from '../components/MotionPrimitives';
import { SeoHead } from '../components/SeoHead';
import { useStore } from '../context/StoreContext';

export const FAQ_GROUPS = [
  {
    group: 'Wholesale Supply & Quotations',
    items: [
      {
        q: 'How do wholesalers and distributors request bulk pricing?',
        a: 'Click "Request Quote" in the navigation bar or "Request Price" on any product card to open our quick quotation form. Include your business name, product division, estimated volume, and destination so MK Traders can prepare tailored wholesale pricing.',
      },
      {
        q: 'What core product divisions does MK Traders supply?',
        a: 'MK Traders focuses exclusively on four Indian trading divisions: Premium Rice (Basmati and non-Basmati varieties), Natural Honey, Indian Spices & Masala (whole and ground), and Handcrafted Solid Brass Utensils.',
      },
      {
        q: 'Are custom packaging and private-label formats available?',
        a: 'Yes. Depending on order volume, we quote both bulk commodity packaging (such as 25 kg / 50 kg rice sacks, poly-lined spice bags, and honey drums) and retail-ready consumer packaging for distributor brands.',
      },
    ],
  },
  {
    group: 'International Trade & Export Logistics',
    items: [
      {
        q: 'How are international freight rates calculated?',
        a: 'MK Traders never estimates or auto-charges international shipping without confirmed carrier rates. Submit an International Buyer Enquiry specifying destination country, target port, and volume to receive accurate air cargo or sea freight (EXW, FOB India, or CIF) quotations.',
      },
      {
        q: 'Can overseas buyers consolidate multiple categories in one enquiry?',
        a: 'Yes. Importers can select "Multiple Categories" in the International Export Desk form to discuss consolidated multi-SKU shipments across rice, honey, spices, and solid brassware.',
      },
    ],
  },
  {
    group: 'Product Handling & Demo Checkout',
    items: [
      {
        q: 'Why does natural honey sometimes crystallize over time?',
        a: 'Natural crystallization is a normal physical characteristic of minimally processed honey, especially in cooler climates. Standing the sealed glass jar in warm water gently softens the honey without altering quality.',
      },
      {
        q: 'Does the online checkout process live payments?',
        a: 'No. The direct pack order bag and payment page operate as a sandbox demonstration showcasing domestic and international checkout flows without processing real payments. Production gateways can be integrated prior to live launch.',
      },
    ],
  },
];

export function FaqPage() {
  const [openKey, setOpenKey] = useState<string | null>('0-0');
  const prefersReduced = useReducedMotion();
  const { openQuoteModal } = useStore();
  const allFaqs = FAQ_GROUPS.flatMap((g) => g.items);

  return (
    <>
      <SeoHead
        title="Buyer FAQ – Wholesale & Export Questions | MK Traders"
        description="Answers for wholesale buyers, distributors, and international importers about MK Traders rice, honey, spices, brass utensils, packaging, and export quotations."
        path="/faq"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'FAQ', path: '/faq' },
        ]}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: allFaqs.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: {
              '@type': 'Answer',
              text: item.a,
            },
          })),
        }}
      />

      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container-narrow py-14 lg:py-18">
          <nav aria-label="Breadcrumb" className="text-xs text-[#EAF1EC] mb-4 flex items-center gap-2">
            <Link href="/" className="hover:text-[#F0D89B]">Home</Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">FAQ</span>
          </nav>
          <p className="eyebrow-label text-[#F0D89B] mb-2">Trade Support</p>
          <h1 className="font-serif text-4xl sm:text-5xl font-semibold text-white mb-3">
            Frequently Asked Questions
          </h1>
          <p className="text-sm sm:text-base text-[#F8F5EE]">
            Essential answers for Indian wholesalers, specialty retail stockists, and international importers.
          </p>
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-[#F6F1E7]">
        <div className="mk-container-narrow space-y-12">
          {FAQ_GROUPS.map((group, gIdx) => (
            <div key={group.group}>
              <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-[#252821] mb-4">
                {group.group}
              </h2>
              <div className="bg-white border border-[#DED6C6] divide-y divide-[#DED6C6]">
                {group.items.map((item, iIdx) => {
                  const key = `${gIdx}-${iIdx}`;
                  const isOpen = openKey === key;
                  return (
                    <div key={key}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpenKey(isOpen ? null : key)}
                        className="w-full px-6 py-5 text-left flex items-center justify-between gap-4 hover:bg-[#F6F1E7] transition-colors cursor-pointer"
                      >
                        <span className="text-sm sm:text-base font-medium text-[#252821]">
                          {item.q}
                        </span>
                        <ChevronDown
                          className={`w-4 h-4 text-[#6B4C1A] shrink-0 transition-transform duration-200 ${
                            isOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      <AnimatePresence initial={false}>
                        {isOpen && (
                          <motion.div
                            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                            transition={{ duration: 0.24, ease: EASE_EDITORIAL }}
                            className="overflow-hidden"
                          >
                            <div className="px-6 pb-5 text-sm text-[#262D25] leading-relaxed">
                              {item.a}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="p-8 bg-[#173F32] text-white border border-[#C4A46A]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
            <div>
              <h3 className="font-serif text-2xl font-semibold text-white mb-1">
                Need specific bulk volume or export documentation details?
              </h3>
              <p className="text-xs sm:text-sm text-[#F8F5EE]">
                Request a tailored commercial quotation directly from the MK Traders desk.
              </p>
            </div>
            <TactileButton
              type="button"
              onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
              className="px-6 py-3 bg-[#C4A46A] text-[#102B24] text-xs font-semibold hover:bg-[#DFC690] transition-colors whitespace-nowrap cursor-pointer"
            >
              Request Bulk Quotation
            </TactileButton>
          </div>
        </div>
      </section>
    </>
  );
}
