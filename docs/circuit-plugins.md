# 电路插件（Circuit Plugins）v1

电路插件让用户在 AInalog / ChipDock 的静态 Web 工作台里安装自己开发的电路算法：读取当前原理图的网表与 RNL 上下文，运行一个受控的浏览器端动作，返回可审阅的修改提案、报告或标注。插件不直接写网表，也不直接接触 DOM、网络或本机进程。

> 本文描述的是**用户电路插件**。仓库原有的 `docs/plugin.md` 描述 Codex / MCP 集成，两者不是同一套扩展点。

## 设计边界

- 插件是单个浏览器 ESM 文件 + 一个 `plugin.json`，打包为 ZIP 安装。
- 插件运行在 `sandbox="allow-scripts"` 的 iframe 中；CSP 禁止网络、Worker、表单和外部 frame。插件不能读取宿主 DOM，也不能访问 IndexedDB / localStorage。
- 插件只返回 JSON 可序列化的结果。宿主负责参数校验、候选网表生成、RNL 校验、差异预览、撤销点和保存/PR。
- v1 固定 RNL **0.3** 和 Spectre 网表。未来 RNL 0.4 升级应只改宿主适配层。
- v1 只做**增量修改**：新增器件、更新/删除/移动已有器件、追加 RNL。不支持整网表替换、层次化跨子电路修改、任意天然代码或第二个本地后端。
- 需要 Python / 本机工具链的算法不属于 v1 浏览器插件；将来应通过 SpiceOwl Connector 声明 `runtime: "spiceowl"`，而不是在浏览器里执行。

## 安装包格式

一个 ZIP，最多 2 MB（压缩前后都限制）、最多 64 个文件：

```text
mirror-bias.zip
├── plugin.json
├── main.js
└── README.md        # 可选
```

- ZIP 可以有一层同名根目录，宿主会自动剥掉。
- 禁止 `..`、绝对路径、反斜杠、NUL、大小写仅不同的重复路径、ZIP64 和加密 ZIP。
- `plugin.json` ≤ 64 KB，入口文件 ≤ 512 KB，README ≤ 256 KB。
- 安装时只做读取、清单校验和 SHA-256，不执行插件代码；用户确认信任后才写入 IndexedDB。

## 清单

```json
{
  "id": "com.example.mirror-bias",
  "name": "镜像偏置生成器",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "rnl": "0.4",
  "entry": "main.js",
  "description": "为选中的 MOS 生成二极管接法偏置与镜像结构。",
  "author": "Example",
  "license": "MIT",
  "permissions": ["read:circuit", "propose:edit"],
  "contributes": {
    "actions": [
      {
        "id": "generate-bias",
        "title": "生成镜像偏置",
        "category": "generator",
        "target": {"selection": "required", "kinds": ["instance"]},
        "outputs": ["proposal"],
        "placement": "host",
        "timeoutMs": 10000,
        "agent": {
          "callable": true,
          "hint": "在原理图里选中放大器尾管，生成 constant-gm 偏置。",
          "inputSchema": {
            "type": "object",
            "properties": {"sizeRatio": {"type": "number", "minimum": 1, "default": 4}},
            "additionalProperties": false
          }
        },
        "options": [
          {"id": "biasCurrent", "label": "偏置电流", "type": "string", "default": "20u"},
          {"id": "mirrorWidth", "label": "镜像宽度", "type": "string", "default": "2u"}
        ]
      },
      {
        "id": "check-bias",
        "title": "检查偏置完整性",
        "category": "analyzer",
        "target": {"selection": "optional", "kinds": ["instance"]},
        "outputs": ["report", "annotations"]
      }
    ]
  }
}
```

字段约束：

| 字段 | 约束 |
| --- | --- |
| `id` | 反向域名，小写；例如 `com.example.mirror-bias` |
| `version` | 语义化版本 |
| `apiVersion` | 当前只能是 `"1.0"` |
| `rnl` | 当前只能是 `"0.3"` |
| `entry` | 单个根文件名，不能带目录 |
| `permissions` | 必须含 `read:circuit`；声明 `proposal` 的动作还需 `propose:edit` |
| `category` | `generator` / `transformer` / `analyzer` / `layout` / `other` |
| `target.selection` | `none` / `optional` / `required` |
| `target.kinds` | `instance` / `net` / `usage` |
| `outputs` | 非空，取值 `proposal` / `report` / `annotations` |
| `placement` | `host`（默认，宿主自动放置）或 `plugin`（插件必须给坐标） |
| `timeoutMs` | 1000–60000，默认 10000 |
| `agent` | 可选；`callable` 默认 `true`，`hint` 给 Agent 的短提示，`inputSchema` 可覆盖由 `options` 自动生成的参数表 |
| `options` | 最多 16 个；类型 `string` / `number` / `boolean` / `enum` |

保留但尚未实现的扩展点（`contributes.panels` / `importers` / `exporters` / `simulationHooks`）会被明确拒绝，而不是静默忽略。

