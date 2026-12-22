# Constant-gm 镜像偏置插件

给选中的放大器 MOS 生成 constant-gm 自偏置镜像电路。插件只返回一个**修改提案**，由 AInalog 宿主校验、预览、应用并进入撤销栈；插件本身不写网表、不访问 DOM/网络。

## 安装

把本目录打包成 ZIP（根目录包含 `plugin.json`、`main.js`、`README.md`），在顶部菜单 **插件 → 插件管理… → 安装插件** 选择该 ZIP。安装只校验文件，运行前仍需用户确认信任。

本仓库已提供 [`constant-gm-bias.zip`](constant-gm-bias.zip)（与源码同目录），可直接安装。

## 使用

1. 在原理图中选中一个四端 NMOS 或 PMOS（例如 `M1` / `M2`）。
2. 打开顶部菜单 **插件 → 插件管理…**，在已安装列表里点「生成 constant-gm 偏置」旁的「运行」。
3. 在选项面板确认 W/L、尺寸比 K、退化电阻、电源/地和模型，点击生成。
4. 生成后原理图**不会自动改变**：先审阅差异预览，再点击结果上方的「应用到原理图」，宿主才会写入网表并进入撤销栈。放弃时直接关闭插件即可。
5. 应用后宿主会把新器件放在现有图形右侧，可在原理图中继续拖动。

## 让 Agent 调用

插件清单里的 `agent` 已声明 `callable: true`。安装并启用后，ACP/MCP Agent 可以用现有的 `chipdock_workbench` 工具调用：

```json
{
  "operation": "run_plugin",
  "arguments": {
    "plugin_id": "com.ainalog.constant-gm-bias",
    "action_id": "generate-bias",
    "target": "M5",
    "options": {"sizeRatio": 4}
  }
}
```

不传 `target` 时使用工作台当前选择；Agent 也可以先调用 `operation: "list_plugins"` 查看本机动作和参数表。插件代码仍在浏览器 sandbox 中执行，候选网表经宿主 RNL 校验后才写入，并进入编辑器撤销栈。

## 生成拓扑

NMOS 目标（输出节点 `VBN`）：

```text
M1r    D=VBN G=VBN S=0       W=目标W L=目标L
Mcgm2  D=VBN_CGM_P G=VBN S=VBN_CGM_R W=目标W L=目标L m=K
MPcgm1 D=VBN G=VBN_CGM_P S=VDD W=互补W L=目标L
MPcgm2 D=VBN_CGM_P G=VBN_CGM_P S=VDD W=互补W L=目标L
Rcgm1  VBN_CGM_R — 0          r=5k
```

PMOS 目标是对偶：镜像 `S=VDD`，共栅 PMOS 经电阻退化到 VDD，底部 NMOS 电流镜接 0；内部节点为 `VBN_CGM_N` / `VBN_CGM_R`。

镜像比 K 在源码中写作 `Scale=K`；Spectre 没有 `Scale`，插件用 MOS 的 `m=K`（K 个并联单元）表达同一语义，W/L 与镜像管保持一致。所有 MOS 都带体端：NMOS 接 `groundNet`，PMOS 接 `supplyNet`。

同时写入两条 RNL 0.4 记录：

```rnl
%cgmMirror = #MPcgm1(out) #MPcgm2(ref) @AS $CURRENT_MIRROR_P;
{#MPcgm1 #MPcgm2} @AS $MATCHED;
```

PMOS 目标时换成 `Mcgm1/Mcgm2` 与 `$CURRENT_MIRROR_N`。

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `mirrorWidth` | 目标 W | 镜像管与共栅管宽度；留空沿用目标管 |
| `length` | 目标 L | 所有生成 MOS 的沟道长度 |
| `complementaryWidth` | `20u` | 互补电流镜宽度 |
| `sizeRatio` | `4` | constant-gm 的 K，1–16；落到共栅管 `m=K` |
| `degenerationResistance` | `5k` | 源极退化电阻 |
| `supplyNet` / `groundNet` | `vdd` / `0` | 电源与地网络 |
| `nmosModel` / `pmosModel` | 自动 | 留空时从当前层级的 MOS 型号中自动选择 |

## 来源与边界

算法来自 `D:\THU\SRT\topology-synth\editor\constant_gm_bias_generation.py` 的 `build_constant_gm_starter_netlist()`（第 54–234 行，纯字符串、无 Qt/PDK 依赖）。本插件是该函数的浏览器端移植。

- 生成器只输出拓扑和符号化 W/L/K，不做器件级仿真；拓扑级检查由宿主 RNL 校验完成。
- 只支持**单个、已接地的 NMOS 或已接电源的 PMOS**；源极不在对应轨上的目标会给出警告。
- 不移植 topology-synth 的 replica 逐元件生长、`ICSR` 归一化和评分迭代；这些需要符号表达式引擎/后端，属于后续 `runtime: "spiceowl"` 的范围。
- 目标栅极若已被电压源固定，会拒绝生成；已被电流源或二极管驱动时只警告，避免重复偏置。
