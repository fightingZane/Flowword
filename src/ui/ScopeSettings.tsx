import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { SiteScope } from '../storage/site-scope';
import './scope-settings.css';
interface ScopeSite { origin: string; title: string; favicon?: string; enabled: boolean }

// SiteIcon 显示浏览器缓存图标，site来自已读取标签，任何非本扩展favicon端点一律不渲染
function SiteIcon({ site }: { site: ScopeSite }) {
  const [failed, setFailed] = useState(false);
  const endpoint = new URL('_favicon/', browser.runtime.getURL('/')).href;
  const icon = site.favicon?.startsWith(endpoint + '?') ? site.favicon : undefined;
  return <span className="scope-site-icon" aria-hidden="true">{icon && !failed ? <img src={icon} alt="" width="32" height="32" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <span>{new URL(site.origin).hostname.replace(/^www\./, '').slice(0, 1).toUpperCase()}</span>}</span>;
}
const origins = ['http://*/*', 'https://*/*'];
// ScopeSettings 在扩展来源设置框管理网站权限，无参数，只在用户点选时申请权限和保存来源规则
// 打开标签标题仅用于本次显示，网站规则按来源保存，下次访问仍生效
export function ScopeSettings() {
  const [scope, setScope] = useState<SiteScope>();
  const [sites, setSites] = useState<ScopeSite[]>([]);
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false);
  // refresh 刷新公开网站规则与当前可见标签列表，无参数，不保存标题或整页内容
  async function refresh() { const result = await browser.runtime.sendMessage({ type: 'FLOWWORD_SCOPE_LIST' }); if (!result?.ok) throw new Error(result?.error || '网站列表读取失败'); setScope(result.scope); setSites(result.sites); }
  useEffect(() => { void refresh().catch((error) => setNotice(error.message)); }, []);
  // change 修改all或单一origin范围，value决定开启，权限获准后才写入记忆
  async function change(value: boolean, origin?: string) {
    setBusy(true); setNotice('');
    if (!origin) setScope((previous) => ({ allSites: value, allowed: previous?.allowed ?? [], blocked: previous?.blocked ?? [] }));
    else setSites((previous) => previous.map((site) => site.origin === origin ? { ...site, enabled: value } : site));
    try {
      if (value && !await browser.permissions.contains({ origins: origin ? [origin + '/*'] : origins }) && !await browser.permissions.request({ origins: origin ? [origin + '/*'] : origins })) throw new Error('未获得网站权限，原设置保留');
      const result = await browser.runtime.sendMessage({ type: origin ? 'FLOWWORD_SCOPE_SITE' : 'FLOWWORD_SCOPE_ALL', enabled: value, origin });
      if (!result?.ok) throw new Error(result?.error || '网站设置保存失败');
      await refresh(); setNotice('已保存，下次打开该网站仍沿用此选择');
    } catch (error) { setNotice(error instanceof Error ? error.message : '设置失败'); await refresh().catch(() => {}); } finally { setBusy(false); }
  }
  // showTabs 取得可选标签权限后读取所有打开的网站，无参数，不授权这些网站的内容访问
  async function showTabs() { try { if (!await browser.permissions.request({ permissions: ['tabs'] })) throw new Error('未获得标签列表权限'); await refresh(); } catch (error) { setNotice(error instanceof Error ? error.message : '列表读取失败'); } }
  return <section className="scope-settings"><h2>使用范围</h2>
    <label className="scope-global"><span><strong>在所有普通网页启用</strong><span className="scope-description">自动记住选择，关闭的网站不采样字幕或选区</span></span><input className="scope-toggle" type="checkbox" aria-label="在所有网站启用" checked={scope?.allSites === true} disabled={busy} onChange={(event) => { if (event.nativeEvent.isTrusted) void change(event.target.checked); }} /></label>
    <div className="scope-list-heading"><h3>打开的网站</h3><button type="button" onClick={(event) => { if (event.nativeEvent.isTrusted) void showTabs(); }} disabled={busy}>显示所有打开的网站</button></div>
    <p className="scope-description">同一网站共用开关，下次访问仍沿用</p>
    <div className="scope-sites">{sites.map((site) => <label className="scope-card" key={site.origin} title={site.origin}><SiteIcon site={site} /><span className="scope-site-content"><strong>{site.title}</strong><span className="scope-site-state">{site.enabled ? '已开启' : '已关闭'}</span></span><input className="scope-toggle" type="checkbox" aria-label={`启用网站 ${site.origin}`} checked={site.enabled} disabled={busy} onChange={(event) => { if (event.nativeEvent.isTrusted) void change(event.target.checked, site.origin); }} /></label>)}</div>
    {!sites.length && <p className="scope-empty">没有可显示的网站，点击上方按钮读取打开的网页</p>}
    {!!scope?.blocked.length && <details className="scope-blocked"><summary>已停用的网站（{scope.blocked.length}）</summary>{scope.blocked.map((origin) => <div className="scope-blocked-row" key={origin}><span title={origin}>{new URL(origin).hostname}</span><button type="button" disabled={busy} onClick={(event) => { if (event.nativeEvent.isTrusted) void change(true, origin); }}>重新启用</button></div>)}</details>}
    <p role="status">{notice}</p></section>;
}
