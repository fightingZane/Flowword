import { ipcRenderer } from 'electron';
const messages = new Set<Function>(); const changes = new Set<Function>();
const rpc = (message: any) => ipcRenderer.invoke('flowword:content', message);
ipcRenderer.on('flowword:event', (_event, value) => { if (value.storage) changes.forEach((fn) => fn(Object.fromEntries(Object.entries(value.storage).map(([key, newValue]) => [key, { newValue }])), 'local')); if (value.message) messages.forEach((fn) => Promise.resolve(fn(value.message, { id: 'flowword-desktop' }, () => {})).then((result) => {if(result?.ok===false)void rpc({type:'DESKTOP_NOTICE',error:result.error});}).catch((error:Error)=>void rpc({type:'DESKTOP_NOTICE',error:error.message}))); });
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (url: any, options: any) => String(url).startsWith('flowword-internal:') ? new Response(await rpc({ type: 'DESKTOP_ASSET', path: String(url).replace('flowword-internal://assets/', '') })) : nativeFetch(url, options)) as typeof fetch;
export const browser: any = {
  runtime: { id: 'flowword-desktop', getURL: (part: string) => 'flowword-internal://assets/' + part.replace(/^\//, ''), getManifest: () => ({ version: '0.10.2' }), sendMessage: rpc, onMessage: { addListener: (fn: Function) => messages.add(fn), removeListener: (fn: Function) => messages.delete(fn) } },
  storage: { local: { get: () => rpc({ type: 'DESKTOP_STORAGE_GET' }), set: (value: any) => rpc({ type: 'DESKTOP_STORAGE_SET', value }) }, onChanged: { addListener: (fn: Function) => changes.add(fn), removeListener: (fn: Function) => changes.delete(fn) } },
  permissions: { contains: async () => true },
};
