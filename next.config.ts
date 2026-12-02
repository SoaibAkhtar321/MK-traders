import type { NextConfig } from 'next';

const isProduction =
  process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';

function buildContentSecurityPolicy(): string {
  const directives = [
    "default-src 'self'",
    // Next.js hydration scripts + Razorpay, Stripe, Cashfree, Cloudflare Turnstile
    // React 19 requires 'unsafe-eval' strictly in development mode for callstack reconstruction; never enabled in production.
    `script-src 'self' 'unsafe-inline'${isProduction ? '' : " 'unsafe-eval'"} https://checkout.razorpay.com https://js.stripe.com https://sdk.cashfree.com https://challenges.cloudflare.com`,
    // Tailwind inline styles & Google Fonts
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    // Self, R2 custom domains/public URLs, Supabase storage, Razorpay/Stripe/Cashfree assets, data/blob for local previews
    "img-src 'self' data: blob: https://*.r2.dev https://*.r2.cloudflarestorage.com https://*.supabase.co https://checkout.razorpay.com https://*.razorpay.com https://*.stripe.com https://*.cashfree.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // API calls to self, Supabase, Razorpay, Stripe, Cashfree, Cloudflare Turnstile, R2
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://checkout.razorpay.com https://api.stripe.com https://api.cashfree.com https://sandbox.cashfree.com https://challenges.cloudflare.com https://*.r2.dev https://*.r2.cloudflarestorage.com",
    // Hosted payment popups & Cloudflare Turnstile iframes
    "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://js.stripe.com https://hooks.stripe.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://api.razorpay.com https://checkout.razorpay.com https://checkout.stripe.com https://api.cashfree.com https://sandbox.cashfree.com",
    ...(isProduction ? ["frame-ancestors 'none'", 'upgrade-insecure-requests'] : []),
  ];

  return directives.join('; ');
}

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
    const securityHeaders = [
      { key: 'Content-Security-Policy', value: buildContentSecurityPolicy() },
      {
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains; preload',
      },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
      },
      ...(isProduction ? [{ key: 'X-Frame-Options', value: 'DENY' }] : []),
    ];

    const noStoreHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate, max-age=0' },
      { key: 'Pragma', value: 'no-cache' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];

    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/admin', headers: noStoreHeaders },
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
