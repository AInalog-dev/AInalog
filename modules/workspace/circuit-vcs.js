/**
 * Shared per-library/per-cell browser-local Circuit VCS store (offline/standalone mirror
 * of SpiceOwl's `/api/chipdock/vcs/*` contract). Pure shared module: zero imports from `apps/`.
 */

import {
  buildFiveTOtaSeedState,
  createUnifiedDiff,
  evaluateTbSpecs,
  generateGithubActionsYaml,
  inferDefaultTbCiFromNetlist,
  normalizeVcsKey,
  parseEngineeringValue,
} from './circuit-vcs-eval.js';

export {
  buildFiveTOtaSeedState,
  createUnifiedDiff,
  evaluateTbSpecs,
  generateGithubActionsYaml,
  inferDefaultTbCiFromNetlist,
  normalizeVcsKey,
  parseEngineeringValue,
};

export const VCS_STORAGE_KEY = 'ainalog.circuit-vcs.v1';

const MAX_REVISIONS = 80;
const MAX_PRS = 80;
const MAX_CI_RUNS = 40;
const MAX_SPECS = 32;
const MAX_STORAGE_BYTES = 1_600_000;

const utcNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function fnvHashHex(text) {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + ((i & 0xff) << 1)), 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(4).slice(0, 64);
}

function deepClone(value) {
  try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value)); }
}

function makeEmptyCell(libKey, cellKey, libLabel, cellLabel) {
  return {
    schema: 'ainalog.circuit-vcs.v1',
    lib_key: libKey,
    lib_label: libLabel || libKey,
    cell_key: cellKey,
    cell_label: cellLabel || cellKey,
    git_branch: 'main',
    head_rev_id: null,
    current_sha: null,
    next_rev_num: 1,
    next_pr_num: 1,
    next_ci_run_num: 1,
    revisions: [],
    pull_requests: [],
    ci_suite: null,
    ci_runs: [],
    updated_at: utcNow(),
  };
}

