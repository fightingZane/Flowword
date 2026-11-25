import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect } from 'react';
import './browser';
import { FlowMark } from '../../src/ui/Icons';
import { ProgressRing } from '../../src/ui/motion';
import { followSystemAppearance, followTitleBar } from './appearance';
import './style.css';

const bridge = (window as any).flowwordDesktop;
const mode = new URLSearchParams(location.search).get('mode') || 'home';

const DesktopHome = lazy(() => import('./DesktopHome').then((m) => ({ default: m.DesktopHome })));
const DesktopSettingsPage = lazy(() => import('./DesktopSettings').then((m) => ({ default: m.DesktopSettingsPage })));
const DesktopWordbook = lazy(() => import('./DesktopWordbook').then((m) => ({ default: m.DesktopWordbook })));
const DesktopCapture = lazy(() => import('./DesktopCapture').then((m) => ({ default: m.DesktopCapture })));
const PdfReader = lazy(() => import('../../entrypoints/pdf/main').then((m) => ({ default: m.PdfReader })));

// DesktopBall 是常驻悬浮球，左键打开主面板，右键打开配置，底部手柄负责拖动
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
        <FlowMark size={26} />
      </button>
      <span className="dk-ball-grip" aria-hidden="true" title="按住拖动悬浮球" />
    </div>
  );
}

// DesktopPdf 在独立窗口显示 PDF 阅读器，无参数，窗口按钮颜色跟随阅读主题
function DesktopPdf() {
  useEffect(() => followTitleBar(() => document.querySelector('.pdf-shell')), []);
  return <PdfReader />;
}

const loading = (text: string) => <div className="dk-loading fw-app" data-theme="auto"><ProgressRing size={32} />{text}</div>;

function App() {
  if (mode === 'service') return null;
  if (mode === 'ball') return <DesktopBall />;
  if (mode === 'capture') return <Suspense fallback={null}><DesktopCapture /></Suspense>;
  if (mode === 'wordbook') return <Suspense fallback={loading('正在打开单词本…')}><DesktopWordbook /></Suspense>;
  if (mode === 'pdf') return <Suspense fallback={loading('正在打开本地 PDF 阅读器…')}><DesktopPdf /></Suspense>;
  if (mode === 'settings') return <Suspense fallback={loading('正在读取桌面设置…')}><DesktopSettingsPage /></Suspense>;
  return <Suspense fallback={loading('正在准备 FlowWord…')}><DesktopHome /></Suspense>;
}

document.documentElement.dataset.mode = mode;
if (mode === 'home' || mode === 'settings') followSystemAppearance();
createRoot(document.getElementById('root')!).render(<App />);
