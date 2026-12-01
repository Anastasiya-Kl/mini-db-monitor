import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // One .env for the whole repo (collector, psql, load.js, UI). Vite only exposes VITE_* variables to the
  // bundle, so DATABASE_URL and MONITOR_DB_PASSWORD in the same file never reach the browser.
  envDir: '..',
});
