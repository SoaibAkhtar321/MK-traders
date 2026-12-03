import type { Metadata } from 'next';
import {
  BUSINESS_CONFIG,
  DEFAULT_BUSINESS_SETTINGS,
  buildGoogleMapsPlaceUrl,
  resolveShowroomLocation,
} from '../config/business';
import { resolveMediaUrl } from './mediaUrl';
import type { BusinessSettings, CategoryInfo, Product } from '../types/store';
import type { ProductReviewSummary } from './server/catalog';

export interface BreadcrumbItem {
  name: string;
  path: string;
}

/**
 * Returns true if a business detail field is empty or still contains a known placeholder
 * (e.g. example.com, +91 00000 00000, [Insert ...], [Street Address ...]).
 * Used across JSON-LD, sitemaps, and llms.txt to ensure placeholders are NEVER emitted.
 */
export function isPlaceholderBusinessValue(value?: string | null): boolean {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;

  const lower = trimmed.toLowerCase();
  if (
    lower.includes('example.com') ||
    lower.includes('mktraders-example') ||
    lower.includes('placeholder') ||
    lower.includes('your-domain') ||
    lower.includes('your-project') ||
    lower.includes('[insert') ||
    lower.includes('[street address') ||
    lower.includes('to be updated')
  ) {
    return true;
  }

  // Catch placeholder phone/WhatsApp numbers made of repeated zeroes (e.g. +91 00000 00000)
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 6 && /^(91)?0+$/.test(digits)) {
    return true;
  }

  return false;
}

export function sanitizeBusinessValue(value?: string | null): string | undefined {
  if (isPlaceholderBusinessValue(value)) return undefined;
  return (value as string).trim();
}

export function getSiteUrl(): string {
  const candidates = [process.env.NEXT_PUBLIC_SITE_URL, process.env.APP_URL];
  for (const raw of candidates) {
    const trimmed = (raw || '').trim().replace(/\/+$/, '');
    if (trimmed && /^https?:\/\//i.test(trimmed) && !isPlaceholderBusinessValue(trimmed)) {
      return trimmed;
    }
  }
  return 'https://mktraders.in';
}

