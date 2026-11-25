import { useEffect } from 'react';
import { Wordbook } from '../../entrypoints/wordbook/Wordbook';
import { followTitleBar } from './appearance';
import '../../src/ui/floating.css';
import '../../entrypoints/wordbook/style.css';

// DesktopWordbook 仅在独立词本窗口加载词本样式，避免与主面板或设置页全局样式冲突
export function DesktopWordbook() {
  useEffect(() => {
    if (!document.documentElement.dataset.bookTheme) document.documentElement.dataset.bookTheme = 'dark';
    return followTitleBar(() => document.querySelector('.book'));
  }, []);
  return <Wordbook />;
}
