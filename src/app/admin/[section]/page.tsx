import type { Metadata } from 'next';
import { AdminPage } from '../../../pages/AdminPage';
import { buildPageMetadata } from '../../../lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = buildPageMetadata({
  title: 'Admin Console | MK Traders',
  description: 'Protected MK Traders administrative console for catalog, orders, and business settings.',
  path: '/admin/dashboard',
  noIndex: true,
});

export default async function Page({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  return <AdminPage section={section} />;
}
