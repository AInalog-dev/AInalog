// Circuit-plugin host: the only place that turns a sandboxed result into an editor change.
import {createPluginCenter} from './dialog.js';
import {PluginSandbox} from './runtime.js';
import {inspectPluginZip} from './package.js';
import {listPlugins, putPlugin, deletePlugin, setPluginEnabled} from './store.js';
import {buildPluginContext, selectionMatches} from './context.js';
import {normalizeResult} from './result.js';
import {buildCandidate} from './operations.js';
import {diffLines, diffStats} from './diff.js';
import {validateCandidate} from './validate.js';
import {
  PluginAgentError,
  buildAgentCatalog,
  normalizeAgentOptions,
  resolveAgentTarget,
} from './agent.js';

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
  onCatalogChange = null,
  doc = globalThis.document,
  win = globalThis.window,
} = {}) {
  if (!editor) throw Error('插件宿主需要原理图编辑器。');
  const sandbox = new PluginSandbox({win, doc});
  let catalogRevision = 1;
  const invocationCache = new Map();
  const runningActions = new Set();

  async function runAction({record, action, options, onLog, selectionIndex}) {
    const edit = editor.getEditContext?.();
    if (!edit) throw Error('当前没有可编辑的网表。');
    const viewer = getViewer?.() || {};
    const index = selectionIndex !== undefined ? selectionIndex : viewer.selected;
    const selection = Number.isInteger(index) ? viewer.doc?.objects?.[index] || null : null;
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
      selected: index,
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
    const supportFiles = {};
    const projectCtx = getProjectContext?.() || {};
    const snap = projectCtx.importedProject?.rnlSnapshot || projectCtx.activeLibrary?.bundle?.snapshot || null;
    if (snap && typeof snap === 'object') {
      for (const [k, v] of Object.entries(snap)) {
        if (typeof v === 'string') supportFiles[k.startsWith('/') ? k : `/${k}`] = v;
      }
    }
    const docFiles = viewer?.doc?.files;
    if (Array.isArray(docFiles)) {
      for (const f of docFiles) {
        if (f?.path && typeof f.text === 'string') {
          const p = f.path.startsWith('/') ? f.path : `/${f.path}`;
          if (!Object.hasOwn(supportFiles, p)) supportFiles[p] = f.text;
        }
      }
    }
    const candidateEntry = edit.filePath
      ? (edit.filePath.startsWith('/') ? edit.filePath : `/${edit.filePath}`)
      : `/__plugin_${String(action.id).replace(/[^A-Za-z0-9_-]/g, '_')}__.scs`;
    const validation = await validateCandidate({
      entry: candidateEntry,
      text: built.text,
      supportFiles,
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

  async function getAgentCatalog() {
    return buildAgentCatalog(await listPlugins(), {revision: catalogRevision});
  }

  async function catalogChanged() {
    catalogRevision += 1;
    const catalog = await getAgentCatalog();
    try {
      await onCatalogChange?.(catalog);
    } catch {
      // Publishing the catalog is best-effort; the local plugin center still works.
    }
    return catalog;
  }

  function newInvocationId() {
    const crypto = globalThis.crypto;
    if (crypto?.randomUUID) return crypto.randomUUID();
    return `plugin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function normalizeInvocationId(value) {
    if (value === undefined || value === null || value === '') return newInvocationId();
    if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(value)) {
      throw new PluginAgentError('invocation_invalid', 'invocation_id 只能包含字母、数字、点、下划线或短横线，最长 80。');
    }
    return value;
  }

  function rememberInvocation(result) {
    invocationCache.set(result.invocationId, result);
    while (invocationCache.size > 16) {
      invocationCache.delete(invocationCache.keys().next().value);
    }
  }

  async function runAgent({
    pluginId,
    actionId,
    options = {},
    target = null,
    invocationId = null,
    apply = true,
    onLog,
  } = {}) {
    const id = normalizeInvocationId(invocationId);
    if (invocationCache.has(id)) return {...invocationCache.get(id), cached: true};
    if (!pluginId || typeof pluginId !== 'string') {
      throw new PluginAgentError('plugin_not_found', '缺少 plugin_id。');
    }
    if (!actionId || typeof actionId !== 'string') {
      throw new PluginAgentError('action_not_found', '缺少 action_id。');
    }
    const lockKey = `${pluginId}/${actionId}`;
    if (runningActions.has(lockKey)) {
      throw new PluginAgentError('plugin_busy', '该插件动作正在运行，请稍后再试。');
    }
    runningActions.add(lockKey);
    const started = Date.now();
    try {
      const records = await listPlugins();
      const record = records.find((item) => item.id === pluginId);
      if (!record) throw new PluginAgentError('plugin_not_found', `插件未安装：${pluginId}`);
      if (!record.enabled) throw new PluginAgentError('plugin_disabled', `插件已停用：${pluginId}`);
      const action = (record.manifest?.contributes?.actions || []).find((item) => item.id === actionId);
      if (!action) throw new PluginAgentError('action_not_found', `插件动作不存在：${pluginId}/${actionId}`);
      if (action.agent?.callable === false) {
        throw new PluginAgentError('action_not_callable', `插件动作未开放给 Agent：${pluginId}/${actionId}`);
      }
      if (typeof apply !== 'boolean') {
        throw new PluginAgentError('options_invalid', 'apply 必须是布尔值。');
      }

      const viewer = getViewer?.() || {};
      const resolved = resolveAgentTarget({
        doc: viewer.doc,
        action,
        target,
        currentSelection: viewer.selected,
      });
      const normalizedOptions = normalizeAgentOptions(action, options);
      const run = await runAction({
        record,
        action,
        options: normalizedOptions,
        onLog,
        selectionIndex: resolved ? resolved.index : null,
      });

      let status = 'no_change';
      let applied = false;
      if (run.preview) {
        if (run.preview.validationError) {
          throw new PluginAgentError('validation_error', run.preview.validationError);
        }
        if (apply) {
          try {
            await applyPreview(run.preview);
          } catch (error) {
            const code = /预览之后发生了变化/.test(error?.message || '') ? 'base_changed' : 'apply_failed';
            throw new PluginAgentError(code, error?.message || '插件修改未能写入网表。');
          }
          status = 'applied';
          applied = true;
        } else {
          status = 'preview';
        }
      }

      const result = {
        status,
        applied,
        invocationId: id,
        pluginId,
        actionId,
        summary: run.result.summary || '',
        warnings: [...(run.result.warnings || [])],
        report: run.result.report || null,
        annotations: [...(run.result.annotations || [])],
        target: resolved?.object || null,
        diff: run.preview ? diffStats(run.preview.diff) : {added: 0, removed: 0},
        elapsedMs: Date.now() - started,
      };
      rememberInvocation(result);
      return result;
    } catch (error) {
      if (error instanceof PluginAgentError) throw error;
      throw new PluginAgentError('plugin_failed', error?.message || '插件运行失败。');
    } finally {
      runningActions.delete(lockKey);
    }
  }

  const center = createPluginCenter({
    doc,
    win,
    notify,
    actions: {
      list: () => listPlugins(),
      inspect: (bytes) => inspectPluginZip(bytes),
      install: async (pkg) => {
        const result = await putPlugin({
          manifest: pkg.manifest,
          source: pkg.source,
          readme: pkg.readme,
          sha256: pkg.sha256,
        });
        await catalogChanged();
        return result;
      },
      remove: async (id) => {
        const result = await deletePlugin(id);
        await catalogChanged();
        return result;
      },
      toggle: async (id, enabled) => {
        const result = await setPluginEnabled(id, enabled);
        await catalogChanged();
        return result;
      },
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
    getAgentCatalog,
    runAgent,
    catalogChanged,
    destroy() {
      sandbox.destroy();
      center.destroy();
    },
  };
}
