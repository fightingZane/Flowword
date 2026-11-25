import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({ root: fileURLToPath(new URL('.', import.meta.url)), base: './', publicDir: '../public', resolve: { alias: { 'wxt/browser': fileURLToPath(new URL('./renderer/browser.ts', import.meta.url)) } }, build: { outDir: 'dist', emptyOutDir: true } });
