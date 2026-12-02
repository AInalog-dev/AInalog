import {probeLocalConnector} from '../remote/pair.js';
import {
  probeSpiceOwlConnector,
  wakeSpiceOwlConnector,
  SPICEOWL_ZIP_URL,
  SPICEOWL_GUIDE_URL,
} from '../remote/spiceowl-connector.js';

const REPO_URL = 'https://github.com/ChipDock-dev/ChipDock';
const PAGES_BASE = 'https://chipdock-dev.github.io/ChipDock';
const SPICEOWL_CLI_SH = 'curl -fsSL https://raw.githubusercontent.com/spiceowl-dev/spiceowl/main/scripts/install-cli.sh | sh';
const SPICEOWL_CLI_PS1 = 'irm https://raw.githubusercontent.com/spiceowl-dev/spiceowl/main/scripts/install-cli.ps1 | iex';

const UNSAFE_PATH_CHARS = /[\r\n\0`$|;&<>'"]/;

export function sanitizeInstallDir(value, isWindows = false) {
  const fallback = isWindows ? '%USERPROFILE%\\ChipDock' : '~/ChipDock';
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 260 || UNSAFE_PATH_CHARS.test(trimmed)) return fallback;
  return trimmed;
}

export function buildInstallCommand({ isWindows = false, dir = '', autostart = true } = {}) {
  const cleanDir = sanitizeInstallDir(dir, isWindows);
  const defaultDir = isWindows ? '%USERPROFILE%\\ChipDock' : '~/ChipDock';
  const customDir = cleanDir !== defaultDir;
  if (isWindows) {
    const parts = [];
    if (customDir) parts.push(`$env:CHIPDOCK_DIR='${cleanDir}'`);
    if (autostart) parts.push(`$env:CHIPDOCK_AUTOSTART='1'`);
    parts.push(`irm ${PAGES_BASE}/install.ps1 | iex`);
    return parts.join('; ');
  }
  const envs = [];
  if (customDir) envs.push(`CHIPDOCK_DIR="${cleanDir}"`);
  if (autostart) envs.push('CHIPDOCK_AUTOSTART=1');
  const envPrefix = envs.length ? envs.join(' ') + ' ' : '';
  return `curl -fsSL ${PAGES_BASE}/install.sh | ${envPrefix}bash`;
}

/** Unified top-bar connection hub reusing SpiceOwl Connector for SSH simulation, Virtuoso import, and ACP AI / MCP. */
export function mountWorkspaceHub({
  toolbar,
  mode = 'demo',
  spiceowlConnector = null,
  getStatus = () => ({}),
  subscribe = () => () => {},
  onConnect = null,
  onDisconnect = null,
  onOpenAI = null,
  onOpenSimulation = null,
  onOpenConnections = null,
} = {}) {
  if (!toolbar) return { update() {}, open() {}, requireConnector() {}, destroy() {} };
  const doc = toolbar.ownerDocument, win = doc.defaultView || window;
  const isWindows = /win/i.test(String(win.navigator?.userAgentData?.platform || win.navigator?.platform || win.navigator?.userAgent || ''));
  const installerName = isWindows ? 'Install SpiceOwl Connector.bat' : 'Install SpiceOwl Connector.command';
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let destroyed = false, dialog = null;
  let connectorState = 'unknown'; // 'unknown' | 'ready' | 'waking' | 'missing'
  let detectedEndpoint = '';
  let detectedKind = 'spiceowl'; // 'spiceowl' | 'legacy'
  let requiredFeature = '';
  let copiedTimer = null;

  const pill = el('button', 'cg-hub-pill');
  pill.type = 'button';
  pill.id = 'studio-connection-hub';
  pill.setAttribute('aria-haspopup', 'dialog');
  const dot = el('span', 'cg-hub-dot');
  const pillText = el('span', 'cg-hub-label');
  pill.append(dot, pillText);

  const viewMenu = toolbar.querySelector('.studio-view-menu');
  if (viewMenu) toolbar.insertBefore(pill, viewMenu);
  else toolbar.append(pill);

  async function refreshConnectorHealth() {
    if (mode !== 'demo' || destroyed) return false;
    const so = spiceowlConnector ? await spiceowlConnector.probe() : await probeSpiceOwlConnector({ timeout: 900 });
    if (destroyed) return false;
    if (so?.ready) {
      connectorState = 'ready';
      detectedKind = 'spiceowl';
      detectedEndpoint = so.baseUrl || 'http://127.0.0.1:8765';
      if (dialog?.open) renderDialog();
      return true;
    }
    const legacyAlive = await probeLocalConnector({ timeout: 700 });
    if (destroyed) return false;
    if (legacyAlive) {
      connectorState = 'ready';
      detectedKind = 'legacy';
      detectedEndpoint = 'http://127.0.0.1:8767';
      if (dialog?.open) renderDialog();
      return true;
    }
    connectorState = connectorState === 'missing' ? 'missing' : 'unknown';
    detectedEndpoint = '';
    if (dialog?.open) renderDialog();
    return false;
  }

  async function attemptWakeup() {
    if (destroyed || connectorState === 'waking') return;
    connectorState = 'waking';
    renderDialog();
    const res = spiceowlConnector
      ? await spiceowlConnector.wake()
      : await wakeSpiceOwlConnector({ win, timeout: 4500, interval: 350 });
    if (destroyed) return;
    if (res.status === 'ready') {
      connectorState = 'ready';
      detectedKind = 'spiceowl';
      detectedEndpoint = res.info?.baseUrl || 'http://127.0.0.1:8765';
    } else {
      const legacyAlive = await probeLocalConnector({ timeout: 700 });
      if (destroyed) return;
      if (legacyAlive) {
        connectorState = 'ready';
        detectedKind = 'legacy';
        detectedEndpoint = 'http://127.0.0.1:8767';
      } else {
        connectorState = 'missing';
        detectedEndpoint = '';
      }
    }
    renderDialog();
  }

  function renderPill() {
    if (destroyed) return;
    const s = getStatus() || {};
    const anyConnected = Boolean(s.ai || s.simulation || s.library);
    pill.dataset.state = mode === 'live' ? 'live' : anyConnected ? 'connected' : s.connecting ? 'connecting' : 'disconnected';
    if (mode === 'live') {
      pillText.textContent = s.ai ? '本机 · AI' : '本机就绪';
      pill.title = '查看本机工作台、AI / MCP 与远端仿真连接状态';
    } else if (s.connecting) {
      pillText.textContent = '连接中…';
      pill.title = '正在与本机 SpiceOwl Connector 配对';
    } else if (anyConnected) {
      const active = [s.simulation && 'SpiceOwl 仿真', s.ai && 'AI / ACP', s.library && '本地 Git'].filter(Boolean);
      pillText.textContent = '已连接';
      pill.title = '已复用本机 SpiceOwl Connector（' + (active.join(' / ') || '本机') + '）；点击查看状态或断开';
    } else {
      pillText.textContent = '连接本机';
      pill.title = '直接复用本机 SpiceOwl Connector（127.0.0.1:8765），无需安装第二套连接器';
    }
  }

  function renderDialog() {
    if (!dialog || destroyed) return;
    const s = getStatus() || {};
    const anyConnected = Boolean(s.ai || s.simulation || s.library);
    dialog.replaceChildren();
    const head = el('header', 'cg-hub-head');
    head.append(el('strong', '', '本机连接（复用 SpiceOwl Connector）'));
    const close = el('button', 'cg-hub-close', '关闭');
    close.type = 'button';
    close.onclick = () => { requiredFeature = ''; dialog.close(); };
    head.append(close);
    dialog.append(head);

    if (requiredFeature && !anyConnected && mode === 'demo') {
      const banner = el('p', 'cg-hub-feature-note', `继续「${requiredFeature}」需要连接本机 SpiceOwl Connector（无需额外安装 ChipDock 专用连接器）。`);
      dialog.append(banner);
    }

    dialog.append(el('p', 'cg-hub-desc',
      mode === 'live'
        ? '当前运行在本机工作台模式：远端仿真、Git 与原理图网关已同源连接。AI 可通过内置桥接或外部 MCP 客户端接入。'
        : 'ChipDock 直接复用同一个本机 SpiceOwl Connector（127.0.0.1:8765 / spiceowl://start）：已装过 SpiceOwl 连接器即可直接秒连，一次授权同时解锁远端 SSH 仿真、Virtuoso 导入、波形读取与 AI Agent / MCP。'));

    const list = el('div', 'cg-hub-services');
    const rows = mode === 'live'
      ? [
          ['远端仿真与 PDK（SpiceOwl / SSH）', s.simulation !== false ? '已接入本机网关' : '未启用', s.simulation !== false ? 'ok' : 'muted'],
          ['AI Agent 调度（Codex / ACP / MCP）', s.ai ? '内置桥接已启用' : '使用外部 MCP 或配置 Agent', s.ai ? 'ok' : 'muted'],
          ['工程源码与 Git 版本', s.library !== false ? '本机工作区就绪' : '只读模式', s.library !== false ? 'ok' : 'muted'],
        ]
      : [
          ['远端仿真、波形与 Virtuoso 导入（SSH / SpiceOwl）', s.simulation ? '已连接' : '需连接 SpiceOwl Connector', s.simulation ? 'ok' : 'muted'],
          ['AI 助手与持久化 MCP（Codex / Claude / Gemini / ACP）', s.ai ? '已连接' : '需连接 SpiceOwl Connector', s.ai ? 'ok' : 'muted'],
          ['源码与 PR 协作', s.library ? '已连接本地 Git 仓库' : (anyConnected ? '网页编辑 / 由已连 Agent 提交 PR' : '网页浏览与源码编辑'), (s.library || anyConnected) ? 'ok' : 'muted'],
        ];
    for (const [name, stateLabel, kind] of rows) {
      const row = el('div', 'cg-hub-service');
      row.append(el('span', 'cg-hub-service-name', name), el('span', 'cg-hub-badge is-' + kind, stateLabel));
      list.append(row);
    }
    dialog.append(list);

    if (mode === 'demo' && !anyConnected) {
      if (connectorState === 'waking') {
        dialog.append(el('p', 'cg-hub-wake-status', '正在通过 spiceowl://start 唤起本机 SpiceOwl Connector… 若浏览器弹出确认框，请点击「允许」。'));
      } else if (connectorState === 'ready') {
        const label = detectedKind === 'spiceowl'
          ? `✓ 已检测到本机 SpiceOwl Connector（${detectedEndpoint || 'http://127.0.0.1:8765'}），直接点击下方按钮授权复用。`
          : `✓ 已检测到本机连接服务（${detectedEndpoint}），点击下方按钮立即完成授权。`;
        dialog.append(el('p', 'cg-hub-wake-status is-ready', label));
      } else if (connectorState === 'missing') {
        const guide = el('div', 'cg-hub-install-guide');
        guide.append(
          el('strong', '', '首次使用：安装 SpiceOwl Connector（与 SpiceOwl 共用这唯一一个连接器）'),
          el('p', '', `无需额外安装 ChipDock 连接器。下载 SpiceOwl Connector 安装包并解压后双击 ${installerName} 一次（注册 spiceowl:// 并在 127.0.0.1:8765 后台运行），装好后回本页点「我已启动，重新检测」即可同时供 SpiceOwl 与 ChipDock 复用。`),
        );
        const guideActions = el('div', 'cg-hub-install-actions');
        const dlBtn = el('a', 'cg-hub-download', '下载 SpiceOwl Connector (.zip) ↗');
        dlBtn.href = SPICEOWL_ZIP_URL;
        dlBtn.target = '_blank';
        dlBtn.rel = 'noopener noreferrer';
        const docLink = el('a', 'cg-hub-doc-link', '查看安装说明 ↗');
        docLink.href = SPICEOWL_GUIDE_URL;
        docLink.target = '_blank';
        docLink.rel = 'noopener noreferrer';
        guideActions.append(dlBtn, docLink);

        const cliText = isWindows ? SPICEOWL_CLI_PS1 : SPICEOWL_CLI_SH;
        const fallback = el('details', 'cg-hub-install-fallback');
        const fbSummary = el('summary', '', '备用：命令行快速安装 SpiceOwl CLI');
        const fbBody = el('p', '', (isWindows
          ? '若双击 .bat 时遇到 Windows SmartScreen 提示，点「更多信息 → 仍要运行」；也可在 PowerShell 运行：'
          : '若 macOS 提示“无法验证开发者”，请在「系统设置 → 隐私与安全性」点击「仍要打开」；也可在终端运行：'));
        const cmdBox = el('pre', 'cg-hub-install-cmd', cliText);
        const copyBtn = el('button', '', '复制命令');
        copyBtn.type = 'button';
        copyBtn.onclick = async () => {
          let copied = false;
          try {
            if (win.navigator?.clipboard?.writeText) {
              await win.navigator.clipboard.writeText(cliText);
              copied = true;
            }
          } catch {}
          if (!copied) {
            try {
              const ta = el('textarea'); ta.value = cliText; ta.style.position = 'fixed'; ta.style.opacity = '0';
              doc.body.append(ta); ta.select(); copied = doc.execCommand('copy'); ta.remove();
            } catch {}
          }
          copyBtn.textContent = copied ? '✓ 已复制' : '请手动复制上方命令';
          clearTimeout(copiedTimer);
          copiedTimer = setTimeout(() => { if (!destroyed) copyBtn.textContent = '复制命令'; }, 3500);
        };
        fallback.append(fbSummary, fbBody, cmdBox, copyBtn);

        guide.append(guideActions, fallback);
        dialog.append(guide);
      }
    }

    if (s.detail) dialog.append(el('p', 'cg-hub-meta', s.detail));

    const actions = el('div', 'cg-hub-actions');
    if (mode === 'demo') {
      if (!anyConnected && typeof onConnect === 'function') {
        const directAuth = el('button', connectorState === 'ready' ? 'cg-hub-primary' : '',
          connectorState === 'ready' ? (s.connecting ? '正在授权…' : '立即授权并连接') : '直接打开授权页');
        directAuth.type = 'button';
        directAuth.disabled = Boolean(s.connecting);
        if (connectorState !== 'ready') {
          directAuth.title = '仅当你确认本机 SpiceOwl Connector（127.0.0.1:8765）已启动时使用；未启动请点击左侧检测按钮。';
        }
        directAuth.onclick = () => {
          requiredFeature = '';
          dialog.close();
          void onConnect({ preferredKind: detectedKind, baseUrl: detectedEndpoint });
        };
        if (connectorState === 'ready') {
          actions.append(directAuth);
        } else {
          const wakeBtn = el('button', 'cg-hub-primary',
            connectorState === 'waking'
              ? '正在检测 / 唤起 SpiceOwl Connector…'
              : connectorState === 'missing'
                ? '我已启动，重新检测'
                : '检测并唤起 SpiceOwl Connector');
          wakeBtn.type = 'button';
          wakeBtn.disabled = Boolean(s.connecting || connectorState === 'waking');
          wakeBtn.onclick = () => { void attemptWakeup(); };
          actions.append(wakeBtn, directAuth);
        }
      }
      if (anyConnected && typeof onOpenConnections === 'function' && s.hasLegacyNode) {
        const mcp = el('button', 'cg-hub-primary', '配置 AI / MCP 连接…');
        mcp.type = 'button';
        mcp.onclick = () => {
          dialog.close();
          void onOpenConnections();
        };
        actions.append(mcp);
      }
      if (anyConnected && typeof onDisconnect === 'function') {
        const disc = el('button', 'cg-hub-danger', '断开连接');
        disc.type = 'button';
        disc.onclick = () => {
          void onDisconnect();
          renderPill();
          renderDialog();
        };
        actions.append(disc);
      }
    } else if (typeof onOpenConnections === 'function') {
      const mcp = el('button', 'cg-hub-primary', '配置 AI / MCP 连接…');
      mcp.type = 'button';
      mcp.onclick = () => {
        dialog.close();
        void onOpenConnections();
      };
      actions.append(mcp);
    }
    if (typeof onOpenSimulation === 'function') {
      const sim = el('button', '', '打开仿真面板');
      sim.type = 'button';
      sim.onclick = () => {
        dialog.close();
        void onOpenSimulation();
      };
      actions.append(sim);
    }
    if (typeof onOpenAI === 'function') {
      const aiBtn = el('button', '', '打开 AI 面板');
      aiBtn.type = 'button';
      aiBtn.onclick = () => {
        dialog.close();
        void onOpenAI();
      };
      actions.append(aiBtn);
    }
    dialog.append(actions);
  }

  function open({ feature = '' } = {}) {
    if (destroyed) return;
    requiredFeature = feature || '';
    if (!dialog) {
      dialog = el('dialog', 'cg-hub-dialog');
      dialog.setAttribute('aria-label', '本机连接');
      dialog.addEventListener('keydown', e => e.stopPropagation());
      doc.body.append(dialog);
    }
    renderDialog();
    if (!dialog.open) dialog.showModal();
    void refreshConnectorHealth();
  }

  function requireConnector(feature = '此功能') {
    const s = getStatus() || {};
    if (mode === 'live' || s.ai || s.simulation || s.library) return true;
    open({ feature });
    return false;
  }

  pill.onclick = () => open();
  const update = () => {
    renderPill();
    if (dialog?.open) renderDialog();
  };
  const off = subscribe(update);
  renderPill();

  return {
    update,
    open,
    requireConnector,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(copiedTimer);
      off?.();
      dialog?.close();
      dialog?.remove();
      pill.remove();
    },
  };
}
