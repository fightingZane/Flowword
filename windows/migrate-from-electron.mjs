// 把旧版 Electron 桌面的数据导出给原生版：先复制一份旧数据目录再读取，原目录不改动
// 用法：node windows/migrate-from-electron.mjs <旧版 FlowWordData 目录> <原生版数据目录>
// 导出内容：全部 IndexedDB（词本、复习、个人反馈、学习记录、模型配置）与 settings.json，写成原生版数据目录下的 migration-pending.json，
// 原生版下次启动时自动导入并删除该文件。文件含模型密钥，只写在本机
import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron } from 'playwright';

const [source, target] = process.argv.slice(2);
if (!source || !target) { console.error('用法：node windows/migrate-from-electron.mjs <旧版 FlowWordData> <原生版数据目录>'); process.exit(1); }
const copy = await mkdtemp(join(tmpdir(), 'flowword-migrate-'));
await cp(resolve(source), copy, { recursive: true });
const env = { ...process.env, FLOWWORD_DESKTOP_DATA: copy }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ args: ['desktop'], env });
try {
  await app.firstWindow();
  let home; for (let i = 0; i < 100 && !home; i++) { home = app.windows().find((page) => page.url().includes('mode=home')); if (!home) await new Promise((done) => setTimeout(done, 200)); }
  await home.waitForLoadState();
  // 与原生版 DESKTOP_IDB_DUMP 相同的导出：每个库的版本、表结构、主键与全部记录
  const databases = await home.evaluate(async () => {
    const output = {};
    const read = (request) => new Promise((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise((done, fail) => { const request = indexedDB.open(info.name); request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error); });
      const stores = {};
      for (const name of Array.from(db.objectStoreNames)) {
        const store = db.transaction(name, 'readonly').objectStore(name);
        const indexes = Array.from(store.indexNames).map((index) => { const item = store.index(index); return { name: index, keyPath: item.keyPath, unique: item.unique, multiEntry: item.multiEntry }; });
        stores[name] = { keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, keys: await read(store.getAllKeys()), values: await read(store.getAll()) };
      }
      output[info.name] = { version: db.version, stores }; db.close();
    }
    return output;
  });
  const settings = JSON.parse(await readFile(join(copy, 'settings.json'), 'utf8').catch(() => '{}'));
  await mkdir(resolve(target), { recursive: true });
  await writeFile(join(resolve(target), 'migration-pending.json'), JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), settings, databases }));
  const summary = Object.fromEntries(Object.entries(databases).map(([name, db]) => [name, Object.fromEntries(Object.entries(db.stores).map(([store, data]) => [store, data.values.length]))]));
  console.log(JSON.stringify(summary));
} finally { await app.close(); await rm(copy, { recursive: true, force: true }); }
