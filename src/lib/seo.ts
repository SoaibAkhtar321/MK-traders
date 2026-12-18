import type { Metadata } from 'next';
import {
  BUSINESS_CONFIG,
  CANONICAL_PRODUCTION_ORIGIN,
  DEFAULT_BUSINESS_SETTINGS,
  buildGoogleMapsPlaceUrl,
  isNonCanonicalDevHostname,
  normalizeSiteOrigin,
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
    const normalized = normalizeSiteOrigin(raw);
    if (normalized) return normalized;
  }
  return CANONICAL_PRODUCTION_ORIGIN;
}

export function toAbsoluteUrl(pathOrUrl: string): string {
  const siteUrl = getSiteUrl();
  if (!pathOrUrl) return siteUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    try {
      const parsed = new URL(pathOrUrl);
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'mktraders.cc' ||
        host === 'www.mktraders.cc' ||
        host === 'mktraders.in' ||
        host === 'www.mktraders.in'
      ) {
        return `${siteUrl}${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
    } catch {
      return pathOrUrl;
    }
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${siteUrl}${normalizedPath}`;
}

export function resolveCanonicalUrl(overrideUrl: string | undefined, fallbackPath: string): string {
  const safeOverride = sanitizeBusinessValue(overrideUrl);
  if (!safeOverride) {
    return toAbsoluteUrl(fallbackPath);
  }
  if (/^https?:\/\//i.test(safeOverride)) {
    try {
      const parsed = new URL(safeOverride);
      const host = parsed.hostname.toLowerCase();
      if (isNonCanonicalDevHostname(host)) {
        return toAbsoluteUrl(fallbackPath);
      }
      const cleanPath =
        parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/, '') || '/';
      if (
        host === 'mktraders.cc' ||
        host === 'www.mktraders.cc' ||
        host === 'mktraders.in' ||
        host === 'www.mktraders.in'
      ) {
        return `${getSiteUrl()}${cleanPath}`;
      }
      return `https://${parsed.host}${cleanPath}`;
    } catch {
      return toAbsoluteUrl(fallbackPath);
    }
  }
  return toAbsoluteUrl(safeOverride);
}

export const DEFAULT_OG_IMAGE = '/assets/images/hero_mk_traders_export_1795808401964.jpg';

const KNOWN_IMAGE_DIMENSIONS: Record<string, { width: number; height: number }> = {
  '/assets/images/hero_mk_traders_export_1795808401964.jpg': { width: 1000, height: 558 },
  '/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg': {
    width: 1376,
    height: 768,
  },
  '/assets/images/storefront_proprietor_logo_1796863099563.jpg': { width: 1376, height: 768 },
  '/assets/images/banner_brass_atelier_wide_1795814733563.jpg': { width: 1000, height: 558 },
  '/assets/images/banner_honey_amber_wide_1795814739240.jpg': { width: 1000, height: 558 },
  '/assets/images/banner_marketplace_essentials_1795894536395.jpg': { width: 1000, height: 558 },
  '/assets/images/banner_rice_harvest_wide_1795814740110.jpg': { width: 1000, height: 558 },
  '/assets/images/banner_spices_editorial_wide_1795814740717.jpg': { width: 1000, height: 558 },
  '/assets/images/mk_traders_emblem_1796147041374.jpg': { width: 1000, height: 1000 },
  '/assets/images/brassware_shop_solo_1796863093649.jpg': { width: 896, height: 1200 },
};

function resolveImageDimensions(pathOrUrl: string): { width?: number; height?: number } {
  const known = KNOWN_IMAGE_DIMENSIONS[pathOrUrl];
  if (known) return known;
  if (pathOrUrl.startsWith('/assets/images/')) {
    return { width: 1000, height: 747 };
  }
  return {};
}

export function buildPageMetadata({
  title,
  description,
  path,
  canonicalUrl,
  image,
  type = 'website',
  noIndex = false,
  followOnNoIndex = false,
  other,
}: {
  title: string;
  description: string;
  path: string;
  canonicalUrl?: string;
  image?: string;
  type?: 'website' | 'article';
  noIndex?: boolean;
  followOnNoIndex?: boolean;
  other?: Record<string, string | number | (string | number)[]>;
}): Metadata {
  const canonical = resolveCanonicalUrl(canonicalUrl, path);
  const rawImage = image?.trim() || DEFAULT_OG_IMAGE;
  const normalizedLocalPath = rawImage.startsWith('/') ? rawImage : '';
  const dims = normalizedLocalPath ? resolveImageDimensions(normalizedLocalPath) : {};
  const resolvedImage = toAbsoluteUrl(resolveMediaUrl(rawImage));

  return {
    title,
    description,
    alternates: {
      canonical,
    },
    robots: noIndex
      ? {
          index: false,
          follow: followOnNoIndex,
          nocache: true,
          googleBot: {
            index: false,
            follow: followOnNoIndex,
          },
        }
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            'max-image-preview': 'large',
            'max-snippet': -1,
            'max-video-preview': -1,
          },
        },
    openGraph: {
      type,
      siteName: BUSINESS_CONFIG.brandName,
      title,
      description,
      url: canonical,
      locale: 'en_IN',
      images: [
        {
          url: resolvedImage,
          ...(dims.width ? { width: dims.width } : {}),
          ...(dims.height ? { height: dims.height } : {}),
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [resolvedImage],
    },
    ...(other && Object.keys(other).length > 0 ? { other } : {}),
  };
}

