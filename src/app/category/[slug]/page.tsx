import { Suspense } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { JsonLd } from '../../../components/JsonLd';
import { CategoryPage } from '../../../views/CategoryPage';
import {
  buildBreadcrumbJsonLd,
  buildCollectionJsonLd,
  buildFaqJsonLd,
  buildPageMetadata,
} from '../../../lib/seo';
import {
  getServerCategories,
  getServerCategoryBySlug,
  getServerProductsByCategory,
} from '../../../lib/server/catalog';

export const revalidate = 300;

export async function generateStaticParams() {
  const categories = await getServerCategories();
  return categories.map((cat) => ({ slug: cat.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolvedSlug = slug === 'brass-utensils' ? 'copper-brass' : slug;
  const category = await getServerCategoryBySlug(resolvedSlug);

  if (!category) {
    notFound();
  }

  return buildPageMetadata({
    title: category.seoTitle,
    description: category.seoDescription,
    path: `/category/${category.slug}`,
    canonicalUrl: category.canonicalUrl,
    image: category.ogImage || category.heroImage,
  });
}

export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  if (slug === 'brass-utensils') {
    permanentRedirect('/category/copper-brass');
  }

  const category = await getServerCategoryBySlug(slug);
  if (!category) {
    notFound();
  }

  const products = await getServerProductsByCategory(category.slug);
  const validFaqs = (category.faqEntries || []).filter(
    (f) => f.question?.trim() && f.answer?.trim(),
  );

  const jsonLdItems: Record<string, unknown>[] = [
    buildCollectionJsonLd(category, products),
    buildBreadcrumbJsonLd([
      { name: 'Home', path: '/' },
      { name: 'Categories', path: '/categories' },
      { name: category.name, path: `/category/${category.slug}` },
    ]),
  ];

  if (validFaqs.length > 0) {
    jsonLdItems.push(buildFaqJsonLd(validFaqs));
  }

  return (
    <>
      <JsonLd data={jsonLdItems} />
      <Suspense
        fallback={
          <div className="bg-[#F8F6F1] pb-12">
            <section className="pt-4 pb-6 mk-container">
              <nav aria-label="Breadcrumb" className="text-xs text-[#2E352D] mb-3 flex items-center gap-2">
                <Link href="/" className="hover:text-[#173F32]">Home</Link>
                <span aria-hidden="true">/</span>
                <Link href="/categories" className="hover:text-[#173F32]">Categories</Link>
                <span aria-hidden="true">/</span>
                <span className="font-semibold text-[#141914]">{category.name}</span>
              </nav>
              <div className="rounded-xl border border-[#E2DACB] bg-[#F4EFE4] p-5 sm:p-6">
                <h1 className="text-xl sm:text-3xl font-bold text-[#141914] mb-2">
                  {category.name}
                </h1>
                <p className="text-xs sm:text-sm text-[#2E352D] leading-relaxed max-w-2xl">
                  {category.tagline}
                </p>
              </div>
              {products.length > 0 && (
                <ul className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                  {products.map((p) => (
                    <li key={p.id} className="bg-white rounded-xl border border-[#E2DACB] p-4">
                      <Link href={`/product/${p.slug}`} className="font-semibold text-sm text-[#141914] hover:text-[#173F32]">
                        {p.name}
                      </Link>
                      {p.shortSubtitle && (
                        <p className="text-xs text-[#2E352D] mt-1">{p.shortSubtitle}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        }
      >
        <CategoryPage slug={category.slug} />
      </Suspense>
    </>
  );
}
