# agy-ledger-memory（Antigravity 项目台账）

项目进展、决策、经验教训和目标保存在项目目录中，供 Antigravity、DSH、Codex 和 Pi 共同使用。会话自己的工作现场、回执、压缩周期和欠账按平台与会话分开。构建时使用 [ledger-memory 主仓库](https://github.com/18477514055/ledger-memory) 的 `packages/core`，打包后无需安装常驻服务。

**协议与迁移。** 支持 V5 的卡片状态、动态唤醒、热现场与按块归档，保留 V4 中立清单（`.ledger-memory.json`）和 DSH V3/V2（`.dsh-ledger.json`）读取路径。新项目默认采用 V4 隔离目录；开局不会自动升级既有项目。确认要升级后，先用 `ledger_migrate({op:"v5"})` 查看待补卡，再按响应分批 `v5_commit`；若没有待补卡，第一步即可完成升级。扁平项目不在源码根生成 V5 热现场或工作量文件。

## 五个已注册的生命周期钩子

| [Antigravity Hook](https://antigravity.google/docs/hooks/) | 行为 |
|---|---|
| `SessionStart` | 按预算注入活跃台账、记忆地图、热现场与交接指针。未初始化时提供操作提示，不自行建账。 |
| `PreInvocation` | 把 `lastUserInput` 作为用户原话交给共享内核。按当前任务、近期查看或修改的文件和报错唤醒相关 V5 卡；同步台账变化、回执及压后上下文。模型调用序号 `invocationNum` 不当作新用户轮次。 |
| `PreToolUse` | 对未经授权的原则写入返回 `force_ask`，由宿主请求确认。它不是 OS 文件权限。 |
| `PostToolUse` | 采集文件与工具活动，错误原文进入限长胶囊。失败、预览或跳过的操作不记为修改或成功落盘；成功查记忆后静默本轮自检尾钩。 |
| `Stop` | 开启 `stopRecoveryGate` 时，成功改过工作文件而缺少正文或分流的正常结束回合，返回一次 `continue`，只提示缺项。取消、执行错误、仍有后台任务及已在续跑时放行。 |

**收尾示例。** 修改源码后用 `ledger_write({target:"active",mode:"append",content:"…"})` 更新当前进展，再用 `ledger_triage` 分流保留、暂存和不再需要的内容，两者先后顺序不限。后续再次修改工作文件会重新产生两项义务。成功的 `ledger_log_write` 或卡片写入可以满足压缩周期的落盘检查，但不能抵消正文义务。写正文或 L1 时可附 `hotState` 记录当前游标和下一步。

**主动唤醒与去重。** 可用 `ledger_write` 为决策卡添加 `v5.triggers`、`v5.files`、`v5.summary`。命中时注入简短结论，不因工具循环反复重贴同一卡片。纠错、数字口径、历史决定或压后首拍可触发独立的 `epilogueHook`。L2/L3/L4 日志保留平台与原会话短 ID；L4 内容受 `logLevels` 和 `userMsgMaxChars` 限制，不是完整转录。

## 压前固化与压后恢复

这里没有注册宿主 `PreCompact` / `PostCompact`。Antigravity 的实际路径是 **`PreInvocation` 观察本会话 `transcriptPath`**：

1. 根据转录中的 token 读数和压缩上限计算水位。达到高档（Antigravity 默认 90%）且启用 `autoCompact`、`highFidelityCompact` 时，提前保存胶囊并提示缺项。预固化不推进压缩周期，不提前消耗 keep。工作量只使用净 `output_tokens` 的新增量，不把输入与缓存读数计入产出。
2. 检测到新 `CHECKPOINT` 或满足阈值的 token 骤降后，再登记压缩周期，按窗口预算恢复尾段焦点、保留清单、台账、近期进展、胶囊和被压段索引。可通过 `ledger_recall` 先查 `index` 再按 `events` 取回原文。
3. 转录缺失、读取失败或宿主在两次调用间突然压缩时，不能保证提前获知或恢复全部原文。插件不阻止 Antigravity 自动压缩。共享内核另支持有明确压缩回调的平台。

相关设置：`compactionLimitTokens`、`highFidelityCompactRatio`、`pressureTiers`、`enableTailFocus`、`reinjectMaxChars`、`blockInjection`、`fileAnchor`、`epilogueHook`、`stopRecoveryGate`。可选外部接力压缩器 `agyExternalCompactor` 默认关闭。

## 本地与 Daemon 双路径

- 优先向本机 `127.0.0.1` 的 Ledger Memory Daemon 发送 `HookLifecycleV5` 封装。支持该协议的服务端返回 `hookProtocol: 5`。旧版服务端把封装视为未知事件，客户端改用内置内核，避免旧逻辑先消费一次事件。
- 服务不可达、响应异常或超时时也使用内置内核。两条路径共享 `dispatchHookLifecycle`，均遵守平台暂停设置。`LEDGER_NO_DAEMON_BRIDGE=1` 强制本地；`LEDGER_NO_AUTO_DAEMON=1` 禁止自动拉起服务。
- 使用宿主 `conversationId`，兼容 `sessionId`、`session_id` 及插件进程的 `AGY_CONVERSATION_ID`。会话键统一为 `antigravity:<id>`。缺少路径时只沿用该会话的已知转录；多项目并行时向 MCP 显式传 `conversationId` 和 `projectRoot`，尤其是宿主没有传递会话环境变量时。

## MCP 工具与工作台

25 个标准模型工具（完整对齐 DSH 1.10.0 Phase 1–3）：

```text
ledger_init      ledger_status    ledger_read      ledger_write     ledger_archive
ledger_compact   ledger_conform   ledger_log       ledger_log_write ledger_recall
ledger_search    ledger_index     ledger_triage    ledger_handoff   ledger_note
ledger_goals     ledger_lessons   ledger_lock      ledger_migrate   ledger_extension
ledger_checkpoint  ledger_propose_principle        ledger_principles_access
ledger_map       ledger_opinions
```

- **大记忆地图（`ledger_map`）**：支持总览、多维与历史日期（`asOf`）查询、连续原文翻页（`expand`）、逐字频次（`occurrences`）、双日期对比（`diff`）、主线与关系登记（`relate`）、自由笔记登记（`register_note`）、评估/分批整理/合并/撤销与离线总图（`curate`）、跨目录同源冲突处理（`origin`）与非递归审计（`audit`）。
- **项目共用意见暂存（`ledger_opinions`）**：与 DSH 看板及记忆枢纽控制台读写同一份 `_memory-map/opinions.json`（用户未问前模型不主动发问）。
- **稳定事项与统一检索**：`ledger_write` 支持 `workItem` / `workAction` 稳定事项快照与版本链；`ledger_search` 支持 `unified:true` / `evidence:true` 13 面统一检索与覆盖率报告；`ledger_read` 读卡自动附带大记忆地图修订/候选沿革提示。
- **工作台（MCP App）**：内置核心看板、大记忆地图（含共用意见暂存与离线总图刷新）、归档、胶囊、交接、日志、被压段、原则审批与设置面板。独立桌面控制台见 [记忆枢纽 Releases](https://github.com/18477514055/ledger-memory/releases)。

## 安装与源码验收

已发布版（功能以 npm 上的包版本为准）：

```bash
npm install -g agy-ledger-memory
agy-ledger-memory
```

在 Antigravity 启用插件。源码开发使用 Node.js ≥ 22.12，将 `ledger-memory` 主仓库与本项目并排放置，两边安装开发依赖后运行：

```bash
node scripts/build.mjs
node tests/agy-parity.test.mjs
```

验收脚本使用临时项目、临时数据家和本地回环监听器，覆盖内置逻辑、真实 Daemon HTTP 路由、旧服务模拟、双路径切换与构建产物 stdin/stdout，不改宿主配置。它验证钩子协议，不代表已在真实 IDE 长会话中触发自动压缩。

## 同系列与许可证

DSH：`dsh-ledger-memory` · Antigravity：`agy-ledger-memory` · Codex：`codex-ledger-memory` · Pi：`pi-ledger-memory` · OpenCode：`opencode-ledger-memory`。许可证：MIT。
