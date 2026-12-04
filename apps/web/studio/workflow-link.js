/** Browser navigation only; registers the product intro / workflow guide in both the Help menu and the top toolbar. */
export function mountWorkflowLink(host) {
  const url = new URL('../workflow/index.html', import.meta.url);
  const unregister = host.registerCommand({
    id: 'help.workflow',
    menu: 'help',
    label: '产品介绍与对比演示 ↗',
    run: () => window.open(url.href, '_blank', 'noopener'),
  });

  let link = null;
  const toolbar = typeof document !== 'undefined' ? document.getElementById('studio-toolbar') : null;
  if (toolbar) {
    const existing = document.getElementById('studio-workflow-link');
    if (existing) existing.remove();
    link = document.createElement('a');
    link.id = 'studio-workflow-link';
    link.className = 'studio-workflow-link';
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = '打开 AInalog 产品介绍与同模型对比演示页';
    link.setAttribute('aria-label', '打开 AInalog 产品介绍页');
    link.innerHTML =
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><polygon points="6.6,5.4 10.9,8 6.6,10.6" fill="currentColor" stroke="none"/></svg>' +
      '<span>产品介绍</span>' +
      '<span class="studio-workflow-arrow" aria-hidden="true">↗</span>';
    toolbar.append(link);
  }

  return {
    destroy() {
      unregister();
      if (link && link.isConnected) link.remove();
    },
  };
}
