# AGENTS.md（lingtong）

全仓通用硬约束见 [dsh-design 的 AGENTS 规则母本](https://github.com/BuleFACE/dsh-design)（私有仓）。本仓只写猜不到的规则。

- 本仓装：令通桌面壳（`client/element-shell/`）、Element Web 品牌叠加层（`server/matrix/dockerfiles/element-web/`，基于官方镜像，不改 React 源码）、Synapse 等服务端清单与部署脚本（`server/matrix/`）、离线包脚本、审批页。
- `VERSION.lock` 是全部组件版本（Synapse / Element Web / PostgreSQL / Redis / k3s / Electron）的唯一真源，不在本仓改；改它先报用户。
- 部署脚本 `server/matrix/scripts/01～07` 用内置 shell/awk 渲染模板，不引入 Python 依赖；新增脚本沿用同一风格。
- 截图、富消息、头像选择器等前端叠加通过 `patch.js` 注入，脚本与样式的缓存版本串（`?v=`）每次改动必须递增，取链上最大值。
- llm-bot（`server/llm-bot/`）不合入 main：归档 tag `archive/feat-1208-llm-bot-2026-12-17`。
- CI（`.github/workflows/ci.yml`）只做 `node --check` 与镜像构建检查（不推送）；镜像对外发布走离线包流程，不在 PR 阶段构建。
- 未核实的事项写"未核实"，不推断补齐。
