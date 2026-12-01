import { jsonError, jsonResponse } from './lib/http';
import { isSupabaseConfigured } from './lib/state';
import { handleAdminRoutes } from './modules/admin';
import { handleAuthRoutes } from './modules/auth';
import { handleCustomerRoutes } from './modules/customer';
import { handleEnquiryRoutes } from './modules/enquiries';
import { isEmailConfigured } from './modules/notifications';
import { handleOrderRoutes } from './modules/orders';
import { detectGatewayConfig, handlePaymentRoutes } from './modules/payments';
import { handleProductRoutes } from './modules/products';
import { handleR2Routes } from './modules/r2';
import { getShippingProviderStatus, handleShippingRoutes } from './modules/shipping';
import type { Env } from './types';

/**
 * MK Traders Cloudflare Worker Entry Point
 *
 * - Serves all `/api/*` endpoints using Web Standards (no Node.js runtime dependencies).
 * - Guarantees unknown `/api/*` paths return JSON 404 (never falls back to SPA `index.html`).
 * - Delegates all non-API requests to Cloudflare Workers Static Assets (`env.ASSETS`)
 *   configured with `not_found_handling: "single-page-application"`.
 */
const workerHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. Handle all API routes cleanly inside the Worker
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      try {
        if (pathname === '/api/health' && request.method === 'GET') {
          const gateway = detectGatewayConfig(env);
          const shipping = getShippingProviderStatus(env);
          return jsonResponse({
            status: 'ok',
            service: 'mk-traders-api',
            runtime: 'cloudflare-workers',
            environment: env.APP_ENV || 'development',
            timestamp: new Date().toISOString(),
            r2BindingConfigured: Boolean(env.MEDIA_BUCKET),
            supabaseConfigured: isSupabaseConfigured(env),
            emailConfigured: isEmailConfigured(env),
            shippingProvider: shipping.activeProvider,
            paymentMode: gateway.mode,
            activePaymentProvider: gateway.activeProvider,
          });
        }

        const routeHandlers = [
          handleAuthRoutes,
          handleAdminRoutes,
          handleCustomerRoutes,
          handleR2Routes,
          handleProductRoutes,
          handlePaymentRoutes,
          handleOrderRoutes,
          handleShippingRoutes,
          handleEnquiryRoutes,
        ];

        for (const handler of routeHandlers) {
          const response = await handler(request, env, pathname);
          if (response) return response;
        }

        // Strict JSON 404 for unknown API paths — never collide with SPA fallback
        return jsonError('API endpoint not found.', 404, 'API_NOT_FOUND');
      } catch {
        return jsonError('An internal server error occurred.', 500, 'INTERNAL_ERROR');
      }
    }

    // 2. Serve static assets & React SPA routes via Cloudflare Assets binding
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return jsonError('Static assets binding is not available.', 503, 'ASSETS_UNAVAILABLE');
  },
};

export default workerHandler;
