import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Ports are fixed by SPEC.md §3: web 5173, API 4000.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
});
