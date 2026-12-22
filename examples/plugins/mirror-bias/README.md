# 镜像偏置生成器（示例插件）

这个插件演示如何在 AInalog / ChipDock 里用 RNL 写一个**通用电路插件**：读取当前原理图，返回可审阅的修改提案、报告或标注，而不是直接改网表。

它包含两个动作：

| 动作 | 输出 | 说明 |
| --- | --- | --- |
| `生成镜像偏置` | 提案 | 选中一个 MOS 管，给它所在的栅极网络加一个二极管接法的镜像管和一条偏置电流源。 |
| `检查偏置完整性` | 报告 + 标注 | 检查选中的 MOS 栅极是否有偏置，并列出镜像对状态。 |

## 安装

把本目录打成 ZIP（`plugin.json` 在 ZIP 根目录）：

```bash
cd examples/plugins/mirror-bias
zip -r ../mirror-bias.zip plugin.json main.js README.md
```

然后在工作台打开 **插件 → 插件管理… → 安装插件**，拖入 ZIP，检查信任卡片后安装。

## 开发

入口是 `main.js`，导出 `actions` 对象；每个动作接收 `(context, options)`，返回 `proposal`、`report`、`annotations` 或它们的组合。完整 API 见 `docs/circuit-plugins.md`。

本插件只使用 RNL 0.4 标准名（`$CURRENT_MIRROR_N` / `$CURRENT_MIRROR_P`、`$MATCHED`），不依赖任何框架或相对导入。
