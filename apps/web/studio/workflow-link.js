/** Browser navigation only; registers the workflow guide under Help without duplicating a topbar button. */
export function mountWorkflowLink(host) {
  const url = new URL('../workflow/index.html', import.meta.url);
  const unregister = host.registerCommand({
    id: 'help.workflow',
    menu: 'help',
    label: '全流程实战与能力边界…',
    run: () => window.open(url.href, '_blank', 'noopener'),
  });
  return {destroy() {unregister();}};
}
