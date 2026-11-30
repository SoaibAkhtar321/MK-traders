'use client';

import { useEffect } from 'react';

interface BreadcrumbItem {
  name: string;
  path: string;
}

interface SeoHeadProps {
  title: string;
  description: string;
  path: string;
  breadcrumbs?: BreadcrumbItem[];
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
  noIndex?: boolean;
}

/**
 * Client-side document title synchronization helper.
 * Primary SEO metadata, canonical URLs, OpenGraph, Twitter Cards, and Schema.org JSON-LD
 * are server-rendered by Next.js App Router (`generateMetadata` + `<JsonLd />`).
 */
export function SeoHead({ title }: SeoHeadProps) {
  useEffect(() => {
    if (title) {
      document.title = title;
    }
  }, [title]);

  return null;
}
