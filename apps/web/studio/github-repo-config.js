/**
 * User-owned GitHub circuit repository configuration & pure-browser GitHub REST API PR client.
 *
 * Keeps user circuit PRs completely decoupled from the official AInalog tool repository
 * (AInalog-dev/AInalog), supporting both:
 *  - Mode A: Forwarding `target_repo` + `base_branch` to the paired SpiceOwl Connector / server
 *  - Mode B: Pure-browser GitHub REST API using a user-supplied Fine-grained PAT (stored locally)
 */

export const GITHUB_REPO_CONFIG_KEY = 'ainalog.github-repo.v1';
export const GITHUB_PAT_STORAGE_KEY = 'ainalog.github-pat.v1';
export const GITHUB_PAT_CREATE_URL = 'https://github.com/settings/personal-access-tokens/new';

const OFFICIAL_REPOS = new Set(['ainalog-dev/ainalog', 'circuitgit-dev/circuitgit']);

export function parseGitHubRepo(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  let cleaned = text
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo, fullName: `${owner}/${repo}` };
}

export function isOfficialAInalogRepo(raw) {
  const parsed = typeof raw === 'string' ? parseGitHubRepo(raw) : raw;
  if (!parsed?.fullName) return false;
  return OFFICIAL_REPOS.has(parsed.fullName.toLowerCase());
}

export function readGitHubRepoConfig(storage = null) {
  const store = storage || (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  if (!store) return { repo: '', baseBranch: 'main' };
  try {
    const raw = store.getItem(GITHUB_REPO_CONFIG_KEY);
    if (!raw) return { repo: '', baseBranch: 'main' };
    const data = JSON.parse(raw);
    return {
      repo: typeof data?.repo === 'string' ? data.repo : '',
      baseBranch: typeof data?.baseBranch === 'string' && data.baseBranch.trim() ? data.baseBranch.trim() : 'main',
    };
  } catch {
    return { repo: '', baseBranch: 'main' };
  }
}

export function writeGitHubRepoConfig({ repo = '', baseBranch = 'main' } = {}, storage = null) {
  const store = storage || (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  const next = {
    repo: String(repo || '').trim(),
    baseBranch: String(baseBranch || '').trim() || 'main',
  };
  if (store) {
    try {
      store.setItem(GITHUB_REPO_CONFIG_KEY, JSON.stringify(next));
    } catch {}
  }
  return next;
}

export function readStoredGitHubPat() {
  try {
    return globalThis.sessionStorage?.getItem?.(GITHUB_PAT_STORAGE_KEY)
      || globalThis.localStorage?.getItem?.(GITHUB_PAT_STORAGE_KEY)
      || '';
  } catch {
    return '';
  }
}

export function writeStoredGitHubPat(token, { persist = false } = {}) {
  const clean = String(token || '').trim();
  try {
    if (!clean) {
      globalThis.sessionStorage?.removeItem?.(GITHUB_PAT_STORAGE_KEY);
      globalThis.localStorage?.removeItem?.(GITHUB_PAT_STORAGE_KEY);
      return;
    }
    globalThis.sessionStorage?.setItem?.(GITHUB_PAT_STORAGE_KEY, clean);
    if (persist) {
      globalThis.localStorage?.setItem?.(GITHUB_PAT_STORAGE_KEY, clean);
    } else {
      globalThis.localStorage?.removeItem?.(GITHUB_PAT_STORAGE_KEY);
    }
  } catch {}
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function ghJson(url, { method = 'GET', token, body = null, fetcher = globalThis.fetch } = {}) {
  const res = await fetcher(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.message || `GitHub API 请求失败（HTTP ${res.status}）`;
    throw Error(msg);
  }
  return data;
}

/**
 * Create a branch, commit the circuit file, and open a Pull Request directly via GitHub REST API.
 */
export async function createGitHubPullRequestDirect({
  repo,
  baseBranch = 'main',
  branch = '',
  filePath,
  content,
  title,
  body = '',
  token,
  fetcher = globalThis.fetch,
} = {}) {
  const parsed = parseGitHubRepo(repo);
  if (!parsed) throw Error('请输入有效的 GitHub 仓库地址（例如 your-name/my-circuits）。');
  if (isOfficialAInalogRepo(parsed)) {
    throw Error('不能向官方工具仓库 AInalog-dev/AInalog 提交个人电路 PR，请改为你自己的 GitHub 仓库。');
  }
  const cleanToken = String(token || '').trim();
  if (!cleanToken) throw Error('请先输入你的 GitHub Fine-grained Token。');
  const cleanPath = String(filePath || '').replace(/^\/+/, '');
  if (!cleanPath) throw Error('缺少待提交的电路文件路径。');

  const apiBase = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const refData = await ghJson(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, { token: cleanToken, fetcher });
  const baseSha = refData?.object?.sha;
  if (!baseSha) throw Error(`无法读取目标仓库的 ${baseBranch} 分支，请确认分支名与 Token 权限。`);

  const safeBranch = String(branch || '').trim() || `ainalog/${Date.now().toString(36)}`;
  await ghJson(`${apiBase}/git/refs`, {
    method: 'POST',
    token: cleanToken,
    body: { ref: `refs/heads/${safeBranch}`, sha: baseSha },
    fetcher,
  });

  let existingSha = null;
  try {
    const curFile = await ghJson(
      `${apiBase}/contents/${cleanPath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(safeBranch)}`,
      { token: cleanToken, fetcher },
    );
    existingSha = curFile?.sha || null;
  } catch {
    // New file path on target repo.
  }

  await ghJson(`${apiBase}/contents/${cleanPath.split('/').map(encodeURIComponent).join('/')}`, {
    method: 'PUT',
    token: cleanToken,
    body: {
      message: title,
      content: encodeBase64Utf8(content),
      branch: safeBranch,
      ...(existingSha ? { sha: existingSha } : {}),
    },
    fetcher,
  });

  const pr = await ghJson(`${apiBase}/pulls`, {
    method: 'POST',
    token: cleanToken,
    body: {
      title,
      body: body || '',
      head: safeBranch,
      base: baseBranch,
    },
    fetcher,
  });

  return {
    number: pr?.number,
    url: pr?.html_url || '',
    branch: safeBranch,
    base: baseBranch,
    repo: parsed.fullName,
  };
}
