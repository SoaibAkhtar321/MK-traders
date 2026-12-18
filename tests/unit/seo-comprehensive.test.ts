import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../next.config';
import { CATEGORIES } from '../../src/data/categories';
import { PRODUCTS } from '../fixtures/legacyProducts';
import {
  DEFAULT_OG_IMAGE,
  buildCategoriesCollectionJsonLd,
  buildOrganizationJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
  buildWebPageJsonLd,
  buildWebSiteJsonLd,
} from '../../src/lib/seo';

const ROOT = process.cwd();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Technical & On-Page SEO helpers (src/lib/seo.ts)', () => {
  it('always emits OpenGraph and Twitter images with resolved URLs and known dimensions', () => {
    const defaultMeta = buildPageMetadata({
      title: 'About MK Traders | Rampur Multi-Category Trading Store',
      description: 'Learn about MK Traders in Rampur, Uttar Pradesh.',
      path: '/about',
    });

    expect(defaultMeta.alternates?.canonical).toBe('https://mktraders.cc/about');
    const ogImages = (defaultMeta.openGraph as { images?: Array<{ url: string; width?: number; height?: number }> })
      ?.images;
    expect(ogImages).toHaveLength(1);
    expect(ogImages?.[0]?.url).toBe(`https://mktraders.cc${DEFAULT_OG_IMAGE}`);
    expect(ogImages?.[0]?.width).toBe(1000);
    expect(ogImages?.[0]?.height).toBe(558);

    const twImages = (defaultMeta.twitter as { images?: string[] })?.images;
    expect(twImages).toEqual([`https://mktraders.cc${DEFAULT_OG_IMAGE}`]);

    const robots = defaultMeta.robots as {
      index?: boolean;
      follow?: boolean;
      googleBot?: Record<string, unknown>;
    };
    expect(robots.index).toBe(true);
    expect(robots.follow).toBe(true);
    expect(robots.googleBot).toMatchObject({
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    });
  });

  it('supports noindex, nofollow and noindex, follow plus custom other metadata', () => {
    const savedMeta = buildPageMetadata({
      title: 'Saved Wishlist | MK Traders',
      description: 'Saved products.',
      path: '/shop',
      noIndex: true,
      followOnNoIndex: false,
    });
    expect(savedMeta.robots).toMatchObject({
      index: false,
      follow: false,
      nocache: true,
      googleBot: { index: false, follow: false },
    });

    const filteredMeta = buildPageMetadata({
      title: 'Trending Products | MK Traders',
      description: 'Trending products.',
      path: '/shop',
      noIndex: true,
      followOnNoIndex: true,
      other: {
        'product:price:currency': 'INR',
      },
    });
    expect(filteredMeta.robots).toMatchObject({
      index: false,
      follow: true,
      googleBot: { index: false, follow: true },
    });
    expect(filteredMeta.other).toEqual({ 'product:price:currency': 'INR' });
  });

  it('builds valid Organization + LocalBusiness JSON-LD without personal legal names, unverified areas/languages, hardcoded address subfields, or placeholders', () => {
    const orgLd = buildOrganizationJsonLd();
    expect(orgLd['@type']).toEqual(['Organization', 'LocalBusiness']);
    expect(orgLd.name).toBe('MK Traders');
    expect(orgLd.legalName).toBeUndefined();
    expect(orgLd.url).toBe('https://mktraders.cc');
    expect(orgLd.logo).toBe('https://mktraders.cc/assets/images/mk_traders_emblem_1796147041374.jpg');
    expect(orgLd.image).toBe(
      'https://mktraders.cc/assets/images/storefront_dual_proprietor_banner_1796926801319.jpg',
    );

    const contactPoint = orgLd.contactPoint as Record<string, unknown> | undefined;
    expect(contactPoint).toMatchObject({
      '@type': 'ContactPoint',
      contactType: 'sales',
    });
    expect(contactPoint?.areaServed).toBeUndefined();
    expect(contactPoint?.availableLanguage).toBeUndefined();

    const defaultAddress = orgLd.address as Record<string, unknown> | undefined;
    expect(defaultAddress?.['@type']).toBe('PostalAddress');
    expect(typeof defaultAddress?.streetAddress).toBe('string');
    expect(defaultAddress?.addressLocality).toBeUndefined();
    expect(defaultAddress?.addressRegion).toBeUndefined();
    expect(defaultAddress?.postalCode).toBeUndefined();
    // Only the country is emitted (the business is always in India); locality, region and postal
    // code stay out because they must not contradict an admin-edited address.
    expect(defaultAddress?.addressCountry).toBe('IN');

    const customAddressLd = buildOrganizationJsonLd({
      address: 'Plot 14, Trade Market, Moradabad, Uttar Pradesh',
    });
    expect(customAddressLd.address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: 'Plot 14, Trade Market, Moradabad, Uttar Pradesh',
      addressCountry: 'IN',
    });

    const withPlaceholders = buildOrganizationJsonLd({
      salesEmail: 'info@example.com',
      phoneNumber: '+91 00000 00000',
      address: '[Street Address to be updated]',
      businessHours: 'Open 24/7 placeholder',
    });
    expect(withPlaceholders.email).toBeUndefined();
    expect(withPlaceholders.telephone).toBeUndefined();
    expect(withPlaceholders.address).toBeUndefined();
    expect(withPlaceholders.openingHoursSpecification).toBeUndefined();
  });

  it('builds WebSite JSON-LD without SearchAction since /search is disallowed/noindexed', () => {
    const siteLd = buildWebSiteJsonLd();
    expect(siteLd['@type']).toBe('WebSite');
    expect(siteLd.url).toBe('https://mktraders.cc');
    expect(siteLd.potentialAction).toBeUndefined();
  });

  it('builds strictly truthful Product JSON-LD with AggregateOffer/Offer, real availability, and no fake ratings', () => {
    const multiVariantProduct = {
      ...PRODUCTS[0],
      availability: 'in_stock' as const,
      variants: [
        {
          id: 'v-zero',
          label: 'Sample Free',
          sellingUnit: 'pack',
          weightOrSize: '50g',
          priceINR: 0,
          sku: 'FREE-0',
          minOrderQty: 1,
          inStock: true,
        },
        {
          id: 'v-1',
          label: '1 kg Pack',
          sellingUnit: 'kg',
          weightOrSize: '1 kg',
          priceINR: 180,
          sku: 'SKU-1',
          minOrderQty: 1,
          inStock: true,
        },
        {
          id: 'v-2',
          label: '25 kg Bag',
          sellingUnit: 'bag',
          weightOrSize: '25 kg',
          priceINR: 3400,
          sku: 'SKU-25',
          minOrderQty: 1,
          inStock: false,
        },
      ],
    };

    const ld = buildProductJsonLd(multiVariantProduct);
    expect(ld['@type']).toBe('Product');
    expect(ld.aggregateRating).toBeUndefined();
    expect(ld.review).toBeUndefined();
    const offers = ld.offers as {
      '@type': string;
      lowPrice: number;
      highPrice: number;
      offerCount: number;
      offers: Array<{ sku: string; price: number; availability: string }>;
    };
    expect(offers['@type']).toBe('AggregateOffer');
    expect(offers.lowPrice).toBe(180);
    expect(offers.highPrice).toBe(3400);
    expect(offers.offerCount).toBe(2);
    expect(offers.offers).toHaveLength(2);
    expect(offers.offers[0]).toMatchObject({
      sku: 'SKU-1',
      price: 180,
      availability: 'https://schema.org/InStock',
    });
    expect(offers.offers[1]).toMatchObject({
      sku: 'SKU-25',
      price: 3400,
      availability: 'https://schema.org/OutOfStock',
    });

    const outOfStockProduct = {
      ...PRODUCTS[0],
      availability: 'in_stock' as const,
      variants: [
        {
          id: 'v-oos',
          label: '5 kg',
          sellingUnit: 'bag',
          weightOrSize: '5 kg',
          priceINR: 720,
          sku: 'SKU-OOS',
          minOrderQty: 1,
          inStock: false,
        },
      ],
    };
    const oosLd = buildProductJsonLd(outOfStockProduct);
    expect(oosLd.offers).toMatchObject({
      '@type': 'Offer',
      price: 720,
      availability: 'https://schema.org/OutOfStock',
    });

    const withReviews = buildProductJsonLd(outOfStockProduct, {
      reviewCount: 1,
      averageRating: 5,
      reviews: [
        {
          id: 'r1',
          productId: outOfStockProduct.id,
          reviewerName: 'A. Khan',
          rating: 5,
          title: 'Clean grain',
          body: 'Packed well and delivered cleanly.',
          verifiedPurchase: true,
          createdAt: '2026-10-12T10:00:00.000Z',
        },
      ],
    });
    expect(withReviews.aggregateRating).toMatchObject({
      '@type': 'AggregateRating',
      ratingValue: 5,
      reviewCount: 1,
    });

    const bulkEnquiryProduct = {
      ...PRODUCTS[0],
      availability: 'bulk_enquiry' as const,
      variants: [
        {
          id: 'v-bulk',
          label: '100 kg Lot',
          sellingUnit: 'lot',
          weightOrSize: '100 kg',
          priceINR: 8500,
          sku: 'SKU-BULK',
          minOrderQty: 1,
          inStock: true,
        },
      ],
    };
    const bulkLd = buildProductJsonLd(bulkEnquiryProduct);
    const bulkOffer = bulkLd.offers as { availability?: string };
    expect(bulkOffer.availability).toBeUndefined();
    expect(JSON.stringify(bulkLd)).not.toContain('PreOrder');
  });

  it('builds WebPage and Categories CollectionPage JSON-LD with canonical URLs', () => {
    const webPage = buildWebPageJsonLd({
      name: 'About MK Traders | Rampur Multi-Category Trading Store',
      description: 'About description',
      path: '/about',
      pageType: 'AboutPage',
    });
    expect(webPage['@type']).toBe('AboutPage');
    expect(webPage.url).toBe('https://mktraders.cc/about');

    const catsLd = buildCategoriesCollectionJsonLd(CATEGORIES);
    expect(catsLd['@type']).toBe('CollectionPage');
    expect(catsLd.url).toBe('https://mktraders.cc/categories');
    const mainEntity = catsLd.mainEntity as { numberOfItems: number; itemListElement: unknown[] };
    expect(mainEntity.numberOfItems).toBe(CATEGORIES.length);
    expect(mainEntity.itemListElement).toHaveLength(CATEGORIES.length);
  });
});

