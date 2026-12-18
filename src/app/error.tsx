'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[MK Traders Error Boundary]', error);
  }, [error]);

  return (
    <section className="py-16 sm:py-24 bg-[#F8F6F1] min-h-[62vh] flex items-center">
      <div className="mk-container-narrow max-w-xl text-center bg-white border border-[#DED7C8] p-6 sm:p-10 rounded-xl shadow-xs">
        <div className="w-12 h-12 rounded-full bg-[#FBF3EE] text-[#8C4A2F] flex items-center justify-center mx-auto mb-4">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <h1 className="font-serif text-3xl font-semibold text-[#141914] mb-2">
          Something went wrong
        </h1>
        <p className="text-sm text-[#2E352D] mb-6 leading-relaxed">
          We ran into an unexpected error while loading this page. Your cart and session remain
          safe — please try again or return to the storefront.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#173F32] text-white text-xs font-semibold rounded-md hover:bg-[#102B24] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Try Again
          </button>
          <Link
            href="/"
            className="inline-flex items-center px-5 py-2.5 border border-[#DED7C8] text-[#141914] text-xs font-semibold rounded-md hover:bg-[#F8F6F1] transition-colors"
          >
            Return to Home
          </Link>
        </div>
      </div>
    </section>
  );
}
