import type { Metadata } from 'next';
import { ResetPasswordPage } from '../../views/auth/ResetPasswordPage';
import { buildPageMetadata } from '../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Reset Password | MK Traders',
  description: 'Choose a new password for your MK Traders customer account.',
  path: '/reset-password',
  noIndex: true,
});

export default function Page() {
  return <ResetPasswordPage />;
}