describe('Route Metadata, Private Noindex Headers, and View Hygiene', () => {
  it('configures /shop dynamic metadata to noindex wishlist and filtered views cleanly', async () => {
    const shopPage = await import('../../src/app/shop/page');

    const cleanMeta = await shopPage.generateMetadata({
      searchParams: Promise.resolve({}),
    });
    expect(cleanMeta.robots).toMatchObject({ index: true, follow: true });
    expect(cleanMeta.alternates?.canonical).toBe('https://mktraders.cc/shop');

    const savedMeta = await shopPage.generateMetadata({
      searchParams: Promise.resolve({ saved: '1' }),
    });
    expect(savedMeta.title).toBe('Saved Wishlist | MK Traders');
    expect(savedMeta.robots).toMatchObject({ index: false, follow: false });

    const filteredMeta = await shopPage.generateMetadata({
      searchParams: Promise.resolve({ filter: 'popular' }),
    });
    expect(filteredMeta.title).toBe('Trending Products | MK Traders');
    expect(filteredMeta.robots).toMatchObject({ index: false, follow: true });
    expect(filteredMeta.alternates?.canonical).toBe('https://mktraders.cc/shop');

    const searchMeta = await shopPage.generateMetadata({
      searchParams: Promise.resolve({ q: 'basmati' }),
    });
    expect(searchMeta.title).toBe('Search "basmati" | MK Traders');
    expect(searchMeta.robots).toMatchObject({ index: false, follow: true });
  });

  it('sets X-Robots-Tag: noindex, nofollow headers on private/transactional routes in next.config.ts', async () => {
    const headersList = (await nextConfig.headers?.()) ?? [];
    const headerSources = headersList.map((entry) => entry.source);

    for (const expectedPrivateSource of [
      '/admin',
      '/admin/:path*',
      '/account',
      '/cart',
      '/checkout',
      '/payment',
      '/order-confirmation',
      '/track-order',
      '/login',
      '/signup',
      '/search',
    ]) {
      expect(headerSources).toContain(expectedPrivateSource);
    }

    const adminRule = headersList.find((h) => h.source === '/admin/:path*');
    expect(adminRule?.headers).toContainEqual({
      key: 'X-Robots-Tag',
      value: 'noindex, nofollow',
    });
  });

  it('enforces explicit image dimensions and LCP fetchPriority on primary public views', () => {
    const aboutSrc = fs.readFileSync(path.join(ROOT, 'src/views/AboutPage.tsx'), 'utf8');
    expect(aboutSrc).toContain('width={1376}');
    expect(aboutSrc).toContain('height={768}');
    expect(aboutSrc).toContain('fetchPriority="high"');
    expect(aboutSrc).toContain('width={896}');
    expect(aboutSrc).toContain('height={1200}');
    expect(aboutSrc).toContain('width={1086}');
    expect(aboutSrc).toContain('height={1448}');

    const heroSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/MarketplaceHeroBanner.tsx'),
      'utf8',
    );
    expect(heroSrc).toContain("fetchPriority={activeSlide === 0 && idx < 2 ? 'high' : 'auto'}");

    const pdpSrc = fs.readFileSync(
      path.join(ROOT, 'src/views/ProductDetailPage.tsx'),
      'utf8',
    );
    expect(pdpSrc).toContain('fetchPriority="high"');
    expect(pdpSrc).toContain('width={64}');
  });

  it('sets the exact homepage title and product-category description in src/app/page.tsx', async () => {
    const homePageModule = await import('../../src/app/page');
    expect(homePageModule.metadata.title).toBe(
      'MK Traders | Rice, Honey, Spices, Clothing & Wholesale Products',
    );
    expect(homePageModule.metadata.description).toBe(
      'Shop quality rice, natural honey, spices, clothing, copper and brass utensils, and gate hardware at MK Traders. Explore retail and wholesale products with bulk enquiry and delivery across India.',
    );
    expect(homePageModule.metadata.alternates?.canonical).toBe('https://mktraders.cc/');
  });

  it('does not wrap category, product, contact, shop, or search routes in outer Suspense fallback H1 shells', () => {
    for (const relPath of [
      'src/app/category/[slug]/page.tsx',
      'src/app/product/[slug]/page.tsx',
      'src/app/contact/page.tsx',
      'src/app/shop/page.tsx',
      'src/app/search/page.tsx',
    ]) {
      const source = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      expect(source).not.toContain('<h1');
      expect(source).not.toContain('<Suspense');
    }
  });
});
