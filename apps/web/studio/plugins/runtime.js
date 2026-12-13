// Parent-side manager for the circuit-plugin sandbox iframe.
// Each run gets a fresh `sandbox="allow-scripts"` frame, so one plugin cannot observe another,
// reach the host DOM, or keep running after a timeout.
const SANDBOX_URL = new URL('./sandbox.html', import.meta.url).href;
const LOAD_TIMEOUT_MS = 5000;
const MAX_LOG_ENTRIES = 200;
const MAX_LOG_LENGTH = 1000;

export class PluginRunError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PluginRunError';
  }
}

function describeError(error) {
  return error?.message || String(error || '插件运行失败。');
}

export class PluginSandbox {
  constructor({win = globalThis.window, doc = globalThis.document} = {}) {
    this.win = win;
    this.doc = doc;
    this.active = null;
    this.onMessage = this.onMessage.bind(this);
    this.win?.addEventListener?.('message', this.onMessage);
  }

  onMessage(event) {
    const active = this.active;
    if (!active || event.source !== active.frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'ready') {
      if (!active.readySettled) {
        active.readySettled = true;
        clearTimeout(active.readyTimer);
        active.readyResolve();
      }
      return;
    }

    if (data.requestId !== active.requestId) return;

    if (data.type === 'log') {
      const text = String(data.text ?? '').slice(0, MAX_LOG_LENGTH);
      if (!text) return;
      active.logs.push({level: data.level || 'log', text});
      if (active.logs.length > MAX_LOG_ENTRIES) active.logs.shift();
      try {
        active.onLog?.({level: data.level || 'log', text});
      } catch {
        // A host logging callback must not break the run.
      }
      return;
    }

    if (data.type === 'result') {
      this.finish(active);
      active.resolve(data.result);
      return;
    }

    if (data.type === 'error') {
      this.finish(active);
      active.reject(new PluginRunError(String(data.message || '插件运行失败。')));
    }
  }

  finish(active) {
    if (!active) return;
    clearTimeout(active.timer);
    clearTimeout(active.readyTimer);
    if (this.active === active) this.active = null;
    try {
      active.frame.remove();
    } catch {
      // Frame may already be detached.
    }
  }

  /**
   * Run one action in a fresh sandbox. Resolves with the raw JSON-safe plugin result.
   * Rejects on load failure, timeout, plugin error, or disposal.
   */
  async run({source, actionId, context, options = {}, timeoutMs = 10000, onLog = null}) {
    if (!this.doc?.body || !this.win) throw new PluginRunError('当前环境不支持插件沙箱。');
    if (typeof source !== 'string' || !source.trim()) throw new PluginRunError('插件入口文件为空。');
    if (this.active) this.dispose();

    const frame = this.doc.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', 'Circuit plugin sandbox');
    frame.style.cssText = 'position:absolute;width:0;height:0;border:0;opacity:0;pointer-events:none';
    frame.src = SANDBOX_URL;

    const requestId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return new Promise((resolve, reject) => {
      const active = {
        frame,
        requestId,
        resolve,
        reject,
        logs: [],
        onLog,
        timer: null,
        readyTimer: null,
        readySettled: false,
        readyResolve: null,
      };
      active.readyTimer = setTimeout(() => {
        if (this.active !== active) return;
        this.finish(active);
        reject(new PluginRunError('插件沙箱加载超时。'));
      }, LOAD_TIMEOUT_MS);
      const ready = new Promise((readyResolve) => {
        active.readyResolve = readyResolve;
      });
      this.active = active;
      this.doc.body.append(frame);

      ready.then(() => {
        if (this.active !== active) return;
        active.timer = setTimeout(() => {
          if (this.active !== active) return;
          this.finish(active);
          reject(new PluginRunError(`插件运行超时（${Math.round(timeoutMs / 1000)} 秒）。`));
        }, Math.max(1000, Number(timeoutMs) || 10000));
        try {
          frame.contentWindow?.postMessage({type: 'run', requestId, source, actionId, context, options}, '*');
        } catch (error) {
          this.finish(active);
          reject(new PluginRunError(describeError(error)));
        }
      });
    });
  }

  dispose() {
    const active = this.active;
    if (!active) return;
    this.finish(active);
    active.reject(new PluginRunError('插件运行已取消。'));
  }

  destroy() {
    this.dispose();
    this.win?.removeEventListener?.('message', this.onMessage);
  }
}
