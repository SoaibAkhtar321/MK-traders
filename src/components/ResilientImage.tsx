'use client';

import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { resolveMediaUrl } from '../lib/mediaUrl';

interface ResilientImageProps {
  src: string;
  alt: string;
  className?: string;
  fallbackLabel?: string;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
  width?: number;
  height?: number;
  decoding?: 'async' | 'auto' | 'sync';
}

export function ResilientImage({
  src,
  alt,
  className = '',
  fallbackLabel,
  loading = 'lazy',
  fetchPriority,
  width = 1000,
  height = 747,
  decoding = 'async',
}: ResilientImageProps) {
  const resolvedSrc = resolveMediaUrl(src);
  const [hasError, setHasError] = useState(!resolvedSrc);

  useEffect(() => {
    setHasError(!resolvedSrc);
  }, [resolvedSrc]);

  if (hasError || !resolvedSrc) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center bg-[#EFECE3] text-[#2E352D] p-6 text-center ${className}`}
      >
        <Package className="w-7 h-7 mb-2 text-[#8A6A3B]" strokeWidth={1.5} />
        <span className="font-serif text-base text-[#141914]">{fallbackLabel || 'MK Traders'}</span>
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      width={width}
      height={height}
      loading={loading}
      fetchPriority={fetchPriority}
      decoding={decoding}
      referrerPolicy="no-referrer"
      onError={() => setHasError(true)}
      className={className}
    />
  );
}
