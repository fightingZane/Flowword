import { build as viteBuild } from 'vite';
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import './make-icons.mjs';
await viteBuild({ configFile: 'desktop/vite.config.mjs' });
await build({ entryPoints: ['desktop/content/preload.ts'], outfile: 'desktop/content-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, alias: { 'wxt/browser': './desktop/content/browser.ts', 'wxt/utils/define-content-script': './desktop/content/lifecycle.ts', 'wxt/utils/content-script-ui/shadow-root': './desktop/content/shadow.ts' } });
// 主进程直接用 CommonJS 运行，共享的 OCR 段落合并逻辑单独打包成同目录模块
await build({ entryPoints: ['src/core/ocr-text.ts'], outfile: 'desktop/ocr-text.cjs', bundle: true, platform: 'node', format: 'cjs' });
await mkdir('desktop/dist/content-scripts', { recursive: true });
await copyFile('.output/chrome-mv3/content-scripts/flowword.css', 'desktop/dist/content-scripts/flowword.css');
