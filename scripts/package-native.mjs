// 生成原生 Windows 版的更新安装包：给发布目录写入文件清单 app-files.json，打成 ZIP，并生成应用内更新读取的 floword-update.json
// 用法：node scripts/package-native.mjs [--source windows/publish] [--out release/native] [--version 0.11.1] [--notes "…" | --notes-file 路径] [--manifest-only]
// 生成后把 out 里的两个文件上传到 GitHub Releases 同一个正式版（不是 Draft / Pre-release），应用内「检查更新」就能找到
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const source = resolve(option('--source') ?? 'windows/publish');
const out = resolve(option('--out') ?? 'release/native');
const repo = fileURLToPath(new URL('..', import.meta.url));
const version = option('--version') ?? (await readFile(join(repo, 'windows/FlowWord/FlowWord.csproj'), 'utf8')).match(/<Version>([^<]+)<\/Version>/)?.[1];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`版本号无效：${version}`);
await stat(join(source, 'FlowWord.exe')).catch(() => { throw new Error(`${source} 里没有 FlowWord.exe，先运行 npm run native:publish`); });

const hashFile = (path) => new Promise((done, fail) => {
  const hash = createHash('sha256');
  createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', fail);
});

// 文件清单：安装时只复制清单里的文件，并删掉旧清单里有、新清单里没有的文件；安装过程留下的临时文件不进清单
const skip = (name) => name === 'app-files.json' || /\.updold-\d+$/.test(name) || name.startsWith('.update-probe-');
const entries = (await readdir(source, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && !skip(entry.name));
const files = {};
for (const entry of entries.sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)))) {
  const path = join(entry.parentPath, entry.name);
  files[relative(source, path).replaceAll('\\', '/')] = await hashFile(path);
}
await writeFile(join(source, 'app-files.json'), JSON.stringify({ app: 'FloWord', platform: 'win-x64', version, files }, null, 2));
console.log(`文件清单：${Object.keys(files).length} 个文件，版本 ${version}`);
if (args.includes('--manifest-only')) process.exit(0);

// 发布说明：优先用命令行给的；否则取 CHANGELOG.md 第一节
let notes = option('--notes') ?? (option('--notes-file') ? await readFile(option('--notes-file'), 'utf8') : undefined);
if (notes === undefined) {
  const changelog = await readFile(join(repo, 'CHANGELOG.md'), 'utf8').catch(() => '');
  notes = changelog.split(/\r?\n(?=# )/)[0]?.replace(/^# .*\r?\n/, '').trim() ?? '';
}

await mkdir(out, { recursive: true });
const zip = join(out, `FloWord-${version}-win-x64.zip`);
await rm(zip, { force: true });
// 用 .NET 自带的 ZipFile 打包（路径分隔符统一为 /），路径经环境变量传入，避免引号问题
const pack = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:FLOWWORD_PACK_SOURCE, $env:FLOWWORD_PACK_ZIP, [IO.Compression.CompressionLevel]::Optimal, $false)'],
  { stdio: 'inherit', env: { ...process.env, FLOWWORD_PACK_SOURCE: source, FLOWWORD_PACK_ZIP: zip } });
if (pack.status !== 0) throw new Error('打包 ZIP 失败');
const size = (await stat(zip)).size;
const sha256 = await hashFile(zip);
const manifest = { app: 'FloWord', platform: 'win-x64', version, package: basename(zip), size, sha256, notes, createdAt: new Date().toISOString() };
await writeFile(join(out, 'floword-update.json'), JSON.stringify(manifest, null, 2));
console.log(`安装包：${zip}（${(size / 1048576).toFixed(1)} MB）`);
console.log(`SHA-256：${sha256}`);
console.log(`更新清单：${join(out, 'floword-update.json')}`);
console.log(`\n发布：在 GitHub 新建正式版 Release（标签例如 v${version}），上传以上两个文件，应用内「检查更新」即可找到。`);
