import { parseCircuitDiff, selectDiffSections } from './history-diff.js';

const short = value => (typeof value === 'string' ? value.slice(0, 8) : '—');
export const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
export const note = (text, cls = 'cg-cv-note') => node('p', text, cls);
export function richNote(text, cls = 'cg-cv-note') {
  const p = node('p', undefined, cls);
  const parts = String(text ?? '').split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      p.append(node('strong', part.slice(2, -2)));
    } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      p.append(node('code', part.slice(1, -1)));
    } else {
      p.append(part);
    }
  }
  return p;
}
export const row = (...items) => { const el = node('div', undefined, 'cg-cv-row'); el.append(...items); return el; };
export const pill = (text, cls = '') => node('span', text, `cg-cv-pill ${cls}`.trim());

export const ciBadgeText = (status, summary) => {
  if (!status) return '';
  const map = { passed: 'CI PASS', failed: 'CI FAIL', partial: 'CI PARTIAL', running: 'CI RUNNING', not_run: 'CI 待运行', not_configured: 'CI 未配' };
  return `${map[status] || status}${summary ? ' ' + summary : ''}`;
};
export const ciBadgeClass = status => (status === 'passed' ? 'is-pass' : status === 'failed' ? 'is-fail' : status === 'running' ? 'is-run' : 'is-muted');

function formatTime(iso) {
  if (!iso) return '';
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(String(iso));
  return m ? `${String(iso).slice(5, 10)} ${m[1]}` : String(iso).slice(0, 19);
}

function renderMetricsChips(metrics) {
  if (!metrics || typeof metrics !== 'object') return null;
  const entries = Object.entries(metrics).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '');
  if (!entries.length) return null;
  const box = node('div', undefined, 'cg-cv-metrics');
  for (const [k, v] of entries.slice(0, 9)) box.append(node('span', `${k} ${v}`, 'cg-cv-metric-chip'));
  return box;
}

export function renderStructuredDiff(ctx, rawDiff, { label = '版本差异', fallbackPath = '' } = {}) {
  const parsed = parseCircuitDiff(rawDiff, { fallbackPath });
  const activeMode = ctx.getDiffMode() || (parsed.hasRnlChanges ? 'rnl' : 'circuit');
  const wrap = node('section', undefined, 'cg-cv-diff-view');
  wrap.setAttribute('aria-label', label);
  if (parsed.summary.length) {
    const sumBox = node('div', undefined, 'cg-cv-diff-summary');
    for (const line of parsed.summary) sumBox.append(node('p', line));
    wrap.append(sumBox);
  }
  const bar = node('div', undefined, 'cg-cv-diff-modes');
  for (const [id, text, disabled] of [
    ['rnl', `仅图形布局变动 (${parsed.rnlAdded + parsed.rnlRemoved})`, !parsed.hasRnlChanges],
    ['circuit', `电路与布局全部变动 (${parsed.circuitAdded + parsed.circuitRemoved})`, !parsed.hasCircuitChanges],
  ]) {
    const b = ctx.btn(text, () => ctx.setDiffView(id, false), { disabled });
    b.setAttribute('aria-pressed', String(activeMode === id));
    bar.append(b);
  }
  wrap.append(bar);
  const sections = selectDiffSections(parsed, activeMode);
  if (!sections.length) {
    wrap.append(note('此版本与前一基线无文本差异（首版快照或回档一致）。'));
    return wrap;
  }
  const MAX_LINES = 100;
  let shown = 0; let hidden = 0;
  const expanded = ctx.isDiffExpanded();
  for (const file of sections) {
    const card = node('div', undefined, 'cg-cv-diff-file');
    const head = node('div', undefined, 'cg-cv-diff-file-head');
    head.append(node('strong', file.name, 'cg-cv-diff-file-name'), node('span', file.kind, 'cg-cv-diff-tag'), node('span', `+${file.added} / -${file.removed}`, 'cg-cv-diff-stat'));
    card.append(head);
    const code = node('div', undefined, 'cg-cv-diff-lines');
    let rendered = 0;
    for (const hunk of file.hunks) {
      if (!expanded && shown >= MAX_LINES) { hidden += hunk.lines.length; continue; }
      code.append(node('div', hunk.header, 'cg-cv-diff-hunk'));
      for (const line of hunk.lines) {
        if (!expanded && shown >= MAX_LINES) { hidden++; continue; }
        shown++; rendered++;
        const r = node('div', undefined, `cg-cv-diff-line is-${line.type}${line.category === 'rnl' ? ' is-rnl' : ''}`);
        r.append(node('span', line.sign, 'cg-cv-diff-sign'), node('span', line.text, 'cg-cv-diff-text'));
        code.append(r);
      }
    }
    if (rendered > 0) { card.append(code); wrap.append(card); }
  }
  if (hidden > 0 && !expanded) wrap.append(ctx.btn(`展开剩余 ${hidden} 行改动`, () => ctx.setDiffView(activeMode, true)));
  return wrap;
}