export function createLocalCircuitVcsStore({ storage = null, seedProvider = null } = {}) {
  const cells = new Map();
  let revisionCounter = 0;

  if (storage && typeof storage.getItem === 'function') {
    try {
      const parsed = JSON.parse(storage.getItem(VCS_STORAGE_KEY) || 'null');
      if (parsed?.cells && typeof parsed.cells === 'object') {
        for (const [k, v] of Object.entries(parsed.cells)) {
          if (v && typeof v === 'object' && Array.isArray(v.revisions)) cells.set(k, v);
        }
      }
    } catch {}
  }

  function persist() {
    if (!storage || typeof storage.setItem !== 'function') return;
    const obj = { schema: 'ainalog.circuit-vcs-store.v1', cells: Object.fromEntries(cells.entries()) };
    let payload = JSON.stringify(obj);
    if (payload.length > MAX_STORAGE_BYTES) {
      for (const v of Object.values(obj.cells)) {
        if (Array.isArray(v.revisions) && v.revisions.length > 20) v.revisions = v.revisions.slice(-20);
        if (Array.isArray(v.ci_runs) && v.ci_runs.length > 12) v.ci_runs = v.ci_runs.slice(-12);
      }
      payload = JSON.stringify(obj);
    }
    try { storage.setItem(VCS_STORAGE_KEY, payload); } catch {}
  }

  const publicState = (data) => ({
    schema: 'ainalog.circuit-vcs-state.v1',
    lib_key: data.lib_key,
    lib_label: data.lib_label || data.lib_key,
    cell_key: data.cell_key,
    cell_label: data.cell_label || data.cell_key,
    git_enabled: false,
    git_branch: data.git_branch || 'main',
    head_rev_id: data.head_rev_id,
    current_sha: data.current_sha,
    revisions: (data.revisions || []).map(({ netlist_text, support_files, ...rest }) => deepClone(rest)),
    pull_requests: (data.pull_requests || []).map(({ netlist_text, support_files, ...rest }) => deepClone(rest)),
    ci_suite: data.ci_suite ? deepClone(data.ci_suite) : null,
    ci_runs: deepClone(data.ci_runs || []),
    revision: revisionCounter,
    updated_at: data.updated_at,
    storage_mode: 'browser_local',
  });

  function appendRevision(data, opts) {
    const netlistText = String(opts.netlist_text ?? '');
    const fileName = String(opts.file_name || `${data.cell_key}.scs`);
    const prev = data.revisions[data.revisions.length - 1] || null;
    const diffInfo = createUnifiedDiff(fileName, prev ? String(prev.netlist_text || '') : '', netlistText);
    const before=prev?.support_files||{},after=opts.support_files||{};
    const changedFiles=prev?.netlist_text===netlistText?[]:[fileName];
    for(const path of [...new Set([...Object.keys(before),...Object.keys(after)])].sort()){
      if(before[path]===after[path])continue;
      changedFiles.push(path);
      const part=createUnifiedDiff(path,before[path]??'',after[path]??'');
      const lines=[diffInfo.diff,part.diff].filter(Boolean).join('\n').split('\n');
      diffInfo.added+=part.added;
      diffInfo.removed+=part.removed;
      diffInfo.diff=lines.slice(0,400).join('\n');
      diffInfo.truncated||=part.truncated||lines.length>400;
    }
    const sourceSha = fnvHashHex(netlistText);
    const designKey=fnvHashHex(JSON.stringify([netlistText,...Object.keys(after).sort().map(p=>[p,after[p]])]));
    const revNum = Number(data.next_rev_num) || 1;
    data.next_rev_num = revNum + 1;
    const revId = `rev-${revNum}`;
    const verLabel = String(opts.version || '').trim() || `v${revNum}`;
    const ciVerdict = opts.ci_verdict || null;
    const rec = {
      rev_id: revId,
      rev_num: revNum,
      version: verLabel,
      title: String(opts.title || `更新 ${data.cell_label}`).trim().slice(0, 180),
      body: String(opts.body || '').trim().slice(0, 4000),
      kind: opts.kind || 'snapshot',
      actor: String(opts.actor || 'user'),
      file_name: fileName,
      source_sha256: sourceSha,
      changed_files:changedFiles,
      commit_sha: designKey.slice(0, 40),
      parent_rev_id: prev ? prev.rev_id : null,
      added: diffInfo.added,
      removed: diffInfo.removed,
      diff: diffInfo.diff,
      diff_truncated: diffInfo.truncated,
      metrics: opts.metrics && typeof opts.metrics === 'object' ? { ...opts.metrics } : {},
      run_id: opts.run_id ? String(opts.run_id).trim() : null,
      rnl_applied: typeof opts.rnl_applied === 'boolean' ? opts.rnl_applied : /@RNL\b/.test(netlistText),
      rolled_back_to: opts.rolled_back_to || null,
      pr_number: opts.pr_number || null,
      ci_status: ciVerdict ? ciVerdict.status : null,
      ci_summary: ciVerdict && ciVerdict.total ? `${ciVerdict.passed_count}/${ciVerdict.total}` : null,
      created_at: utcNow(),
      netlist_text: netlistText,
      support_files: opts.support_files && typeof opts.support_files === 'object' ? { ...opts.support_files } : {},
    };
    data.revisions.push(rec);
    if (data.revisions.length > MAX_REVISIONS) data.revisions = data.revisions.slice(-MAX_REVISIONS);
    data.head_rev_id = revId;
    data.current_sha = sourceSha;
    data.updated_at = utcNow();
    revisionCounter += 1;
    return rec;
  }

  function saveTbCiInternal(data, payload) {
    const prev = data.ci_suite || {};
    const sim = String(payload.simulator || prev.simulator || 'spectre').trim().toLowerCase() === 'ngspice' ? 'ngspice' : 'spectre';
    const tbCell = String(payload.tb_cell || prev.tb_cell || data.cell_label || data.cell_key).trim();
    const tbFile = String(payload.tb_file || prev.tb_file || `${normalizeVcsKey(tbCell, 'tb')}.scs`).trim();
    const tbNetlist = typeof payload.tb_netlist === 'string' && payload.tb_netlist.trim() ? payload.tb_netlist : String(prev.tb_netlist || '');
    const specs = (Array.isArray(payload.specs) ? payload.specs : (prev.specs || []))
      .slice(0, MAX_SPECS)
      .filter(sp => sp && String(sp.metric || sp.name || '').trim())
      .map(sp => ({
        metric: String(sp.metric || sp.name).trim(),
        label: String(sp.label || sp.metric || sp.name).trim(),
        op: String(sp.op || '>=').trim(),
        target: sp.target,
        ...(sp.target_max !== undefined && sp.target_max !== null ? { target_max: sp.target_max } : {}),
        unit: String(sp.unit || '').trim(),
      }));
    const ciSuite = {
      schema: 'ainalog.testbench-ci.v1',
      enabled: payload.enabled !== false,
      name: String(payload.name || prev.name || `${tbCell} Testbench CI`).trim(),
      cell_key: data.cell_key,
      tb_cell: tbCell,
      tb_file: tbFile,
      tb_netlist: tbNetlist,
      support_files:{...(payload.support_files??(payload.tb_netlist?{}:prev.support_files))},
      tb_sha256: tbNetlist ? fnvHashHex(tbNetlist) : null,
      simulator: sim,
      host_id: String(payload.host_id ?? prev.host_id ?? '').trim(),
      analyses: (Array.isArray(payload.analyses) && payload.analyses.length ? payload.analyses : (prev.analyses || ['dcOp', 'ac', 'tran'])).map(String),
      corners: (Array.isArray(payload.corners) && payload.corners.length ? payload.corners : (prev.corners || ['TT'])).map(String),
      specs,
      workflow_path: `.github/workflows/testbench-ci-${data.cell_key}.yml`,
      updated_at: utcNow(),
    };
    ciSuite.github_actions_yaml = generateGithubActionsYaml(ciSuite);
    data.ci_suite = ciSuite;
    data.updated_at = utcNow();
    revisionCounter += 1;
    return ciSuite;
  }

  function submitPrInternal(data, payload) {
    const cleanTitle = String(payload.title || '').trim().slice(0, 180);
    if (!cleanTitle) throw Error('PR 标题不能为空。');
    const prNum = Number(data.next_pr_num) || 1;
    data.next_pr_num = prNum + 1;
    const verLabel = String(payload.version || '').trim() || `v${prNum}`;
    const metrics = payload.metrics && typeof payload.metrics === 'object' ? { ...payload.metrics } : {};
    const bodyParts = [];
    if (payload.reason_unmet) bodyParts.push(`**触发 / 未达标原因**：${String(payload.reason_unmet).trim()}`);
    if (payload.circuit_changes) bodyParts.push(`**结构 / 尺寸修改**：${String(payload.circuit_changes).trim()}`);
    if (Object.keys(metrics).length) {
      bodyParts.push(`**实测指标**：${Object.entries(metrics).slice(0, 12).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
    }
    if (payload.body) bodyParts.push(String(payload.body).trim());
    const fullBody = bodyParts.join('\n\n');

    const ciVerdict = data.ci_suite?.specs?.length && Object.keys(metrics).length
      ? evaluateTbSpecs(data.ci_suite.specs, metrics)
      : null;

    const rev = appendRevision(data, {
      file_name: payload.file_name || `${data.cell_key}.scs`,
      netlist_text: payload.netlist_text ?? '',
      support_files: payload.support_files || {},
      title: cleanTitle,
      body: fullBody,
      version: verLabel,
      actor: payload.actor || 'user',
      kind: 'pull_request',
      metrics,
      run_id: payload.run_id || null,
      rnl_applied: payload.rnl_applied,
      pr_number: prNum,
      ci_verdict: ciVerdict,
    });

    const tags = [];
    const seen = new Set();
    for (const rawTag of [verLabel, ...(Array.isArray(payload.labels) ? payload.labels : []), payload.actor === 'ai' ? 'ai-milestone' : 'manual-pr', ciVerdict ? `ci-${ciVerdict.status}` : '']) {
      const t = String(rawTag || '').trim().slice(0, 40);
      if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); tags.push(t); }
    }

    let ciRunRec = null;
    if (ciVerdict) {
      const ciNum = Number(data.next_ci_run_num) || 1;
      data.next_ci_run_num = ciNum + 1;
      ciRunRec = {
        ci_run_id: `ci-${ciNum}`, pr_number: prNum, rev_id: rev.rev_id, version: verLabel,
        run_id: payload.run_id || null, source_sha256: rev.source_sha256, corner: 'TT',
        trigger: 'pr_submit', metrics, created_at: utcNow(), ...ciVerdict,
      };
      data.ci_runs.push(ciRunRec);
      if (data.ci_runs.length > MAX_CI_RUNS) data.ci_runs = data.ci_runs.slice(-MAX_CI_RUNS);
    }

    const rawSt = String(payload.status || 'open').toLowerCase();
    const prRec = {
      pr_number: prNum, rev_id: rev.rev_id, commit_sha: rev.commit_sha, source_sha256: rev.source_sha256,
      version: verLabel, title: cleanTitle, labels: tags.slice(0, 8),
      reason_unmet: String(payload.reason_unmet || '').trim(),
      circuit_changes: String(payload.circuit_changes || '').trim(),
      body: fullBody, metrics, run_id: payload.run_id || null, file_name: rev.file_name,
      added: rev.added, removed: rev.removed, diff: rev.diff, diff_truncated: rev.diff_truncated,
      actor: String(payload.actor || 'user'),
      status: ['open', 'merged', 'closed'].includes(rawSt) ? rawSt : 'open',
      branch: `pr/${normalizeVcsKey(verLabel, `pr${prNum}`)}-${data.cell_key}`,
      ci_status: ciVerdict ? ciVerdict.status : null,
      ci_summary: ciVerdict && ciVerdict.total ? `${ciVerdict.passed_count}/${ciVerdict.total}` : null,
      ci_checks: ciVerdict ? ciVerdict.checks : [],
      created_at: utcNow(), updated_at: utcNow(),
    };
    data.pull_requests.push(prRec);
    if (data.pull_requests.length > MAX_PRS) data.pull_requests = data.pull_requests.slice(-MAX_PRS);
    return { prRec, rev, ciRunRec };
  }

  function ensureCell(libKey, cellKey, { libLabel = '', cellLabel = '' } = {}) {
    const lk = normalizeVcsKey(libKey, 'default');
    const ck = normalizeVcsKey(cellKey, 'top');
    const mk = `${lk}::${ck}`;
    let data = cells.get(mk);
    if (!data) {
      data = makeEmptyCell(lk, ck, libLabel, cellLabel);
      cells.set(mk, data);
      const seed = typeof seedProvider === 'function' ? seedProvider({ libKey: lk, cellKey: ck, libLabel, cellLabel }) : null;
      if (seed && typeof seed === 'object') {
        if (seed.ciSuite) saveTbCiInternal(data, seed.ciSuite);
        for (const pr of Array.isArray(seed.pullRequests) ? seed.pullRequests : []) submitPrInternal(data, pr);
        persist();
      }
    } else {
      if (libLabel) data.lib_label = libLabel;
      if (cellLabel) data.cell_label = cellLabel;
    }
    return data;
  }

  function findTargetRevision(data, target) {
    const revs = data.revisions || [];
    const low = String(target ?? '').trim().toLowerCase();
    if (!low || !revs.length) return null;
    for (let i = revs.length - 1; i >= 0; i--) if (String(revs[i].rev_id || '').toLowerCase() === low) return revs[i];
    const prM = /^(?:pr\s*#?|#)(\d+)$/.exec(low);
    if (prM) {
      const num = Number(prM[1]);
      for (let i = revs.length - 1; i >= 0; i--) if (revs[i].pr_number === num) return revs[i];
    }
    for (let i = revs.length - 1; i >= 0; i--) if (String(revs[i].version || '').trim().toLowerCase() === low) return revs[i];
    if (low.length >= 6) {
      for (let i = revs.length - 1; i >= 0; i--) {
        if (String(revs[i].commit_sha || '').toLowerCase().startsWith(low) || String(revs[i].source_sha256 || '').toLowerCase().startsWith(low)) return revs[i];
      }
    }
    return null;
  }

  return Object.freeze({
    getState({ lib_key, cell_key, lib_label = '', cell_label = '' }) {
      return publicState(ensureCell(lib_key, cell_key, { libLabel: lib_label, cellLabel: cell_label }));
    },
    saveSnapshot(payload) {
      const data = ensureCell(payload.lib_key, payload.cell_key, { libLabel: payload.lib_label, cellLabel: payload.cell_label });
      const rev = appendRevision(data, { ...payload, kind: 'snapshot' });
      persist();
      const { netlist_text, support_files, ...pubRev } = rev;
      return { revision: deepClone(pubRev), state: publicState(data) };
    },
    submitPr(payload) {
      const data = ensureCell(payload.lib_key, payload.cell_key, { libLabel: payload.lib_label, cellLabel: payload.cell_label });
      const { prRec, rev, ciRunRec } = submitPrInternal(data, payload);
      persist();
      const { netlist_text, support_files, ...pubRev } = rev;
      return { pull_request: deepClone(prRec), revision: deepClone(pubRev), ci_run: ciRunRec ? deepClone(ciRunRec) : null, state: publicState(data) };
    },
    updatePrStatus({ lib_key, cell_key, pr_number, status }) {
      const data = ensureCell(lib_key, cell_key);
      const pr = (data.pull_requests || []).find(p => Number(p.pr_number) === Number(pr_number));
      if (!pr) throw Error(`未找到 Pull Request #${pr_number}。`);
      if (!['open', 'merged', 'closed'].includes(status)) throw Error('无效的 PR 状态。');
      pr.status = status;
      pr.updated_at = utcNow();
      persist();
      return { pull_request: deepClone(pr), state: publicState(data) };
    },
    rollback({ lib_key, cell_key, target, reason = '', actor = 'user' }) {
      const data = ensureCell(lib_key, cell_key);
      const found = findTargetRevision(data, target);
      if (!found) throw Error(`未找到可回档的版本「${target}」。`);
      if (!String(found.netlist_text || '').trim()) throw Error(`版本 ${found.rev_id} 缺少完整网表快照。`);
      const rbRev = appendRevision(data, {
        file_name: found.file_name, netlist_text: found.netlist_text, support_files: found.support_files || {},
        title: `回档至 ${found.version} · ${found.title}`.slice(0, 180),
        body: `从版本 ${found.rev_id}（${found.version}）恢复原理图与网表。${reason ? '\n原因：' + reason : ''}`,
        version: `rb-${found.version}`, actor, kind: 'rollback', metrics: found.metrics || {},
        run_id: found.run_id || null, rnl_applied: found.rnl_applied, rolled_back_to: found.rev_id,
      });
      persist();
      const { netlist_text: _1, support_files: _2, ...pubRb } = rbRev;
      const { netlist_text: _3, support_files: _4, ...pubTarget } = found;
      return {
        rollback_revision: deepClone(pubRb), target_revision: deepClone(pubTarget),
        restored: {
          text: found.netlist_text, support_files: deepClone(found.support_files || {}), file_name: found.file_name,
          lib_name: data.lib_label || data.lib_key, project_name: data.lib_label || data.lib_key,
          cell_name: data.cell_label || data.cell_key, rnl_applied: Boolean(found.rnl_applied),
          source_sha256: found.source_sha256, version: found.version, rev_id: found.rev_id,
        },
        state: publicState(data),
      };
    },
    saveTbCi(payload) {
      const data = ensureCell(payload.lib_key, payload.cell_key, { libLabel: payload.lib_label, cellLabel: payload.cell_label });
      const ciSuite = saveTbCiInternal(data, payload);
      persist();
      return { ci_suite: deepClone(ciSuite), state: publicState(data) };
    },
    runTbCi({ lib_key, cell_key, metrics = null, run_id = null, pr_number = null, corner = 'TT', trigger = 'manual' }) {
      const data = ensureCell(lib_key, cell_key);
      if (!data.ci_suite) throw Error('尚未配置 Testbench CI，请先点击保存或一键生成。');
      let effMetrics = metrics && typeof metrics === 'object' ? { ...metrics } : {};
      let effRunId = run_id || null;
      let targetPrNum = pr_number ? Number(pr_number) : null;
      if (!Object.keys(effMetrics).length) {
        for (let i = data.pull_requests.length - 1; i >= 0; i--) {
          const pr = data.pull_requests[i];
          if (pr.metrics && Object.keys(pr.metrics).length) {
            effMetrics = { ...pr.metrics };
            effRunId = effRunId || pr.run_id || null;
            targetPrNum = targetPrNum || pr.pr_number;
            break;
          }
        }
      }
      const verdict = evaluateTbSpecs(data.ci_suite.specs || [], effMetrics);
      const ciNum = Number(data.next_ci_run_num) || 1;
      data.next_ci_run_num = ciNum + 1;
      const effPr = targetPrNum || (data.pull_requests.length ? data.pull_requests[data.pull_requests.length - 1].pr_number : null);
      const ciRun = {
        ci_run_id: `ci-${ciNum}`, pr_number: effPr, rev_id: data.head_rev_id, run_id: effRunId,
        source_sha256: data.current_sha, corner: String(corner || 'TT'), trigger: String(trigger || 'manual'),
        metrics: effMetrics, created_at: utcNow(), ...verdict,
      };
      data.ci_runs.push(ciRun);
      if (data.ci_runs.length > MAX_CI_RUNS) data.ci_runs = data.ci_runs.slice(-MAX_CI_RUNS);
      if (effPr) {
        const pr = data.pull_requests.find(p => Number(p.pr_number) === Number(effPr));
        if (pr) {
          pr.ci_status = verdict.status;
          pr.ci_summary = verdict.total ? `${verdict.passed_count}/${verdict.total}` : null;
          pr.ci_checks = verdict.checks;
          pr.updated_at = utcNow();
        }
      }
      if (data.head_rev_id) {
        const rev = data.revisions.find(r => r.rev_id === data.head_rev_id);
        if (rev) {
          rev.ci_status = verdict.status;
          rev.ci_summary = verdict.total ? `${verdict.passed_count}/${verdict.total}` : null;
        }
      }
      persist();
      return { ci_run: deepClone(ciRun), submitted_sim_run: null, state: publicState(data) };
    },
  });
}
