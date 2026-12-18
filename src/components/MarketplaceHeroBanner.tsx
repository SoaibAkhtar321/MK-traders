'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Globe2,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { ASSETS } from '../data/categories';
import { ResilientImage } from './ResilientImage';

interface HeroSlide {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  ctaTo: string;
  secondaryLabel: string;
  secondaryTo?: string;
  secondaryAction?: 'quote';
  bgClass: string;
  textClass: string;
  mutedClass: string;
  kickerClass: string;
  ctaClass: string;
  secondaryClass: string;
  images: { src: string; alt: string; label: string; to: string }[];
}

const HERO_SLIDES: HeroSlide[] = [
  {
    id: 'multi-category',
    kicker: 'MK Traders Marketplace',
    title: 'Everyday Essentials & Bulk Supply Across 6 Categories',
    subtitle:
      'Shop Rice & Grains, Natural Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware — with listed retail and bulk prices.',
    ctaLabel: 'Shop All Products',
    ctaTo: '/shop',
    secondaryLabel: 'Browse 6 Categories',
    secondaryTo: '/categories',
    bgClass: 'bg-[#173F32]',
    textClass: 'text-white',
    mutedClass: 'text-[#E3ECE6]',
    kickerClass: 'text-[#F0D89B]',
    ctaClass: 'bg-[#DFC690] text-[#102B24] hover:bg-[#EBD6A8]',
    secondaryClass: 'border border-white/30 text-white hover:bg-white/10',
    images: [
      {
        src: ASSETS.clothingKurtas,
        alt: 'Cotton kurtas and casual Indian clothing',
        label: 'Clothing',
        to: '/category/clothing',
      },
      {
        src: ASSETS.riceBulk,
        alt: 'Aged Indian Basmati rice and grains',
        label: 'Rice & Grains',
        to: '/category/rice',
      },
      {
        src: ASSETS.copperUtensils,
        alt: 'Hammered pure copper and brass utensils',
        label: 'Copper & Brass',
        to: '/category/copper-brass',
      },
      {
        src: ASSETS.gateHardware,
        alt: 'Heavy-duty forged gate kundi and fittings',
        label: 'Gate Hardware',
        to: '/category/gate-hardware',
      },
    ],
  },
  {
    id: 'home-apparel-hardware',
    kicker: 'Apparel · Utensils · Hardware',
    title: 'Handloom Clothing, Pure Copperware & Forged Gate Fittings',
    subtitle:
      'Order single garments (S–XXL), hammered copper bottles & brass thalis, or heavy-duty gate kundis, hinges, and L-angles at clear per-unit rates.',
    ctaLabel: 'Explore Clothing',
    ctaTo: '/category/clothing',
    secondaryLabel: 'Copper & Brass',
    secondaryTo: '/category/copper-brass',
    bgClass: 'bg-[#F4ECE0]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#4E544C]',
    kickerClass: 'text-[#8C4A2F]',
    ctaClass: 'bg-[#173F32] text-white hover:bg-[#102B24]',
    secondaryClass: 'border border-[#173F32] text-[#173F32] hover:bg-[#EDF3EF]',
    images: [
      {
        src: ASSETS.bannerEssentialsWide,
        alt: 'Curated cotton clothing, copper vessels, and hardware fittings',
        label: 'Marketplace Essentials',
        to: '/shop',
      },
      {
        src: ASSETS.clothingSet,
        alt: 'Folded Indian cotton shirts and kurtas',
        label: 'Kurtas & Shirts',
        to: '/category/clothing',
      },
      {
        src: ASSETS.brassTope,
        alt: 'Solid brass cooking pots and bowls',
        label: 'Solid Brassware',
        to: '/category/copper-brass',
      },
      {
        src: ASSETS.hardwareFittings,
        alt: 'Forged iron gate latches, bolts, and brackets',
        label: 'Hardware Fittings',
        to: '/category/gate-hardware',
      },
    ],
  },
  {
    id: 'pantry-bulk',
    kicker: 'Retail & Wholesale Supply',
    title: 'Bulk Rice Sacks, Raw Forest Honey & Pure Indian Spices',
    subtitle:
      'Choose 1 kg home packs or scale directly into 25 kg & 50 kg bags, 5 kg–25 kg honey containers, and multi-unit carton discounts inside your cart.',
    ctaLabel: 'Shop Rice & Grains',
    ctaTo: '/category/rice',
    secondaryLabel: 'Request Bulk Quote',
    secondaryAction: 'quote',
    bgClass: 'bg-[#FBF3E4]',
    textClass: 'text-[#1F241E]',
    mutedClass: 'text-[#262D25]',
    kickerClass: 'text-[#6B4C1A]',
    ctaClass: 'bg-[#173F32] text-white hover:bg-[#102B24]',
    secondaryClass: 'border border-[#856633] text-[#1F241E] hover:bg-[#F1E5CF]',
    images: [
      {
        src: ASSETS.bannerRiceWide,
        alt: 'Basmati rice bulk sacks and brass scoop',
        label: '25 kg & 50 kg Rice',
        to: '/category/rice',
      },
      {
        src: ASSETS.honeyDrip,
        alt: 'Golden raw natural Indian honey pouring into jar',
        label: 'Natural Honey',
        to: '/category/honey',
      },
      {
        src: ASSETS.spicesTerracotta,
        alt: 'Whole and ground Indian spices and masala',
        label: 'Spices & Masala',
        to: '/category/spices-masala',
      },
      {
        src: ASSETS.packaging,
        alt: 'Bulk wholesale export sacks and trade cartons',
        label: 'Bulk Packing',
        to: '/shop',
      },
    ],
  },
];

