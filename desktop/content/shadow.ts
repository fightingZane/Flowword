// createShadowRootUi 在桌面内置浏览器隔离学习界面，options沿用现有组件生命周期
export async function createShadowRootUi(_ctx: any, options: any) {
  const host = document.createElement(options.name); const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style'); style.textContent = options.css; shadow.append(style);
  const container = document.createElement('div'); shadow.append(container);
  for (const name of options.isolateEvents || []) shadow.addEventListener(name, (event: Event) => event.stopPropagation());
  let mounted = false;
  return { shadowHost: host, shadow, mount() { if (mounted) return; document.body.append(host); options.onMount(container, shadow, host); mounted = true; }, remove() { if (!mounted) return; options.onRemove?.(); host.remove(); mounted = false; } };
}
