import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { RequestMetric } from '../services/request-metrics';
// RequestMetrics 展示实际调用聚合，无参数，只经受限后台读取和重置，不读取待译原文或密钥
export function RequestMetrics() {
  const [rows, setRows] = useState<RequestMetric[]>([]); const [error, setError] = useState('');
  // refresh 刷新本机聚合，无参数，不触发任何模型请求
  async function refresh() { try { const response = await browser.runtime.sendMessage({ type: 'FLOWWORD_METRICS_READ' }); if (!response?.ok) throw new Error('统计读取失败'); setRows(response.rows); setError(''); } catch { setError('统计暂不可用'); } }
  useEffect(() => { void refresh(); }, []);
  return <details className="fw-request-metrics"><summary>实际请求统计</summary><p>仅统计此版本起真实发出的服务请求；缓存不计请求。失败或取消可能已经消耗服务额度，这些数字不代表费用。耗时从发起网络到响应解析校验结束，不含排队和界面渲染</p>{rows.length ? <ul>{rows.map((row) => <li key={row.backend + row.task}>{row.backend} · {row.task === 'explain' ? '讲解' : row.task}：已发{row.sent}，成功{row.success}，失败{row.failed}，取消{row.cancelled}；平均{Math.round(row.totalMs / Math.max(1, row.sent))}ms，最长{row.maxMs}ms</li>)}</ul> : <p>暂无已发请求</p>}<button type="button" onClick={() => void refresh()}>刷新统计</button><button type="button" onClick={(event) => { if (event.isTrusted) void browser.runtime.sendMessage({ type: 'FLOWWORD_METRICS_CLEAR' }).then(() => refresh()).catch(() => setError('统计重置失败')); }}>重置统计</button>{error && <p role="status">{error}</p>}</details>;
}