export function renderFilesTab(ctx) {
  const { root, scope, vcsState, busy, textDiff } = ctx;
  const fileLabel = node('label', '当前电路源文件');
  const select = node('select');
  select.setAttribute('aria-label', '版本源文件');
  for (const f of scope.files) select.add(new Option(f, f));
  select.value = ctx.getSelectedFile() || scope.file_name;
  select.disabled = busy;
  select.onchange = () => ctx.selectFile(select.value);
  fileLabel.append(select);
  root.append(fileLabel);

  const area = node('textarea', undefined, 'cg-cv-source');
  area.setAttribute('aria-label', '电路源码');
  area.spellcheck = false;
  area.rows = 13;
  area.value = ctx.getEditorText();
  area.disabled = busy;

  const liveDiff = node('pre', textDiff(ctx.getEditorBaseline(), ctx.getEditorText()), 'cg-cv-diff cg-cv-live-diff');
  liveDiff.setAttribute('aria-label', '编辑器实时差异');
  const saveBtn = ctx.btn('保存并记录快照', ctx.doSaveSnapshot, { cls: 'cg-cv-primary', disabled: busy || !ctx.getEditorText().trim() });
  const resetBtn = ctx.btn('同步最新画布源码', ctx.resetEditorFromCanvas, { disabled: busy });

  area.oninput = () => {
    ctx.setEditorText(area.value);
    liveDiff.textContent = textDiff(ctx.getEditorBaseline(), area.value);
  };

  const grid = node('div', undefined, 'cg-cv-editor-grid');
  grid.append(area, liveDiff);
  root.append(
    note(`${ctx.getSelectedFile()}${ctx.isEditorDirty() ? ' · 有未保存修改' : ' · 与当前原理图同步'} · 当前基线版本 ${vcsState?.head_rev_id || short(vcsState?.current_sha)}`),
    grid,
    row(saveBtn, resetBtn),
  );
}

export function renderHistoryTab(ctx) {
  const { root, scope, vcsState, busy } = ctx;
  const inspectDiff = ctx.getInspectDiff();
  if (inspectDiff) {
    const head = node('div', undefined, 'cg-cv-detail-head');
    head.append(
      ctx.btn('‹ 返回', ctx.closeInspectDiff),
      node('strong', `${inspectDiff.version ? `[${inspectDiff.version}] ` : ''}${inspectDiff.title}`),
    );
    root.append(head);
    if (inspectDiff.body) root.append(richNote(inspectDiff.body));
    const mRow = renderMetricsChips(inspectDiff.metrics);
    if (mRow) root.append(mRow);
    root.append(renderStructuredDiff(ctx, inspectDiff.diff || '', { label: '版本差异', fallbackPath: inspectDiff.file_name || scope.file_name }));
    if (inspectDiff.rollbackTarget) {
      const isInspectHead = inspectDiff.rollbackTarget === vcsState?.head_rev_id;
      const inspectRbBtn = ctx.btn(`↩ 回档到此版本 (${inspectDiff.version || inspectDiff.rollbackTarget})`, () => ctx.doRollback(inspectDiff.rollbackTarget, inspectDiff.version), { cls: 'cg-cv-warn', disabled: busy || isInspectHead });
      if (isInspectHead) inspectRbBtn.title = '当前已处于该版本';
      root.append(row(inspectRbBtn));
    }
    return;
  }
  const revs = [...(vcsState?.revisions || [])].reverse();
  if (!revs.length) {
    root.append(
      note('当前独立项目尚无版本快照。可在「文件」页保存首版快照。'),
      row(ctx.btn('保存当前电路为 v1 快照', ctx.saveQuickV1, { cls: 'cg-cv-primary', disabled: busy })),
    );
    return;
  }
  const list = node('div', undefined, 'cg-cv-cards');
  for (const rev of revs) {
    const isHead = rev.rev_id === vcsState?.head_rev_id;
    const card = node('article', undefined, `cg-cv-card${isHead ? ' is-head' : ''}`);
    const top = node('div', undefined, 'cg-cv-card-top');
    top.append(pill(rev.version || rev.rev_id, rev.kind === 'rollback' ? 'is-warn' : 'is-ver'), node('strong', rev.title || '电路更新', 'cg-cv-card-title'));
    if (isHead) top.append(pill('当前版本', 'is-pass'));
    if (rev.ci_status) top.append(pill(ciBadgeText(rev.ci_status, rev.ci_summary), ciBadgeClass(rev.ci_status)));
    card.append(top);
    card.append(node('div', [rev.actor === 'ai' ? 'AI' : '人工', rev.pr_number ? `PR #${rev.pr_number}` : '', `+${rev.added || 0}/-${rev.removed || 0}`, formatTime(rev.created_at)].filter(Boolean).join(' · '), 'cg-cv-card-meta'));
    const mRow = renderMetricsChips(rev.metrics);
    if (mRow) card.append(mRow);
    const rbBtn = ctx.btn('↩ 回档到此版本', () => ctx.doRollback(rev.rev_id, rev.version), { cls: 'cg-cv-warn', disabled: busy || isHead });
    if (isHead) rbBtn.title = '当前已处于该版本';
    card.append(row(
      ctx.btn('查看差异', () => ctx.openInspectDiff({ ...rev, rollbackTarget: rev.rev_id })),
      rbBtn,
    ));
    list.append(card);
  }
  root.append(list);
}

