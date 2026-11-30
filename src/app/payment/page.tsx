import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PaymentPage } from '../../pages/PaymentPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Payment | MK Traders',
  description: 'Select your payment method and confirm your order securely with MK Traders.',
  path: '/payment',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PaymentPage />
    </Suspense>
  );
}
