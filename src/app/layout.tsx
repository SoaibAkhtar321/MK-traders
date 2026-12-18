import type { Metadata, Viewport } from 'next';
import { Cormorant_Garamond, Plus_Jakarta_Sans } from 'next/font/google';
import { AppProviders } from '../components/AppProviders';
import { JsonLd } from '../components/JsonLd';
import {
  buildOrganizationJsonLd,
  buildWebSiteJsonLd,
  getSiteUrl,
} from '../lib/seo';
import { getServerBusinessSettings, getServerCatalog } from '../lib/server/catalog';
import './globals.css';

const cormorantGaramond = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-cormorant',
  display: 'swap',
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plus-jakarta',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#173F32',
};

const googleVerificationToken = (
  process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION ||
  process.env.GOOGLE_SITE_VERIFICATION ||
  ''
).trim();
const bingVerificationToken = (
  process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION ||
  process.env.BING_SITE_VERIFICATION ||
  ''
).trim();

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: 'MK Traders | Rice, Honey, Spices, Clothing & Wholesale Products',
    template: '%s',
  },
  description:
    'Shop quality rice, natural honey, spices, clothing, copper and brass utensils, and gate hardware at MK Traders. Explore retail and wholesale products with bulk enquiry and delivery across India.',
  applicationName: 'MK Traders',
  authors: [{ name: 'MK Traders', url: 'https://mktraders.cc' }],
  creator: 'MK Traders',
  publisher: 'MK Traders',
  category: 'E-Commerce & B2B Wholesale',
  ...(googleVerificationToken || bingVerificationToken
    ? {
        verification: {
          ...(googleVerificationToken ? { google: googleVerificationToken } : {}),
          ...(bingVerificationToken
            ? { other: { 'msvalidate.01': bingVerificationToken } }
            : {}),
        },
      }
    : {}),
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'MK Traders',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/assets/icons/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/assets/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    shortcut: '/favicon.ico',
    apple: '/assets/icons/apple-touch-icon.png',
  },
  openGraph: {
    type: 'website',
    siteName: 'MK Traders',
    locale: 'en_IN',
    title: 'MK Traders | Rice, Honey, Spices, Clothing & Wholesale Products',
    description:
      'Shop quality rice, natural honey, spices, clothing, copper and brass utensils, and gate hardware at MK Traders. Explore retail and wholesale products with bulk enquiry and delivery across India.',
    images: [
      {
        url: '/assets/images/hero_mk_traders_export_1795808401964.jpg',
        width: 1000,
        height: 558,
        alt: 'MK Traders Indian Retail, Wholesale and Export Marketplace',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MK Traders | Rice, Honey, Spices, Clothing & Wholesale Products',
    description:
      'Shop quality rice, natural honey, spices, clothing, copper and brass utensils, and gate hardware at MK Traders. Explore retail and wholesale products with bulk enquiry and delivery across India.',
    images: ['/assets/images/hero_mk_traders_export_1795808401964.jpg'],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [initialProducts, businessSettings] = await Promise.all([
    getServerCatalog(),
    getServerBusinessSettings(),
  ]);

  return (
    <html
      lang="en"
      className={`${cormorantGaramond.variable} ${plusJakartaSans.variable}`}
    >
      <body className="antialiased bg-[#F8F6F1] text-[#141914]">
        <JsonLd data={[buildOrganizationJsonLd(businessSettings), buildWebSiteJsonLd()]} />
        <AppProviders
          initialProducts={initialProducts}
          initialBusinessSettings={businessSettings}
        >
          {children}
        </AppProviders>
      </body>
    </html>
  );
}
