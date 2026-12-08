'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  ChevronDown,
  Mail,
  MessageCircle,
  Phone,
  Search,
  X,
} from 'lucide-react';
import { EASE_EDITORIAL, TactileButton } from '../components/MotionPrimitives';
import { SeoHead } from '../components/SeoHead';
import { buildTelHref, buildWhatsAppChatUrl } from '../config/business';
import { useStore } from '../context/StoreContext';
import { FAQ_GROUPS } from '../data/faqs';

export function FaqPage() {
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>(() => {
    const firstId = FAQ_GROUPS[0]?.items[0]?.id;
    return firstId ? { [firstId]: true } : {};
  });

  const prefersReduced = useReducedMotion();
  const { openQuoteModal, businessSettings } = useStore();

  const allFaqs = useMemo(() => FAQ_GROUPS.flatMap((g) => g.items), []);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const visibleGroups = useMemo(() => {
    return FAQ_GROUPS.filter(
      (group) => selectedCategory === 'all' || group.id === selectedCategory,
    )
      .map((group) => {
        if (!normalizedQuery) return group;
        const matchingItems = group.items.filter(
          (item) =>
            item.q.toLowerCase().includes(normalizedQuery) ||
            item.a.toLowerCase().includes(normalizedQuery) ||
            group.group.toLowerCase().includes(normalizedQuery),
        );
        return { ...group, items: matchingItems };
      })
      .filter((group) => group.items.length > 0);
  }, [selectedCategory, normalizedQuery]);

  const visibleItemIds = useMemo(
    () => visibleGroups.flatMap((g) => g.items.map((item) => item.id)),
    [visibleGroups],
  );

  const allVisibleOpen =
    visibleItemIds.length > 0 && visibleItemIds.every((id) => Boolean(openIds[id]));

  const toggleItem = (id: string) => {
    setOpenIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleToggleAllVisible = () => {
    setOpenIds((prev) => {
      const next = { ...prev };
      const targetState = !allVisibleOpen;
      for (const id of visibleItemIds) {
        next[id] = targetState;
      }
      return next;
    });
  };

  const handleSelectCategory = (categoryId: string) => {
    setSelectedCategory(categoryId);
    if (categoryId !== 'all') {
      const targetGroup = FAQ_GROUPS.find((g) => g.id === categoryId);
      const firstItem = targetGroup?.items[0];
      if (firstItem) {
        setOpenIds((prev) => ({ ...prev, [firstItem.id]: true }));
      }
    }
  };

  return (
    <>
      <SeoHead
        title="Frequently Asked Questions (FAQs) | MK Traders"
        description="Find clear answers about MK Traders accounts, products, pricing, orders, checkout, payments, domestic and international shipping, returns, cancellations, bulk orders, and privacy."
        path="/faq"
        breadcrumbs={[
          { name: 'Home', path: '/' },
          { name: 'FAQs', path: '/faq' },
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

      {/* Page Header */}
      <section className="bg-[#102B24] text-[#F6F1E7] border-b border-[#C4A46A]/25">
        <div className="mk-container py-12 sm:py-16">
          <nav
            aria-label="Breadcrumb"
            className="text-xs text-[#EAF1EC] mb-4 flex items-center gap-2"
          >
            <Link href="/" className="hover:text-[#F0D89B] transition-colors">
              Home
            </Link>
            <span aria-hidden="true">/</span>
            <span className="text-[#F6F1E7]">FAQs</span>
          </nav>

          <div className="max-w-3xl">
            <p className="eyebrow-label text-[#F0D89B] mb-2">Customer &amp; Trade Help Centre</p>
            <h1 className="font-serif text-3xl sm:text-5xl font-semibold text-white mb-3 text-balance">
              Frequently Asked Questions
            </h1>
            <p className="text-sm sm:text-base text-[#F8F5EE] leading-relaxed">
              Clear answers about shopping with MK Traders, managing your account, orders,
              payments, shipping, returns, bulk quotations, and data privacy.
            </p>
            <p className="mt-3 text-xs text-[#DCE6DF] tabular-nums">
              {FAQ_GROUPS.length} Categories · {allFaqs.length} Questions
            </p>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <section className="py-10 sm:py-14 bg-[#F6F1E7]">
        <div className="mk-container">
          {/* Search & Controls Bar */}
          <div className="bg-white border border-[#DED6C6] rounded-2xl p-4 sm:p-5 mb-8 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
              <div className="relative flex-1 max-w-xl">
                <Search
                  className="w-4 h-4 text-[#6B4C1A] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter FAQs by topic or keyword (e.g. tracking, COD, GST, returns)..."
                  aria-label="Filter frequently asked questions"
                  className="w-full h-11 pl-10 pr-9 rounded-xl bg-[#FAF8F4] border border-[#DED6C6] text-sm text-[#141914] placeholder:text-[#5B6158] focus:border-[#173F32] focus:bg-white focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear FAQ search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md inline-flex items-center justify-center text-[#5B6158] hover:text-[#141914] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {visibleItemIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleToggleAllVisible}
                  className="self-start sm:self-auto px-4 py-2.5 rounded-xl border border-[#DED6C6] bg-[#FAF8F4] hover:bg-[#EFEAE0] text-xs font-semibold text-[#173F32] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {allVisibleOpen ? 'Collapse All Answers' : 'Expand All Answers'}
                </button>
              )}
            </div>

            {/* Mobile / Tablet Category Filter Bar */}
            <div
              className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#EFEAE0]"
              role="tablist"
              aria-label="FAQ categories"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedCategory === 'all'}
                onClick={() => handleSelectCategory('all')}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === 'all'
                    ? 'bg-[#173F32] text-white'
                    : 'bg-[#F8F6F1] text-[#262D25] hover:bg-[#EAE4D8]'
                }`}
              >
                All Categories ({allFaqs.length})
              </button>
              {FAQ_GROUPS.map((group, idx) => {
                const isSelected = selectedCategory === group.id;
                return (
                  <button
                    key={group.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelectCategory(group.id)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? 'bg-[#173F32] text-white'
                        : 'bg-[#F8F6F1] text-[#262D25] hover:bg-[#EAE4D8]'
                    }`}
                  >
                    {idx + 1}. {group.group}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Two-Column Desktop Layout: Category Sidebar + Accordion Sections */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Desktop Sticky Category Index */}
            <aside
              aria-label="FAQ section navigation"
              className="hidden lg:block lg:col-span-4 xl:col-span-3 lg:sticky lg:top-32"
            >
              <div className="bg-white border border-[#DED6C6] rounded-2xl p-5 space-y-4">
                <div>
                  <h2 className="font-serif text-lg font-semibold text-[#141914]">
                    Browse by Topic
                  </h2>
                  <p className="text-xs text-[#5B6158] mt-1">
                    Select a category to focus or jump straight to a section.
                  </p>
                </div>

                <nav className="space-y-1">
                  <button
                    type="button"
                    onClick={() => handleSelectCategory('all')}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-left text-xs font-semibold transition-colors cursor-pointer ${
                      selectedCategory === 'all'
                        ? 'bg-[#EDF3EF] text-[#173F32]'
                        : 'text-[#262D25] hover:bg-[#F8F6F1]'
                    }`}
                  >
                    <span>All Categories</span>
                    <span className="tabular-nums text-[11px] text-[#5B6158]">
                      {allFaqs.length}
                    </span>
                  </button>
                  {FAQ_GROUPS.map((group, idx) => {
                    const isSelected = selectedCategory === group.id;
                    return (
                      <button
                        key={group.id}
                        type="button"
                        onClick={() => handleSelectCategory(group.id)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#EDF3EF] text-[#173F32] font-semibold'
                            : 'text-[#262D25] hover:bg-[#F8F6F1] font-medium'
                        }`}
                      >
                        <span className="truncate">
                          {idx + 1}. {group.group}
                        </span>
                        <span className="tabular-nums text-[11px] text-[#5B6158] shrink-0">
                          {group.items.length}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                <div className="pt-4 border-t border-[#EFEAE0] space-y-2 text-xs">
                  <p className="font-semibold text-[#141914]">Related Store Policies</p>
                  <ul className="space-y-1.5 text-[#173F32] font-medium">
                    <li>
                      <Link href="/shipping-policy" className="hover:underline">
                        Shipping Policy
                      </Link>
                    </li>
                    <li>
                      <Link href="/returns-policy" className="hover:underline">
                        Returns Policy
                      </Link>
                    </li>
                    <li>
                      <Link href="/cancellation-policy" className="hover:underline">
                        Cancellation Policy
                      </Link>
                    </li>
                    <li>
                      <Link href="/privacy-policy" className="hover:underline">
                        Privacy Policy
                      </Link>
                    </li>
                    <li>
                      <Link href="/terms" className="hover:underline">
                        Terms &amp; Conditions
                      </Link>
                    </li>
                  </ul>
                </div>
              </div>
            </aside>

            {/* Accordion Sections */}
            <div className="lg:col-span-8 xl:col-span-9 space-y-10">
              {visibleGroups.length === 0 ? (
                <div className="bg-white border border-[#DED6C6] rounded-2xl p-8 sm:p-10 text-center space-y-3">
                  <h2 className="font-serif text-2xl font-semibold text-[#141914]">
                    No matching questions found
                  </h2>
                  <p className="text-sm text-[#5B6158] max-w-md mx-auto">
                    We couldn&apos;t find a question matching &ldquo;{searchQuery}&rdquo;. Try a
                    different keyword, view all categories, or reach out to our team directly.
                  </p>
                  <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedCategory('all');
                      }}
                      className="px-4 py-2.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors cursor-pointer"
                    >
                      Show All Questions
                    </button>
                    <Link
                      href="/contact"
                      className="px-4 py-2.5 rounded-lg border border-[#173F32] text-[#173F32] text-xs font-semibold hover:bg-[#EDF3EF] transition-colors"
                    >
                      Contact Us
                    </Link>
                  </div>
                </div>
              ) : (
                visibleGroups.map((group) => {
                  const categoryNumber =
                    FAQ_GROUPS.findIndex((g) => g.id === group.id) + 1;
                  return (
                    <section
                      key={group.id}
                      id={group.id}
                      aria-labelledby={`faq-heading-${group.id}`}
                      className="scroll-mt-32"
                    >
                      <div className="mb-3.5">
                        <p className="text-xs font-semibold text-[#6B4C1A] tabular-nums mb-1">
                          Section {String(categoryNumber).padStart(2, '0')} · {group.items.length}{' '}
                          {group.items.length === 1 ? 'Question' : 'Questions'}
                        </p>
                        <h2
                          id={`faq-heading-${group.id}`}
                          className="font-serif text-2xl sm:text-3xl font-semibold text-[#141914]"
                        >
                          {group.group}
                        </h2>
                        <p className="text-xs sm:text-sm text-[#5B6158] mt-1">
                          {group.summary}
                        </p>
                      </div>

                      <div className="bg-white border border-[#DED6C6] rounded-2xl divide-y divide-[#EAE4D8] overflow-hidden">
                        {group.items.map((item) => {
                          const isOpen = Boolean(openIds[item.id]);
                          const panelId = `faq-panel-${item.id}`;
                          const buttonId = `faq-btn-${item.id}`;
                          return (
                            <div key={item.id}>
                              <h3>
                                <button
                                  id={buttonId}
                                  type="button"
                                  aria-expanded={isOpen}
                                  aria-controls={panelId}
                                  onClick={() => toggleItem(item.id)}
                                  className="w-full px-5 sm:px-6 py-4 sm:py-5 text-left flex items-center justify-between gap-4 hover:bg-[#FAF8F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#173F32] transition-colors cursor-pointer"
                                >
                                  <span className="text-sm sm:text-base font-medium text-[#141914] leading-snug">
                                    {item.q}
                                  </span>
                                  <ChevronDown
                                    aria-hidden="true"
                                    className={`w-4 h-4 text-[#6B4C1A] shrink-0 transition-transform duration-200 ${
                                      isOpen ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>
                              </h3>

                              <AnimatePresence initial={false}>
                                {isOpen && (
                                  <motion.div
                                    id={panelId}
                                    role="region"
                                    aria-labelledby={buttonId}
                                    initial={
                                      prefersReduced ? { opacity: 0 } : { opacity: 0, height: 0 }
                                    }
                                    animate={{ opacity: 1, height: 'auto' }}
                                    exit={
                                      prefersReduced ? { opacity: 0 } : { opacity: 0, height: 0 }
                                    }
                                    transition={{ duration: 0.2, ease: EASE_EDITORIAL }}
                                    className="overflow-hidden"
                                  >
                                    <div className="px-5 sm:px-6 pb-5 pt-0.5 text-sm text-[#262D25] leading-relaxed space-y-3">
                                      <p>{item.a}</p>
                                      {item.links && item.links.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs font-semibold text-[#173F32]">
                                          {item.links.map((link) => (
                                            <Link
                                              key={`${item.id}-${link.href}`}
                                              href={link.href}
                                              className="inline-flex items-center gap-1 hover:underline"
                                            >
                                              <span>{link.label}</span>
                                              <ArrowRight
                                                className="w-3 h-3 shrink-0"
                                                aria-hidden="true"
                                              />
                                            </Link>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })
              )}

              {/* Contact Us & Support CTA */}
              <div className="rounded-2xl bg-[#102B24] text-[#F6F1E7] border border-[#C4A46A]/30 p-6 sm:p-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
                  <div className="space-y-1.5 max-w-xl">
                    <p className="text-xs font-semibold text-[#F0D89B]">
                      Didn&apos;t find the answer you needed?
                    </p>
                    <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-white">
                      Contact the MK Traders Support &amp; Trade Desk
                    </h2>
                    <p className="text-xs sm:text-sm text-[#EAF1EC] leading-relaxed">
                      Reach out for order assistance, product specifications, wholesale pricing,
                      or export freight quotations.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <Link
                      href="/contact"
                      className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#C4A46A] hover:bg-[#DFC690] text-[#102B24] text-xs font-bold transition-colors whitespace-nowrap"
                    >
                      <span>Contact Us</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </Link>
                    <TactileButton
                      type="button"
                      onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                      className="px-5 py-3 rounded-xl border border-[#C4A46A]/50 text-[#F6F1E7] hover:bg-[#173F32] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Request Bulk Quote
                    </TactileButton>
                  </div>
                </div>

                <div className="pt-4 border-t border-[#F6F1E7]/15 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#EAF1EC]">
                  <a
                    href={buildTelHref(businessSettings.phoneNumber)}
                    className="inline-flex items-center gap-1.5 hover:text-[#F0D89B] transition-colors"
                  >
                    <Phone className="w-3.5 h-3.5 text-[#F0D89B]" aria-hidden="true" />
                    <span>{businessSettings.phoneNumber}</span>
                  </a>
                  <a
                    href={`mailto:${businessSettings.salesEmail}`}
                    className="inline-flex items-center gap-1.5 hover:text-[#F0D89B] transition-colors break-all"
                  >
                    <Mail className="w-3.5 h-3.5 text-[#F0D89B]" aria-hidden="true" />
                    <span>{businessSettings.salesEmail}</span>
                  </a>
                  <a
                    href={buildWhatsAppChatUrl(businessSettings.whatsappNumber)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-[#F0D89B] hover:text-white transition-colors font-semibold"
                  >
                    <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Chat on WhatsApp</span>
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
