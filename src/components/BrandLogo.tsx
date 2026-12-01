'use client';

import React from 'react';
import { BUSINESS_CONFIG } from '../config/business';

export const BRAND_LOGO_SRC = '/assets/images/mk_traders_emblem_1796147041374.jpg';

interface BrandLogoProps {
  brandName?: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'light' | 'dark';
  showTagline?: boolean;
  className?: string;
}

const SIZE_CONFIG = {
  sm: {
    frame: 'w-8 h-8 rounded-[8px]',
    px: 32,
    title: 'text-[1.18rem] leading-none',
    tagline: 'text-[8.5px] tracking-[0.16em]',
    gap: 'gap-2',
  },
  md: {
    frame: 'w-11 h-11 rounded-[10px]',
    px: 44,
    title: 'text-[1.52rem] leading-none',
    tagline: 'text-[9px] tracking-[0.18em]',
    gap: 'gap-3',
  },
  lg: {
    frame: 'w-13 h-13 sm:w-14 sm:h-14 rounded-xl',
    px: 56,
    title: 'text-[1.75rem] sm:text-[1.95rem] leading-none',
    tagline: 'text-[9.5px] tracking-[0.2em]',
    gap: 'gap-3.5',
  },
} as const;

/**
 * Architectural heritage brand lockup for MK Traders:
 * combines the bespoke burnished-gold octagonal MK monogram emblem
 * with refined Cormorant Garamond editorial typography.
 */
export function BrandLogo({
  brandName,
  size = 'md',
  tone = 'light',
  showTagline = false,
  className = '',
}: BrandLogoProps) {
  const displayName = (brandName || BUSINESS_CONFIG.brandName).trim();
  const cfg = SIZE_CONFIG[size];
  const isDark = tone === 'dark';

  return (
    <span className={`inline-flex items-center ${cfg.gap} min-w-0 select-none ${className}`}>
      <span
        className={`relative shrink-0 overflow-hidden bg-[#173F32] ${cfg.frame} ${
          isDark
            ? 'ring-1 ring-[#E6C57A]/60 shadow-[0_4px_14px_rgba(0,0,0,0.28)]'
            : 'ring-1 ring-[#C8A258]/55 shadow-[0_2px_10px_rgba(23,63,50,0.16)]'
        }`}
      >
        <img
          src={BRAND_LOGO_SRC}
          alt={`${displayName} emblem`}
          width={cfg.px}
          height={cfg.px}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover scale-[1.04]"
        />
      </span>

      <span className="flex flex-col min-w-0">
        <span
          className={`font-serif font-bold tracking-[-0.015em] truncate ${cfg.title} ${
            isDark ? 'text-white' : 'text-[#173F32]'
          }`}
        >
          {displayName}
        </span>
        {showTagline && (
          <span
            className={`font-sans font-semibold uppercase mt-1 truncate ${cfg.tagline} ${
              isDark ? 'text-[#E6C57A]' : 'text-[#7C5D29]'
            }`}
          >
            Retail &middot; Wholesale &middot; Export
          </span>
        )}
      </span>
    </span>
  );
}
