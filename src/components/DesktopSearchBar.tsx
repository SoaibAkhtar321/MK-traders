'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Clock, Search, Tag, X } from 'lucide-react';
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

export function DesktopSearchBar() {
  const router = useRouter();
  const prefersReduced = useReducedMotion();
  const { products, managedCategories, formatPrice } = useStore();

  const activeCategories = useMemo(
    () =>
      [...managedCategories]
        .filter((c) => c.isActive !== false)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [managedCategories],
  );

  const [query, setQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const recordSearchTerm = (term: string) => {
    setRecentSearches(saveRecentSearch(term));
  };

  const clearRecentSearches = () => {
    clearStoredRecentSearches();
    setRecentSearches([]);
  };

  useEffect(() => {
    if (open) {
      setRecentSearches(loadRecentSearches());
    }
  }, [open]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        inputRef.current?.blur();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const trimmed = query.trim();

  const matchedCategories = useMemo(() => {
    if (!trimmed) return [];
    return searchCategories(activeCategories, trimmed).slice(0, 4);
  }, [trimmed, activeCategories]);

  const matchedProducts = useMemo(() => {
    if (!trimmed) return [];
    return searchProducts(products, trimmed).slice(0, 6);
  }, [trimmed, products]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOpen(false);
    if (trimmed) {
      recordSearchTerm(trimmed);
      router.push(`/shop?q=${encodeURIComponent(trimmed)}`);
    } else {
      router.push('/shop');
    }
  };

  return (
    <div ref={containerRef} className="relative flex-1 max-w-2xl">
      <form onSubmit={handleSubmit} role="search" className="relative flex items-center">
        <Search
          className="w-[18px] h-[18px] text-[#262D25] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder="Try Basmati Rice, Wild Honey, Kurta, Copper Bottle, or Gate Kundi..."
          aria-label="Search MK Traders products"
          autoComplete="off"
          className="w-full h-11 pl-10 pr-24 bg-[#F7F5F0] border border-[#DFD8CA] rounded-lg text-[13.5px] text-[#1F241E] placeholder:text-[#3B433A] focus:bg-white focus:border-[#173F32] focus:outline-none transition-colors"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            aria-label="Clear search query"
            className="absolute right-[82px] top-1/2 -translate-y-1/2 p-1 text-[#3B433A] hover:text-[#1F241E] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
        <button
          type="submit"
          className="absolute right-1 top-1 bottom-1 px-4 rounded-md bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors cursor-pointer"
        >
          Search
        </button>
      </form>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 4 }}
            transition={{ duration: 0.16, ease: EASE_EDITORIAL }}
            className="absolute left-0 right-0 top-full mt-2 bg-white border border-[#E2DCCE] rounded-xl shadow-xl z-50 overflow-hidden"
          >
            {trimmed ? (
              matchedProducts.length > 0 || matchedCategories.length > 0 ? (
                <div className="divide-y divide-[#EFEAE0]">
                  {matchedCategories.length > 0 && (
                    <div className="p-3 bg-[#FAF8F4]">
                      <p className="text-[11px] font-bold text-[#6B4C1A] mb-2">
                        Matching Categories
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {matchedCategories.map((cat) => (
                          <Link
                            key={cat.slug}
                            href={`/category/${cat.slug}`}
                            onClick={() => setOpen(false)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E2DCCE] text-xs font-semibold text-[#173F32] hover:border-[#173F32] transition-colors"
                          >
                            <Tag className="w-3 h-3 text-[#6B4C1A]" />
                            <span>{cat.name}</span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}

                  {matchedProducts.length > 0 && (
                    <ul className="divide-y divide-[#F3EFE6] max-h-[340px] overflow-y-auto">
                      {matchedProducts.map((product) => {
                        const v = product.variants[0];
                        return (
                          <li key={product.id}>
                            <Link
                              href={`/product/${product.slug}`}
                              onClick={() => setOpen(false)}
                              className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-[#FAF8F4] transition-colors"
                            >
                              <div className="w-11 h-11 rounded-lg shrink-0 bg-[#F3EFE6] overflow-hidden">
                                <ResilientImage
                                  src={product.images[0]?.src || ''}
                                  alt={product.images[0]?.alt || product.name}
                                  fallbackLabel={product.name}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-[11px] font-medium text-[#6B4C1A] truncate">
                                  {product.categoryName}
                                  {product.subcategory ? ` · ${product.subcategory}` : ''}
                                </p>
                                <p className="text-xs font-semibold text-[#1F241E] truncate">
                                  {product.name}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                {v ? (
                                  <>
                                    <p className="text-xs font-bold text-[#173F32] tabular-nums">{formatPrice(v.priceINR)}</p>
                                    <p className="text-[10.5px] text-[#262D25]">/ {v.sellingUnit}</p>
                                  </>
                                ) : <p className="text-[10.5px] text-[#6B4C1A]">Enquire for pricing</p>}
                              </div>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  <div className="p-3 bg-[#FAF8F4] flex items-center justify-between">
                    <span className="text-xs text-[#262D25]">
                      Searching {products.length} marketplace items
                    </span>
                    <button
                      type="button"
                      onClick={handleSubmit}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#173F32] hover:underline cursor-pointer"
                    >
                      <span>View all results for &ldquo;{trimmed}&rdquo;</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-6 text-center space-y-2.5">
                  <p className="text-sm font-semibold text-[#1F241E]">
                    No products found for &ldquo;{trimmed}&rdquo;
                  </p>
                  <p className="text-xs text-[#262D25]">
                    Try Basmati Rice, Wild Honey, Turmeric, Cotton Kurta, Copper Bottle, or Gate Kundi.
                  </p>
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="px-4 py-2 rounded-lg bg-[#173F32] text-white text-xs font-semibold cursor-pointer"
                  >
                    Clear Search
                  </button>
                </div>
              )
            ) : (
              <div className="p-4 space-y-4">
                {recentSearches.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-[11px] font-bold text-[#6B4C1A] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Recent Searches
                      </p>
                      <button
                        type="button"
                        onClick={clearRecentSearches}
                        className="text-[11px] font-medium text-[#5B6158] hover:text-[#141914] cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {recentSearches.map((term) => (
                        <button
                          key={term}
                          type="button"
                          onClick={() => {
                            setQuery(term);
                            setOpen(false);
                            router.push(`/shop?q=${encodeURIComponent(term)}`);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-[#FAF7F0] border border-[#E2D8C4] text-xs font-medium text-[#1F241E] hover:border-[#173F32] hover:text-[#173F32] transition-colors cursor-pointer"
                        >
                          {term}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-bold text-[#6B4C1A] mb-2">
                    Popular Searches
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {POPULAR_SEARCH_TERMS.slice(0, 6).map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => {
                          setQuery(term);
                          recordSearchTerm(term);
                          inputRef.current?.focus();
                        }}
                        className="px-3 py-1.5 rounded-md bg-[#F7F5F0] border border-[#E2DACB] text-xs font-medium text-[#141914] hover:border-[#173F32] hover:text-[#173F32] transition-colors cursor-pointer"
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pt-3 border-t border-[#EFEAE0]">
                  <p className="text-[11px] font-bold text-[#6B4C1A] mb-2.5">
                    Browse {activeCategories.length} Categories
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {activeCategories.map((cat) => (
                      <Link
                        key={cat.slug}
                        href={`/category/${cat.slug}`}
                        onClick={() => setOpen(false)}
                        className="flex items-center gap-2.5 p-2 rounded-md bg-[#FAF8F4] border border-[#EFEAE0] hover:border-[#173F32] transition-colors"
                      >
                        <div className="w-9 h-9 rounded-md shrink-0 overflow-hidden bg-[#ECE4D5]">
                          <ResilientImage
                            src={cat.heroImage}
                            alt={cat.heroImageAlt}
                            fallbackLabel={cat.shortName}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <span className="text-xs font-semibold text-[#141914] truncate">
                          {cat.shortName}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
