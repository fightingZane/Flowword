import { DEFAULT_PROVIDER, readProvider, saveProvider, validateProvider, type ProviderConfig } from '../../src/storage/provider';

const bridge = (window as any).flowwordDesktop;
const NATIVE_TYPES = new Set(['DESKTOP_PROVIDER_GET', 'DESKTOP_PROVIDER_PRESET', 'DESKTOP_PROVIDER_SAVE', 'DESKTOP_PROVIDER_TEST', 'DESKTOP_PROVIDER_CLEAR', 'DESKTOP_OCR', 'DESKTOP_IDB_DUMP', 'DESKTOP_IDB_RESTORE', 'DESKTOP_ANKI_EXPORT', 'DESKTOP_ANKI_CSV', 'FLOWWORD_ASSEMBLE', 'FLOWWORD_OCR_LAYOUT']);

// providerPublic 读取模型配置并去掉密钥，只告诉界面是否已保存过密钥
async function providerPublic() {
  const config = { ...DEFAULT_PROVIDER, ...(await readProvider()) };
  return { ok: true, config: { ...config, apiKey: '' }, hasKey: Boolean(config.apiKey) };
}

// resolveConfig 合并界面提交的配置与已保存密钥，input 为界面表单，cliConnection 为导入的 CLI 连接文件内容
// 改了接口地址却没重填密钥时拒绝，避免把旧密钥发给新服务；与扩展设置页规则一致
async function resolveConfig(input: ProviderConfig, cliConnection?: string): Promise<ProviderConfig> {
  const { matchingEndpoint, parseCliConnection } = await import('../../entrypoints/settings/connection-config');
  const saved = { ...DEFAULT_PROVIDER, ...(await readProvider()) };
  let config: ProviderConfig = { ...DEFAULT_PROVIDER, ...input };
  let secret = String(config.apiKey ?? '').trim();
  if (config.mode === 'codex-cli' && cliConnection) { const parsed = parseCliConnection(cliConnection); config = { ...config, endpoint: parsed.endpoint }; secret = parsed.token; }
  const sameEndpoint = matchingEndpoint(config.endpoint, saved.endpoint);
  if (config.mode === 'cloud' && !secret && saved.apiKey && !sameEndpoint) throw new Error('修改接口地址后请重新输入 API Key，避免把旧密钥发送给其他服务');
  if (!secret && sameEndpoint) secret = saved.apiKey;
  return validateProvider({ ...config, apiKey: secret, ...(config.mode === 'codex-cli' ? { prefetch: false, prefetchExpressions: false } : {}) });
}

// authorize 让主程序记住本服务的访问授权，value 为已校验配置，关闭与参考机译不需要额外授权
async function authorize(value: ProviderConfig) {
  if (value.mode === 'off') return;
  const origin = value.mode === 'mymemory' ? 'https://api.mymemory.translated.net' : new URL(value.endpoint).origin;
  await bridge.invoke('network:authorize', [origin + '/*']);
}

// friendlyError 把常见 HTTP 失败翻译成可操作的中文提示
function friendlyError(message: string) {
  return /HTTP 401|HTTP 403/.test(message) ? '认证或权限失败，请检查 API Key 和模型访问权限' : /HTTP 429/.test(message) ? '服务限流或额度不足，请检查供应商账户' : /HTTP 404/.test(message) ? '接口或模型不存在，请检查完整地址和模型名称' : message;
}

// dumpDatabases 导出本页面来源下全部 IndexedDB 数据与结构，用于整体迁移或完整备份；结果只留在本机
async function dumpDatabases() {
  const output: Record<string, unknown> = {};
  for (const info of await indexedDB.databases()) {
    if (!info.name) continue;
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(info.name!); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const stores: Record<string, unknown> = {};
    for (const name of Array.from(db.objectStoreNames)) {
      const store = db.transaction(name, 'readonly').objectStore(name);
      const read = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const indexes = Array.from(store.indexNames).map((index) => { const item = store.index(index); return { name: index, keyPath: item.keyPath, unique: item.unique, multiEntry: item.multiEntry }; });
      stores[name] = { keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes, keys: await read(store.getAllKeys()), values: await read(store.getAll()) };
    }
    output[info.name] = { version: db.version, stores }; db.close();
  }
  return output;
}

