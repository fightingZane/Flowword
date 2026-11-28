import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'FloWord · 英语阅读与视频助手',
    description: '在原处理解英文 · 视频字幕、网页划词、语境收藏与本地复习',
    // 不写固定 key：已安装的解压扩展按加载路径得到 ID，加 key 会改变 ID，让原来的单词本数据看不到；桌面版自动找到本机实际 ID 再登记
    permissions: ['storage', 'activeTab', 'scripting', 'offscreen', 'favicon', 'nativeMessaging'],   // 原生消息只连本机 FloWord 桌面版，装好即自动连接
    minimum_chrome_version: '116',
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    optional_permissions: ['tabs'],   // 动态脚本仅注册到用户已授权的具体网站
    host_permissions: ['https://api.mymemory.translated.net/*'],   // 只访问固定翻译服务，用户开启联网后才请求
    optional_host_permissions: ['https://*/*', 'http://*/*'],   // 跨站与自选接口需要用户逐站授权，安装时不取得全站访问
    content_scripts: [{ matches: ['https://www.youtube.com/*'], js: ['content-scripts/flowword.js'], run_at: 'document_idle', all_frames: false }],
    web_accessible_resources: [{ resources: ['content-scripts/flowword.css', 'settings.html'], matches: ['https://*/*', 'http://*/*'] }],
    commands: {
      'flowword-toggle': { suggested_key: { default: 'Alt+Shift+K' }, description: '暂停捕获 / 继续观看' },
      'flowword-repeat': { suggested_key: { default: 'Alt+Shift+J' }, description: '重听当前字幕片段' },
      'flowword-image': { suggested_key: { default: 'Alt+Shift+I' }, description: '框选图片文字并在本机识别翻译' },
    },   // 用户可在浏览器扩展快捷键页面改绑，不截获网页普通输入
    action: { default_title: 'FloWord · 英文学习助手' },
    icons: {
      16: '/icons/16.png',
      32: '/icons/32.png',
      48: '/icons/48.png',
      128: '/icons/128.png',
    },
  },
});
