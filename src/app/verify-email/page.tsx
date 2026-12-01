import { Suspense } from 'react';
import type { Metadata } from 'next';
import { VerifyEmailPage } from '../../views/auth/VerifyEmailPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Verify Email | MK Traders',
  description: 'Verify your email address to activate your MK Traders customer account.',
  path: '/verify-email',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <VerifyEmailPage />
    </Suspense>
  );
}
