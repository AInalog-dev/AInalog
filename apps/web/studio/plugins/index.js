// Circuit-plugin host: the only place that turns a sandboxed result into an editor change.
import {createPluginCenter} from './dialog.js';
import {PluginSandbox} from './runtime.js';
import {inspectPluginZip} from './package.js';
import {listPlugins, putPlugin, deletePlugin, setPluginEnabled} from './store.js';
import {buildPluginContext, selectionMatches} from './context.js';
import {normalizeResult} from './result.js';
import {buildCandidate} from './operations.js';
import {diffLines} from './diff.js';
import {validateCandidate} from './validate.js';

const STYLE_URL = new URL('./style.css', import.meta.url).href;

function ensureStyle(doc) {
  if (doc.querySelector('link[data-cg-plugin-style]')) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = STYLE_URL;
  link.dataset.cgPluginStyle = '1';
  doc.head.append(link);
}

function projectInfo(state) {
  const library = state?.activeLibrary;
  return {
    libraryId: library?.library?.id || null,
    libraryName: library?.library?.name || null,
    cellId: library?.cell?.id || null,
    cellName: library?.cell?.name || null,
  };
}

export function createPluginHost({
  editor,
  getViewer = () => ({}),
  getProjectContext = () => null,
  notify = () => {},
  doc = globalThis.document,
  win = globalThis.window,
} = {}) {
  if (!editor) throw Error('插件宿主需要原理图编辑器。');
  const sandbox = new PluginSandbox({win, doc});

  async function runAction({record, action, options, onLog}) {
    const edit = editor.getEditContext?.();
    if (!edit) throw Error('当前没有可编辑的网表。');
    const viewer = getViewer?.() || {};
    const selection = Number.isInteger(viewer.selected)
      ? viewer.doc?.objects?.[viewer.selected] || null
      : null;
    const selected = selection ? {kind: selection.kind, name: selection.name} : null;
    if (!selectionMatches(action, selected)) {
      const kinds = (action.target?.kinds || []).join(' / ') || '对象';
      throw Error(`请先在原理图中选择一个${kinds}。`);
    }

    const context = buildPluginContext({
      manifest: record.manifest,
      action,
      scopeName: edit.scopeName,
      text: edit.text,
      doc: viewer.doc,
      current: viewer.current,
      selected: viewer.selected,
      project: projectInfo(getProjectContext?.()),
    });
    const raw = await sandbox.run({
      source: record.source,
      actionId: action.id,
      context,
      options,
      timeoutMs: action.timeoutMs,
      onLog,
    });
    const result = normalizeResult(raw, action);

    if (!result.proposal) return {result, preview: null};

    const built = buildCandidate(edit.text, {
      scopeName: edit.scopeName,
      operations: result.proposal.operations,
      placement: action.placement,
      selected: selected?.name || null,
    });
    const validation = await validateCandidate({
      entry: `/__plugin_${String(action.id).replace(/[^A-Za-z0-9_-]/g, '_')}__.scs`,
      text: built.text,
    });
    const preview = {
      recordId: record.id,
      actionId: action.id,
      actionTitle: action.title,
      basePath: edit.filePath,
      baseText: edit.text,
      candidate: built.text,
      operations: result.proposal.operations,
      summaries: built.summaries,
      diff: diffLines(edit.text, built.text),
      validationError: validation.ok ? null : (validation.errors.join(' ') || '候选网表未通过 RNL 校验。'),
    };
    return {result, preview};
  }

  async function applyPreview(preview) {
    if (!preview?.candidate) throw Error('没有可应用的修改。');
    if (preview.validationError) throw Error(preview.validationError);
    const current = editor.getEditContext?.();
    if (!current) throw Error('当前没有可编辑的网表。');
    if (current.filePath !== preview.basePath || current.text !== preview.baseText) {
      throw Error('电路在预览之后发生了变化，请重新运行插件。');
    }
    const applied = await editor.applyExternalChange(preview.candidate, {
      summary: `插件：${preview.actionTitle || preview.actionId}`,
    });
    if (!applied) throw Error('插件修改未能通过编辑器校验，未写入网表。');
    try {
      getViewer?.()?.command?.('fit');
    } catch {
      // Fitting is a convenience; the edit already succeeded.
    }
    return true;
  }

  const center = createPluginCenter({
    doc,
    win,
    notify,
    actions: {
      list: () => listPlugins(),
      inspect: (bytes) => inspectPluginZip(bytes),
      install: (pkg) => putPlugin({
        manifest: pkg.manifest,
        source: pkg.source,
        readme: pkg.readme,
        sha256: pkg.sha256,
      }),
      remove: (id) => deletePlugin(id),
      toggle: (id, enabled) => setPluginEnabled(id, enabled),
      run: runAction,
      apply: applyPreview,
    },
  });

  return {
    open() {
      ensureStyle(doc);
      center.open();
    },
    refresh() {
      return center.refresh();
    },
    destroy() {
      sandbox.destroy();
      center.destroy();
    },
  };
}
