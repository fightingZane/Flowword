import { build as viteBuild } from 'vite';
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import './make-icons.mjs';
await viteBuild({ configFile: 'desktop/vite.config.mjs' });
await build({ entryPoints: ['desktop/content/preload.ts'], outfile: 'desktop/content-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, alias: { 'wxt/browser': './desktop/content/browser.ts', 'wxt/utils/define-content-script': './desktop/content/lifecycle.ts', 'wxt/utils/content-script-ui/shadow-root': './desktop/content/shadow.ts' } });
await mkdir('desktop/dist/content-scripts', { recursive: true });
await copyFile('.output/chrome-mv3/content-scripts/flowword.css', 'desktop/dist/content-scripts/flowword.css');
