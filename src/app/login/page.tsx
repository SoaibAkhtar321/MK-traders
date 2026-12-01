import { Suspense } from 'react';
import type { Metadata } from 'next';
import { LoginPage } from '../../views/auth/LoginPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Sign In | MK Traders',
  description: 'Sign in to your MK Traders customer account to manage orders and saved addresses.',
  path: '/login',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <LoginPage />
    </Suspense>
  );
}