export function toAbsoluteUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return getSiteUrl();
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${getSiteUrl()}${normalizedPath}`;
}

export function buildPageMetadata({
  title,
  description,
  path,
  canonicalUrl,
  image,
  type = 'website',
  noIndex = false,
}: {
  title: string;
  description: string;
  path: string;
  canonicalUrl?: string;
  image?: string;
  type?: 'website' | 'article';
  noIndex?: boolean;
}): Metadata {
  const safeCanonicalOverride = sanitizeBusinessValue(canonicalUrl);
  const canonical = safeCanonicalOverride ? toAbsoluteUrl(safeCanonicalOverride) : toAbsoluteUrl(path);
  const resolvedImage = image ? toAbsoluteUrl(resolveMediaUrl(image)) : undefined;

  return {
    title,
    description,
    alternates: {
      canonical,
    },
    robots: noIndex
      ? {
          index: false,
          follow: false,
          nocache: true,
        }
      : {
          index: true,
          follow: true,
        },
    openGraph: {
      type,
      siteName: BUSINESS_CONFIG.brandName,
      title,
      description,
      url: canonical,
      locale: 'en_IN',
      ...(resolvedImage
        ? {
            images: [
              {
                url: resolvedImage,
                alt: title,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      ...(resolvedImage ? { images: [resolvedImage] } : {}),
    },
  };
}

/**
 * Generates Organization JSON-LD from live business settings.
 * Strictly omits email, telephone, address, contactPoint, and sameAs whenever values
 * are empty or still placeholders.
 */
export function buildOrganizationJsonLd(
  settings?: Partial<BusinessSettings>,
): Record<string, unknown> {
  const siteUrl = getSiteUrl();
  const brandName = sanitizeBusinessValue(settings?.brandName) || BUSINESS_CONFIG.brandName;
  const legalName = sanitizeBusinessValue(BUSINESS_CONFIG.legalNamePlaceholder);
  const gstin = sanitizeBusinessValue(BUSINESS_CONFIG.credentialsPlaceholders.gstin);
  const salesEmail = sanitizeBusinessValue(
    settings?.salesEmail ?? DEFAULT_BUSINESS_SETTINGS.salesEmail,
  );
  const phoneNumber = sanitizeBusinessValue(
    settings?.phoneNumber ?? DEFAULT_BUSINESS_SETTINGS.phoneNumber,
  );
  const address = sanitizeBusinessValue(
    settings?.address ?? DEFAULT_BUSINESS_SETTINGS.address,
  );
  const showroom = resolveShowroomLocation(settings);
  const hasMap = buildGoogleMapsPlaceUrl(showroom.latitude, showroom.longitude);

  const sameAs = [
    sanitizeBusinessValue(settings?.socialLinks?.instagram),
    sanitizeBusinessValue(settings?.socialLinks?.facebook),
    sanitizeBusinessValue(settings?.socialLinks?.youtube),
  ].filter((url): url is string => Boolean(url && /^https?:\/\//i.test(url)));

  const contactPoint: Record<string, unknown> | undefined =
    salesEmail || phoneNumber
      ? {
          '@type': 'ContactPoint',
          ...(salesEmail ? { email: salesEmail } : {}),
          ...(phoneNumber ? { telephone: phoneNumber } : {}),
          contactType: 'sales',
          areaServed: ['IN', 'US', 'GB', 'AE', 'SG', 'EU'],
          availableLanguage: ['English', 'Hindi'],
        }
      : undefined;

  return {
    '@context': 'https://schema.org',
    '@type': ['Organization', 'LocalBusiness'],
    name: brandName,
    ...(legalName ? { legalName } : {}),
    ...(gstin ? { taxID: gstin } : {}),
    url: siteUrl,
    logo: toAbsoluteUrl('/assets/images/mk_traders_emblem_1796147041374.jpg'),
    description: BUSINESS_CONFIG.tagline,
    ...(phoneNumber ? { telephone: phoneNumber } : {}),
    ...(salesEmail ? { email: salesEmail } : {}),
    ...(contactPoint ? { contactPoint } : {}),
    geo: {
      '@type': 'GeoCoordinates',
      latitude: showroom.latitude,
      longitude: showroom.longitude,
    },
    hasMap,
    ...(address
      ? {
          address: {
            '@type': 'PostalAddress',
            streetAddress: address,
            addressLocality: 'Rampur',
            addressRegion: 'Uttar Pradesh',
            postalCode: '244927',
            addressCountry: 'IN',
          },
        }
      : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
}

export function buildWebSiteJsonLd(): Record<string, unknown> {
  const siteUrl = getSiteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: BUSINESS_CONFIG.brandName,
    url: siteUrl,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${siteUrl}/search?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
}

export function buildBreadcrumbJsonLd(items: BreadcrumbItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((crumb, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: crumb.name,
      item: toAbsoluteUrl(crumb.path),
    })),
  };
}

/**
 * Generates strictly truthful Schema.org Product JSON-LD using ONLY real catalog fields
 * and real approved verified-buyer reviews (never invents ratings or reviews).
 */
export function buildProductJsonLd(
  product: Product,
  reviewSummary?: ProductReviewSummary,
): Record<string, unknown> {
  const prices = product.variants.map((v) => v.priceINR).filter((n) => Number.isFinite(n) && n > 0);
  const lowPrice = prices.length > 0 ? Math.min(...prices) : undefined;
  const highPrice = prices.length > 0 ? Math.max(...prices) : undefined;
  const firstSku = product.variants[0]?.sku || product.id;

  const rawImages = [
    ...(product.ogImage ? [product.ogImage] : []),
    ...product.images.map((img) => img.src),
  ];
  const images = Array.from(new Set(rawImages.filter(Boolean))).map((src) =>
    toAbsoluteUrl(resolveMediaUrl(src)),
  );

  const safeCanonical = sanitizeBusinessValue(product.canonicalUrl);
  const productUrl = safeCanonical
    ? toAbsoluteUrl(safeCanonical)
    : toAbsoluteUrl(`/product/${product.slug}`);

  const availability =
    product.availability === 'out_of_stock'
      ? 'https://schema.org/OutOfStock'
      : product.availability === 'bulk_enquiry'
      ? 'https://schema.org/PreOrder'
      : 'https://schema.org/InStock';

  const offers =
    lowPrice !== undefined && highPrice !== undefined && product.variants.length > 1
      ? {
          '@type': 'AggregateOffer',
          priceCurrency: 'INR',
          lowPrice,
          highPrice,
          offerCount: product.variants.length,
          availability,
          url: productUrl,
        }
      : lowPrice !== undefined
      ? {
          '@type': 'Offer',
          priceCurrency: 'INR',
          price: lowPrice,
          availability,
          url: productUrl,
          seller: {
            '@type': 'Organization',
            name: BUSINESS_CONFIG.brandName,
          },
        }
      : undefined;

  const hasApprovedReviews =
    Boolean(reviewSummary) &&
    (reviewSummary?.reviewCount || 0) > 0 &&
    typeof reviewSummary?.averageRating === 'number';

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.seoDescription || product.shortSubtitle || product.description,
    sku: firstSku,
    image: images,
    brand: {
      '@type': 'Brand',
      name: BUSINESS_CONFIG.brandName,
    },
    category: product.categoryName,
    url: productUrl,
    ...(offers ? { offers } : {}),
    ...(hasApprovedReviews && reviewSummary
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: reviewSummary.averageRating,
            reviewCount: reviewSummary.reviewCount,
            bestRating: 5,
            worstRating: 1,
          },
          review: reviewSummary.reviews.slice(0, 5).map((rev) => ({
            '@type': 'Review',
            author: {
              '@type': 'Person',
              name: rev.reviewerName,
            },
            datePublished: rev.createdAt.slice(0, 10),
            reviewRating: {
              '@type': 'Rating',
              ratingValue: rev.rating,
              bestRating: 5,
              worstRating: 1,
            },
            ...(rev.title ? { name: rev.title } : {}),
            reviewBody: rev.body,
          })),
        }
      : {}),
  };
}

export function buildCollectionJsonLd(
  category: CategoryInfo,
  products: Product[],
): Record<string, unknown> {
  const safeCanonical = sanitizeBusinessValue(category.canonicalUrl);
  const url = safeCanonical
    ? toAbsoluteUrl(safeCanonical)
    : toAbsoluteUrl(`/category/${category.slug}`);

  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `${category.name} | ${BUSINESS_CONFIG.brandName}`,
    description: category.seoDescription || category.tagline,
    url,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: products.length,
      itemListElement: products.slice(0, 24).map((product, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: product.name,
        url: toAbsoluteUrl(`/product/${product.slug}`),
      })),
    },
  };
}

export function buildFaqJsonLd(
  faqs: Array<{ question: string; answer: string }>,
): Record<string, unknown> {
  const validFaqs = faqs.filter((f) => f.question?.trim() && f.answer?.trim());
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: validFaqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question.trim(),
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer.trim(),
      },
    })),
  };
}
