import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      cloudflare(),
      // Copies src/assets into dist/client/src/assets (Cloudflare Vite build output)
      // and dist/src/assets (fallback) so root-relative URLs like "/src/assets/images/..."
      // always resolve in production and preview builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const srcAssets = path.resolve(__dirname, 'src/assets');
          if (!fs.existsSync(srcAssets)) {
            return;
          }
          const clientDistDir = path.resolve(__dirname, 'dist/client');
          const rootDistDir = path.resolve(__dirname, 'dist');
          if (fs.existsSync(clientDistDir)) {
            fs.cpSync(srcAssets, path.resolve(clientDistDir, 'src/assets'), {
              recursive: true,
              force: true,
            });
          } else if (fs.existsSync(rootDistDir)) {
            fs.cpSync(srcAssets, path.resolve(rootDistDir, 'src/assets'), {
              recursive: true,
              force: true,
            });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      port: 3000,
      host: '0.0.0.0',
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
