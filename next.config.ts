import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Cloudflare Workers runs on workerd without Node.js `sharp`.
  // Keeping images unoptimized preserves local `/assets/images/*`, `/api/media/*`,
  // and custom Cloudflare R2 CDN delivery cleanly across dev and Workers.
  images: {
    unoptimized: true,
  },
  async redirects() {
    return [
      {
        source: '/category/brass-utensils',
        destination: '/category/copper-brass',
        permanent: true,
      },
      {
        source: '/products',
        destination: '/shop',
        permanent: true,
      },
    ];
  },
  async headers() {
    const noStoreHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];
    return [
      { source: '/admin/:path*', headers: noStoreHeaders },
      { source: '/account', headers: noStoreHeaders },
      { source: '/cart', headers: noStoreHeaders },
      { source: '/checkout', headers: noStoreHeaders },
      { source: '/payment', headers: noStoreHeaders },
      { source: '/order-confirmation', headers: noStoreHeaders },
      { source: '/track-order', headers: noStoreHeaders },
      { source: '/login', headers: noStoreHeaders },
      { source: '/signup', headers: noStoreHeaders },
      { source: '/forgot-password', headers: noStoreHeaders },
      { source: '/reset-password', headers: noStoreHeaders },
      { source: '/verify-email', headers: noStoreHeaders },
      { source: '/auth/:path*', headers: noStoreHeaders },
    ];
  },
};

export default nextConfig;
