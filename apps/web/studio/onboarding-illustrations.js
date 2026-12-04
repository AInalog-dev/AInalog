/**
 * Crisp inline SVG mini-UI illustrations for the AInalog onboarding wizard cards.
 * Uses semantic CSS variables (--cd-*) so illustrations harmonize with the Ceramic Precision theme.
 */

export const ONBOARDING_ILLUSTRATIONS = Object.freeze({
  'agent-acp': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="8" width="248" height="112" rx="10" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <rect x="6" y="8" width="248" height="20" rx="10" fill="var(--cd-surface-inset, #eff5f2)"/>
      <circle cx="19" cy="18" r="3" fill="#e58a7e"/>
      <circle cx="29" cy="18" r="3" fill="#e8be6b"/>
      <circle cx="39" cy="18" r="3" fill="#6bc49c"/>
      <rect x="54" y="14" width="72" height="8" rx="4" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line, #d8e3dd)"/>
      <!-- Left: Schematic + Waveform -->
      <rect x="14" y="34" width="132" height="44" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line, #d8e3dd)"/>
      <path d="M28 56 H52 M66 56 H92 M92 44 V68 M92 56 H130" stroke="var(--cd-ink-2, #3c545d)" stroke-width="1.6" stroke-linecap="round"/>
      <rect x="52" y="49" width="14" height="14" rx="2" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)" stroke-width="1.4"/>
      <rect x="14" y="84" width="132" height="28" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line, #d8e3dd)"/>
      <path d="M22 104 C36 104, 42 90, 58 92 C74 94, 84 106, 102 96 C116 88, 128 94, 138 92" stroke="var(--cd-accent, #178868)" stroke-width="1.8" stroke-linecap="round" fill="none"/>
      <!-- Right: Embedded ACP Agent -->
      <rect x="152" y="34" width="94" height="78" rx="6" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)" stroke-width="1.6"/>
      <rect x="160" y="42" width="46" height="8" rx="4" fill="var(--cd-accent, #178868)"/>
      <rect x="160" y="56" width="76" height="12" rx="4" fill="var(--cd-surface, #ffffff)"/>
      <rect x="160" y="73" width="62" height="12" rx="4" fill="var(--cd-surface, #ffffff)"/>
      <rect x="160" y="92" width="78" height="13" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-accent-line, #afd8c7)"/>
      <circle cx="230" cy="98.5" r="4" fill="var(--cd-accent, #178868)"/>
    </svg>
  `,

  'agent-mcp': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- Left: External Agent Client (Codex / Claude / Cursor) -->
      <rect x="8" y="16" width="102" height="96" rx="9" fill="#18242b" stroke="#2c3f49" stroke-width="1.5"/>
      <circle cx="21" cy="28" r="2.8" fill="#e58a7e"/>
      <circle cx="30" cy="28" r="2.8" fill="#e8be6b"/>
      <circle cx="39" cy="28" r="2.8" fill="#6bc49c"/>
      <text x="50" y="31" fill="#9fb6c0" font-size="7.5" font-family="monospace">Agent CLI</text>
      <rect x="18" y="42" width="66" height="7" rx="3" fill="#35c49b"/>
      <rect x="18" y="55" width="80" height="6" rx="3" fill="#39525e"/>
      <rect x="18" y="66" width="70" height="6" rx="3" fill="#39525e"/>
      <rect x="18" y="80" width="82" height="20" rx="5" fill="#22333c" stroke="#35c49b" stroke-width="1"/>
      <text x="26" y="93" fill="#d8f5ea" font-size="8" font-family="monospace">MCP tools ✓</text>
      <!-- Center: MCP Bridge -->
      <path d="M114 64 H146" stroke="var(--cd-accent, #178868)" stroke-width="2" stroke-dasharray="4 3"/>
      <rect x="117" y="53" width="26" height="22" rx="6" fill="var(--cd-accent, #178868)"/>
      <text x="130" y="67" text-anchor="middle" fill="#ffffff" font-size="7.5" font-weight="700" font-family="sans-serif">MCP</text>
      <!-- Right: AInalog Web Workbench -->
      <rect x="150" y="16" width="102" height="96" rx="9" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <rect x="158" y="26" width="86" height="44" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line, #d8e3dd)"/>
      <path d="M168 48 H188 M200 48 H234 M214 38 V58" stroke="var(--cd-ink-2, #3c545d)" stroke-width="1.5" stroke-linecap="round"/>
      <rect x="188" y="42" width="12" height="12" rx="2" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)"/>
      <rect x="158" y="76" width="86" height="28" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line, #d8e3dd)"/>
      <path d="M164 96 C178 96, 184 82, 200 88 C214 94, 224 84, 238 86" stroke="var(--cd-info, #2563eb)" stroke-width="1.7" fill="none" stroke-linecap="round"/>
    </svg>
  `,

  'layout-agent-first': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="8" width="248" height="112" rx="10" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Center Focused Agent Window -->
      <rect x="52" y="20" width="156" height="88" rx="8" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-accent, #178868)" stroke-width="1.8"/>
      <rect x="64" y="30" width="52" height="8" rx="4" fill="var(--cd-accent, #178868)"/>
      <rect x="64" y="46" width="132" height="12" rx="4" fill="var(--cd-surface-inset, #eff5f2)"/>
      <rect x="64" y="64" width="102" height="12" rx="4" fill="var(--cd-accent-soft, #e7f6f0)"/>
      <rect x="64" y="84" width="132" height="14" rx="7" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line-strong, #b7ccc1)"/>
      <!-- Summoned satellite pills -->
      <rect x="14" y="26" width="28" height="22" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)" stroke-dasharray="3 2"/>
      <rect x="14" y="80" width="28" height="22" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)" stroke-dasharray="3 2"/>
      <rect x="218" y="52" width="28" height="22" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)" stroke-dasharray="3 2"/>
      <path d="M52 38 L44 37 M52 90 L44 91 M208 63 L216 63" stroke="var(--cd-accent, #178868)" stroke-width="1.4" stroke-linecap="round"/>
    </svg>
  `,

  'layout-full-workbench': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="8" width="248" height="112" rx="10" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Top-left: Schematic -->
      <rect x="14" y="16" width="144" height="52" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)"/>
      <text x="22" y="28" fill="var(--cd-muted, #60767e)" font-size="8" font-weight="600" font-family="sans-serif">原理图</text>
      <path d="M30 46 H58 M72 46 H102 M102 36 V56 M102 46 H140" stroke="var(--cd-ink-2, #3c545d)" stroke-width="1.5" stroke-linecap="round"/>
      <rect x="58" y="40" width="14" height="12" rx="2" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)"/>
      <!-- Bottom-left: Waveforms -->
      <rect x="14" y="74" width="144" height="38" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)"/>
      <text x="22" y="86" fill="var(--cd-muted, #60767e)" font-size="8" font-weight="600" font-family="sans-serif">波形</text>
      <path d="M24 104 C42 104, 52 90, 72 95 C92 100, 108 88, 146 92" stroke="var(--cd-accent, #178868)" stroke-width="1.7" fill="none" stroke-linecap="round"/>
      <!-- Top-right: Simulation -->
      <rect x="164" y="16" width="82" height="44" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)"/>
      <text x="172" y="28" fill="var(--cd-muted, #60767e)" font-size="8" font-weight="600" font-family="sans-serif">仿真</text>
      <rect x="172" y="36" width="46" height="6" rx="3" fill="var(--cd-info-soft, #edf4ff)" stroke="var(--cd-info-line, #bfdbfe)"/>
      <rect x="172" y="47" width="64" height="6" rx="3" fill="var(--cd-surface-inset, #eff5f2)"/>
      <!-- Bottom-right: Agent -->
      <rect x="164" y="66" width="82" height="46" rx="6" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)" stroke-width="1.4"/>
      <text x="172" y="78" fill="var(--cd-accent-ink, #115e48)" font-size="8" font-weight="700" font-family="sans-serif">AI Agent</text>
      <rect x="172" y="84" width="64" height="8" rx="3" fill="var(--cd-surface, #ffffff)"/>
      <rect x="172" y="96" width="48" height="8" rx="3" fill="var(--cd-surface, #ffffff)"/>
    </svg>
  `,

  'remote-ssh': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="8" width="248" height="112" rx="10" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Laptop -->
      <rect x="20" y="34" width="68" height="44" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-ink-2, #3c545d)" stroke-width="1.5"/>
      <path d="M14 82 H94" stroke="var(--cd-ink-2, #3c545d)" stroke-width="2.5" stroke-linecap="round"/>
      <text x="54" y="60" text-anchor="middle" fill="var(--cd-ink, #162831)" font-size="8.5" font-weight="600" font-family="sans-serif">本机电脑</text>
      <!-- SSH Tunnel -->
      <path d="M92 56 H166" stroke="var(--cd-warn, #c2781a)" stroke-width="2" stroke-dasharray="5 3"/>
      <rect x="108" y="44" width="42" height="22" rx="6" fill="var(--cd-warn-soft, #fef7e8)" stroke="var(--cd-warn-line, #ebd2a2)"/>
      <text x="129" y="58" text-anchor="middle" fill="var(--cd-warn-ink, #7c4d10)" font-size="8.5" font-weight="700" font-family="monospace">SSH</text>
      <!-- Remote Server -->
      <rect x="170" y="28" width="68" height="58" rx="6" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="1.5"/>
      <rect x="180" y="40" width="48" height="10" rx="3" fill="var(--cd-surface-inset, #eff5f2)"/>
      <rect x="180" y="56" width="48" height="10" rx="3" fill="var(--cd-surface-inset, #eff5f2)"/>
      <circle cx="220" cy="45" r="2.5" fill="var(--cd-accent, #178868)"/>
      <circle cx="220" cy="61" r="2.5" fill="var(--cd-warn, #c2781a)"/>
      <text x="130" y="106" text-anchor="middle" fill="var(--cd-muted, #60767e)" font-size="8.5" font-family="sans-serif">本机关机或休眠时，SSH 会话随之断开</text>
    </svg>
  `,

  'remote-spiceowl-server': `
    <svg viewBox="0 0 260 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="8" width="248" height="112" rx="10" fill="var(--cd-surface-subtle, #f5f9f7)" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Laptop (can sleep) -->
      <rect x="20" y="36" width="60" height="40" rx="5" fill="var(--cd-surface, #ffffff)" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="1.4" stroke-dasharray="3 2"/>
      <path d="M15 80 H85" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="2.2" stroke-linecap="round"/>
      <text x="50" y="59" text-anchor="middle" fill="var(--cd-muted, #60767e)" font-size="8" font-family="sans-serif">本机可离线</text>
      <!-- Async link -->
      <path d="M84 56 H134" stroke="var(--cd-accent, #178868)" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M129 51 L135 56 L129 61" stroke="var(--cd-accent, #178868)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <!-- Remote spiceowl-server with Night Watch badge -->
      <rect x="140" y="22" width="102" height="68" rx="8" fill="var(--cd-accent-soft, #e7f6f0)" stroke="var(--cd-accent, #178868)" stroke-width="1.8"/>
      <text x="191" y="40" text-anchor="middle" fill="var(--cd-accent-ink, #115e48)" font-size="8.5" font-weight="700" font-family="monospace">spiceowl-server</text>
      <rect x="152" y="48" width="78" height="12" rx="4" fill="var(--cd-surface, #ffffff)"/>
      <circle cx="160" cy="54" r="3" fill="var(--cd-accent, #178868)"/>
      <text x="168" y="57" fill="var(--cd-ink, #162831)" font-size="7.5" font-family="sans-serif">24h 夜间值守运行</text>
      <rect x="152" y="66" width="78" height="14" rx="4" fill="var(--cd-surface, #ffffff)"/>
      <text x="191" y="76" text-anchor="middle" fill="var(--cd-accent-ink, #115e48)" font-size="7.5" font-weight="600" font-family="sans-serif">断线自动续跑 · 随时重连</text>
      <text x="130" y="108" text-anchor="middle" fill="var(--cd-accent-ink, #115e48)" font-size="8.5" font-weight="600" font-family="sans-serif">合盖关机不中断，次日打开直接看结果</text>
    </svg>
  `,
});
