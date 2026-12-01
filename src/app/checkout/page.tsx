import { Suspense } from 'react';
import type { Metadata } from 'next';
import { CheckoutPage } from '../../views/CheckoutPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Checkout | MK Traders',
  description: 'Complete your guest or registered customer delivery details at MK Traders.',
  path: '/checkout',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <CheckoutPage />
    </Suspense>
  );
}
