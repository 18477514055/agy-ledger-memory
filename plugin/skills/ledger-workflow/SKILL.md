---
name: ledger-workflow
description: 项目台账（Ledger Memory）完整工作流技能：覆盖原 DSH 12 个 /ledger 子命令（status / show / init / update / archive / compact / light / log / handoff / principles / mode / lock）以及看板、检索、扩展记忆与回查操作。当用户提及台账、交接单、归档、记忆检索、锁定子项目或原则审批时使用。
---

# 项目台账工作流技能（`ledger-workflow`）

参考 DSH 1.9.0 的 12 个 `/ledger` 子命令，使用 Antigravity 的 MCP 工具与生命周期事件完成相应操作。胶囊固化不会替宿主裁剪上下文。

## 一、12 个高频指令映射表

| 用户意图 / 原 `/ledger` 子命令 | 对应 MCP 工具与执行步骤 |
|---|---|
| `status`（看台账状态） | 调用 `ledger_status` 报告协议代次、修订号、行数上限、卡片数与锁状态 |
| `show`（看活跃台账全文） | 调用 `ledger_read({target:"active"})` 输出活跃台账正文 |
| `init`（初始化台账） | 先向使用者确认，再调用 `ledger_init`（默认 V4 中立清单与隔离目录；老布局传 `layout:"flat"`） |
| `update`（写回本回合进展） | 先 `ledger_read` 拿 `revision`，调用 `ledger_write` 更新台账 + `ledger_log_write` 记 L1 小结 + `ledger_triage` 分流 |
| `archive`（归档旧条目） | `ledger_archive({plan:true})` 列出可选块；用本次返回的 `revision` 作 `ifRevision`，传 `blocks:["B2"]`，默认留指针。冲突时重新预览，不能原样重试。 |
| `compact`（高保真压缩固化） | 确认已落盘台账后调用 `ledger_compact` 固化逐字胶囊；常规工作顺应官方压缩线，官方自动压缩或手动 `/compact` 后插件将按窗口预算自动重注核心记忆与胶囊 |
| `light`（轻量分流压缩） | 调用 `ledger_triage` 把近期细节落入 `_stash/` 并固化胶囊 |
| `log`（查五档活动日志） | 调用 `ledger_log({level:"all"|"L0"|"L1"|"L2"|"L3"|"L4"})` |
| `handoff`（写跨会话交接单） | 调用 `ledger_handoff` 生成 `_handoff/` 交接单，新会话首轮自动推送指针 |
| `principles`（根本原则） | 只读用 `ledger_read({target:"principles"})`；提议用 `ledger_propose_principle`；批准/授权由使用者在「项目台账工作台 → 原则审批」亲自操作 |
| `mode`（查看/切换配置） | 调用 `open_ledger_workbench({tab:"settings"})` 打开四页设置面板调整 44+ 项配置 |
| `lock`（锁定子项目） | 调用 `ledger_lock({target:"<子项目路径>"})` 锁定本会话（传 `"off"` 解锁） |

## 二、检索与回查标准顺序
1. **查项目记忆**：先 `ledger_search({query:"..."})` 零 AI 确定性定位，再 `ledger_read` 读原文。
2. **查被压缩历史原文**：先 `ledger_recall({mode:"index"})` 看逐事件索引，再用 `ledger_recall({mode:"events", seqs:[...]})` 精准读回。
3. **打开可视化工作台**：调用 `open_ledger_workbench` 在右侧辅助栏或全局页打开看板、原则审批与设置面板。

## 三、V5 与 Phase 1–3（稳定事项 / 统一检索 / 大记忆地图）
1. **V5 卡片与热现场**：写入决策时可传 `v5`（状态、触发词、范围、文件与简短结论）。用 `ledger_lessons` 的 `revise` 纠偏、`supersede` 替代、`retire` 退役。写入或 L1 小结可附 `hotState`，保留当前游标、下一步和已排除的死路。只在用户决定升级后调用 `ledger_migrate({op:"v5"})`；逐批核实再用 `v5_commit` 补齐，待补为空时自动更新清单版本。
2. **稳定事项（`workItem`）**：推进中的多回合稳定事项可通过 `ledger_write({target:"active", workItem:{id, goal, progress, gap, next, evidence, status, ...}})` 更新同一事项并保留版本链；使用 `workAction:"list"|"read"|"merge"|"restore"|"maintain"` 管理待合并与冷却。
3. **13 面统一检索与跨面证据**：调用 `ledger_search({query, unified:true, evidence:true})` 跨全记忆面定位原文行号与覆盖率。
4. **大记忆地图与共用意见**：调用 `ledger_map`（`overview`/`query`/`expand`/`occurrences`/`diff`/`relate`/`register_note`/`curate`/`origin`/`audit`）浏览问题演变主线、历史视角、连续原文翻页与离线总图；`ledger_opinions` 与 DSH 看板和记忆枢纽控制台读写同一份项目意见暂存（用户未问前不主动发问）。工作台侧边栏「大记忆地图」标签页可直接浏览与管理。
