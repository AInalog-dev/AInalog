/**
 * High-clarity inline SVG illustrations for the AInalog onboarding wizard cards,
 * modeled directly after real AInalog workbench layouts (MCP split-screen,
 * ACP 4-pane workbench, Agent-first dynamic workspace, SSH vs spiceowl-server).
 */

export const ONBOARDING_ILLUSTRATIONS = Object.freeze({
  'agent-acp': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- Single Browser Window -->
      <rect x="6" y="6" width="288" height="150" rx="10" fill="#eef4f1" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="1.5"/>
      <!-- Top Bar -->
      <rect x="6" y="6" width="288" height="20" rx="10" fill="#ffffff"/>
      <rect x="6" y="18" width="288" height="8" fill="#ffffff"/>
      <line x1="6" y1="26" x2="294" y2="26" stroke="var(--cd-line, #d8e3dd)" stroke-width="1"/>
      <rect x="14" y="11" width="10" height="10" rx="2.5" fill="#178868"/>
      <text x="19" y="18.5" text-anchor="middle" fill="#ffffff" font-size="7" font-weight="800" font-family="sans-serif">A</text>
      <text x="29" y="18.5" fill="#162831" font-size="7.5" font-weight="700" font-family="sans-serif">AInalog</text>
      <rect x="108" y="11" width="84" height="10" rx="5" fill="#e7f6f0" stroke="#afd8c7" stroke-width="0.8"/>
      <circle cx="115" cy="16" r="2.2" fill="#178868"/>
      <text x="152" y="18.5" text-anchor="middle" fill="#115e48" font-size="6.5" font-weight="600" font-family="sans-serif">ACP 网页内置协同</text>
      <rect x="250" y="11" width="36" height="10" rx="5" fill="#e7f6f0"/>
      <circle cx="257" cy="16" r="2" fill="#178868"/>
      <text x="272" y="18.5" text-anchor="middle" fill="#115e48" font-size="6" font-weight="600" font-family="sans-serif">已连接</text>

      <!-- Top-Left: Schematic -->
      <rect x="12" y="32" width="174" height="66" rx="6" fill="#ffffff" stroke="var(--cd-line, #d8e3dd)"/>
      <text x="19" y="42" fill="#60767e" font-size="6.5" font-weight="600" font-family="sans-serif">原理图 · 5T-OTA</text>
      <!-- Mini 5T-OTA schematic -->
      <path d="M56 50 H148 M78 50 V62 M126 50 V62 M78 72 V84 H126 V72 M102 84 V93" stroke="#2c444e" stroke-width="1.3" stroke-linecap="round"/>
      <rect x="70" y="61" width="16" height="11" rx="2" fill="#e7f6f0" stroke="#178868" stroke-width="1.1"/>
      <rect x="118" y="61" width="16" height="11" rx="2" fill="#e7f6f0" stroke="#178868" stroke-width="1.1"/>
      <rect x="22" y="54" width="32" height="16" rx="3" fill="#f5f9f7" stroke="#b7ccc1" stroke-width="0.9"/>
      <text x="38" y="64" text-anchor="middle" fill="#178868" font-size="6" font-weight="700" font-family="monospace">SAT</text>
      <rect x="144" y="54" width="34" height="16" rx="3" fill="#f5f9f7" stroke="#b7ccc1" stroke-width="0.9"/>
      <text x="161" y="64" text-anchor="middle" fill="#178868" font-size="6" font-weight="700" font-family="monospace">SAT</text>

      <!-- Bottom-Left: Bode Waveforms -->
      <rect x="12" y="103" width="174" height="47" rx="6" fill="#ffffff" stroke="var(--cd-line, #d8e3dd)"/>
      <text x="19" y="113" fill="#60767e" font-size="6.5" font-weight="600" font-family="sans-serif">波形 · AC 波特图</text>
      <path d="M22 122 H62 C78 122, 86 134, 102 144" stroke="#2563eb" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <path d="M22 125 H60 C74 125, 84 137, 98 145" stroke="#93c5fd" stroke-width="1" stroke-dasharray="2 2" fill="none"/>
      <line x1="112" y1="114" x2="112" y2="145" stroke="#e6efea" stroke-width="1"/>
      <path d="M118 120 H144 C156 120, 162 134, 178 142" stroke="#c23b2b" stroke-width="1.5" fill="none" stroke-linecap="round"/>

      <!-- Right: Embedded ACP Agent Panel (Highlighted) -->
      <rect x="192" y="32" width="96" height="118" rx="6" fill="#f3fbf7" stroke="#178868" stroke-width="1.8"/>
      <rect x="192" y="32" width="96" height="18" rx="6" fill="#178868"/>
      <rect x="192" y="42" width="96" height="8" fill="#178868"/>
      <text x="200" y="44" fill="#ffffff" font-size="7" font-weight="700" font-family="sans-serif">AI Agent · ACP</text>
      <rect x="199" y="56" width="82" height="14" rx="4" fill="#ffffff" stroke="#d8e3dd" stroke-width="0.8"/>
      <text x="205" y="65" fill="#162831" font-size="6.2" font-family="sans-serif">✓ 优化五管运放尺寸</text>
      <rect x="199" y="75" width="82" height="22" rx="4" fill="#ffffff" stroke="#afd8c7" stroke-width="0.9"/>
      <text x="205" y="84" fill="#115e48" font-size="6.2" font-weight="700" font-family="sans-serif">A0 = 48.1 dB</text>
      <text x="205" y="93" fill="#60767e" font-size="5.8" font-family="sans-serif">UGBW 80.1M · PM 79°</text>
      <rect x="199" y="103" width="82" height="16" rx="4" fill="#e7f6f0"/>
      <text x="240" y="113" text-anchor="middle" fill="#115e48" font-size="6" font-weight="600" font-family="sans-serif">打开完整 HTML 报告 ↗</text>
      <!-- Input box -->
      <rect x="199" y="125" width="82" height="18" rx="6" fill="#ffffff" stroke="#178868" stroke-width="1"/>
      <text x="205" y="136" fill="#83979f" font-size="6" font-family="sans-serif">向网页 AI 提问…</text>
      <circle cx="272" cy="134" r="5" fill="#178868"/>
      <path d="M272 136.5 V131.5 M270 133.5 L272 131.5 L274 133.5" stroke="#ffffff" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,

  'agent-mcp': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- Left Window: External Agent Client (Cursor / Codex / Claude Code) -->
      <rect x="6" y="10" width="122" height="142" rx="9" fill="#ffffff" stroke="#3c545d" stroke-width="1.5"/>
      <rect x="6" y="10" width="122" height="18" rx="9" fill="#f3f6f8"/>
      <rect x="6" y="20" width="122" height="8" fill="#f3f6f8"/>
      <circle cx="16" cy="19" r="2.6" fill="#e58a7e"/>
      <circle cx="24" cy="19" r="2.6" fill="#e8be6b"/>
      <circle cx="32" cy="19" r="2.6" fill="#6bc49c"/>
      <text x="42" y="21.5" fill="#3c545d" font-size="6.8" font-weight="700" font-family="sans-serif">Agent 客户端</text>
      <!-- Chat messages & mini preview inside external client -->
      <rect x="14" y="34" width="106" height="14" rx="4" fill="#f5f9f7" stroke="#d8e3dd" stroke-width="0.8"/>
      <text x="19" y="43" fill="#162831" font-size="6" font-family="sans-serif">调用 MCP 调整运放偏置…</text>
      <rect x="14" y="53" width="106" height="34" rx="5" fill="#f8fbf9" stroke="#afd8c7" stroke-width="0.9"/>
      <path d="M24 70 H48 M60 70 H88 M88 62 V78" stroke="#3c545d" stroke-width="1.2" stroke-linecap="round"/>
      <rect x="48" y="65" width="12" height="10" rx="2" fill="#e7f6f0" stroke="#178868"/>
      <path d="M94 78 C100 78, 104 64, 114 66" stroke="#2563eb" stroke-width="1.3" fill="none"/>
      <rect x="14" y="93" width="106" height="22" rx="4" fill="#edf4ff" stroke="#bfdbfe" stroke-width="0.8"/>
      <text x="20" y="103" fill="#1d4ed8" font-size="6" font-weight="700" font-family="monospace">mcp: run_sim ✓</text>
      <text x="20" y="111" fill="#3c545d" font-size="5.6" font-family="sans-serif">已同步原理图与波形</text>
      <!-- External client input -->
      <rect x="14" y="122" width="106" height="22" rx="6" fill="#ffffff" stroke="#b7ccc1" stroke-width="1"/>
      <text x="20" y="135" fill="#83979f" font-size="6" font-family="sans-serif">Ask anything…</text>
      <circle cx="110" cy="133" r="5" fill="#162831"/>

      <!-- Center: MCP Bridge Arrow -->
      <path d="M130 81 H168" stroke="#178868" stroke-width="2" stroke-dasharray="4 3"/>
      <rect x="134" y="69" width="30" height="24" rx="7" fill="#178868"/>
      <text x="149" y="84" text-anchor="middle" fill="#ffffff" font-size="8" font-weight="800" font-family="sans-serif">MCP</text>

      <!-- Right Window: AInalog Browser Workbench -->
      <rect x="172" y="10" width="122" height="142" rx="9" fill="#eef4f1" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="1.5"/>
      <rect x="172" y="10" width="122" height="18" rx="9" fill="#ffffff"/>
      <rect x="172" y="20" width="122" height="8" fill="#ffffff"/>
      <rect x="180" y="15" width="8" height="8" rx="2" fill="#178868"/>
      <text x="192" y="21.5" fill="#162831" font-size="6.8" font-weight="700" font-family="sans-serif">AInalog 网页</text>
      <!-- Schematic -->
      <rect x="178" y="34" width="110" height="58" rx="5" fill="#ffffff" stroke="#d8e3dd"/>
      <path d="M192 52 H274 M212 52 V64 M254 52 V64 M212 72 V82 H254 V72" stroke="#2c444e" stroke-width="1.2" stroke-linecap="round"/>
      <rect x="205" y="62" width="14" height="10" rx="2" fill="#e7f6f0" stroke="#178868"/>
      <rect x="247" y="62" width="14" height="10" rx="2" fill="#e7f6f0" stroke="#178868"/>
      <!-- Waveforms -->
      <rect x="178" y="98" width="110" height="46" rx="5" fill="#ffffff" stroke="#d8e3dd"/>
      <path d="M186 114 H212 C222 114, 228 128, 240 136" stroke="#2563eb" stroke-width="1.5" fill="none" stroke-linecap="round"/>
      <path d="M246 114 H260 C268 114, 272 128, 282 135" stroke="#c23b2b" stroke-width="1.5" fill="none" stroke-linecap="round"/>
    </svg>
  `,

  'layout-agent-first': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- Single Focused Agent-First Dynamic Window (Matches Screenshot 3) -->
      <rect x="6" y="6" width="288" height="150" rx="10" fill="#f5f9f7" stroke="#178868" stroke-width="1.8"/>
      <!-- Top Bar -->
      <rect x="6" y="6" width="288" height="20" rx="10" fill="#ffffff"/>
      <rect x="6" y="18" width="288" height="8" fill="#ffffff"/>
      <line x1="6" y1="26" x2="294" y2="26" stroke="var(--cd-line, #d8e3dd)" stroke-width="1"/>
      <rect x="14" y="11" width="10" height="10" rx="2.5" fill="#178868"/>
      <text x="19" y="18.5" text-anchor="middle" fill="#ffffff" font-size="7" font-weight="800" font-family="sans-serif">A</text>
      <text x="29" y="18.5" fill="#162831" font-size="7.5" font-weight="700" font-family="sans-serif">AI · 灵动工作台</text>
      <rect x="234" y="11" width="24" height="10" rx="4" fill="#e7f6f0" stroke="#178868" stroke-width="0.8"/>
      <text x="246" y="18" text-anchor="middle" fill="#115e48" font-size="6" font-weight="700" font-family="sans-serif">ACP</text>
      <rect x="261" y="11" width="24" height="10" rx="4" fill="#f5f9f7" stroke="#d8e3dd" stroke-width="0.8"/>
      <text x="273" y="18" text-anchor="middle" fill="#60767e" font-size="6" font-family="sans-serif">MCP</text>

      <!-- Main Agent Stream (Left 72%) -->
      <rect x="14" y="32" width="198" height="92" rx="6" fill="#ffffff" stroke="#d8e3dd"/>
      <!-- Green tool call rows -->
      <rect x="21" y="39" width="184" height="11" rx="3" fill="#f5f9f7"/>
      <text x="26" y="47" fill="#178868" font-size="6.2" font-family="monospace">✓ spiceowl_direct_control</text>
      <rect x="21" y="53" width="184" height="11" rx="3" fill="#f5f9f7"/>
      <text x="26" y="61" fill="#178868" font-size="6.2" font-family="monospace">✓ chipdock_workbench · 展开原理图/波形</text>
      <!-- Metric Result Table -->
      <rect x="21" y="68" width="184" height="49" rx="4" fill="#f9fcfb" stroke="#e6efea"/>
      <text x="27" y="79" fill="#162831" font-size="6.5" font-weight="700" font-family="sans-serif">5T-OTA 五工艺角验证通过</text>
      <line x1="27" y1="84" x2="198" y2="84" stroke="#e6efea" stroke-width="0.8"/>
      <text x="27" y="94" fill="#60767e" font-size="6" font-family="sans-serif">GBW</text>
      <text x="195" y="94" text-anchor="end" fill="#162831" font-size="6" font-weight="700" font-family="monospace">452.15 MHz</text>
      <text x="27" y="104" fill="#60767e" font-size="6" font-family="sans-serif">增益</text>
      <text x="195" y="104" text-anchor="end" fill="#162831" font-size="6" font-weight="700" font-family="monospace">41.76 dB</text>
      <rect x="27" y="108" width="60" height="7" rx="3" fill="#e7f6f0"/>

      <!-- Right Sidebar: Conversations & Trajectory -->
      <rect x="218" y="32" width="68" height="92" rx="6" fill="#ffffff" stroke="#d8e3dd"/>
      <text x="224" y="43" fill="#60767e" font-size="6" font-weight="700" font-family="sans-serif">对话与轨迹</text>
      <rect x="224" y="48" width="56" height="14" rx="4" fill="#e7f6f0" stroke="#afd8c7" stroke-width="0.8"/>
      <rect x="224" y="66" width="56" height="14" rx="4" fill="#f5f9f7"/>
      <text x="224" y="91" fill="#60767e" font-size="5.8" font-weight="600" font-family="sans-serif">按需调度面板</text>
      <rect x="224" y="96" width="26" height="10" rx="3" fill="#f5f9f7" stroke="#b7ccc1" stroke-dasharray="2 1.5"/>
      <text x="237" y="103" text-anchor="middle" fill="#60767e" font-size="5.5" font-family="sans-serif">原理图</text>
      <rect x="254" y="96" width="26" height="10" rx="3" fill="#f5f9f7" stroke="#b7ccc1" stroke-dasharray="2 1.5"/>
      <text x="267" y="103" text-anchor="middle" fill="#60767e" font-size="5.5" font-family="sans-serif">波形</text>
      <rect x="224" y="110" width="56" height="10" rx="3" fill="#f5f9f7" stroke="#b7ccc1" stroke-dasharray="2 1.5"/>
      <text x="252" y="117" text-anchor="middle" fill="#60767e" font-size="5.5" font-family="sans-serif">仿真面板</text>

      <!-- Bottom Full-Width Chat Input -->
      <rect x="14" y="130" width="272" height="20" rx="7" fill="#ffffff" stroke="#178868" stroke-width="1.2"/>
      <text x="23" y="142.5" fill="#83979f" font-size="6.5" font-family="sans-serif">描述你想设计的电路，Agent 自动调度原理图、仿真与波形…</text>
      <circle cx="275" cy="140" r="6" fill="#178868"/>
      <path d="M275 143 V137 M272.5 139.5 L275 137 L277.5 139.5" stroke="#ffffff" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `,

  'layout-full-workbench': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- 4-Pane Full Workbench (Matches Screenshot 2) -->
      <rect x="6" y="6" width="288" height="150" rx="10" fill="#eef4f1" stroke="var(--cd-line-strong, #b7ccc1)" stroke-width="1.5"/>
      <!-- Top Bar -->
      <rect x="6" y="6" width="288" height="18" rx="10" fill="#ffffff"/>
      <rect x="6" y="16" width="288" height="8" fill="#ffffff"/>
      <line x1="6" y1="24" x2="294" y2="24" stroke="var(--cd-line, #d8e3dd)" stroke-width="1"/>
      <rect x="14" y="10" width="9" height="9" rx="2" fill="#178868"/>
      <text x="28" y="17.5" fill="#162831" font-size="7" font-weight="700" font-family="sans-serif">AInalog 全功能四窗</text>

      <!-- Top-Left: Schematic with sidebar -->
      <rect x="12" y="29" width="176" height="68" rx="5" fill="#ffffff" stroke="#b7ccc1"/>
      <rect x="12" y="29" width="38" height="68" rx="5" fill="#f8fbf9"/>
      <line x1="50" y1="29" x2="50" y2="97" stroke="#e6efea"/>
      <text x="17" y="40" fill="#162831" font-size="6" font-weight="700" font-family="sans-serif">原理图</text>
      <rect x="16" y="46" width="28" height="5" rx="2" fill="#e7f6f0"/>
      <rect x="16" y="55" width="24" height="4" rx="2" fill="#e6efea"/>
      <rect x="16" y="63" width="26" height="4" rx="2" fill="#e6efea"/>
      <!-- 5T-OTA center -->
      <path d="M74 44 H164 M96 44 V56 M142 44 V56 M96 68 V82 H142 V68 M119 82 V91" stroke="#2c444e" stroke-width="1.3" stroke-linecap="round"/>
      <rect x="88" y="56" width="16" height="12" rx="2" fill="#e7f6f0" stroke="#178868" stroke-width="1.1"/>
      <rect x="134" y="56" width="16" height="12" rx="2" fill="#e7f6f0" stroke="#178868" stroke-width="1.1"/>
      <rect x="57" y="50" width="26" height="14" rx="2.5" fill="#f5f9f7" stroke="#b7ccc1" stroke-width="0.8"/>
      <text x="70" y="59" text-anchor="middle" fill="#178868" font-size="5.5" font-weight="700" font-family="monospace">SAT</text>
      <rect x="155" y="50" width="26" height="14" rx="2.5" fill="#f5f9f7" stroke="#b7ccc1" stroke-width="0.8"/>
      <text x="168" y="59" text-anchor="middle" fill="#178868" font-size="5.5" font-weight="700" font-family="monospace">SAT</text>

      <!-- Bottom-Left: Waveforms (Bode Gain + Phase) -->
      <rect x="12" y="102" width="176" height="48" rx="5" fill="#ffffff" stroke="#b7ccc1"/>
      <text x="18" y="112" fill="#162831" font-size="6" font-weight="700" font-family="sans-serif">波形</text>
      <path d="M22 122 H62 C78 122, 86 134, 102 144" stroke="#2563eb" stroke-width="1.6" fill="none" stroke-linecap="round"/>
      <line x1="112" y1="110" x2="112" y2="145" stroke="#e6efea"/>
      <path d="M118 120 H144 C156 120, 162 134, 180 142" stroke="#c23b2b" stroke-width="1.6" fill="none" stroke-linecap="round"/>

      <!-- Top-Right: Simulation Server Pool -->
      <rect x="194" y="29" width="94" height="56" rx="5" fill="#ffffff" stroke="#b7ccc1"/>
      <text x="200" y="39" fill="#162831" font-size="6" font-weight="700" font-family="sans-serif">仿真 · 服务器池</text>
      <rect x="200" y="44" width="82" height="10" rx="3" fill="#f5f9f7"/>
      <circle cx="206" cy="49" r="2.2" fill="#178868"/>
      <text x="212" y="51" fill="#3c545d" font-size="5.5" font-family="sans-serif">EDA-1 · CPU 41%</text>
      <rect x="200" y="57" width="82" height="10" rx="3" fill="#f5f9f7"/>
      <circle cx="206" cy="62" r="2.2" fill="#178868"/>
      <text x="212" y="64" fill="#3c545d" font-size="5.5" font-family="sans-serif">EDA-2 · CPU 59%</text>
      <rect x="200" y="70" width="82" height="10" rx="3" fill="#f5f9f7"/>
      <circle cx="206" cy="75" r="2.2" fill="#178868"/>
      <text x="212" y="77" fill="#3c545d" font-size="5.5" font-family="sans-serif">EDA-3 · CPU 7%</text>

      <!-- Bottom-Right: AI Agent -->
      <rect x="194" y="90" width="94" height="60" rx="5" fill="#f3fbf7" stroke="#178868" stroke-width="1.4"/>
      <text x="200" y="101" fill="#115e48" font-size="6.2" font-weight="700" font-family="sans-serif">AI Agent</text>
      <rect x="200" y="106" width="82" height="16" rx="3" fill="#ffffff"/>
      <text x="205" y="116" fill="#162831" font-size="5.6" font-family="sans-serif">增益 41.76 dB · 通过</text>
      <rect x="200" y="128" width="82" height="15" rx="5" fill="#ffffff" stroke="#afd8c7"/>
      <circle cx="274" cy="135.5" r="4" fill="#178868"/>
    </svg>
  `,

  'remote-ssh': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="6" width="288" height="150" rx="10" fill="#f5f9f7" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Laptop -->
      <rect x="24" y="42" width="76" height="52" rx="6" fill="#ffffff" stroke="#3c545d" stroke-width="1.6"/>
      <rect x="31" y="49" width="62" height="34" rx="3" fill="#eef4f1"/>
      <text x="62" y="69" text-anchor="middle" fill="#162831" font-size="8.5" font-weight="700" font-family="sans-serif">本机电脑</text>
      <path d="M16 98 H108" stroke="#3c545d" stroke-width="3" stroke-linecap="round"/>

      <!-- SSH Tunnel with Break/Pause Warning -->
      <path d="M104 68 H194" stroke="#c2781a" stroke-width="2.2" stroke-dasharray="6 4"/>
      <rect x="122" y="54" width="54" height="26" rx="8" fill="#fef7e8" stroke="#ebd2a2" stroke-width="1.2"/>
      <text x="149" y="70" text-anchor="middle" fill="#7c4d10" font-size="9" font-weight="800" font-family="monospace">SSH</text>

      <!-- Remote EDA Server -->
      <rect x="198" y="34" width="78" height="68" rx="7" fill="#ffffff" stroke="#b7ccc1" stroke-width="1.6"/>
      <rect x="208" y="46" width="58" height="12" rx="3" fill="#eff5f2"/>
      <circle cx="256" cy="52" r="2.6" fill="#178868"/>
      <rect x="208" y="63" width="58" height="12" rx="3" fill="#eff5f2"/>
      <circle cx="256" cy="69" r="2.6" fill="#c2781a"/>
      <rect x="208" y="80" width="58" height="12" rx="3" fill="#eff5f2"/>
      <text x="237" y="117" text-anchor="middle" fill="#60767e" font-size="7.5" font-weight="600" font-family="sans-serif">EDA 服务器</text>

      <!-- Bottom status pill -->
      <rect x="52" y="128" width="196" height="18" rx="9" fill="#fef7e8" stroke="#ebd2a2"/>
      <text x="150" y="140" text-anchor="middle" fill="#7c4d10" font-size="7.8" font-weight="600" font-family="sans-serif">合盖或关机时，SSH 隧道随之断开</text>
    </svg>
  `,

  'remote-spiceowl-server': `
    <svg viewBox="0 0 300 162" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="6" y="6" width="288" height="150" rx="10" fill="#f5f9f7" stroke="var(--cd-line, #d8e3dd)" stroke-width="1.5"/>
      <!-- Sleeping Laptop -->
      <rect x="22" y="46" width="68" height="46" rx="6" fill="#ffffff" stroke="#b7ccc1" stroke-width="1.5" stroke-dasharray="3 2"/>
      <path d="M16 96 H96" stroke="#b7ccc1" stroke-width="2.6" stroke-linecap="round"/>
      <text x="56" y="67" text-anchor="middle" fill="#83979f" font-size="8" font-weight="600" font-family="sans-serif">本机可合盖</text>
      <text x="56" y="79" text-anchor="middle" fill="#83979f" font-size="7" font-family="sans-serif">随时离线/重连</text>

      <!-- Async Link -->
      <path d="M96 69 H148" stroke="#178868" stroke-width="2" stroke-linecap="round"/>
      <path d="M142 63 L149 69 L142 75" stroke="#178868" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- Remote spiceowl-server with Night Watch -->
      <rect x="154" y="24" width="124" height="86" rx="9" fill="#e7f6f0" stroke="#178868" stroke-width="1.8"/>
      <text x="216" y="43" text-anchor="middle" fill="#115e48" font-size="9" font-weight="800" font-family="monospace">spiceowl-server</text>
      <rect x="166" y="51" width="100" height="16" rx="4" fill="#ffffff"/>
      <circle cx="176" cy="59" r="3.2" fill="#178868"/>
      <text x="184" y="62" fill="#162831" font-size="7.5" font-weight="600" font-family="sans-serif">24h 夜间值守运行</text>
      <rect x="166" y="73" width="100" height="16" rx="4" fill="#ffffff"/>
      <text x="216" y="84" text-anchor="middle" fill="#115e48" font-size="7.2" font-weight="700" font-family="sans-serif">✓ 断线自动续跑</text>
      <text x="216" y="102" text-anchor="middle" fill="#115e48" font-size="6.8" font-family="sans-serif">常驻远端 EDA 集群</text>

      <!-- Bottom status pill -->
      <rect x="52" y="128" width="196" height="18" rx="9" fill="#e7f6f0" stroke="#afd8c7"/>
      <text x="150" y="140" text-anchor="middle" fill="#115e48" font-size="7.8" font-weight="700" font-family="sans-serif">下班关机照常跑，次日打开直接看结果</text>
    </svg>
  `,
});
