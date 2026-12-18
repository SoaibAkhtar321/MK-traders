import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { ProductDetailPage } from '../../../views/ProductDetailPage';
import {
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildPageMetadata,
  buildProductJsonLd,
} from '../../../lib/seo';
import {
  getServerApprovedProductReviews,
  getServerCatalog,
  getServerProductBySlug,
} from '../../../lib/server/catalog';

export const revalidate = 120;

export async function generateStaticParams() {
  const products = await getServerCatalog();
  return products.map((product) => ({ slug: product.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const product = await getServerProductBySlug(slug);

  if (!product) {
    notFound();
  }

  const prices = product.variants
    .map((v) => v.priceINR)
    .filter((n) => Number.isFinite(n) && n > 0);
  const minPriceINR = prices.length > 0 ? Math.min(...prices) : null;

  const fallbackDesc = `${product.name} in ${product.categoryName}${
    minPriceINR !== null ? ` — starting at ₹${minPriceINR.toLocaleString('en-IN')}` : ''
  }. Available in retail & bulk packs at MK Traders.`;

  const seoDescription =
    product.seoDescription && product.seoDescription.trim() !== product.name
      ? product.seoDescription.trim()
      : product.shortSubtitle && product.shortSubtitle.trim() !== product.name
      ? product.shortSubtitle.trim()
      : product.description?.trim() || fallbackDesc;

  const allVariantsOutOfStock =
    product.variants.length > 0 && product.variants.every((v) => v.inStock === false);
  const isOutOfStock = product.availability === 'out_of_stock' || allVariantsOutOfStock;

  return buildPageMetadata({
    title: product.seoTitle?.trim() || `${product.name} | MK Traders`,
    description: seoDescription,
    path: `/product/${product.slug}`,
    canonicalUrl: product.canonicalUrl,
    image: product.ogImage || product.images.find((i) => i.isPrimary)?.src || product.images[0]?.src,
    other: {
      ...(minPriceINR !== null
        ? {
            'product:price:amount': String(minPriceINR),
            'product:price:currency': 'INR',
          }
        : {}),
      'product:availability': isOutOfStock ? 'out of stock' : 'in stock',
      'product:brand': 'MK Traders',
      'product:category': product.categoryName,
    },
  });
}

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = await getServerProductBySlug(slug);

  if (!product) {
    notFound();
  }

  const reviewSummary = await getServerApprovedProductReviews(product.id);
  const validFaqs = (product.faqEntries || []).filter(
    (f) => f.question?.trim() && f.answer?.trim(),
  );

  const jsonLdItems: Record<string, unknown>[] = [
    buildProductJsonLd(product, reviewSummary),
    buildBreadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: product.categoryName, path: `/category/${product.category}` },
      { name: product.name, path: `/product/${product.slug}` },
    ]),
  ];

  if (validFaqs.length > 0) {
    jsonLdItems.push(buildFaqJsonLd(validFaqs));
  }

  const validPrices = product.variants
    .map((v) => v.priceINR)
    .filter((n) => Number.isFinite(n) && n > 0);
  const startingPriceINR = validPrices.length > 0 ? Math.min(...validPrices) : null;

  return (
    <>
      <JsonLd data={jsonLdItems} />
      <Suspense
        fallback={
          <div className="min-h-[85vh] bg-[#F8F6F1] py-6">
            <div className="mk-container space-y-4">
              <nav aria-label="Breadcrumb" className="text-xs text-[#2E352D] flex items-center gap-2">
                <Link href="/" className="hover:text-[#173F32]">Home</Link>
                <span aria-hidden="true">/</span>
                <Link href={`/category/${product.category}`} className="hover:text-[#173F32]">
                  {product.categoryName}
                </Link>
                <span aria-hidden="true">/</span>
                <span className="font-semibold text-[#141914]">{product.name}</span>
              </nav>
              <div className="bg-white rounded-2xl border border-[#E6E0D4] p-6 space-y-3">
                <p className="text-xs font-semibold text-[#6B4C1A]">{product.categoryName}</p>
                <h1 className="text-xl sm:text-2xl lg:text-[1.75rem] font-bold text-[#1F241E] leading-snug">
                  {product.name}
                </h1>
                {product.shortSubtitle && (
                  <p className="text-sm text-[#262D25]">{product.shortSubtitle}</p>
                )}
                {startingPriceINR !== null && (
                  <p className="text-xl font-bold text-[#173F32]">
                    ₹{startingPriceINR.toLocaleString('en-IN')}
                  </p>
                )}
                {product.description && (
                  <p className="text-sm text-[#262D25] leading-relaxed">{product.description}</p>
                )}
              </div>
            </div>
          </div>
        }
      >
        <ProductDetailPage slug={product.slug} />
      </Suspense>
    </>
  );
}
