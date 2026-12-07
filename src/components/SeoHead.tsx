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

function upsertMetaTag(
  selector: string,
  attrName: 'name' | 'property',
  attrValue: string,
  content: string,
) {
  let tag = document.head.querySelector(selector) as HTMLMetaElement | null;
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attrName, attrValue);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

/**
 * Client-side document metadata synchronization helper.
 * Primary SEO metadata, canonical URLs, OpenGraph, Twitter Cards, and Schema.org JSON-LD
 * are server-rendered by Next.js App Router (`generateMetadata` + `<JsonLd />`),
 * and this helper keeps fallback/not-found or dynamic client views synchronized.
 */
export function SeoHead({ title, description, noIndex }: SeoHeadProps) {
  useEffect(() => {
    if (title) {
      document.title = title;
      upsertMetaTag('meta[property="og:title"]', 'property', 'og:title', title);
      upsertMetaTag('meta[name="twitter:title"]', 'name', 'twitter:title', title);
    }
    if (description) {
      upsertMetaTag('meta[name="description"]', 'name', 'description', description);
      upsertMetaTag('meta[property="og:description"]', 'property', 'og:description', description);
      upsertMetaTag('meta[name="twitter:description"]', 'name', 'twitter:description', description);
    }
    if (typeof noIndex === 'boolean') {
      upsertMetaTag(
        'meta[name="robots"]',
        'name',
        'robots',
        noIndex ? 'noindex, nofollow' : 'index, follow',
      );
    }
  }, [title, description, noIndex]);

  return null;
}
