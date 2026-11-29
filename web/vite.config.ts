import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Ports are fixed by SPEC.md §3: web 5173, API 4000. The Studio calls /api on its own origin;
// Vite forwards it to the API so the browser never deals with CORS or localhost/::1 quirks.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4000', changeOrigin: true } },
  },
});
