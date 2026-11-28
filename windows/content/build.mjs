// 打包原生版学习浏览器注入脚本：复用桌面版内容入口，只把扩展接口换成 WebView2 桥接
import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
await mkdir('windows/content/dist', { recursive: true });
await build({
  entryPoints: ['desktop/content/preload.ts'], outfile: 'windows/content/dist/content.js', bundle: true, platform: 'browser', format: 'iife', minify: true,
  loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
  alias: { 'wxt/browser': './windows/content/browser.ts', 'wxt/utils/define-content-script': './desktop/content/lifecycle.ts', 'wxt/utils/content-script-ui/shadow-root': './desktop/content/shadow.ts' },
});
await copyFile('windows/content/trusted-bridge.js', 'windows/content/dist/trusted-bridge.js');
console.log('content bundle ok');
