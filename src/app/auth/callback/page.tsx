import type { Metadata } from 'next';
import { AuthCallbackPage } from '../../../views/auth/AuthCallbackPage';
import { buildPageMetadata } from '../../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Completing Sign-In | MK Traders',
  description: 'Completing authentication with MK Traders.',
  path: '/auth/callback',
  noIndex: true,
});

export default function Page() {
  return <AuthCallbackPage />;
}
