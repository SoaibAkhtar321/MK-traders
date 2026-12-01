import type { Metadata } from 'next';
import { ForgotPasswordPage } from '../../views/auth/ForgotPasswordPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Forgot Password | MK Traders',
  description: 'Request a secure password reset email for your MK Traders account.',
  path: '/forgot-password',
  noIndex: true,
});

export default function Page() {
  return <ForgotPasswordPage />;
}
