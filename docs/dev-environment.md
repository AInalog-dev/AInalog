# Developer environment / 开发环境

Run the static web build and offline checks from the repository root. Python and Node are required for the full suite. On Windows use `python` in place of `python3`.

```bash
python3 -B tools/dev/build.py web
python3 -B tools/dev/check_structure.py
python3 -B tools/dev/run_tests.py --require-node --jobs 4
```

Use `npm run dev` for live preview. Library writes, simulations and Agent sessions need a separately running SpiceOwl Connector. The Web build installs no Connector or MCP package.

在仓库根目录运行上述命令即可构建和检查静态网页。仿真、Agent 和电路库写入需要单独运行的 SpiceOwl Connector。两仓联调时，请核对实际运行的 Connector 源码版本。

## Upstream source pins / 上游源码

`submodules/rnl` points to the official `rich-netlist/rnl` repository; `submodules/spiceowl` points to `spiceowl-dev/spiceowl`. Their gitlinks are reviewed with the corresponding provenance/lock changes. RNL's existing compiled vendor JavaScript and Wasm remain the application assets: normal users, offline builds and GitHub Pages do not need Rust, and source submodules are never copied into web/plugin packages.

For paired development, compare the exact gitlinks with `git ls-tree HEAD submodules/rnl submodules/spiceowl` and verify the matching integration lock. Keep local edits in upstream checkouts intact.

## Document link checks / 文档链接检查

```bash
python3 -B tools/dev/check_links.py
python3 -B tools/dev/check_links.py --path README.md --path docs
python3 -B tools/dev/check_links.py --online --max-external 50 --timeout 5
```

The default audit is offline. It discovers repository Markdown and document HTML, checks rendered relative file links, Markdown/HTML anchors and source line anchors, and flags outdated first-party ChipDock/SpiceOwl documentation URLs, including clone examples. It understands images and reference-style links; code examples and comments are not treated as rendered local links. Generated outputs, dependency/vendor trees, caches and symlink documents are excluded and listed in coverage.

Historical evidence and license/provenance documents are not rewritten. Unresolved historical references are warnings requiring human interpretation. The tool checks document hyperlinks, not every URL-like string in JavaScript, private configuration, arbitrary files or live application routes. Unsupported URI or asset-fragment formats receive explicit skip records.

`--online` adds a bounded, point-in-time check of unique public HTTP URLs. It uses no credentials, cookies or environment proxies and skips local/private/example addresses. It reports redirects, 404/410 failures, access restrictions, rate limits, network failures and unstarted URLs separately. A rate-limited host receives no further requests in that audit. External fragments are not checked. Authentication failures and network errors remain unverified; a successful audit does not promise every external page will remain reachable.

默认检查完全离线。当前文档的真实文件或锚点断链、已迁移第一方旧 URL 会使检查失败；历史证据保留并给出警告。可选在线检查只是有范围、有时间点的可达性观察，403/429/超时不会被误报为“已验证可用”，也不会访问本机服务。JSON 报告包含扫描范围、跳过原因和逐项结果。