## 动作模块

入口文件是单个 ESM，不能有相对导入。导出 `actions` 对象，键为清单里的动作 id：

```js
export const actions = {
  'generate-bias'(context, options) {
    const target = context.document.instances.find((item) => item.name === context.selection?.name);
    if (!target) throw Error('请选择放大器里的 MOS 管。');

    return {
      summary: `为 ${target.name} 生成镜像偏置`,
      proposal: {
        operations: [
          {
            op: 'instance.add',
            instance: {
              name: 'MBIAS',
              prefix: 'M',
              model: target.model,
              nodes: [target.nodes[1], target.nodes[1], target.nodes[2], target.nodes[3]],
              params: {W: options.mirrorWidth, L: target.params.L || '0.18u'}
            }
          },
          {
            op: 'rnl.add',
            statements: [
              `%biasMirror = #MBIAS(ref) #${target.name}(out) @AS $CURRENT_MIRROR`,
              `{#MBIAS #${target.name}} @AS $MATCHED`
            ]
          }
        ]
      }
    };
  },

  'check-bias'(context) {
    const target = context.document.instances.find((item) => item.name === context.selection?.name);
    return {
      summary: target ? '偏置检查完成' : '当前没有选中器件',
      report: {
        format: 'table',
        rows: [
          ['项目', '结果'],
          ['目标', target?.name || '未选择'],
          ['门极网络', target?.nodes[1] || '—']
        ]
      },
      annotations: target
        ? [{target: {kind: 'instance', name: target.name}, label: '已检查', severity: 'info'}]
        : []
    };
  }
};
```

`actions[id]` 必须是函数，也可以只导出默认函数（仅用于单动作插件）。返回 Promise 时宿主会等待，超时后移除整个 iframe。

## 上下文

```ts
{
  apiVersion: '1.0',
  plugin: {id, name, version},
  action: {id, title, category},
  rnl: {language: '0.3'},
  document: {
    path,                    // 当前打开的文件/层级标识
    dialect: 'spectre',
    scope: {name, kind: 'top'|'subckt', text}, // 当前可编辑层级的网表源文本
    instances: [{name, model, nodes, params, symbol, at}],
    nets: [{name}],
    usages: [{name}]
  },
  selection: {kind, name} | null,
  project: {libraryId, libraryName, cellId, cellName} | null
}
```

上下文只包含当前可编辑层级，不包含其他层级或整个工程；大列表有上限。插件应把 `document.scope.text` 当作只读输入。

## 结果

动作返回：

```ts
{
  summary?: string;
  proposal?: {operations: Operation[]};
  report?: {title?, format: 'text', body: string}
         | {title?, format: 'table', rows: (string|number)[][]};
  annotations?: {target: {kind: 'instance'|'net'|'usage', name: string},
                 label: string, severity?: 'info'|'warning'|'error', detail?: string}[];
  warnings?: string[];
}
```

- 必须返回该动作在清单里声明的所有输出，不能多返回未声明的输出。
- 结果最大 256 KB；标注 ≤ 64 条；表格 ≤ 200 行 × 12 列；警告 ≤ 50 条。
- 字符串会按纯文本渲染，不允许 HTML。

## Agent 调用

同一个已安装插件可以同时被工作台 UI 和 ACP/MCP Agent 调用；执行仍然发生在浏览器 sandbox 里，Agent 不能绕开宿主校验直接改文件。

浏览器在插件安装、卸载、启用/停用或启动时，把已启用且 `agent.callable !== false` 的动作发布到 SpiceOwl Connector：

```http
POST /api/chipdock/plugin-catalog
GET  /api/chipdock/plugin-catalog
POST /api/chipdock/plugin-result
GET  /api/chipdock/plugin-result
```

Agent 通过现有的 `chipdock_workbench` 工具访问：

- `operation: "list_plugins"`：返回 `{schema: "chipdock.plugin-catalog.v1", revision, plugins}`。每个动作包含 `id/title/description/category/target/callable/hint/options/input_schema`；插件源码和 README 不会离开浏览器。
- `operation: "run_plugin"`：`arguments` 为 `{plugin_id, action_id, options?, target?, timeout_seconds?}`。`target` 可以是实例名或 `{kind, name}`；不传时回退到当前画布选择。宿主解析目标、校验选项、运行插件、生成候选网表并执行 RNL 校验，然后自动应用并返回结果。

```json
{
  "operation": "run_plugin",
  "arguments": {
    "plugin_id": "com.ainalog.constant-gm-bias",
    "action_id": "generate-bias",
    "target": "M5",
    "options": {"sizeRatio": 4, "supplyNet": "vdd"}
  }
}
```

`run_plugin` 返回 `chipdock.plugin-result.v1`：`status` 为 `applied` / `preview` / `no_change` / `error` / `pending`，并带 `summary`、`warnings`、`report`、`annotations`、`target`、`diff`。`pending` 表示 Connector 已把动作排队，但浏览器没有在超时内回报；此时先读取工作台/原理图状态或等待用户确认，不要立即重复提交，以免生成重复器件。

- Agent 只能看到已安装、已启用且没有显式关闭 `agent.callable` 的动作。
- 清单里的 `hint` 和 `inputSchema` 会随目录发布；它们是不可信的说明文本，不能改变宿主策略。
- 动作声明的 `target.selection: "required"` 仍必须满足；`target.kinds` 之外的实例会被拒绝。
- 所有写入仍走 `applyExternalChange`，使用编辑器撤销点；Agent 调用不会额外获得删除文件、网络或本机执行权限。

## 修改操作

```ts
type Operation =
  | {op: 'instance.add', instance: {
      name: string, prefix?: string, model: string, nodes: string[],
      params?: Record<string, string|number|boolean>,
      x?: number, y?: number, orient?: string, symbol?: string
    }}
  | {op: 'instance.update', instance: {
      name: string, newName?: string, model?: string,
      nodes?: string[], params?: Record<string, string|number|boolean>
    }}
  | {op: 'instance.remove', instance: {name: string}}
  | {op: 'instance.place', instance: {name: string, x: number, y: number, orient?: string}}
  | {op: 'rnl.add', statements: string[]};
