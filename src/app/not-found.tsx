import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Compass, LayoutGrid, PhoneCall, ShoppingBag } from 'lucide-react';
import { Layout } from '../components/Layout';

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
    <Layout>
      <section className="py-16 sm:py-24 bg-[#F8F6F1] min-h-[62vh] flex items-center">
        <div className="mk-container-narrow max-w-xl text-center bg-white border border-[#DED7C8] p-6 sm:p-12 rounded-xl shadow-xs">
          <div className="w-12 h-12 rounded-full bg-[#E6EFE9] text-[#173F32] flex items-center justify-center mx-auto mb-5">
            <Compass className="w-6 h-6" />
          </div>
          <p className="eyebrow-label text-[#6B4C1A] mb-2">Error 404</p>
          <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-[#141914] mb-3">
            Page Not Found
          </h1>
          <p className="text-sm text-[#2E352D] leading-relaxed mb-7">
            The product, category, or page you requested is unavailable or may have moved. Use the
            navigation links below to continue exploring MK Traders.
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
              <ShoppingBag className="w-3.5 h-3.5 text-[#173F32]" />
              Shop All Products
            </Link>
          </div>
          <div className="mt-7 pt-5 border-t border-[#EFEAE0] flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-[#2E352D]">
            <Link href="/categories" className="inline-flex items-center gap-1.5 hover:text-[#173F32] font-medium">
              <LayoutGrid className="w-3.5 h-3.5 text-[#6B4C1A]" />
              <span>Browse Categories</span>
            </Link>
            <Link href="/track-order" className="hover:text-[#173F32] font-medium">
              Track Order
            </Link>
            <Link href="/contact" className="inline-flex items-center gap-1.5 hover:text-[#173F32] font-medium">
              <PhoneCall className="w-3.5 h-3.5 text-[#6B4C1A]" />
              <span>Contact Support</span>
            </Link>
          </div>
        </div>
      </section>
    </Layout>
  );
}
