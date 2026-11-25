import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import './browser';
import { FlowMark } from '../../src/ui/Icons';
import './style.css';

const bridge = (window as any).flowwordDesktop;
const mode = new URLSearchParams(location.search).get('mode') || 'home';

const DesktopHome = lazy(() => import('./DesktopHome').then((m) => ({ default: m.DesktopHome })));
const DesktopSettingsPage = lazy(() => import('./DesktopSettings').then((m) => ({ default: m.DesktopSettingsPage })));
const DesktopWordbook = lazy(() => import('./DesktopWordbook').then((m) => ({ default: m.DesktopWordbook })));
const DesktopCapture = lazy(() => import('./DesktopCapture').then((m) => ({ default: m.DesktopCapture })));
const PdfReader = lazy(() => import('../../entrypoints/pdf/main').then((m) => ({ default: m.PdfReader })));

function DesktopBall() {
  return (
    <div className="dk-ball-wrap" title="左键打开主面板 · 右键配置 · 拖动底部手柄移动">
      <button
        type="button"
        className="dk-ball-orb"
        aria-label="打开 FlowWord 主面板"
        onClick={() => void bridge.invoke('open', 'home')}
        onContextMenu={(event) => {
          event.preventDefault();
          void bridge.invoke('open', 'settings');
        }}
      >
        <FlowMark size={22} />
      </button>
      <span className="dk-ball-grip" aria-hidden="true" title="按住拖动悬浮球" />
    </div>
  );
}

function App() {
  if (mode === 'service') return null;
  if (mode === 'ball') return <DesktopBall />;
  if (mode === 'capture') {
    return (
      <Suspense fallback={null}>
        <DesktopCapture />
      </Suspense>
    );
  }
  if (mode === 'wordbook') {
    return (
      <Suspense fallback={<div className="dk-loading">正在打开单词本…</div>}>
        <DesktopWordbook />
      </Suspense>
    );
  }
  if (mode === 'pdf') {
    return (
      <Suspense fallback={<div className="dk-loading">正在打开本地 PDF 阅读器…</div>}>
        <PdfReader />
      </Suspense>
    );
  }
  if (mode === 'settings') {
    return (
      <Suspense fallback={<div className="dk-loading">正在读取桌面设置…</div>}>
        <DesktopSettingsPage />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<div className="dk-loading">正在准备 FlowWord…</div>}>
      <DesktopHome />
    </Suspense>
  );
}

document.documentElement.dataset.theme = 'dark';
document.documentElement.dataset.mode = mode;
createRoot(document.getElementById('root')!).render(<App />);
