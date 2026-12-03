'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ChevronDown,
  Heart,
  MapPin,
  Package,
  Search,
  ShieldCheck,
  ShoppingCart,
  User,
} from 'lucide-react';
import {
  BUSINESS_CONFIG,
  REGIONS,
  buildTelHref,
  buildWhatsAppChatUrl,
  resolveShowroomLocation,
} from '../config/business';
import { useAuth } from '../context/AuthContext';
import { useStore } from '../context/StoreContext';
import { CurrencyCode } from '../types/store';
import { AnnouncementBar } from './AnnouncementBar';
import { BrandLogo } from './BrandLogo';
import { CartDrawer } from './CartDrawer';
import { DesktopSearchBar } from './DesktopSearchBar';
import { MobileBottomNav } from './MobileBottomNav';
import { EASE_EDITORIAL } from './MotionPrimitives';
import { QuickQuoteModal } from './QuickQuoteModal';

export function Layout({ children }: { children: React.ReactNode }) {
  const {
    products,
    managedCategories,
    businessSettings,
    cartCount,
    likedCount,
    openCartDrawer,
    openQuoteModal,
    region,
    setRegionByCurrency,
    deliveryPincode,
    setDeliveryPincode,
    account,
    toastMessage,
  } = useStore();
  const activeCategories = [...managedCategories]
    .filter((c) => c.isActive !== false)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const { isAuthenticated, session, profile } = useAuth();
  const displayFirstName =
    profile?.fullName?.split(' ')[0] ||
    session?.user?.email?.split('@')[0] ||
    (account ? account.fullName.split(' ')[0] : null);

  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [activeHoverCat, setActiveHoverCat] = useState<string | null>(null);
  const [pincodeOpen, setPincodeOpen] = useState(false);
  const [pincodeInput, setPincodeInput] = useState(deliveryPincode);

  const pincodeRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname() || '/';
  const prefersReduced = useReducedMotion();

  const handleOpenMobileSearch = useCallback(() => {
    setMobileSearchOpen(true);
  }, []);

  const handleCloseMobileSearch = useCallback(() => {
    setMobileSearchOpen(false);
  }, []);

  useEffect(() => {
    setActiveHoverCat(null);
    setPincodeOpen(false);
  }, [pathname]);

  useEffect(() => {
    setPincodeInput(deliveryPincode);
  }, [deliveryPincode]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (pincodeRef.current && !pincodeRef.current.contains(e.target as Node)) {
        setPincodeOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const handleSavePincode = (e: React.FormEvent) => {
    e.preventDefault();
    setDeliveryPincode(pincodeInput);
    setPincodeOpen(false);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F6F1] text-[#141914]">
      {/* Slim Top Announcement Strip */}
      <AnnouncementBar />

      {/* ====================================================================
          MK TRADERS MARKETPLACE HEADER
          Crisp white top chrome + prominent search + utility actions + 6-category bar
      ==================================================================== */}
      <header className="sticky top-0 z-40 bg-white border-b border-[#DED7C8] shadow-[0_2px_10px_rgba(23,63,50,0.04)]">
        {/* DESKTOP HEADER */}
        <div className="hidden md:block">
          <div className="mk-container h-[66px] flex items-center justify-between gap-6">
            {/* Brand Wordmark */}
            <Link
              href="/"
              aria-label={`${businessSettings.brandName || BUSINESS_CONFIG.brandName} Home`}
              className="inline-flex items-center hover:opacity-95 transition-opacity whitespace-nowrap shrink-0"
            >
              <BrandLogo
                brandName={businessSettings.brandName || BUSINESS_CONFIG.brandName}
                size="md"
                tone="light"
                showTagline
              />
            </Link>

            {/* Large Prominent Marketplace Search Bar */}
            <DesktopSearchBar />

            {/* Right Utility Icons (Meesho-style clean stacked icon + label controls) */}
            <div className="flex items-center gap-1 lg:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                className="hidden xl:flex flex-col items-center justify-center px-3 py-1.5 rounded-lg text-[#141914] hover:bg-[#F7F5F0] hover:text-[#173F32] transition-colors cursor-pointer"
              >
                <Package className="w-[18px] h-[18px] text-[#6B4C1A]" />
                <span className="text-[11px] font-semibold mt-0.5 whitespace-nowrap">Bulk Orders</span>
              </button>

              <Link
                href="/admin"
                className="hidden lg:flex flex-col items-center justify-center px-3 py-1.5 rounded-lg text-[#141914] hover:bg-[#F7F5F0] hover:text-[#173F32] transition-colors"
              >
                <ShieldCheck className="w-[18px] h-[18px] text-[#173F32]" />
                <span className="text-[11px] font-semibold mt-0.5 whitespace-nowrap">Admin</span>
              </Link>

              <span className="hidden lg:block h-7 w-px bg-[#EAE4D8]" aria-hidden="true" />

              <Link
                href={isAuthenticated || account ? '/account' : '/login'}
                className="flex flex-col items-center justify-center px-3 py-1.5 rounded-lg text-[#1F241E] hover:bg-[#F7F5F0] hover:text-[#173F32] transition-colors"
              >
                <User className="w-[18px] h-[18px]" />
                <span className="text-[11px] font-semibold mt-0.5 max-w-[74px] truncate">
                  {displayFirstName || 'Sign In'}
                </span>
              </Link>

              <Link
                href="/shop?saved=1"
                aria-label={`Wishlist, ${likedCount} saved items`}
                className="relative flex flex-col items-center justify-center px-3 py-1.5 rounded-lg text-[#1F241E] hover:bg-[#F7F5F0] hover:text-[#B9382C] transition-colors"
              >
                <span className="relative">
                  <Heart
                    className="w-[18px] h-[18px]"
                    fill={likedCount > 0 ? '#B9382C' : 'none'}
                    stroke={likedCount > 0 ? '#B9382C' : 'currentColor'}
                  />
                  {likedCount > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#B9382C] text-white text-[9.5px] font-bold tabular-nums flex items-center justify-center">
                      {likedCount > 99 ? '99+' : likedCount}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-semibold mt-0.5">Wishlist</span>
              </Link>

              <button
                type="button"
                onClick={openCartDrawer}
                aria-label={`Shopping cart, ${cartCount} items`}
                className="relative flex flex-col items-center justify-center px-3 py-1.5 rounded-lg text-[#1F241E] hover:bg-[#EDF3EF] hover:text-[#173F32] transition-colors cursor-pointer"
              >
                <span className="relative">
                  <ShoppingCart className="w-[18px] h-[18px] text-[#173F32]" />
                  {cartCount > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#173F32] text-[#F0D89B] text-[9.5px] font-bold tabular-nums flex items-center justify-center">
                      {cartCount > 99 ? '99+' : cartCount}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-semibold mt-0.5">Cart</span>
              </button>
            </div>
          </div>

          {/* DESKTOP 6-CATEGORY NAVIGATION BAR */}
          <nav
            aria-label="Marketplace Categories"
            className="border-t border-[#EFEAE0] bg-white"
          >
            <div className="mk-container h-11 flex items-center justify-between gap-4">
              <div className="flex items-center gap-1 lg:gap-5 text-[13px] font-medium">
                {activeCategories.map((cat) => {
                  const isCatActive = pathname === `/category/${cat.slug}`;
                  const isHovered = activeHoverCat === cat.slug;
                  return (
                    <div
                      key={cat.slug}
                      className="relative h-11 flex items-center"
                      onMouseEnter={() => setActiveHoverCat(cat.slug)}
                      onMouseLeave={() => setActiveHoverCat(null)}
                    >
                      <Link
                        href={`/category/${cat.slug}`}
                        className={`inline-flex items-center gap-1 py-2 whitespace-nowrap border-b-2 transition-colors ${
                          isCatActive || isHovered
                            ? 'text-[#173F32] font-semibold border-[#173F32]'
                            : 'text-[#313730] border-transparent hover:text-[#173F32]'
                        }`}
                      >
                        <span>{cat.shortName}</span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-[#6B4C1A] transition-transform duration-150 ${
                            isHovered ? 'rotate-180' : ''
                          }`}
                        />
                      </Link>

                      <AnimatePresence>
                        {isHovered && (
                          <motion.div
                            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 2 }}
                            transition={{ duration: 0.14 }}
                            className="absolute left-0 top-full pt-1 w-64 z-50"
                          >
                            <div className="bg-white border border-[#E2DCCE] rounded-xl shadow-xl py-2.5 overflow-hidden">
                              <div className="px-4 pb-2 mb-1 border-b border-[#F0EBE0]">
                                <p className="text-[11px] font-bold text-[#6B4C1A]">
                                  {cat.name}
                                </p>
                              </div>
                              {cat.subcategories.map((sub) => (
                                <Link
                                  key={sub}
                                  href={`/category/${cat.slug}?sub=${encodeURIComponent(sub)}`}
                                  onClick={() => setActiveHoverCat(null)}
                                  className="block px-4 py-2 text-[13px] text-[#1F241E] hover:bg-[#F8F6F1] hover:text-[#173F32] transition-colors"
                                >
                                  {sub}
                                </Link>
                              ))}
                              <div className="mt-1 pt-1.5 border-t border-[#F0EBE0]">
                                <Link
                                  href={`/category/${cat.slug}`}
                                  onClick={() => setActiveHoverCat(null)}
                                  className="block px-4 py-1.5 text-xs font-semibold text-[#173F32] hover:bg-[#EDF3EF]"
                                >
                                  View All {cat.shortName} →
                                </Link>
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>

              {/* Right Quick Links + Pincode */}
              <div className="hidden lg:flex items-center gap-4 text-xs shrink-0">
                <Link
                  href="/shop"
                  className={`font-semibold whitespace-nowrap transition-colors ${
                    pathname === '/shop'
                      ? 'text-[#173F32]'
                      : 'text-[#262D25] hover:text-[#173F32]'
                  }`}
                >
                  All Products ({products.length})
                </Link>

                {/* Delivery Pincode Popover */}
                <div ref={pincodeRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setPincodeOpen((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F7F5F0] hover:bg-[#EFEAE0] text-[#1F241E] font-medium transition-colors cursor-pointer"
                    aria-expanded={pincodeOpen}
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#173F32] shrink-0" />
                    <span className="max-w-[110px] truncate">
                      {deliveryPincode ? `PIN: ${deliveryPincode}` : `Deliver to ${region.countryName}`}
                    </span>
                  </button>

                  <AnimatePresence>
                    {pincodeOpen && (
                      <motion.div
                        initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
                        transition={{ duration: 0.15 }}
                        className="absolute right-0 top-full mt-2 w-64 bg-white border border-[#E2DCCE] rounded-xl shadow-xl p-4 z-50"
                      >
                        <p className="text-xs font-bold text-[#1F241E] mb-1">
                          Delivery PIN Code / City
                        </p>
                        <p className="text-[11px] text-[#262D25] mb-3">
                          Set your delivery pincode for dispatch estimates across India.
                        </p>
                        <form onSubmit={handleSavePincode} className="flex gap-1.5">
                          <input
                            type="text"
                            value={pincodeInput}
                            onChange={(e) => setPincodeInput(e.target.value)}
                            placeholder="e.g. 110001 or Mumbai"
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[#DFD8CA] text-xs focus:border-[#173F32] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="px-3 py-1.5 rounded-lg bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] cursor-pointer"
                          >
                            Save
                          </button>
                        </form>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>
          </nav>
        </div>

        {/* MOBILE APP-STYLE COMPACT HEADER (Logo left · Profile & Cart right · Full-width Search Bar below) */}
        <div className="md:hidden">
          <div className="px-2.5 h-12 flex items-center justify-between gap-2">
            <Link
              href="/"
              aria-label={`${businessSettings.brandName || BUSINESS_CONFIG.brandName} Home`}
              className="inline-flex items-center whitespace-nowrap shrink-0 min-w-0"
            >
              <BrandLogo
                brandName={businessSettings.brandName || BUSINESS_CONFIG.brandName}
                size="sm"
                tone="light"
              />
            </Link>

            <div className="flex items-center gap-0.5 shrink-0">
              <Link
                href={isAuthenticated || account ? '/account' : '/login'}
                aria-label="Profile and Account"
                className="w-10 h-10 rounded-lg inline-flex items-center justify-center text-[#1F241E] active:bg-[#F7F5F0]"
              >
                <User className="w-[19px] h-[19px]" />
              </Link>

              <button
                type="button"
                onClick={openCartDrawer}
                aria-label={`Shopping cart, ${cartCount} items`}
                className="relative w-10 h-10 rounded-lg inline-flex items-center justify-center text-[#173F32] active:bg-[#F7F5F0] cursor-pointer"
              >
                <ShoppingCart className="w-[19px] h-[19px]" />
                {cartCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#173F32] text-[#F0D89B] text-[9.5px] font-bold tabular-nums flex items-center justify-center">
                    {cartCount > 99 ? '99+' : cartCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Full-Width Mobile Search Bar */}
          <div className="px-2.5 pb-2">
            <button
              type="button"
              onClick={handleOpenMobileSearch}
              aria-label="Search products and categories"
              className="w-full h-9 px-3 bg-[#F7F5F0] border border-[#DDD5C5] rounded-lg flex items-center gap-2 text-left text-[12.5px] text-[#262D25] active:border-[#173F32] cursor-pointer"
            >
              <Search className="w-4 h-4 text-[#173F32] shrink-0" aria-hidden="true" />
              <span className="truncate">Search rice, honey, spices, clothing, utensils, hardware...</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0">{children}</main>

      {/* ====================================================================
          COMPREHENSIVE MARKETPLACE FOOTER (Extra bottom padding clears fixed mobile nav)
      ==================================================================== */}
      <footer className="bg-[#102B24] text-[#F6F1E7] border-t border-[#C4A46A]/25 pb-[calc(76px+env(safe-area-inset-bottom))] md:pb-0">
        <div className="mk-container py-12 sm:py-14">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-8 lg:gap-10 pb-10 border-b border-[#F6F1E7]/12">
            {/* Brand Column */}
            <div className="lg:col-span-4 space-y-3.5">
              <Link
                href="/"
                aria-label={`${businessSettings.brandName || BUSINESS_CONFIG.brandName} Home`}
                className="inline-flex items-center hover:opacity-95 transition-opacity"
              >
                <BrandLogo
                  brandName={businessSettings.brandName || BUSINESS_CONFIG.brandName}
                  size="lg"
                  tone="dark"
                  showTagline
                />
              </Link>
              <p className="text-sm text-[#F8F5EE] leading-relaxed max-w-sm">
                Indian multi-category shopping marketplace for Rice &amp; Grains, Natural Honey, Spices &amp; Masala, Clothing, Copper &amp; Brass Utensils, and Gate Hardware &amp; Fittings — for both retail and bulk orders.
              </p>
              <div className="pt-1">
                <label className="block text-[11px] font-bold uppercase tracking-[0.12em] text-[#F0D89B] mb-1.5" htmlFor="footer-currency">
                  Display Currency
                </label>
                <select
                  id="footer-currency"
                  value={region.currency}
                  onChange={(e) => setRegionByCurrency(e.target.value as CurrencyCode)}
                  className="bg-[#173F32] border border-[#C4A46A]/35 rounded-lg text-[#F6F1E7] text-xs px-3 py-2 w-full max-w-[240px] cursor-pointer"
                >
                  {REGIONS.map((r) => (
                    <option key={r.currency} value={r.currency}>
                      {r.countryName} — {r.currency} ({r.symbol.trim()})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* SHOP Column */}
            <div className="lg:col-span-3">
              <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-[#F0D89B] mb-3.5">
                Shop Categories
              </h3>
              <ul className="space-y-2 text-sm text-[#F8F5EE]">
                <li>
                  <Link href="/shop" className="hover:text-white transition-colors">
                    All Products ({products.length})
                  </Link>
                </li>
                <li>
                  <Link href="/categories" className="hover:text-white transition-colors">
                    Browse All Categories
                  </Link>
                </li>
                {activeCategories.map((cat) => (
                  <li key={cat.slug}>
                    <Link
                      href={`/category/${cat.slug}`}
                      className="hover:text-white transition-colors"
                    >
                      {cat.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            {/* CUSTOMER SUPPORT Column */}
            <div className="lg:col-span-2">
              <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-[#F0D89B] mb-3.5">
                Customer Support
              </h3>
              <ul className="space-y-2 text-sm text-[#F8F5EE]">
                <li>
                  <Link href="/contact" className="hover:text-white transition-colors">
                    Contact Us
                  </Link>
                </li>
                <li>
                  <Link href="/faq" className="hover:text-white transition-colors">
                    FAQs
                  </Link>
                </li>
                <li>
                  <Link href="/shipping-policy" className="hover:text-white transition-colors">
                    Shipping Information
                  </Link>
                </li>
                <li>
                  <Link href="/returns-policy" className="hover:text-white transition-colors">
                    Returns &amp; Refunds
                  </Link>
                </li>
                <li>
                  <Link href="/track-order" className="hover:text-white transition-colors">
                    Track Order (Guest)
                  </Link>
                </li>
                <li>
                  <Link href="/cancellation-policy" className="hover:text-white transition-colors">
                    Cancellation Policy
                  </Link>
                </li>
                <li>
                  <Link href="/bulk-orders" className="hover:text-white transition-colors">
                    Bulk Order Guide
                  </Link>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                    className="text-[#F0D89B] hover:text-white transition-colors cursor-pointer text-left"
                  >
                    Bulk &amp; Wholesale Quote
                  </button>
                </li>
              </ul>
            </div>

            {/* COMPANY & CONTACT Column */}
            <div className="lg:col-span-3 space-y-5">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-[#F0D89B] mb-3.5">
                  Company
                </h3>
                <ul className="space-y-2 text-sm text-[#F8F5EE]">
                  <li>
                    <Link href="/about" className="hover:text-white transition-colors">
                      About MK Traders
                    </Link>
                  </li>
                  <li>
                    <Link href="/privacy-policy" className="hover:text-white transition-colors">
                      Privacy Policy
                    </Link>
                  </li>
                  <li>
                    <Link href="/terms" className="hover:text-white transition-colors">
                      Terms &amp; Conditions
                    </Link>
                  </li>
                  <li>
                    <Link href="/admin" className="text-[#F0D89B] hover:text-white transition-colors font-medium">
                      Store Admin Panel
                    </Link>
                  </li>
                </ul>
              </div>

              <div className="pt-3 border-t border-[#F6F1E7]/12 text-xs text-[#F8F5EE] space-y-1.5">
                <p className="text-[10.5px] uppercase tracking-[0.12em] text-[#EAF1EC]">
                  Customer &amp; Trade Desk
                </p>
                <p className="leading-relaxed">{businessSettings.address}</p>
                <p>
                  <a
                    href={`mailto:${businessSettings.salesEmail || businessSettings.exportEmail}`}
                    className="hover:text-[#F0D89B] transition-colors"
                  >
                    {businessSettings.salesEmail || businessSettings.exportEmail}
                  </a>
                </p>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <a
                    href={buildTelHref(businessSettings.phoneNumber)}
                    className="hover:text-[#F0D89B] transition-colors"
                  >
                    {businessSettings.phoneNumber}
                  </a>
                  <span aria-hidden="true" className="text-[#F6F1E7]/35">·</span>
                  <a
                    href={buildWhatsAppChatUrl(businessSettings.whatsappNumber)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#F0D89B] hover:text-white transition-colors"
                  >
                    Chat on WhatsApp
                  </a>
                </p>
                <p>
                  <Link
                    href="/contact#visit-showroom"
                    className="inline-flex items-center gap-1.5 text-[#F0D89B] hover:text-white transition-colors font-medium"
                  >
                    <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Visit {resolveShowroomLocation(businessSettings).label} (Map &amp; Directions)
                    </span>
                  </Link>
                </p>
                <div className="pt-2 mt-2 border-t border-[#F6F1E7]/10 text-[11px] text-[#DCE6DF] space-y-0.5 font-mono">
                  <p>GSTIN: {BUSINESS_CONFIG.credentialsPlaceholders.gstin}</p>
                  <p>IEC: {BUSINESS_CONFIG.credentialsPlaceholders.iec}</p>
                  <p>Udyam: {BUSINESS_CONFIG.credentialsPlaceholders.msme}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-[#EAF1EC]">
            <p>
              © {new Date().getFullYear()} {businessSettings.brandName}. All rights reserved.
            </p>
            <div className="flex flex-wrap items-center gap-5">
              <Link href="/track-order" className="hover:text-white transition-colors">
                Track Order
              </Link>
              <Link href={isAuthenticated || account ? '/account' : '/login'} className="hover:text-white transition-colors">
                {isAuthenticated || account ? 'Account' : 'Sign In'}
              </Link>
              <Link href="/admin/dashboard" className="text-[#F0D89B] hover:text-white transition-colors">
                Admin Panel
              </Link>
              <Link href="/cart" className="hover:text-white transition-colors">
                Cart ({cartCount})
              </Link>
              <Link href="/privacy-policy" className="hover:text-white transition-colors">
                Privacy
              </Link>
              <Link href="/terms" className="hover:text-white transition-colors">
                Terms
              </Link>
            </div>
          </div>
        </div>
      </footer>

      {/* Sticky Mobile Bottom Navigation Bar & Instant Search Sheet */}
      <Suspense fallback={null}>
        <MobileBottomNav
          searchOpen={mobileSearchOpen}
          onOpenSearch={handleOpenMobileSearch}
          onCloseSearch={handleCloseMobileSearch}
        />
      </Suspense>

      {/* Interactive Drawers */}
      <CartDrawer />
      <QuickQuoteModal />

      {/* Subtle Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
            transition={{ duration: 0.22, ease: EASE_EDITORIAL }}
            role="status"
            aria-live="polite"
            className="fixed bottom-[72px] md:bottom-5 left-4 right-4 sm:left-auto sm:right-5 z-50 bg-[#102B24] text-[#F6F1E7] px-4 sm:px-5 py-3 rounded-xl text-xs border border-[#C4A46A]/50 shadow-xl flex items-center justify-between gap-4"
          >
            <span className="truncate">{toastMessage}</span>
            <button
              type="button"
              onClick={openCartDrawer}
              className="font-semibold text-[#F0D89B] underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              View Cart
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