export function MarketplaceHeroBanner() {
  const prefersReduced = useReducedMotion();
  const { openQuoteModal } = useStore();
  const [activeSlide, setActiveSlide] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (prefersReduced || paused) return;
    const id = window.setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length);
    }, 6500);
    return () => window.clearInterval(id);
  }, [prefersReduced, paused]);

  const slide = HERO_SLIDES[activeSlide];

  const handlePrev = () => {
    setActiveSlide((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length);
  };

  const handleNext = () => {
    setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length);
  };

  return (
    <section
      aria-label="Featured Marketplace Promotions"
      className="pt-2.5 sm:pt-4 pb-2 sm:pb-3"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="mk-container space-y-3">
        {/* Compact Promotional Hero Banner */}
        <div className="relative rounded-lg sm:rounded-xl overflow-hidden border border-[#DED7C8] shadow-xs">
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              key={slide.id}
              initial={{ opacity: 0.78 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0.78 }}
              transition={{ duration: 0.22 }}
              className={`${slide.bgClass} ${slide.textClass}`}
            >
              <div className="grid grid-cols-1 md:grid-cols-12 items-stretch">
                {/* Left Copy & CTAs */}
                <div className="md:col-span-6 p-3.5 sm:p-5 md:p-6 lg:p-9 flex flex-col justify-center">
                  <p className={`text-[10.5px] sm:text-xs font-bold uppercase tracking-[0.1em] mb-1 sm:mb-2 ${slide.kickerClass}`}>
                    {slide.kicker}
                  </p>
                  <h1 className="mk-hero-title font-bold mb-1.5 sm:mb-3 max-w-xl">
                    {slide.title}
                  </h1>
                  <p className={`text-[11.5px] sm:text-sm leading-snug sm:leading-relaxed mb-3 sm:mb-5 max-w-lg line-clamp-2 sm:line-clamp-none ${slide.mutedClass}`}>
                    {slide.subtitle}
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={slide.ctaTo}
                      className={`inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-5 py-2 sm:py-2.5 rounded-md text-[11.5px] sm:text-sm font-bold transition-colors whitespace-nowrap ${slide.ctaClass}`}
                    >
                      <span>{slide.ctaLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    </Link>

                    {slide.secondaryAction === 'quote' ? (
                      <button
                        type="button"
                        onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                        className={`inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 sm:py-2.5 rounded-md text-[11.5px] sm:text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${slide.secondaryClass}`}
                      >
                        {slide.secondaryLabel}
                      </button>
                    ) : (
                      slide.secondaryTo && (
                        <Link
                          href={slide.secondaryTo}
                          className={`inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 sm:py-2.5 rounded-md text-[11.5px] sm:text-sm font-semibold transition-colors whitespace-nowrap ${slide.secondaryClass}`}
                        >
                          {slide.secondaryLabel}
                        </Link>
                      )
                    )}
                  </div>

                  {/* Clean Inline Slide Indicators (Zero Overlap on Narrow Screens) */}
                  <div className="flex items-center gap-1.5 mt-3 sm:mt-4">
                    {HERO_SLIDES.map((s, idx) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setActiveSlide(idx)}
                        aria-label={`View slide ${idx + 1}: ${s.title}`}
                        aria-current={idx === activeSlide ? 'true' : undefined}
                        className={`h-1.5 rounded-full transition-all cursor-pointer ${
                          idx === activeSlide
                            ? activeSlide === 0
                              ? 'w-6 bg-[#DFC690]'
                              : 'w-6 bg-[#173F32]'
                            : activeSlide === 0
                            ? 'w-2 bg-white/40 hover:bg-white/70'
                            : 'w-2 bg-[#173F32]/25 hover:bg-[#173F32]/50'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                {/* Right Photo Collage (Compact 2-tile row on mobile, 4-tile collage on tablet/desktop) */}
                <div className="md:col-span-6 px-3.5 pb-3.5 pt-0 sm:p-4 lg:p-5 flex items-center">
                  <div className="grid grid-cols-2 gap-2 sm:gap-2.5 w-full">
                    {slide.images.map((img, idx) => {
                      const isWideBanner = img.src.includes('banner_');
                      return (
                        <Link
                          key={img.label}
                          href={img.to}
                          className={`group relative aspect-[16/9.5] rounded-md sm:rounded-lg overflow-hidden bg-[#102B24] ${
                            idx >= 2 ? 'hidden md:block' : 'block'
                          }`}
                        >
                          <ResilientImage
                            src={img.src}
                            alt={img.alt}
                            fallbackLabel={img.label}
                            width={1000}
                            height={isWideBanner ? 558 : 747}
                            loading="eager"
                            fetchPriority={activeSlide === 0 && idx < 2 ? 'high' : 'auto'}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                          />
                          <div
                            aria-hidden="true"
                            className="absolute inset-x-0 bottom-0 h-10 sm:h-12 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
                          />
                          <span className="absolute bottom-1.5 left-2 right-2 sm:bottom-2 sm:left-2.5 sm:right-2.5 text-[11px] sm:text-xs font-semibold text-white truncate">
                            {img.label}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.div>
          </AnimatePresence>

          <div className="hidden sm:flex items-center gap-1.5 absolute top-3.5 right-3.5 z-10">
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Previous promotional banner"
              className="w-8 h-8 rounded-full bg-white/95 text-[#141914] hover:bg-white shadow-xs inline-flex items-center justify-center cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Next promotional banner"
              className="w-8 h-8 rounded-full bg-white/95 text-[#141914] hover:bg-white shadow-xs inline-flex items-center justify-center cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Commerce Assurance Strip (Tablet/Desktop) */}
        <div className="hidden sm:grid bg-white rounded-lg border border-[#E2DACB] px-4 py-2.5 grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            {
              icon: ShieldCheck,
              title: '6 Curated Categories',
              sub: 'Food, clothing, utensils & hardware',
            },
            {
              icon: Layers,
              title: 'Retail & Bulk Pricing',
              sub: 'Automatic multi-unit cart savings',
            },
            {
              icon: Boxes,
              title: 'Protective Packing',
              sub: 'Sacks, sealed jars & 5-ply cartons',
            },
            {
              icon: Globe2,
              title: 'India & Global Orders',
              sub: 'Domestic checkout & export quotes',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-md bg-[#EDF3EF] text-[#173F32] inline-flex items-center justify-center shrink-0">
                  <Icon className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <p className="font-semibold text-[#141914] truncate">{item.title}</p>
                  <p className="text-[11px] text-[#2E352D] truncate">{item.sub}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
