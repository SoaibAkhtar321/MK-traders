import type { MetadataRoute } from 'next';
import { getSiteUrl } from '../lib/seo';

const PRIVATE_PATHS = [
  '/admin',
  '/admin/',
  '/account',
  '/cart',
  '/checkout',
  '/payment',
  '/order-confirmation',
  '/track-order',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/auth/',
  '/api/',
  '/search',
  '/products',
];

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/llms.txt', '/llms-full.txt'],
        disallow: PRIVATE_PATHS,
      },
      {
        userAgent: [
          'OAI-SearchBot',
          'ChatGPT-User',
          'GPTBot',
          'PerplexityBot',
          'ClaudeBot',
          'Google-Extended',
        ],
        allow: [
          '/',
          '/shop',
          '/categories',
          '/category/',
          '/product/',
          '/bulk-orders',
          '/about',
          '/contact',
          '/faq',
          '/llms.txt',
          '/llms-full.txt',
        ],
        disallow: PRIVATE_PATHS,
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
