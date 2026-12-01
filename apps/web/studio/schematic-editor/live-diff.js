/**
 * Non-intrusive Schematic Live Diff & Cursor Back-Annotation Overlay.
 *
 * Renders two precision HUD layers directly over `#canvas` (never mutating the
 * pinned RNL renderer DOM):
 * 1. AI Modification Callouts: crisp pills & pulse markers showing which devices/params
 *    AI just changed (e.g. `M1.w: 8u → 16u`, `+Cc`).
 * 2. Live Cursor / DC Operating-Point Back-Annotation pills: displays exact node
 *    voltages at Waveform Cursor A (or DC OP) without obstructing wires.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export function mountSchematicLiveOverlay(canvasHost) {
  if (!canvasHost) {
    return {
      showChanges() {},
      clearChanges() {},
      setAnnotations() {},
      setAnnotationsVisible() {},
      destroy() {},
    };
  }
  const doc = canvasHost.ownerDocument;
  const hud = doc.createElement('div');
  hud.className = 'cd-schem-hud';
  hud.setAttribute('aria-live', 'polite');

  const diffRibbon = doc.createElement('div');
  diffRibbon.className = 'cd-schem-diff-ribbon';
  diffRibbon.hidden = true;

  const opRibbon = doc.createElement('div');
  opRibbon.className = 'cd-schem-op-ribbon';
  opRibbon.hidden = true;

  hud.append(diffRibbon, opRibbon);
  canvasHost.append(hud);

  let currentChanges = [];
  let currentStepTitle = '';
  let currentAnnotations = null;
  let annotationsVisible = true;
  let pulseTimer = null;

  function renderDiff() {
    diffRibbon.replaceChildren();
    if (!currentChanges.length && !currentStepTitle) {
      diffRibbon.hidden = true;
      return;
    }
    diffRibbon.hidden = false;
    const head = doc.createElement('div');
    head.className = 'cd-schem-diff-head';
    const dot = doc.createElement('span');
    dot.className = 'cd-live-dot';
    const label = doc.createElement('strong');
    label.textContent = currentStepTitle || 'AI 刚更新了原理图';
    const dismiss = doc.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'cd-schem-diff-close';
    dismiss.textContent = '×';
    dismiss.title = '隐藏变更提示';
    dismiss.onclick = () => {
      currentChanges = [];
      currentStepTitle = '';
      renderDiff();
    };
    head.append(dot, label, dismiss);
    diffRibbon.append(head);

    if (currentChanges.length) {
      const chips = doc.createElement('div');
      chips.className = 'cd-schem-diff-chips';
      for (const ch of currentChanges.slice(0, 6)) {
        const chip = doc.createElement('span');
        chip.className = `cd-diff-chip is-${ch.action || 'modified'}`;
        if (ch.action === 'added') {
          chip.textContent = `+ ${ch.target}`;
        } else if (ch.action === 'removed') {
          chip.textContent = `− ${ch.target}`;
        } else if (ch.before != null && ch.after != null) {
          const name = ch.param && ch.param !== ch.target ? `${ch.target}.${ch.param}` : ch.target;
          chip.textContent = `${name}: ${ch.before} → ${ch.after}`;
        } else {
          chip.textContent = `${ch.target} 已修改`;
        }
        chips.append(chip);
      }
      diffRibbon.append(chips);
    }
  }

  function renderAnnotations() {
    opRibbon.replaceChildren();
    if (!annotationsVisible || !currentAnnotations) {
      opRibbon.hidden = true;
      return;
    }
    const entries = Object.entries(currentAnnotations.nodes || {});
    if (!entries.length) {
      opRibbon.hidden = true;
      return;
    }
    opRibbon.hidden = false;
    const title = doc.createElement('span');
    title.className = 'cd-schem-op-label';
    title.textContent = currentAnnotations.label || '节点标注';
    opRibbon.append(title);
    for (const [net, val] of entries.slice(0, 8)) {
      const pill = doc.createElement('span');
      pill.className = 'cd-schem-op-pill';
      const k = doc.createElement('span');
      k.className = 'cd-schem-op-k';
      k.textContent = net;
      const v = doc.createElement('span');
      v.className = 'cd-schem-op-v';
      v.textContent = String(val);
      pill.append(k, v);
      opRibbon.append(pill);
    }
  }

  return {
    showChanges(changes, { title = '', pulse = true } = {}) {
      currentChanges = Array.isArray(changes) ? changes : [];
      currentStepTitle = title || '';
      renderDiff();
      if (pulse) {
        diffRibbon.classList.remove('is-pulsing');
        void diffRibbon.offsetWidth;
        diffRibbon.classList.add('is-pulsing');
        clearTimeout(pulseTimer);
        pulseTimer = setTimeout(() => diffRibbon.classList.remove('is-pulsing'), 1400);
      }
    },
    clearChanges() {
      currentChanges = [];
      currentStepTitle = '';
      renderDiff();
    },
    setAnnotations(annotations) {
      currentAnnotations = annotations;
      renderAnnotations();
    },
    setAnnotationsVisible(visible) {
      annotationsVisible = Boolean(visible);
      renderAnnotations();
    },
    destroy() {
      clearTimeout(pulseTimer);
      hud.remove();
    },
  };
}
