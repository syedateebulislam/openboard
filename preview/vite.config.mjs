import { defineConfig } from 'vite';

// Build once from product code, before npm pack. No project or host code
// participates in this build and no server or compiler is installed at apply.
export default defineConfig({
  publicDir: false,
  envDir: false,
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'dist/preview',
    emptyOutDir: true,
    lib: { entry: 'preview/main.tsx', name: 'OpenBoardPreview', formats: ['iife'], fileName: () => 'app.js' },
    rollupOptions: { output: { assetFileNames: '[name][extname]' } },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
});
