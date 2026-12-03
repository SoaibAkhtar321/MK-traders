'use client';

import React from 'react';
import { Globe, Phone } from 'lucide-react';
import { REGIONS, buildTelHref } from '../config/business';
import { useStore } from '../context/StoreContext';
import { CurrencyCode } from '../types/store';

const DEFAULT_ANNOUNCEMENT_MESSAGES = [
  'MK Traders Multi-Category Marketplace',
  'Rice & Grains · Honey · Spices & Masala · Clothing · Copper & Brass · Gate Hardware',
  'Retail Packs & Wholesale Bulk Pricing',
  'Pan-India Dispatch & Export Quotations',
];

/**
 * Slim deep forest-green announcement bar above the main navigation.
 * Compact 28px height, crisp readable typography, slow GPU-composited marquee
 * that pauses on hover/focus and respects prefers-reduced-motion via CSS.
 */
export function AnnouncementBar() {
  const { region, setRegionByCurrency, businessSettings } = useStore();

  const messages =
    businessSettings.announcementMessages && businessSettings.announcementMessages.length > 0
      ? businessSettings.announcementMessages
      : DEFAULT_ANNOUNCEMENT_MESSAGES;

  const renderMessageSet = (setKey: string, isDuplicate = false) => (
    <div
      key={setKey}
      aria-hidden={isDuplicate ? 'true' : undefined}
      className="flex items-center shrink-0"
    >
      {messages.map((message, index) => (
        <span
          key={`${setKey}-${index}`}
          className="inline-flex items-center whitespace-nowrap text-[11.5px] tracking-[0.04em] text-[#FFFFFF] font-medium"
        >
          <span>{message}</span>
          <span
            aria-hidden="true"
            className="mx-5 inline-block w-1 h-1 rotate-45 bg-[#F0D89B]"
          />
        </span>
      ))}
    </div>
  );

  return (
    <div
      role="region"
      aria-label="Store announcements and currency selection"
      className="bg-[#102B24] text-[#FFFFFF] border-b border-[#C4A46A]/25"
    >
      {/* Mobile Compact Single-Line Strip (non-sticky so it scrolls off cleanly) */}
      <div className="md:hidden mk-container h-[26px] flex items-center justify-between gap-2 text-[10.5px] font-medium tracking-[0.02em]">
        <p className="truncate text-[#F6F1E7] min-w-0">
          {messages[0]}
        </p>
        <span className="shrink-0 text-[#F0D89B] font-semibold whitespace-nowrap">
          Retail &amp; Bulk
        </span>
      </div>

      {/* Tablet & Desktop Strip with Slow Marquee, Trade Phone & Currency Switcher */}
      <div className="hidden md:flex mk-container h-7 items-center justify-between gap-4">
        {/* Slow Seamless Announcement Marquee (automatically disabled by CSS under prefers-reduced-motion) */}
        <div className="relative flex-1 min-w-0 overflow-hidden mk-marquee-wrapper">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-[#102B24] to-transparent z-10"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[#102B24] to-transparent z-10"
          />

          <div
            className="mk-marquee-track items-center"
            style={{ '--marquee-duration': '52s' } as React.CSSProperties}
          >
            {renderMessageSet('set-a', false)}
            {renderMessageSet('set-b', true)}
          </div>
        </div>

        {/* Trade Desk Phone & Country / Currency Control */}
        <div className="flex items-center gap-3 shrink-0 pl-3 border-l border-[#C4A46A]/30">
          <a
            href={buildTelHref(businessSettings.phoneNumber)}
            className="hidden lg:inline-flex items-center gap-1.5 pr-3 border-r border-[#C4A46A]/30 text-[11px] font-medium text-[#F6F1E7] hover:text-[#F0D89B] transition-colors whitespace-nowrap"
          >
            <Phone className="w-3 h-3 text-[#F0D89B]" aria-hidden="true" />
            <span>{businessSettings.phoneNumber}</span>
          </a>

          <label className="inline-flex items-center gap-1.5 text-[#FFFFFF]">
            <Globe className="w-3 h-3 text-[#F0D89B]" aria-hidden="true" />
            <span className="sr-only">Select Country and Currency</span>
            <select
              aria-label="Select Country and Currency"
              value={region.currency}
              onChange={(e) => setRegionByCurrency(e.target.value as CurrencyCode)}
              className="bg-transparent text-[#F6F1E7] text-[11px] font-medium pr-0.5 py-0 focus:outline-none cursor-pointer"
            >
              {REGIONS.map((r) => (
                <option key={r.currency} value={r.currency} className="text-[#252821] bg-white">
                  {r.countryName} ({r.currency})
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
