import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';

const root = process.cwd();
const metadata = JSON.parse(await readFile('package.json', 'utf8'));
const built = resolve('.output/chrome-mv3');
const output = resolve(`release/FlowWord-${metadata.version}`);
const manifest = JSON.parse(await readFile(`${built}/manifest.json`, 'utf8'));
if (manifest.version !== metadata.version || manifest.manifest_version !== 3) throw new Error('构建版本与项目版本不一致，请先重新构建');
if (relative(root, output).startsWith('..')) throw new Error('输出目录必须位于项目内');
if (!/^\d+\.\d+\.\d+$/.test(metadata.version) || relative(resolve('release'), output).startsWith('..') || output === resolve('release')) throw new Error('扩展输出路径无效');
if (JSON.stringify([...manifest.permissions].sort()) !== JSON.stringify(['activeTab', 'favicon', 'nativeMessaging', 'offscreen', 'scripting', 'storage'])) throw new Error('权限发生变化，先检查生产清单');
if (manifest.host_permissions.some((host) => !['https://api.mymemory.translated.net/*', 'https://www.youtube.com/*'].includes(host))) throw new Error('必选站点范围发生变化');
if (JSON.stringify([...(manifest.optional_host_permissions ?? [])].sort()) !== JSON.stringify(['http://*/*', 'https://*/*'])) throw new Error('按站授权的可选范围发生变化');
if (manifest.content_scripts.some((entry) => entry.matches.some((match) => match !== 'https://www.youtube.com/*'))) throw new Error('站点范围不符合首版约定');
const existing = await lstat(output).catch(() => null);
if (existing?.isSymbolicLink()) throw new Error('生成目录不能是符号链接');
await rm(output, { recursive: true, force: true });   // 已校验绝对路径，只重建项目内的生成目录
await mkdir(output, { recursive: true });
await cp(built, output, { recursive: true });
for (const version of ['0.1.0', '0.2.0', '0.3.0', '0.3.1', '0.4.0', '0.5.0', '0.5.1', '0.6.0', '0.6.1', '0.7.0', '0.8.0', '0.9.0', '0.9.1', '0.9.2', '0.9.3', '0.10.0', '0.10.1']) {
  const previous = resolve(`release/FlowWord-${version}`);
  const previousInfo = await lstat(previous).catch(() => null);
  if (previousInfo) {
    if (previousInfo.isSymbolicLink() || !previousInfo.isDirectory() || relative(resolve('release'), previous).startsWith('..')) throw new Error('旧版生成目录不安全');
    await rm(previous, { recursive: true, force: true });   // 校验项目内固定生成路径后更新，保留浏览器原加载路径
    await cp(built, previous, { recursive: true });
  }
}
await cp('INSTALL.md', 'release/安装说明.md');
await cp('docs/FEATURES.md', 'release/功能手册.md');
await cp('TEST_REPORT.md', 'release/验证报告.md');
const companion = resolve('release/FlowWord-CLI-Bridge');
await mkdir(resolve(companion, 'scripts'), { recursive: true });
await cp('scripts/codex-bridge.mjs', resolve(companion, 'scripts/codex-bridge.mjs'));
await cp('scripts/start-codex-bridge.cmd', resolve(companion, 'scripts/start-codex-bridge.cmd'));
await writeFile(resolve(companion, 'README.md'), '# FlowWord Codex CLI 桥接\n\n需已安装 Node.js 与官方 Codex CLI，并使用 ChatGPT 登录\n\nWindows 双击 scripts/start-codex-bridge.cmd，保留窗口，再在插件模型设置中导入本目录 .local/codex-bridge/connection.json\n\n其他系统在本目录运行 node scripts/codex-bridge.mjs\n\n关闭窗口即停止服务；不要公开连接文件。状态检查不调用模型，翻译会使用当前CLI账户额度，首次调用可能较慢\n');
await cp(`.output/flowword-${metadata.version}-chrome.zip`, `release/FlowWord-${metadata.version}.zip`);
const evidence = resolve(`release/verification-${metadata.version}`);
await mkdir(evidence, { recursive: true });
const evidenceFiles = [];
for (const file of ['settings-v092-matched.png','settings-v091-report.json', 'settings-v091-blue.png', 'settings-v091-dark.png', 'settings-v091-light.png', 'settings-v091-narrow.png', 'selection-layout-v091-report.json', 'selection-layout-v091.png','scope-v09-report.json', 'lookup-report.json', 'lookup-wide.png', 'lookup-narrow.png', 'scope-v09-settings.png','providers-v08-cli.png', 'providers-v08-report.json', 'codex-live-status-v08.json', 'codex-live-translation-v08.json', 'codex-live-context-v08.json', 'codex-bridge-report.json', 'selection-v07-translation.png', 'ui-v07-report.json', 'selection-v07-report.json', 'ui-v07-book-wide.png', 'ui-v07-book-narrow.png', 'ui-v07-web-review.png', 'ui-v07-quick.png', 'ui-v07-quick-review.png', 'wordbook-list-v06.png', 'wordbook-review-v06.png', 'wordbook-narrow-v06.png', 'quick-review-v06.png', 'wordbook-v06-report.json', 'security-v06-report.json', 'e2e-report.json', 'features-report.json', 'upgrade-report.json', 'archive-report.json', 'sites-report.json', 'translation-live-report.json', 'floating-light.png', 'floating-dark.png', 'floating-narrow.png', 'floating-fullscreen.png', 'popup.png', 'configuration.png', 'upgrade-v03.png', 'wordbook-v03.png', 'wordbook-dark-wide.png', 'archive-layout-report.json', 'wordbook-sidebar-wide.png', 'wordbook-sidebar-dark.png', 'wordbook-sidebar-narrow.png', 'panels-report.json', 'panels-model-settings.png', 'panels-neighbors.png', 'panels-quick-wordbook.png', 'dom-replay-report.json']) {
  const source = resolve('test-results', file);
  const available = await lstat(source).catch(() => null);
  evidenceFiles.push({ file, available: Boolean(available), modifiedAt: available?.mtime.toISOString() });
  if (available) await cp(source, resolve(evidence, file));   // 交付实测证据，不只留下成功结论
}
for (const file of ['verify-v0101-final.log', 'dictionary-report.json', 'dictionary-hover.png', 'unit-v0101-final.log', 'scope-style-report.json', 'scope-style-wide.png', 'scope-style-narrow.png', 'selection-auto-off.png', 'hover-learning-loading.png', 'ocr-selection-adjust.png', 'ocr-settings.png', 'caption-cleanup-report.json', 'caption-cleanup.png', 'verify-v010-final.log', 'build-v010-final.log', 'settings-v010-final.log', 'ocr-v010-final.log', 'hover-learning-report.json', 'hover-learning.png', 'hover-learning-narrow.png', 'learning-tools-report.json', 'learning-tools.png', 'pdf-reading-report.json', 'pdf-reading.png', 'ocr-report.json', 'ocr-result.png', 'verify-v093-final.log', 'selection-policy-v093-report.json', 'selection-policy-v093.png', 'knowledge-report.json', 'knowledge-feedback.png', 'lookup-baseline-before.json', 'lookup-baseline.json', 'idle-baseline.json']) {
  const source = resolve('test-results', file);
  const available = await lstat(source).catch(() => null);
  evidenceFiles.push({ file, available: Boolean(available), modifiedAt: available?.mtime.toISOString() });
  if (available) await cp(source, resolve(evidence, file));
}
await cp('docs/changes/0.10.1.md', resolve(evidence, '修改说明.md'));
await writeFile(resolve(evidence, 'evidence-manifest.json'), JSON.stringify({ version: metadata.version, files: evidenceFiles }, null, 2));
const hashes = [];
async function collect(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = resolve(folder, entry.name);
    if (entry.isDirectory()) await collect(path);
    else hashes.push(`${createHash('sha256').update(await readFile(path)).digest('hex')}  ${relative(resolve('release'), path).replaceAll('\\', '/')}`);
  }
}
await collect(output);
const archive = resolve(`release/FlowWord-${metadata.version}.zip`);
hashes.push(`${createHash('sha256').update(await readFile(archive)).digest('hex')}  ${relative(resolve('release'), archive)}`);
await writeFile('release/SHA256SUMS.txt', hashes.sort().join('\n') + '\n');
console.log(`可加载扩展目录：${output}`);
console.log('安装说明与验证报告已复制到 release 目录');
