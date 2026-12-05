import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Ports are fixed by PRD §4.4 / §8.5: web 5173, API 4000.
// Preserves Origin + x-forwarded-host and disables proxy buffering for SSE streams.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: false,
        xfwd: true,
        configure: (proxy) => {
          proxy.on('proxyRes', (res) => {
            if (String(res.headers['content-type'] ?? '').includes('text/event-stream')) {
              res.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
});
