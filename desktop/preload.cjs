const { contextBridge, ipcRenderer } = require('electron');
// invoke 仅开放桌面自有窗口使用的白名单命令，远程网页不加载此预载脚本
const allowed = new Set(['open', 'storage:get', 'storage:set', 'storage:remove', 'dictionary', 'shortcut', 'capture', 'capture:last', 'capture:image', 'capture:consume', 'ocr', 'close', 'network:authorize', 'network:fetch', 'network:cancel', 'publish', 'browse', 'service:result', 'sites', 'sites:focus', 'cli:start', 'appearance', 'titlebar', 'capture:ready', 'capture:warm', 'card:open', 'card:handoff', 'card:ready', 'card:pin', 'card:resize', 'card:home', 'ocr:card', 'ball:state', 'ball:move', 'ball:drop', 'ball:expand', 'ball:menu']);
contextBridge.exposeInMainWorld('flowwordDesktop', {
  invoke: (command, value) => {
    if (!allowed.has(command)) return Promise.reject(new Error('不支持的桌面命令'));
    // 去掉 Electron 附加的英文前缀，界面只显示主进程给出的中文原因
    return ipcRenderer.invoke('flowword', command, value).catch((error) => { throw new Error(String(error?.message || error).replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '')); });
  },
  subscribe: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('flowword:event', listener);
    return () => ipcRenderer.removeListener('flowword:event', listener);
  },
});
