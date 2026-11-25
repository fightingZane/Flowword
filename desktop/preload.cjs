const { contextBridge, ipcRenderer } = require('electron');
// invoke 仅开放桌面自有窗口使用的白名单命令，远程网页不加载此预载脚本
const allowed = new Set(['open', 'storage:get', 'storage:set', 'storage:remove', 'dictionary', 'shortcut', 'capture', 'capture:last', 'capture:image', 'capture:consume', 'ocr', 'close', 'network:authorize', 'network:fetch', 'network:cancel', 'publish', 'browse', 'service:result', 'sites', 'sites:focus', 'cli:start']);
contextBridge.exposeInMainWorld('flowwordDesktop', {
  invoke: (command, value) => {
    if (!allowed.has(command)) return Promise.reject(new Error('不支持的桌面命令'));
    return ipcRenderer.invoke('flowword', command, value);
  },
  subscribe: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('flowword:event', listener);
    return () => ipcRenderer.removeListener('flowword:event', listener);
  },
});
