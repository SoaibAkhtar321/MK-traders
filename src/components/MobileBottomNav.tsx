import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Clock,
  Heart,
  Home,
  LayoutGrid,
  Search,
  User,
  X,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import {
  clearStoredRecentSearches,
  loadRecentSearches,
  POPULAR_SEARCH_TERMS,
  saveRecentSearch,
  searchCategories,
  searchProducts,
} from '../lib/search';
import { EASE_EDITORIAL } from './MotionPrimitives';
import { ResilientImage } from './ResilientImage';

interface MobileBottomNavProps {
  searchOpen: boolean;
  onOpenSearch: () => void;
  onCloseSearch: () => void;
}

/**
 * Fixed mobile bottom navigation bar (md:hidden)
 * with the exact 5 destinations: Home, Categories, Search, Wishlist, Profile
 * plus a dedicated full-featured instant search interface.
 */
export function MobileBottomNav({
  searchOpen,
  onOpenSearch,
  onCloseSearch,
}: MobileBottomNavProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const prefersReduced = useReducedMotion();
  const { products, managedCategories, likedCount, formatPrice } = useStore();
  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const [query, setQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);
  const inputRef = useRef<HTMLInputElement>(null);

  const recordSearch = (term: string) => {
    setRecentSearches(saveRecentSearch(term));
  };

  useEffect(() => {
    onCloseSearch();
  }, [location.pathname, location.search, onCloseSearch]);

  useEffect(() => {
    if (!searchOpen) return;
    setRecentSearches(loadRecentSearches());
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => inputRef.current?.focus(), 100);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [searchOpen, onCloseSearch]);

  const trimmed = query.trim();

  const matchedCategories = useMemo(() => {
    if (!trimmed) return [];
    return searchCategories(activeCategories, trimmed).slice(0, 4);
  }, [trimmed, activeCategories]);

  const matchedProducts = useMemo(() => {
    if (!trimmed) return [];
    return searchProducts(products, trimmed).slice(0, 8);
  }, [trimmed, products]);

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    onCloseSearch();
    if (trimmed) {
      recordSearch(trimmed);
      navigate(`/shop?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate('/shop');
    }
  };

  const handleQuickTerm = (term: string) => {
    setQuery(term);
    recordSearch(term);
    inputRef.current?.focus();
  };

  const searchParams = new URLSearchParams(location.search);
  const isWishlistPage = location.pathname === '/shop' && searchParams.get('saved') === '1';
  const isSearchResultPage = location.pathname === '/shop' && Boolean(searchParams.get('q'));

  const isHomeActive = location.pathname === '/' && !searchOpen;
  const isCategoriesActive =
    (location.pathname === '/categories' || location.pathname.startsWith('/category/')) &&
    !searchOpen;
  const isSearchActive = searchOpen || isSearchResultPage;
  const isWishlistActive = isWishlistPage && !searchOpen;
  const isProfileActive =
    !searchOpen &&
    (location.pathname.startsWith('/account') ||
      location.pathname === '/login' ||
      location.pathname === '/signup' ||
      location.pathname === '/forgot-password' ||
      location.pathname === '/reset-password' ||
      location.pathname === '/verify-email' ||
      location.pathname === '/track-order');

  const handleHomeTap = () => {
    onCloseSearch();
    if (location.pathname === '/') {
      window.scrollTo({ top: 0, behavior: prefersReduced ? 'auto' : 'smooth' });
    } else {
      navigate('/');
    }
  };

  const handleSearchTap = () => {
    if (searchOpen) {
      inputRef.current?.focus();
    } else {
      onOpenSearch();
    }
  };

  return (
    <>
      {/* Dedicated Mobile Search Overlay (triggered from Header Search Bar OR Bottom Nav Search Tab) */}
      <AnimatePresence>
        {searchOpen && (
          <div
            className="fixed inset-0 z-50 md:hidden flex flex-col bg-[#F8F6F1]"
            role="dialog"
            aria-modal="true"
            aria-label="Search MK Traders products and categories"
          >
            {/* Top Search Input Bar */}
            <form
              onSubmit={handleSubmitSearch}
              className="bg-white border-b border-[#E6E0D4] px-3 py-2.5 flex items-center gap-2 shrink-0"
            >
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 text-[#173F32] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  ref={inputRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search products and categories"
                  className="w-full h-10 pl-9 pr-8 rounded-lg bg-[#F7F5F0] border border-[#DFD8CA] text-sm text-[#1F241E] placeholder:text-[#3B433A] focus:bg-white focus:border-[#173F32] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                    aria-label="Clear search text"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#262D25]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={onCloseSearch}
                aria-label="Close search"
                className="h-10 px-3 rounded-lg border border-[#DFD8CA] bg-white text-xs font-semibold text-[#1F241E] shrink-0"
              >
                Cancel
              </button>
            </form>

            {/* Search Body */}
            <div className="overflow-y-auto px-3 py-4 space-y-5 flex-1 pb-24">
              {trimmed ? (
                matchedProducts.length > 0 || matchedCategories.length > 0 ? (
                  <div className="space-y-4">
                    {matchedCategories.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A]">
                          Matching Categories
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {matchedCategories.map((cat) => (
                            <Link
                              key={cat.slug}
                              to={`/category/${cat.slug}`}
                              onClick={onCloseSearch}
                              className="px-3 py-1.5 rounded-lg bg-white border border-[#E2DCCE] text-xs font-semibold text-[#173F32]"
                            >
                              {cat.name}
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}

                    {matchedProducts.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A]">
                            Matching Products ({matchedProducts.length})
                          </p>
                          <button
                            type="button"
                            onClick={handleSubmitSearch}
                            className="text-xs font-semibold text-[#173F32] inline-flex items-center gap-1"
                          >
                            <span>View All Results</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <ul className="divide-y divide-[#EFEAE0] bg-white rounded-xl border border-[#E6E0D4] overflow-hidden">
                          {matchedProducts.map((product) => {
                            const v = product.variants[0];
                            return (
                              <li key={product.id}>
                                <Link
                                  to={`/product/${product.slug}`}
                                  onClick={onCloseSearch}
                                  className="flex items-center gap-3 p-2.5 active:bg-[#F8F6F1]"
                                >
                                  <div className="w-12 h-12 rounded-lg shrink-0 overflow-hidden bg-[#F3EFE6]">
                                    <ResilientImage
                                      src={product.images[0].src}
                                      alt={product.images[0].alt}
                                      fallbackLabel={product.name}
                                      className="w-full h-full object-cover"
                                    />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-[10.5px] font-medium text-[#6B4C1A] truncate">
                                      {product.categoryName}
                                    </p>
                                    <p className="text-xs font-semibold text-[#1F241E] truncate">
                                      {product.name}
                                    </p>
                                    <p className="text-xs font-bold text-[#173F32] tabular-nums mt-0.5">
                                      {formatPrice(v.priceINR)}{' '}
                                      <span className="font-normal text-[10.5px] text-[#262D25]">
                                        / {v.sellingUnit}
                                      </span>
                                    </p>
                                  </div>
                                  <ArrowRight className="w-4 h-4 text-[#6B4C1A] shrink-0" />
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="bg-white rounded-xl border border-[#E6E0D4] p-6 text-center space-y-2.5">
                    <p className="text-sm font-bold text-[#1F241E]">
                      No products found for &ldquo;{trimmed}&rdquo;
                    </p>
                    <p className="text-xs text-[#262D25]">
                      Try searching for Basmati Rice, Honey, Turmeric, Kurta, Copper Bottle, or Gate Kundi.
                    </p>
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold"
                    >
                      Clear Search
                    </button>
                  </div>
                )
              ) : (
                <>
                  {recentSearches.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A] inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Recent Searches
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setRecentSearches([]);
                            clearStoredRecentSearches();
                          }}
                          className="text-[11px] text-[#5B6158] font-medium cursor-pointer"
                        >
                          Clear
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {recentSearches.map((term) => (
                          <button
                            key={term}
                            type="button"
                            onClick={() => {
                              onCloseSearch();
                              navigate(`/shop?q=${encodeURIComponent(term)}`);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#FAF7F0] border border-[#DFD5C0] text-xs font-medium text-[#1F241E]"
                          >
                            {term}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A] mb-2">
                      Popular Searches
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {POPULAR_SEARCH_TERMS.map((term) => (
                        <button
                          key={term}
                          type="button"
                          onClick={() => handleQuickTerm(term)}
                          className="px-3 py-1.5 rounded-lg bg-white border border-[#E2DCCE] text-xs font-medium text-[#1F241E] active:border-[#173F32]"
                        >
                          {term}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#6B4C1A] mb-2">
                      Browse All 6 Categories
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {activeCategories.map((cat) => {
                        const count = products.filter((p) => p.category === cat.slug).length;
                        return (
                          <Link
                            key={cat.slug}
                            to={`/category/${cat.slug}`}
                            onClick={onCloseSearch}
                            className="flex items-center gap-2.5 p-2 rounded-xl bg-white border border-[#E6E0D4] active:border-[#173F32]"
                          >
                            <div className="w-10 h-10 rounded-lg shrink-0 overflow-hidden bg-[#F3EFE6]">
                              <ResilientImage
                                src={cat.heroImage}
                                alt={cat.heroImageAlt}
                                fallbackLabel={cat.shortName}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[#1F241E] truncate">
                                {cat.shortName}
                              </p>
                              <p className="text-[10px] text-[#262D25] tabular-nums">
                                {count} items
                              </p>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  </div>

                  <Link
                    to="/shop"
                    onClick={onCloseSearch}
                    className="w-full py-3 rounded-xl bg-[#173F32] text-white text-xs font-semibold flex items-center justify-center gap-2"
                  >
                    <span>Browse All {products.length} Products</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#F0D89B]" />
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </AnimatePresence>

      {/* Fixed Mobile Bottom Navigation Bar: Home, Categories, Search, Wishlist, Profile */}
      <motion.nav
        initial={false}
        aria-label="Mobile Bottom Navigation"
        transition={{ duration: 0.16, ease: EASE_EDITORIAL }}
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-[#E2DACB] shadow-[0_-3px_12px_rgba(23,63,50,0.08)] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5 h-[56px]">
          {/* 1. Home */}
          <button
            type="button"
            onClick={handleHomeTap}
            aria-current={isHomeActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-0 transition-colors cursor-pointer ${
              isHomeActive ? 'text-[#173F32]' : 'text-[#262D25]'
            }`}
          >
            {isHomeActive && (
              <span aria-hidden="true" className="absolute top-0 inset-x-2.5 h-[2.5px] rounded-b-full bg-[#173F32]" />
            )}
            <Home className="w-[19px] h-[19px]" strokeWidth={isHomeActive ? 2.3 : 1.75} />
            <span className={`text-[10px] leading-none truncate ${isHomeActive ? 'font-bold' : 'font-medium'}`}>
              Home
            </span>
          </button>

          {/* 2. Categories */}
          <Link
            to="/categories"
            onClick={onCloseSearch}
            aria-current={isCategoriesActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-0 transition-colors ${
              isCategoriesActive ? 'text-[#173F32]' : 'text-[#262D25]'
            }`}
          >
            {isCategoriesActive && (
              <span aria-hidden="true" className="absolute top-0 inset-x-2.5 h-[2.5px] rounded-b-full bg-[#173F32]" />
            )}
            <LayoutGrid className="w-[19px] h-[19px]" strokeWidth={isCategoriesActive ? 2.3 : 1.75} />
            <span className={`text-[10px] leading-none truncate ${isCategoriesActive ? 'font-bold' : 'font-medium'}`}>
              Categories
            </span>
          </Link>

          {/* 3. Search */}
          <button
            type="button"
            onClick={handleSearchTap}
            aria-expanded={searchOpen}
            aria-current={isSearchActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-0 transition-colors cursor-pointer ${
              isSearchActive ? 'text-[#173F32]' : 'text-[#262D25]'
            }`}
          >
            {isSearchActive && (
              <span aria-hidden="true" className="absolute top-0 inset-x-2.5 h-[2.5px] rounded-b-full bg-[#173F32]" />
            )}
            <Search className="w-[19px] h-[19px]" strokeWidth={isSearchActive ? 2.4 : 1.75} />
            <span className={`text-[10px] leading-none truncate ${isSearchActive ? 'font-bold' : 'font-medium'}`}>
              Search
            </span>
          </button>

          {/* 4. Wishlist */}
          <Link
            to="/shop?saved=1"
            onClick={onCloseSearch}
            aria-current={isWishlistActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-0 transition-colors ${
              isWishlistActive ? 'text-[#B9382C]' : 'text-[#262D25]'
            }`}
          >
            {isWishlistActive && (
              <span aria-hidden="true" className="absolute top-0 inset-x-2.5 h-[2.5px] rounded-b-full bg-[#B9382C]" />
            )}
            <span className="relative inline-flex">
              <Heart
                className="w-[19px] h-[19px]"
                fill={isWishlistActive || likedCount > 0 ? 'currentColor' : 'none'}
                strokeWidth={isWishlistActive ? 2.3 : 1.75}
              />
              {likedCount > 0 && (
                <span className="absolute -top-1.5 -right-2 min-w-[15px] h-[15px] px-0.5 bg-[#B9382C] text-white text-[9px] font-bold tabular-nums flex items-center justify-center rounded-full">
                  {likedCount > 99 ? '99+' : likedCount}
                </span>
              )}
            </span>
            <span className={`text-[10px] leading-none truncate ${isWishlistActive ? 'font-bold' : 'font-medium'}`}>
              Wishlist
            </span>
          </Link>

          {/* 5. Profile */}
          <Link
            to="/account"
            onClick={onCloseSearch}
            aria-current={isProfileActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-0 transition-colors ${
              isProfileActive ? 'text-[#173F32]' : 'text-[#262D25]'
            }`}
          >
            {isProfileActive && (
              <span aria-hidden="true" className="absolute top-0 inset-x-2.5 h-[2.5px] rounded-b-full bg-[#173F32]" />
            )}
            <User className="w-[19px] h-[19px]" strokeWidth={isProfileActive ? 2.3 : 1.75} />
            <span className={`text-[10px] leading-none truncate ${isProfileActive ? 'font-bold' : 'font-medium'}`}>
              Profile
            </span>
          </Link>
        </div>
      </motion.nav>
    </>
  );
}