export function renderSubmitTab(ctx) {
  const { root, vcsState, busy, prDraft } = ctx;
  if (ctx.getInspectDiff()) { renderHistoryTab(ctx); return; }
  root.append(row(
    ctx.btn(ctx.isPrFormOpen() ? '收起 PR 表单' : '+ 手动提交新 PR', ctx.togglePrForm, { cls: 'cg-cv-primary', disabled: busy }),
    ctx.btn('复用最新 AI 大节点描述', ctx.fillPrFromMilestone, { disabled: busy }),
  ));

  if (ctx.isPrFormOpen()) {
    const form = node('section', undefined, 'cg-cv-form');
    const addInput = (labelText, key, placeholder, aria) => {
      const l = node('label', labelText);
      const inp = node('input');
      if (aria) inp.setAttribute('aria-label', aria);
      inp.value = prDraft[key] || '';
      inp.placeholder = placeholder;
      inp.oninput = () => { prDraft[key] = inp.value; };
      l.append(inp);
      form.append(l);
    };
    const nextNum = (vcsState?.pull_requests?.length || 0) + 1;
    addInput('版本号 / 节点标签（如 v3）', 'version', `v${nextNum}`);
    addInput('PR 标题（推荐复用大节点描述）', 'title', '例如：增大尾电流与输入管 W 拉高带宽 (v3)', '电路提交标题');
    addInput('结构 / 尺寸修改说明', 'circuit_changes', 'W1: 20u→30u, IBIAS: 30u→45u');
    addInput('触发 / 未达标原因（可选）', 'reason_unmet', '例如：v2 压摆率余量不足');
    addInput('标签（逗号分隔）', 'labels', 'v3, sizing, pass');
    const mRow = renderMetricsChips(prDraft.metrics);
    if (mRow) form.append(note('请核对以下候选指标与本次版本及运行记录是否匹配。'), mRow);
    form.append(row(
      ctx.btn('提交 Pull Request', ctx.doSubmitPr, { cls: 'cg-cv-primary', disabled: busy }),
      ctx.btn('取消', ctx.closePrForm, { disabled: busy }),
    ));
    root.append(form);
  }

  const prs = [...(vcsState?.pull_requests || [])].reverse();
  if (!prs.length) {
    root.append(note('尚无本地评审。可在上方为独立项目显式创建 PR。'));
    return;
  }
  const list = node('div', undefined, 'cg-cv-cards');
  for (const pr of prs) {
    const card = node('article', undefined, 'cg-cv-card');
    const top = node('div', undefined, 'cg-cv-card-top');
    const stCls = pr.status === 'merged' ? 'is-merged' : pr.status === 'open' ? 'is-pass' : 'is-muted';
    top.append(pill(`#${pr.pr_number}`, 'is-ver'), pill(pr.version || `v${pr.pr_number}`, 'is-ver'), node('strong', pr.title, 'cg-cv-card-title'), pill((pr.status || 'open').toUpperCase(), stCls));
    if (pr.ci_status) top.append(pill(ciBadgeText(pr.ci_status, pr.ci_summary), ciBadgeClass(pr.ci_status)));
    card.append(top);
    if (Array.isArray(pr.labels) && pr.labels.length) {
      const tags = node('div', undefined, 'cg-cv-tags');
      for (const tag of pr.labels) tags.append(node('span', tag, 'cg-cv-tag'));
      card.append(tags);
    }
    if (pr.reason_unmet) card.append(node('p', `触发原因：${pr.reason_unmet}`, 'cg-cv-card-desc'));
    if (pr.circuit_changes) card.append(node('p', `电路改动：${pr.circuit_changes}`, 'cg-cv-card-desc'));
    const mRow = renderMetricsChips(pr.metrics);
    if (mRow) card.append(mRow);
    card.append(node('div', `${pr.actor === 'ai' ? 'AI 大节点 PR' : '人工 PR'} · ${pr.branch || 'main'} · +${pr.added || 0}/-${pr.removed || 0} · ${formatTime(pr.created_at)}`, 'cg-cv-card-meta'));
    const actions = [ctx.btn('查看差异', () => ctx.openInspectDiff({ ...pr, rollbackTarget: `pr#${pr.pr_number}` }))];
    if (pr.status === 'open') actions.push(ctx.btn('合并 PR', () => ctx.doUpdatePrStatus(pr.pr_number, 'merged'), { cls: 'cg-cv-primary', disabled: busy }));
    else if (pr.status === 'closed') actions.push(ctx.btn('重新打开', () => ctx.doUpdatePrStatus(pr.pr_number, 'open'), { disabled: busy }));
    actions.push(ctx.btn('↩ 回档到此 PR', () => ctx.doRollback(`pr#${pr.pr_number}`, `PR #${pr.pr_number} (${pr.version})`), { cls: 'cg-cv-warn', disabled: busy }));
    card.append(row(...actions));
    list.append(card);
  }
  root.append(list);
}

