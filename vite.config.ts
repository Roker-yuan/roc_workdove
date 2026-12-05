import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { strictPort: true, port: 1427, watch: { ignored: ['**/src-tauri/**', '**/dist/**'] } },
  build: { outDir: 'web-dist' },
});
