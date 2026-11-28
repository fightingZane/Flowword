import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect } from 'react';
import './browser';
import { ProgressRing } from '../../src/ui/motion';
import { followSystemAppearance, followTitleBar } from './appearance';
import './style.css';
import { DesktopBall } from './DesktopBall';

const bridge = (window as any).flowwordDesktop;
const mode = new URLSearchParams(location.search).get('mode') || 'home';

const DesktopHome = lazy(() => import('./DesktopHome').then((m) => ({ default: m.DesktopHome })));
const DesktopSettingsPage = lazy(() => import('./DesktopSettings').then((m) => ({ default: m.DesktopSettingsPage })));
const DesktopWordbook = lazy(() => import('./DesktopWordbook').then((m) => ({ default: m.DesktopWordbook })));
const DesktopCapture = lazy(() => import('./DesktopCapture').then((m) => ({ default: m.DesktopCapture })));
const DesktopCaptureCard = lazy(() => import('./DesktopCaptureCard').then((m) => ({ default: m.DesktopCaptureCard })));
const PdfReader = lazy(() => import('../../entrypoints/pdf/main').then((m) => ({ default: m.PdfReader })));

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
  if (mode === 'card') return <Suspense fallback={null}><DesktopCaptureCard /></Suspense>;
  if (mode === 'wordbook') return <Suspense fallback={loading('正在打开单词本…')}><DesktopWordbook /></Suspense>;
  if (mode === 'pdf') return <Suspense fallback={loading('正在打开本地 PDF 阅读器…')}><DesktopPdf /></Suspense>;
  if (mode === 'settings') return <Suspense fallback={loading('正在读取桌面设置…')}><DesktopSettingsPage /></Suspense>;
  return <Suspense fallback={loading('正在准备 FloWord…')}><DesktopHome /></Suspense>;
}

document.documentElement.dataset.mode = mode;
if (mode === 'home' || mode === 'settings') followSystemAppearance();
createRoot(document.getElementById('root')!).render(<App />);