export function renderCiTab(ctx) {
  const { root, scope, vcsState, busy, testbenchExecutionLabel, notify } = ctx;
  const ciDraft = ctx.ensureCiDraft();
  const toolbar = [
    ctx.btn('⚡ 从当前电路一键生成 TB CI', ctx.generateCiDraftFromCurrent, { disabled: busy }),
    ctx.btn('保存 Testbench CI', ctx.doSaveCi, { cls: 'cg-cv-primary', disabled: busy || !ciDraft }),
    ctx.btn('▶ 运行 Testbench CI', () => ctx.doRunCi({ submitSim: false }), { disabled: busy || (!ciDraft && !vcsState?.ci_suite) }),
  ];
  if (ctx.isSpiceOwlLive()) {
    toolbar.push(ctx.btn('▶ 提交远端仿真 CI', () => ctx.doRunCi({ submitSim: true }), { disabled: busy || (!ciDraft && !vcsState?.ci_suite) }));
  }
  root.append(row(...toolbar));

  if (!ciDraft) {
    root.append(note('当前单元尚未配置自动验收规则。点击上方「⚡ 从当前电路一键生成 TB CI」，或在 AI 面板中让助手自动生成回归指标。'));
    return;
  }

  const form = node('section', undefined, 'cg-cv-form');
  const enLab = node('label', undefined, 'cg-cv-check');
  const enChk = node('input'); enChk.type = 'checkbox'; enChk.checked = ciDraft.enabled !== false; enChk.onchange = () => { ciDraft.enabled = enChk.checked; };
  enLab.append(enChk, document.createTextNode('启用 PR 自动 Testbench CI 门禁验收'));
  form.append(enLab);

  const grid = node('div', undefined, 'cg-cv-ci-grid');
  const addField = (labelText, key, placeholder = '') => {
    const l = node('label', labelText);
    const inp = node('input'); inp.value = ciDraft[key] || ''; inp.placeholder = placeholder; inp.oninput = () => { ciDraft[key] = inp.value; };
    l.append(inp); grid.append(l);
  };
  addField('CI 套件名称', 'name', '5T-OTA 回归 CI');
  addField('Testbench 文件', 'tb_file', scope.file_name);
  const simLab = node('label', '仿真器引擎');
  const simSel = node('select');
  simSel.add(new Option('Spectre (商业 PDK / 远端主机)', 'spectre'));
  simSel.add(new Option('ngspice (开源电路仿真)', 'ngspice'));
  simSel.value = ciDraft.simulator === 'ngspice' ? 'ngspice' : 'spectre';
  simSel.onchange = () => { ciDraft.simulator = simSel.value; };
  simLab.append(simSel); grid.append(simLab);
  addField('工艺角矩阵 (Corners)', 'corners', 'TT, SS, FF');
  addField('分析项 (Analyses)', 'analyses', 'dcOp, stb, ac, noise, tran');
  form.append(grid);

  const specHead = node('div', undefined, 'cg-cv-card-top');
  specHead.append(node('strong', `定量验收 Spec 门禁 (${ciDraft.specs.length})`), ctx.btn('+ 新增指标', ctx.addCiSpecRow, { disabled: busy }));
  form.append(specHead);

  const specList = node('div', undefined, 'cg-cv-spec-editor');
  ciDraft.specs.forEach((sp, idx) => {
    const line = node('div', undefined, 'cg-cv-spec-row');
    const mIn = node('input'); mIn.placeholder = '指标 (如 A0)'; mIn.value = sp.metric; mIn.oninput = () => { sp.metric = mIn.value; if (!sp.label) sp.label = mIn.value; };
    const opSel = node('select');
    for (const op of ['>=', '<=', '>', '<', '==', 'between']) opSel.add(new Option(op, op));
    opSel.value = sp.op || '>='; opSel.onchange = () => { sp.op = opSel.value; };
    const tIn = node('input'); tIn.placeholder = '目标值'; tIn.value = sp.target; tIn.oninput = () => { sp.target = tIn.value; };
    const uIn = node('input'); uIn.placeholder = '单位 (dB/MHz)'; uIn.value = sp.unit; uIn.oninput = () => { sp.unit = uIn.value; };
    const del = ctx.btn('✕', () => ctx.removeCiSpecRow(idx), { cls: 'cg-cv-icon-btn' });
    line.append(mIn, opSel, tIn, uIn, del);
    specList.append(line);
  });
  form.append(specList);
  root.append(form);

  const runs = [...(vcsState?.ci_runs || [])].reverse();
  if (runs.length) {
    const latest = runs[0];
    const box = node('section', undefined, 'cg-cv-card');
    const top = node('div', undefined, 'cg-cv-card-top');
    top.append(node('strong', `最新 CI 门禁结果 · ${latest.ci_run_id}`), pill(ciBadgeText(latest.status, latest.total ? `${latest.passed_count}/${latest.total}` : ''), ciBadgeClass(latest.status)));
    box.append(top);
    box.append(node('div', `${testbenchExecutionLabel(latest.status)} · Corner ${latest.corner || 'TT'}${latest.pr_number ? ` · PR #${latest.pr_number}` : ''} · ${formatTime(latest.created_at)}`, 'cg-cv-card-meta'));
    if (Array.isArray(latest.checks) && latest.checks.length) {
      const tbl = node('table', undefined, 'cg-cv-spec-table');
      tbl.innerHTML = '<thead><tr><th>指标</th><th>目标</th><th>实测</th><th>余量</th><th>结果</th></tr></thead>';
      const tb = node('tbody');
      for (const c of latest.checks) {
        const tr = node('tr');
        const td5 = node('td');
        td5.append(pill(c.status === 'passed' ? 'PASS' : c.status === 'failed' ? 'FAIL' : 'MISS', ciBadgeClass(c.status)));
        tr.append(node('td', c.metric), node('td', c.target_text || ''), node('td', c.measured ?? '—'), node('td', c.margin || '—'), td5);
        tb.append(tr);
      }
      tbl.append(tb);
      box.append(tbl);
    }
    root.append(box);
  }

  const yaml = vcsState?.ci_suite?.github_actions_yaml || '';
  if (yaml) {
    const det = node('details', undefined, 'cg-cv-yaml-box');
    det.open = ctx.isYamlOpen();
    det.ontoggle = () => ctx.setYamlOpen(det.open);
    det.append(node('summary', `导出自动化回归配置 (GitHub Actions YAML)`));
    det.append(row(
      ctx.btn('复制 YAML', async () => {
        try { await navigator.clipboard.writeText(yaml); notify('已复制 Testbench CI 工作流 YAML。'); }
        catch { notify('复制失败，请手动选中下方文本复制。', { kind: 'warning' }); }
      }),
      ctx.btn('下载 .yml', () => {
        const blob = new Blob([yaml], { type: 'text/yaml;charset=utf-8' });
        const a = node('a'); a.href = URL.createObjectURL(blob); a.download = `testbench-ci-${scope.cell_key}.yml`; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      }),
    ));
    const preEl = node('pre', yaml, 'cg-cv-diff');
    preEl.setAttribute('aria-label', 'GitHub Actions Testbench CI YAML');
    det.append(preEl);
    root.append(det);
  }
}
