# agy-ledger-memory（Antigravity 项目台账记忆插件）

面向 Antigravity（反重力）的项目级统一记忆与台账工作流插件，100% 兼容 V4 中立协议（`.ledger-memory.json` + `ledger-fp-*`）与 DSH V3/V2 协议（`.dsh-ledger.json` + `dsh-fp-*`）。

## 核心能力
- **23 个标准 MCP 模型工具** + **17 个物理隔离工作台工具**（`visibility: ["app"]`）
- **5 大实时 Lifecycle Hooks**：`SessionStart` / `PreInvocation` / `PreToolUse`（`PRINCIPLES.md` 物理防线） / `PostToolUse`（L2/L3 采集与报错胶囊） / `Stop`（收尾防漏追回）
- **压后焦点防失忆工具箱（`tail-focus`）** + **外部高保真接力压缩器**
- **单文件 MCP App 侧边栏工作台**：核心记忆看板、四大只读回溯视图（归档 / 胶囊与交接 / L0–L4 日志 / 被压段）、原则审批防线与设置面板
- **与本地 Daemon 无缝协同**：优先桥接本地 Daemon，离线毫秒级优雅降级内置核心

## 安装与更新

```bash
# 国内高速镜像（推荐）
npm install -g agy-ledger-memory --registry=https://registry.npmmirror.com
agy-ledger-memory

# 或 npm 官方源
npm install -g agy-ledger-memory
agy-ledger-memory
```

## 桌面控制台与同系列生态
- **「记忆枢纽（Ledger Core）」独立桌面控制台**：[GitHub Releases](https://github.com/18477514055/ledger-memory/releases)
- **跨平台主仓库**（含管理器及 DSH / Antigravity / Codex / Pi 全系列）：[github.com/18477514055/ledger-memory](https://github.com/18477514055/ledger-memory)

## License
MIT
