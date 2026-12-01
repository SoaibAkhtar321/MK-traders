import { Suspense } from 'react';
import type { Metadata } from 'next';
import { SignupPage } from '../../views/auth/SignupPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Create Account | MK Traders',
  description: 'Create an MK Traders customer account to track orders and save delivery addresses.',
  path: '/signup',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SignupPage />
    </Suspense>
  );
}
