import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Compass, ShoppingBag } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Page Not Found | MK Traders',
  description: 'The requested page or product could not be found on MK Traders.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function NotFound() {
  return (
    <section className="py-20 bg-[#F8F6F1] min-h-[65vh] flex items-center">
      <div className="mk-container-narrow max-w-xl text-center bg-white border border-[#DED7C8] p-8 sm:p-12 rounded-lg">
        <div className="w-12 h-12 rounded-full bg-[#E6EFE9] text-[#173F32] flex items-center justify-center mx-auto mb-5">
          <Compass className="w-6 h-6" />
        </div>
        <p className="eyebrow-label text-[#6B4C1A] mb-2">Error 404</p>
        <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#141914] mb-3">
          Page Not Found
        </h1>
        <p className="text-sm text-[#2E352D] leading-relaxed mb-7">
          The product, category, or page you requested is unavailable or may have moved. Browse our
          full marketplace catalog or return to the homepage.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#173F32] text-white text-xs font-semibold rounded-md hover:bg-[#102B24] transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Home
          </Link>
          <Link
            href="/shop"
            className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#DED7C8] text-[#141914] text-xs font-semibold rounded-md hover:bg-[#F8F6F1] transition-colors"
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            Shop All Products
          </Link>
        </div>
      </div>
    </section>
  );
}