// restoreDatabases 把 dumpDatabases 的结果写回本页面来源，data 为导出结构；缺少的库和表按原结构创建，已有记录按主键覆盖
async function restoreDatabases(data: Record<string, { version: number; stores: Record<string, { keyPath: string | string[] | null; autoIncrement: boolean; indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]; keys: IDBValidKey[]; values: unknown[] }> }>) {
  let records = 0;
  for (const [name, database] of Object.entries(data ?? {})) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, Math.max(1, database.version));
      request.onupgradeneeded = () => {
        for (const [storeName, store] of Object.entries(database.stores)) {
          if (request.result.objectStoreNames.contains(storeName)) continue;
          const created = request.result.createObjectStore(storeName, { ...(store.keyPath !== null ? { keyPath: store.keyPath } : {}), autoIncrement: store.autoIncrement });
          for (const index of store.indexes) created.createIndex(index.name, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
        }
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('无法打开 ' + name));
    });
    for (const [storeName, store] of Object.entries(database.stores)) {
      if (!db.objectStoreNames.contains(storeName)) continue;
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readwrite'); const target = transaction.objectStore(storeName);
        store.values.forEach((value, index) => { if (target.keyPath !== null) target.put(value); else target.put(value, store.keys[index]); records++; });
        transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
      });
    }
    db.close();
  }
  return records;
}

// handleNativeMessage 处理原生界面专用的引擎请求，message 为请求，notifyChanged 用于广播配置变化；其他类型返回 undefined
export async function handleNativeMessage(message: any, notifyChanged: () => Promise<unknown>): Promise<object | undefined> {
  if (!message || !NATIVE_TYPES.has(message.type)) return undefined;
  try {
    switch (message.type) {
      case 'DESKTOP_PROVIDER_GET': return providerPublic();
      case 'DESKTOP_PROVIDER_PRESET': { const { cloudPreset } = await import('../../entrypoints/settings/connection-config'); return { ok: true, preset: cloudPreset(message.name === 'openai' ? 'openai' : 'deepseek', message.protocol) }; }
      case 'DESKTOP_PROVIDER_SAVE': { const value = await resolveConfig(message.config, message.cliConnection); await authorize(value); await saveProvider(value); await notifyChanged(); return providerPublic(); }
      case 'DESKTOP_PROVIDER_CLEAR': { const current = { ...DEFAULT_PROVIDER, ...(await readProvider()) }; await saveProvider(validateProvider({ ...current, mode: 'off', apiKey: '' })); await bridge.invoke('storage:set', { 'flowword.onlineTranslation.v1': false }); await notifyChanged(); return providerPublic(); }
      case 'DESKTOP_PROVIDER_TEST': {
        const value = await resolveConfig(message.config, message.cliConnection);
        if (value.mode !== 'cloud' && value.mode !== 'codex-cli') throw new Error('连接测试用于云端模型或本机 Codex CLI');
        await authorize(value); const started = performance.now();
        if (value.mode === 'codex-cli') { const { checkCliStatus } = await import('../../entrypoints/settings/connection-config'); await checkCliStatus(value); return { ok: true, message: '桥接连接成功，已确认 ChatGPT 登录；未调用模型' }; }
        const { requestCloud } = await import('../../src/services/cloud'); await requestCloud(value, 'This is a connection test.', [], 'translate');
        return { ok: true, message: `连接成功 · ${value.model} · ${Math.round(performance.now() - started)} ms` };
      }
      case 'DESKTOP_OCR': {
        const image = new Image(); image.src = String(message.image); await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight; canvas.getContext('2d')!.drawImage(image, 0, 0);
        const { recognizeLocalImage } = await import('../../src/services/local-ocr'); const { layoutOcrLines, layoutOcrText } = await import('../../src/core/ocr-layout');
        const result = await recognizeLocalImage(canvas, undefined, true);
        const layout = result.lines.length ? layoutOcrLines(result.lines) : layoutOcrText(result.text);
        return { ok: true, text: layout.text, blocks: layout.blocks, units: layout.units, defaultMode: layout.defaultMode, lines: result.lines, confidence: result.confidence };
      }
      case 'FLOWWORD_OCR_LAYOUT': {
        const { layoutOcrLines, layoutOcrText } = await import('../../src/core/ocr-layout');
        const layout = Array.isArray(message.lines) ? layoutOcrLines(message.lines) : layoutOcrText(String(message.text ?? ''));
        return { ok: true, ...layout };
      }
      case 'DESKTOP_IDB_DUMP': return { ok: true, databases: await dumpDatabases() };
      case 'DESKTOP_IDB_RESTORE': { const records = await restoreDatabases(message.databases); await notifyChanged(); return { ok: true, records }; }
      case 'DESKTOP_ANKI_CSV': { const { ankiCsv } = await import('../../src/services/anki'); return { ok: true, csv: ankiCsv(message.entries) }; }
      case 'DESKTOP_ANKI_EXPORT': {
        const { exportAnki } = await import('../../src/services/anki');
        const result = await exportAnki((action, params) => bridge.invoke('anki:request', { action, params }), message.rows, message.config);
        return { ok: true, ...result };
      }
      case 'FLOWWORD_ASSEMBLE': {
        const { assembleFromSegments } = await import('../../src/core/subtitle-assemble');
        return assembleFromSegments(message);
      }
    }
  } catch (error) { return { ok: false, error: friendlyError(error instanceof Error ? error.message : '操作失败') }; }
  return undefined;
}
