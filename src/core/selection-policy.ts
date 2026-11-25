// shouldAutoTranslateSelection 决定新选区是否自动请求，fixed选择独立开关，trustedGesture只允许近期真实键鼠操作
// 固定位置本身不代表联网授权，两个开关均默认关闭
export function shouldAutoTranslateSelection(fixed: boolean, autoTranslate: boolean, fixedAutoTranslate: boolean, trustedGesture: boolean): boolean {
  return trustedGesture && (fixed ? fixedAutoTranslate : autoTranslate);
}