/**
 * Generates Organization / LocalBusiness JSON-LD from live business settings.
 * Strictly omits email, telephone, address, contactPoint, hours, and sameAs whenever values
 * are empty, unverified, or placeholders.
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
  const businessHours = sanitizeBusinessValue(
    settings?.businessHours ?? DEFAULT_BUSINESS_SETTINGS.businessHours,
  );
  const showroom = resolveShowroomLocation(settings);
  const hasMap = buildGoogleMapsPlaceUrl(showroom.latitude, showroom.longitude);

  const hasStandardMonSatHours =
    Boolean(businessHours) &&
    /monday/i.test(businessHours as string) &&
    /saturday/i.test(businessHours as string) &&
    /09:30\s*am/i.test(businessHours as string) &&
    /06:30\s*pm/i.test(businessHours as string);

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
          areaServed: ['IN', 'US', 'GB', 'AE', 'SG', 'AU', 'CA', 'JP', 'KW'],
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
    image: toAbsoluteUrl('/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg'),
    description: BUSINESS_CONFIG.tagline,
    ...(phoneNumber ? { telephone: phoneNumber } : {}),
    ...(salesEmail ? { email: salesEmail } : {}),
    ...(contactPoint ? { contactPoint } : {}),
    ...(hasStandardMonSatHours
      ? {
          openingHoursSpecification: [
            {
              '@type': 'OpeningHoursSpecification',
              dayOfWeek: [
                'Monday',
                'Tuesday',
                'Wednesday',
                'Thursday',
                'Friday',
                'Saturday',
              ],
              opens: '09:30',
              closes: '18:30',
            },
          ],
        }
      : {}),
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
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${siteUrl}/search?q={search_term_string}`,
      },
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

export function buildWebPageJsonLd({
  name,
  description,
  path,
  pageType = 'WebPage',
}: {
  name: string;
  description: string;
  path: string;
  pageType?: 'WebPage' | 'AboutPage' | 'ContactPage' | 'CollectionPage';
}): Record<string, unknown> {
  const url = toAbsoluteUrl(path);
  return {
    '@context': 'https://schema.org',
    '@type': pageType,
    name,
    description,
    url,
    isPartOf: {
      '@type': 'WebSite',
      name: BUSINESS_CONFIG.brandName,
      url: getSiteUrl(),
    },
  };
}

/**
 * Generates strictly truthful Schema.org Product JSON-LD using ONLY real catalog fields
 * and real approved verified-buyer reviews (never invents ratings, reviews, or fake prices).
 */
export function buildProductJsonLd(
  product: Product,
  reviewSummary?: ProductReviewSummary,
): Record<string, unknown> {
  const pricedVariants = product.variants.filter(
    (v) => Number.isFinite(v.priceINR) && v.priceINR > 0,
  );
  const prices = pricedVariants.map((v) => v.priceINR);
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

  const productUrl = resolveCanonicalUrl(product.canonicalUrl, `/product/${product.slug}`);
  const allVariantsOutOfStock =
    product.variants.length > 0 && product.variants.every((v) => v.inStock === false);

  const availability =
    product.availability === 'out_of_stock' || allVariantsOutOfStock
      ? 'https://schema.org/OutOfStock'
      : product.availability === 'bulk_enquiry'
      ? 'https://schema.org/PreOrder'
      : 'https://schema.org/InStock';

  const offers =
    lowPrice !== undefined &&
    highPrice !== undefined &&
    pricedVariants.length > 1 &&
    lowPrice !== highPrice
      ? {
          '@type': 'AggregateOffer',
          priceCurrency: 'INR',
          lowPrice,
          highPrice,
          offerCount: pricedVariants.length,
          availability,
          url: productUrl,
          offers: pricedVariants.map((variant) => ({
            '@type': 'Offer',
            sku: variant.sku || firstSku,
            priceCurrency: 'INR',
            price: variant.priceINR,
            availability:
              product.availability === 'out_of_stock' || variant.inStock === false
                ? 'https://schema.org/OutOfStock'
                : product.availability === 'bulk_enquiry'
                ? 'https://schema.org/PreOrder'
                : 'https://schema.org/InStock',
            url: productUrl,
            seller: {
              '@type': 'Organization',
              name: BUSINESS_CONFIG.brandName,
            },
          })),
        }
      : lowPrice !== undefined
      ? {
          '@type': 'Offer',
          sku: firstSku,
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
    ...(images.length > 0 ? { image: images } : {}),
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
  const url = resolveCanonicalUrl(category.canonicalUrl, `/category/${category.slug}`);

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

export function buildCategoriesCollectionJsonLd(
  categories: CategoryInfo[],
): Record<string, unknown> {
  const url = toAbsoluteUrl('/categories');
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `All Product Categories | ${BUSINESS_CONFIG.brandName}`,
    description:
      'Explore all six MK Traders categories: Rice & Grains, Honey, Spices & Masala, Clothing, Copper & Brass Utensils, and Gate Hardware & Fittings.',
    url,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: categories.length,
      itemListElement: categories.map((category, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: category.name,
        url: toAbsoluteUrl(`/category/${category.slug}`),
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
