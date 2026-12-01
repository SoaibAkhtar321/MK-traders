import type { Metadata } from 'next';
import { BUSINESS_CONFIG } from '../config/business';
import { resolveMediaUrl } from './mediaUrl';
import type { CategoryInfo, Product } from '../types/store';

export interface BreadcrumbItem {
  name: string;
  path: string;
}

export function getSiteUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.APP_URL ||
    'https://mktraders.in';
  return raw.trim().replace(/\/+$/, '');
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
  image,
  type = 'website',
  noIndex = false,
}: {
  title: string;
  description: string;
  path: string;
  image?: string;
  type?: 'website' | 'article';
  noIndex?: boolean;
}): Metadata {
  const canonical = toAbsoluteUrl(path);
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

export function buildOrganizationJsonLd(): Record<string, unknown> {
  const siteUrl = getSiteUrl();
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: BUSINESS_CONFIG.brandName,
    url: siteUrl,
    logo: toAbsoluteUrl('/assets/images/mk_traders_emblem_1796147041374.jpg'),
    description: BUSINESS_CONFIG.tagline,
    contactPoint: {
      '@type': 'ContactPoint',
      email: BUSINESS_CONFIG.emailPlaceholder,
      telephone: BUSINESS_CONFIG.phonePlaceholder,
      contactType: 'sales',
      areaServed: ['IN', 'US', 'GB', 'AE', 'SG', 'EU'],
      availableLanguage: ['English', 'Hindi'],
    },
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
 * Generates strictly truthful Schema.org Product JSON-LD using ONLY real catalog fields.
 * Never invents ratings, reviews, or fake stock counts.
 */
export function buildProductJsonLd(product: Product): Record<string, unknown> {
  const prices = product.variants.map((v) => v.priceINR).filter((n) => Number.isFinite(n) && n > 0);
  const lowPrice = prices.length > 0 ? Math.min(...prices) : undefined;
  const highPrice = prices.length > 0 ? Math.max(...prices) : undefined;
  const firstSku = product.variants[0]?.sku || product.id;
  const images = product.images.map((img) => toAbsoluteUrl(resolveMediaUrl(img.src)));
  const productUrl = toAbsoluteUrl(`/product/${product.slug}`);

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

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.shortSubtitle || product.description,
    sku: firstSku,
    image: images,
    brand: {
      '@type': 'Brand',
      name: BUSINESS_CONFIG.brandName,
    },
    category: product.categoryName,
    url: productUrl,
    ...(offers ? { offers } : {}),
  };
}

export function buildCollectionJsonLd(
  category: CategoryInfo,
  products: Product[],
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: `${category.name} | ${BUSINESS_CONFIG.brandName}`,
    description: category.seoDescription || category.tagline,
    url: toAbsoluteUrl(`/category/${category.slug}`),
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
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };
}
