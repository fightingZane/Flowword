// 原生版端到端检查入口：启动本机夹具网页，用 Windows PowerShell 依次运行检查脚本；数据放在临时目录，不碰真实数据
// 用法：node windows/tests/run.mjs [FlowWord.exe 路径] [--input | --hooks-only]
//   默认：native-e2e.ps1（主窗口、查词、框选、学习浏览器、PDF）+ native-global-hooks.ps1（悬浮球暂停字幕、全局划词、悬停查词、卡片大小，锁屏也能跑）
//   默认还会跑 native-update.ps1（应用内更新：检查、校验、下载、重启安装、启动时与退出时安装），只跑这一组用 --update-only
//   --input：native-global.ps1，用真实鼠标操作外部 Edge 窗口，需要屏幕处于解锁状态，运行时不要动鼠标
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const args = process.argv.slice(2);
const exe = resolve(args.find((value) => !value.startsWith('--')) ?? 'windows/publish/FlowWord.exe');
const accept = args.includes('--accept');
const suites = args.includes('--input') ? ['native-global.ps1'] : args.includes('--hooks-only') ? ['native-global-hooks.ps1'] : args.includes('--update-only') ? ['native-update.ps1'] : ['native-e2e.ps1', 'native-global-hooks.ps1', 'native-update.ps1', ...(accept ? ['native-global.ps1'] : [])];
const out = resolve('test-results/native');
if (accept) console.log('真实输入验收将使用独立浏览器资料与测试窗口。请保持桌面解锁，运行期间留出键鼠。');
// 应用内更新检查用的本机发布源：测试脚本把安装包与清单放进这个目录，夹具服务按 GitHub 发布接口的格式提供
const updateRoot = await mkdtemp(join(tmpdir(), 'flowword-update-feed-'));
process.env.FLOWWORD_UPDATE_FIXTURE_ROOT = updateRoot;
const server = spawn(process.execPath, ['windows/tests/fixture-server.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((done, fail) => {
  server.stdout.once('data', done);
  server.once('error', fail);
  server.once('exit', (code) => fail(new Error(`夹具服务启动失败（${code}）`)));
});
let code = 0;
for (const suite of suites) {
  const data = await mkdtemp(join(tmpdir(), 'flowword-native-test-'));
  console.log(`\n== ${suite}`);
  const test = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve('windows/tests', suite), '-Exe', exe, '-Out', out, '-Data', data, '-Fixture', 'http://127.0.0.1:18631/'], {
    stdio: 'inherit',
    env: { ...process.env, FLOWWORD_NATIVE_TEST_SIGNAL: `FlowWord.Native.Test.${randomUUID()}` },
  });
  const result = await new Promise((done) => test.on('exit', done));
  if (result !== 0) {
    for (const name of ['startup.log', 'error.log']) {
      const details = await readFile(join(data, name), 'utf8').catch(() => '');
      if (details) console.error(name + '\n' + details.trim().split(/\r?\n/).slice(-25).join('\n'));
    }
  }
  await rm(data, { recursive: true, force: true }).catch(() => {});
  if (result !== 0) { code = result ?? 1; break; }
}
server.kill();
await rm(updateRoot, { recursive: true, force: true }).catch(() => {});
process.exit(code);
