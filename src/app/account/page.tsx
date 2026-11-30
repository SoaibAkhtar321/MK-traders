import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AccountPage } from '../../pages/AccountPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'My Account | MK Traders',
  description: 'Manage your MK Traders profile, saved delivery addresses, and order history.',
  path: '/account',
  noIndex: true,
});

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AccountPage />
    </Suspense>
  );
}
