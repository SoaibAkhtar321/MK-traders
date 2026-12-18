'use client';

import Link from 'next/link';
import { ArrowRight, Boxes, Globe2, Layers } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { ASSETS } from '../data/categories';
import { ResilientImage } from './ResilientImage';

/**
 * Compact 2-Column Promotional Collection Banners (Meesho / Flipkart style deal cards)
 * giving equal visual highlight to Food Staples and Apparel / Utensils / Hardware.
 */
export function PromotionalCollectionsGrid() {
  return (
    <section
      aria-label="Promotional Product Collections"
      className="hidden md:block bg-[#F8F6F1] border-t border-[#E6DFD2] py-5 sm:py-6"
    >
      <div className="mk-container">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Collection Card 1: Kitchen & Pantry Staples */}
          <div className="rounded-xl overflow-hidden border border-[#E2DACB] bg-[#FBF4E5] grid grid-cols-12 items-stretch">
            <div className="col-span-7 p-5 sm:p-6 flex flex-col justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#8C4A2F] mb-1.5">
                  Pantry &amp; Kitchen Supply
                </p>
                <h2 className="text-lg sm:text-xl font-bold text-[#141914] leading-snug mb-2">
                  Aged Rice, Raw Forest Honey &amp; Pure Spices
                </h2>
                <p className="text-xs text-[#2E352D] leading-relaxed mb-4">
                  Household packs and commercial 25 kg–50 kg bags packed for kitchens, grocers, and bulk buyers.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Link
                  href="/category/rice"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors whitespace-nowrap"
                >
                  <span>Shop Rice</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <Link
                  href="/category/spices-masala"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-white border border-[#DFD4BE] text-[#141914] text-xs font-semibold hover:border-[#173F32] transition-colors whitespace-nowrap"
                >
                  <span>Spices &amp; Honey</span>
                </Link>
              </div>
            </div>

            <div className="col-span-5 grid grid-rows-2 gap-1.5 p-2">
              <Link
                href="/category/rice"
                className="rounded-lg overflow-hidden bg-[#102B24] block"
              >
                <ResilientImage
                  src={ASSETS.bannerRiceWide}
                  alt="Basmati rice in bulk sacks"
                  fallbackLabel="Rice Collection"
                  width={1000}
                  height={558}
                  className="w-full h-full object-cover hover:scale-[1.04] transition-transform duration-300"
                />
              </Link>
              <Link
                href="/category/honey"
                className="rounded-lg overflow-hidden bg-[#17110B] block"
              >
                <ResilientImage
                  src={ASSETS.bannerHoneyWide}
                  alt="Natural amber Indian honey pouring into glass jars"
                  fallbackLabel="Honey Collection"
                  width={1000}
                  height={558}
                  className="w-full h-full object-cover hover:scale-[1.04] transition-transform duration-300"
                />
              </Link>
            </div>
          </div>

          {/* Collection Card 2: Apparel, Copper & Brass, Gate Hardware */}
          <div className="rounded-xl overflow-hidden border border-[#D4E0D8] bg-[#ECF3EE] grid grid-cols-12 items-stretch">
            <div className="col-span-7 p-5 sm:p-6 flex flex-col justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#173F32] mb-1.5">
                  Home, Apparel &amp; Hardware
                </p>
                <h2 className="text-lg sm:text-xl font-bold text-[#141914] leading-snug mb-2">
                  Cotton Clothing, Copper &amp; Brass &amp; Gate Fittings
                </h2>
                <p className="text-xs text-[#2E352D] leading-relaxed mb-4">
                  Everyday kurtas &amp; shirts, hammered copper drinkware, solid brass thalis, and heavy-duty gate hardware.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Link
                  href="/category/clothing"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#173F32] text-white text-xs font-semibold hover:bg-[#102B24] transition-colors whitespace-nowrap"
                >
                  <span>Shop Clothing</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <Link
                  href="/category/gate-hardware"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-white border border-[#C8D8CE] text-[#141914] text-xs font-semibold hover:border-[#173F32] transition-colors whitespace-nowrap"
                >
                  <span>Hardware &amp; Utensils</span>
                </Link>
              </div>
            </div>

            <div className="col-span-5 grid grid-rows-2 gap-1.5 p-2">
              <Link
                href="/category/copper-brass"
                className="rounded-lg overflow-hidden bg-[#141A17] block"
              >
                <ResilientImage
                  src={ASSETS.copperUtensils}
                  alt="Hammered copper water bottle, tumbler, and brass cookware"
                  fallbackLabel="Copper & Brass"
                  className="w-full h-full object-cover hover:scale-[1.04] transition-transform duration-300"
                />
              </Link>
              <Link
                href="/category/gate-hardware"
                className="rounded-lg overflow-hidden bg-[#262B28] block"
              >
                <ResilientImage
                  src={ASSETS.gateHardware}
                  alt="Forged metal gate kundi latches, L-angles, and hinges"
                  fallbackLabel="Gate Hardware"
                  className="w-full h-full object-cover hover:scale-[1.04] transition-transform duration-300"
                />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Forest-Green Wholesale & Bulk Buying Section with disciplined radius and 320px-safe CTAs.
 */
export function WholesaleSupplyBanner() {
  const { openQuoteModal } = useStore();

  return (
    <section
      aria-label="Wholesale and Bulk Buying"
      className="bg-white border-t border-[#E6DFD2] py-5 sm:py-7"
    >
      <div className="mk-container">
        <div className="rounded-xl overflow-hidden bg-[#173F32] text-white border border-[#102B24] grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-4 sm:p-7 flex flex-col justify-center space-y-3 sm:space-y-4">
            <div>
              <p className="text-[10.5px] sm:text-[11px] font-bold uppercase tracking-[0.12em] text-[#F0D89B] mb-1">
                Wholesale &amp; Bulk Buying
              </p>
              <h2 className="text-[17px] leading-snug sm:text-2xl font-bold text-white mb-1.5 sm:mb-2">
                Buy Single Packs Online or Order Bulk Sacks, Drums &amp; Cartons
              </h2>
              <p className="text-xs sm:text-sm text-[#E6EFE9] leading-relaxed max-w-2xl">
                Every product carries transparent retail and bulk pack options — from 25 kg / 50 kg rice sacks and 25 kg honey drums to clothing bundles, utensil dozens, and contractor hardware boxes.
              </p>
            </div>

            <div className="hidden sm:grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              {[
                {
                  icon: Layers,
                  title: 'Auto Volume Tiers',
                  desc: '4%–10% automatic cart discounts on multi-unit orders',
                },
                {
                  icon: Boxes,
                  title: 'Trade-Grade Packing',
                  desc: 'Stitched bags, food-grade drums & 5-ply cartons',
                },
                {
                  icon: Globe2,
                  title: 'Pan-India & Export',
                  desc: 'Direct domestic dispatch + international quotes',
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="p-3 rounded-lg bg-[#102B24]/85 border border-[#C4A46A]/25"
                  >
                    <Icon className="w-4 h-4 text-[#F0D89B] mb-1.5" />
                    <p className="font-bold text-white">{item.title}</p>
                    <p className="text-[11px] text-[#EAF1EC] mt-0.5 leading-snug">{item.desc}</p>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5 sm:pt-1">
              <Link
                href="/shop"
                className="inline-flex items-center gap-1.5 sm:gap-2 px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-md bg-[#DFC690] text-[#102B24] text-xs sm:text-sm font-bold hover:bg-[#EAD6A8] transition-colors whitespace-nowrap"
              >
                <span>Shop Bulk Catalogue</span>
                <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </Link>
              <button
                type="button"
                onClick={() => openQuoteModal({ defaultType: 'wholesale' })}
                className="px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-md border border-[#DFC690]/50 text-white text-xs sm:text-sm font-semibold hover:bg-[#102B24] transition-colors whitespace-nowrap cursor-pointer"
              >
                Request Bulk Quote
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 h-[136px] sm:h-[200px] lg:h-auto lg:min-h-[200px] relative bg-[#102B24]">
            <ResilientImage
              src={ASSETS.packaging}
              alt="Bulk wholesale packaging: stitched rice sacks, sealed honey containers, spice bags, and master cartons"
              fallbackLabel="Wholesale Packaging"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