```

- 一次最多 64 个操作、32 个新增器件、64 条 RNL 语句。
- 新增器件名必须尚未存在；重名直接拒绝，宿主不会静默改名，以免 RNL 引用错位。
- `placement: "host"` 时，没有 `x/y` 的新器件由宿主放在现有图形右侧；`placement: "plugin"` 时插件必须给出 `x/y`。
- `rnl.add` 不能包含 `type="generated"` 记录；手写放置语句应同时给出 `@ORIENT`，或改用 `instance.place`。
- 宿主逐条应用操作，任一失败则整批不写入；成功后生成候选网表、RNL 校验、差异预览。

## 安全与信任

- 插件代码在无同源权限的 sandbox iframe 中运行，CSP 禁止网络和子 frame；插件拿不到宿主 DOM、IndexedDB、剪贴板或文件系统。
- 宿主给每次运行独立的 iframe 和超时；日志有上限，结果有大小限制。
- 安装不等于信任：安装页展示名称、版本、作者、权限、动作和 SHA-256；用户确认后才保存。
- v1 没有签名、远程仓库或自动更新。插件包由用户自己负责审查；需要团队分发时，应把 ZIP 和哈希一起走代码评审。
- 插件不能运行 Python、shell、SSH 或 Spectre；需要本机能力的算法应走 SpiceOwl 的受控工具链。

## 使用流程

1. 打开 **插件 → 插件管理…**。
2. 在“安装插件”里拖入 ZIP；检查信任卡片后确认安装。
3. 在“已安装”里选择一个动作，填写选项，运行。
4. 查看报告/标注；如果有提案，查看操作列表和网表差异。
5. 点“应用修改”，宿主重新校验并写入当前编辑层；可用编辑器的撤销恢复。
6. 保存/PR 仍走现有的工程流程。

## 开发与验证

```bash
# 直接运行插件测试（本沙箱里 node --test 可能因 spawn 权限失败）
node tests/studio/plugin-manifest.test.mjs
node tests/studio/plugin-result.test.mjs
node tests/studio/plugin-operations.test.mjs
node tests/studio/plugin-package.test.mjs
node tests/studio/plugin-example.test.mjs
node tests/studio/plugin-constant-gm.test.mjs
node tests/studio/plugin-agent.test.mjs

# 仓库检查
python3 -B tools/dev/check_structure.py
npm run check
```

示例在 `examples/plugins/mirror-bias/` 和 `examples/plugins/constant-gm-bias/`；测试夹具在 `tests/fixtures/amplifier-open-bias.scs`。

- `mirror-bias` 包含 `generate-bias`（提案）和 `check-bias`（报告/标注），覆盖“生成 + 分析”两类常见插件。
- `constant-gm-bias` 是 topology-synth 中 `constant_gm_bias_generation.py` 的浏览器端移植：为选中 MOS 生成二极管镜像、退化共栅管、互补电流镜和退化电阻，并写入 `$CURRENT_MIRROR` / `$MATCHED` RNL 记录；同目录附可直接安装的 [constant-gm-bias.zip](../examples/plugins/constant-gm-bias/constant-gm-bias.zip)。

## 后续扩展

- 面板、导入/导出、波形或仿真钩子：需要在宿主里增加明确的权限、生命周期和 UI 槽位后再开放。
- 网络/注册表/签名：需要独立的供应链设计，不能把任意远程代码直接塞进当前 iframe。
- Python / 本机算法：通过 SpiceOwl Connector 增加受控 runtime，由用户显式授权，不在静态 Web 里执行。
- RNL 0.4：只改 `PLUGIN_RNL_VERSION`、上下文适配和操作生成层，插件 API 版本保持不变。
