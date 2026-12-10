# agy-ledger-memory（Antigravity 项目台账记忆插件）

面向 **Antigravity（反重力）** 的项目级统一记忆与台账工作流插件。**v3.1.0** —— 构建时直接引用 [ledger-memory](https://github.com/18477514055/ledger-memory) 主仓库 `packages/core` 单一真源（不再维护重复拷贝），100% 支持 **V4 中立协议**（`.ledger-memory.json` + `ledger-fp-*`）并**向下无损兼容** DSH V3/V2 协议（`.dsh-ledger.json` + `dsh-fp-*`）。

管的不是对话记录，是**项目自身的记忆载体 —— 台账**。插件不预设模板：台账的文件划分、命名与字段结构由模型初始化时依项目类型自行确定；插件只承担**检测、注入、回写、归档与跨端协同**等流程性职责。

---

## 它真正兑现的三件事

### 一、Antigravity 里"换对话不丢进度"—— 靠的是记忆按项目统一，不是交接单

同一个项目的记忆是**一份**（活跃台账 + 决策卡片 + 回合流水 + 经验教训 + 活动日志），**不按会话分家**：

- **开局即推**：`SessionStart` 注入当前状态全文，新会话不必等谁交代；
- **每拍续推**：`PreInvocation` 把台账正文与「最近的工作」按需推送，**内容未变更则不重推**（保住 prompt 缓存）；
- **写入不互吞**：写入带 `revision` 校验 —— 你没见过的其他会话条目不会被覆盖，而是自动保留进「其他会话的进展」；
- **跨端无损**：Antigravity 写的台账，DSH / Codex / Pi 立刻读得到（V4 协议 + 共享 core）。

### 二、五道 Lifecycle 钩子 —— 在"会出错的那一刻"动手，而不是事后补

| Hook | 它在做什么 |
|---|---|
| `SessionStart` | 注入台账与记忆面地图，新会话说第一句话之前就已经知道项目现状 |
| `PreInvocation` | 每拍按需注入；末尾可挂**选择性尾钩（epilogue，≤420 字）**——只在「用户纠正 / 阈值口径 / 历史决策 / 刚压缩完」四类信号命中时开口 |
| `PreToolUse` | **`PRINCIPLES.md` 物理防线**：绕过 `ledger_propose_principle` 直接改写根本原则 ⇒ 拦下 |
| `PostToolUse` | L2/L3 采集（改过哪些文件、调过哪些工具）+ **报错胶囊**：报错原文落盘，压缩后仍可追 |
| `Stop` | **收尾强追回**：本回合改了工作区文件却没落盘台账 ⇒ 拦下并明说要调 `ledger_write` / `ledger_log_write` |

★ 为什么钩子比提示词可靠：**提示词只能提醒，钩子能拒绝**。`Stop` 与 `PreToolUse` 是**物理**拦截，不是"建议"。

### 三、压缩之后还记得刚才做完什么 —— tail-focus + 逐字胶囊 + 外部接力压缩

长对话最先崩的不是"记得多不多"，而是四条底线：**准确性 · 可回溯 · 延续性 · 主动回查**。

| 底线 | 在本插件里靠什么成立 |
|---|---|
| **准确性** | 结论带证据；口径由自检自己数，不照抄报告 |
| **可回溯** | 压缩**之前**把用户原话、报错原文、变更文件清单落成**逐字胶囊**；被压段留 `seq` 区间，可用 `ledger_recall` 读回逐字原文 |
| **延续性** | 台账持续注入 + `tail-focus` **压后焦点保护** + 归档只追加不删除 + 交接单推进新会话首轮 |
| **主动回查** | 索引是**推给模型**的：记忆面地图 + 六维文件锚定（哪个记忆面有材料、该先读哪份、**还有哪些没读**） |

---

## 功能明细

| 具体场景 | 处理方式 |
|---|---|
| 新会话接不上前一会话的进度 | `SessionStart` 注入活跃台账全文；未变更不重注 |
| 长对话中途被压缩，丢掉"刚做完什么" | `tail-focus` 压后焦点保护 + 压缩后重注「最近的工作」（真实时间戳、倒序、明说"已做过不要重做"） |
| 台账越写越长读不完 | 超阈值把最旧的已完成条目移入归档 `YYYY-MM/weekN`，**只追加不删除** |
| 细节被压缩抹掉 | 压缩前落**逐字胶囊**（含报错原文），压缩后与台账一并注回 |
| 想跨会话查一条旧结论 | `ledger_search`（零 AI 全记忆面检索；分数只表示字面重合，**不表示它就是答案**） |
| 想让压缩更聪明 | 可选挂**外部高保真接力压缩器**（`agyExternalCompactor`），默认不启用 |
| 仅为一次性排查、不构成项目 | `ledger_note` 生成**问题记录**（现象 → 根因 → 结论 → 处理过程），不建台账 |
| 需要看历史 | 工作台四大**只读**回溯视图：归档 / 胶囊与交接 / L0–L4 日志 / 被压段 |
| 想审计"谁改了什么" | 只追加的 L0–L4 活动日志（L4 存**用户原话全量**），永不注入上下文 |

### 23 个 MCP 工具（实测清单）

```
ledger_init      ledger_status    ledger_read      ledger_write     ledger_archive
ledger_compact   ledger_conform   ledger_log       ledger_log_write ledger_recall
ledger_search    ledger_index     ledger_triage    ledger_handoff   ledger_note
ledger_goals     ledger_lessons   ledger_lock      ledger_migrate   ledger_extension
ledger_checkpoint  ledger_propose_principle        ledger_principles_access
```

★ 另有 **17 个物理隔离工作台工具**（`visibility: ["app"]`，只在侧边栏 MCP App 内可见，不进模型工具表）。

### 设置面：按平台独立配置

设置项按「**本平台专属**」与「**跨平台通用**」明确分区，互不串改。实测设置面里已经同时存在：

- 本平台：`enableTailFocus` · `agyExternalCompactor` · `daemonPort` · `daemonIdleExitMinutes`
- 跨平台：`epilogueHook` · `blockInjection` · `fileAnchor` · `highFidelityCompact` · `maxActiveLines` · `logLevels`
- 面向同系列其他端：`codexPreCompactSolidify` · `codexPostCompactReinject` · `piBlockPrinciplesToolCall` · `piRegisterSlashLedger` · `piSyncSessionOnStart` · `opencodeToolExecuteGuard` · `dshDaemonBridgeSync`

⇒ 一处配置，四个端的策略都能定 —— 因为**它们共享同一份 core 与同一份设置面**。

---

## 与本地 Daemon 协同

优先桥接本地 **Ledger Memory Daemon**（[主仓库](https://github.com/18477514055/ledger-memory) 提供的 `127.0.0.1` 服务：Streamable HTTP MCP + Hook API + Board API）：

- **在线**：走 Daemon，各平台共享同一份运行时状态与看板；
- **离线 / 未安装**：**毫秒级优雅降级**到内置 core —— 功能照常，只是少了跨平台视图，**绝不报错、绝不卡住回合**。

---

## 安装与更新

```bash
# 国内高速镜像（推荐）
npm install -g agy-ledger-memory --registry=https://registry.npmmirror.com
agy-ledger-memory

# 或 npm 官方源
npm install -g agy-ledger-memory
agy-ledger-memory
```

装完在 Antigravity 里启用插件即可，无需手工改配置。

---

## 桌面控制台与同系列生态

- **「记忆枢纽（Ledger Core）」独立桌面控制台**：[GitHub Releases](https://github.com/18477514055/ledger-memory/releases)
  —— 一处查看本机所有项目的记忆、四大只读回溯视图、按平台独立设置、工具审计。**关掉它不影响本插件**（三个进程各自独立）。
- **跨平台主仓库**（Core + Daemon + 桌面端 + DSH / Antigravity / Codex / Pi 全系列适配）：
  [github.com/18477514055/ledger-memory](https://github.com/18477514055/ledger-memory)

| 平台 | npm 包 |
|---|---|
| DeepSeek Harness (DSH) | `dsh-ledger-memory` |
| **Antigravity（本插件）** | **`agy-ledger-memory`** |
| OpenAI Codex CLI | `codex-ledger-memory` |
| Pi Coding Agent | `pi-ledger-memory` |

---

## 已知边界（不粉饰）

1. **提示词级干预 ≠ 机制级强制**：`PreInvocation` 的尾钩只是把"先查原文"放到注意力最近的位置；真正能拒绝的只有 `PreToolUse` / `Stop` 这两道。
2. **压缩质量取决于胶囊**：不落盘就没有胶囊，被压掉的那段就只剩摘要 —— 所以「先记台账，再压缩」是硬门，不是建议。
3. **跨端共享的是文件与运行时状态，不是进程内存**：会话身份必须落盘，否则会出现"两边指纹各存一份、对方一写就整份重注"。
4. **能力取决于宿主钩子**：Antigravity 给到的 Lifecycle 比只支持 MCP 的宿主多，所以这里的拦截与采集更强 —— 这是宿主差异，不是插件差异。
5. **主线零外部模型**：默认路径不做任何外部模型调用；任何"再让模型判一次"的能力都只能是旁路加分项（默认关、失败即降级）。

---

## License

MIT
