/**
 * Antigravity 生命周期 Hook 统一分发器（极速轻量入口）
 *
 * 支持事件：SessionStart / PreInvocation / PreToolUse / PostToolUse / Stop
 * 协议：stdin 读取 camelCase JSON -> stdout 输出对应协议 JSON
 * 安全红线：全程 try/catch 兜底，绝不抛未捕获异常阻塞 Agent 主循环。
 *
 * v2.0.0 新增：
 * - G1 选择性收尾回查钩子（epilogue.js）：PostToolUse 追踪记忆查询，PreInvocation 末尾按需尾置 ≤420 字提醒
 * - diagFile 诊断落盘（PLUGIN_DATA/diag.log）
 */
import fs from "node:fs";
import path from "node:path";
import {
  appendActivityLog,
  buildPreInvocationInjection,
  buildSessionStartInjection,
  detectPrincipleMutation,
  formatLocalTime,
  getPluginDataDir,
  getPrincipleAuthStatus,
  isMemoryQueryTool,
  loadSessionState,
  markFileModified,
  markLedgerProgress,
  markMemoryQueried,
  normalizeSessionKey,
  readManifest,
  recordCapsuleMatter,
  recordSessionContext,
  renderEpilogueHook,
  resolveEffectiveSettings,
  resolveProjectRoot,
  saveSessionState,
} from "@ledger-memory/core";
import { tryDispatchAgyHookViaDaemon } from "../core/daemon-bridge.js";

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getEventArg() {
  const flag = process.argv.find((a) => a.startsWith("--event="));
  return flag ? flag.slice("--event=".length) : "";
}

function appendDiag(enabled, line) {
  if (!enabled) return;
  try {
    const p = path.join(getPluginDataDir(), "diag.log");
    fs.appendFileSync(p, `[${formatLocalTime(new Date(), true)}] ${line}\n`, "utf8");
  } catch {
    // 忽略诊断写入异常
  }
}

function extractFilePathFromToolArgs(args = {}) {
  if (!args || typeof args !== "object") return null;
  return args.Path || args.path || args.filePath || args.TargetFile || null;
}

function isFileMutationTool(toolName = "") {
  const n = String(toolName).toLowerCase();
  return (
    n.includes("write_file") ||
    n.includes("edit_file") ||
    n.includes("replace_file") ||
    n.includes("multi_replace")
  );
}

function isPrincipleWriteAttempt(projectRoot, cwd, toolName = "", args = {}) {
  const n = String(toolName).toLowerCase();
  if (n.includes("ledger_write") && String(args?.target || "").toLowerCase() === "principles") {
    return {
      matched: true,
      channel: "ledger_write",
      targetName: "PRINCIPLES.MD",
      reason: "检测到尝试通过 ledger_write 修改根本原则，请先通过 ledger_principles_access 申请限时授权或用 ledger_propose_principle 提交提案。",
    };
  }
  return detectPrincipleMutation(projectRoot, toolName, args, { cwd });
}

export function handleHookEvent(eventName, payload = {}) {
  const ev = eventName || payload.hookEventName || "";
  const rawCid = payload.conversationId || "default";
  // 统一在线 Daemon 与离线降级的会话键格式（均带 antigravity: 前缀），彻底消除切换时的状态分裂；
  // 活动日志 L2/L3/L4 保留原始 rawCid 以便按对话 ID 检索（与 daemon/hook-engine.js 完全一致）。
  const sessionKey = normalizeSessionKey(rawCid, "antigravity");
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : process.cwd());
  const workspacePaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  const transcriptPath = payload.transcriptPath || null;

  // 每次 Hook 触发同步真实 cwd / workspacePaths / transcriptPath 给 MCP Server 与工作台（带 platform 隔离）
  if (ev === "SessionStart" || ev === "PreInvocation" || ev === "PostToolUse") {
    recordSessionContext(rawCid, { cwd, workspacePaths, transcriptPath, platform: "antigravity" });
  }

  if (ev === "SessionStart") {
    const text = buildSessionStartInjection({ conversationId: sessionKey, cwd, workspacePaths, platform: "antigravity" });
    if (!text) return {};
    return {
      injectSteps: [{ systemMessage: { systemMessage: text } }],
    };
  }

  if (ev === "PreInvocation") {
    const resolved = resolveProjectRoot({ cwd, conversationId: sessionKey, platform: "antigravity" });
    const manifest = readManifest(resolved.projectRoot);
    const settings = resolveEffectiveSettings(manifest, null, "antigravity");
    const userText = payload.lastUserInput || "";

    // 检测新用户回合：lastUserInput 变化时重置 epilogue 状态，保证每回合最多触发一次
    const preSt = loadSessionState(sessionKey);
    const userSig = `${payload.invocationNum ?? ""}:${userText.slice(0, 200)}`;
    if (userText && preSt.lastUserTurnSig !== userSig) {
      preSt.lastUserTurnSig = userSig;
      preSt.queriedMemoryThisTurn = false;
      preSt.epilogueSentThisTurn = false;
      saveSessionState(sessionKey, preSt);
    }

    // 无条件写入逐字胶囊（含 transcriptPath 供 ledger_recall 使用）
    recordCapsuleMatter(sessionKey, {
      userQuote: userText,
      transcriptPath,
      seq: payload.initialNumSteps,
    }, settings);

    // 实时写入 L4（用户原话，受 userMsgMaxChars 限流）
    if (userText.trim()) {
      appendActivityLog(resolved.projectRoot, "L4", {
        conversationId: rawCid,
        invocationNum: payload.invocationNum,
        userInput: userText,
      });
    }

    const injectMeta = { justCompacted: false };
    const mainInject = buildPreInvocationInjection({
      conversationId: sessionKey,
      cwd,
      workspacePaths,
      transcriptPath,
      platform: "antigravity",
      outMeta: injectMeta,
    });

    // G1 选择性尾置自检钩子（独立于主注入指纹去重，仅扫用户输入，本回合查过记忆即静默）
    const curSt = loadSessionState(sessionKey);
    const epilogueRes = manifest
      ? renderEpilogueHook({
          userText,
          enabled: settings.epilogueHook !== false,
          queriedMemoryThisTurn: Boolean(curSt.queriedMemoryThisTurn),
          alreadySentThisTurn: Boolean(curSt.epilogueSentThisTurn),
          justCompacted: Boolean(injectMeta.justCompacted),
        })
      : null;

    if (epilogueRes) {
      curSt.epilogueSentThisTurn = true;
      saveSessionState(sessionKey, curSt);
    }

    const finalParts = [mainInject, epilogueRes?.text].filter(Boolean);
    appendDiag(
      settings.diagFile,
      `PreInvocation cid=${rawCid.slice(0, 8)} mainLen=${mainInject ? mainInject.length : 0} epilogue=${epilogueRes ? epilogueRes.triggers.join(",") : "none"} compacted=${injectMeta.justCompacted}`
    );

    if (finalParts.length === 0) return {};
    return {
      injectSteps: [{ systemMessage: { systemMessage: finalParts.join("\n\n") } }],
    };
  }

  if (ev === "PreToolUse") {
    const toolCall = payload.toolCall || {};
    const resolved = resolveProjectRoot({ cwd, conversationId: sessionKey, platform: "antigravity" });
    const authWin = getPrincipleAuthStatus(resolved.projectRoot);
    const hit = !authWin?.active
      ? isPrincipleWriteAttempt(resolved.projectRoot, cwd, toolCall.name, toolCall.args)
      : { matched: false };
    if (hit.matched) {
      return {
        decision: "force_ask",
        reason: `【项目台账安全防线】${hit.reason || "检测到尝试修改根本原则（PRINCIPLES.md），必须经由使用者本人确认。"}`,
      };
    }
    return { decision: "allow" };
  }

  if (ev === "PostToolUse") {
    const toolCall = payload.toolCall || {};
    const toolName = String(toolCall.name || "");
    const args = toolCall.args || {};
    const resolved = resolveProjectRoot({ cwd, conversationId: sessionKey, platform: "antigravity" });
    const manifest = readManifest(resolved.projectRoot);
    const settings = resolveEffectiveSettings(manifest, null, "antigravity");
    const filePath = extractFilePathFromToolArgs(args);

    // G1：本回合调用过任意记忆查询工具即静默后续 epilogue 提醒
    if (isMemoryQueryTool(toolName)) {
      markMemoryQueried(sessionKey);
    }

    // 报错原文无条件进逐字胶囊
    if (payload.error) {
      recordCapsuleMatter(sessionKey, {
        errorText: `[${toolName}] ${payload.error}`,
        transcriptPath,
        seq: payload.stepIdx,
      }, settings);
    }

    // 实时采集 L2（文件流向）与追踪变更文件
    if (filePath) {
      const isMut = isFileMutationTool(toolName);
      appendActivityLog(resolved.projectRoot, "L2", {
        conversationId: rawCid,
        stepIdx: payload.stepIdx,
        tool: toolName,
        op: isMut ? "write" : "read",
        file: filePath,
      });
      if (isMut && !String(filePath).includes("-ledger-memory")) {
        markFileModified(sessionKey, filePath);
        recordCapsuleMatter(sessionKey, { changedFile: filePath, transcriptPath, seq: payload.stepIdx }, settings);
      }
    }

    // 实时采集 L3（工具调用流水，默认关闭，开启即落盘）
    appendActivityLog(resolved.projectRoot, "L3", {
      conversationId: rawCid,
      stepIdx: payload.stepIdx,
      tool: toolName,
      error: payload.error || undefined,
    });

    // 记录台账落盘/分流进度
    if (toolName.includes("ledger_write") || toolName.includes("ledger_log_write")) {
      markLedgerProgress(sessionKey, { kind: "write" });
    } else if (toolName.includes("ledger_triage")) {
      markLedgerProgress(sessionKey, { kind: "triage" });
    }

    return {};
  }

  if (ev === "Stop") {
    const resolved = resolveProjectRoot({ cwd, conversationId: sessionKey, platform: "antigravity" });
    const manifest = readManifest(resolved.projectRoot);
    if (!manifest) return { decision: "stop" };
    const settings = resolveEffectiveSettings(manifest, null, "antigravity");
    const st = loadSessionState(sessionKey);
    const shouldRecover =
      settings.stopRecoveryGate &&
      !payload.continuationActive &&
      payload.terminationReason === "NO_TOOL_CALL" &&
      st.turnOwed &&
      st.touchedFilesThisTurn.length > 0;

    appendDiag(
      settings.diagFile,
      `Stop cid=${rawCid.slice(0, 8)} recover=${shouldRecover} owed=${st.turnOwed} files=${st.touchedFilesThisTurn.length}`
    );

    if (shouldRecover) {
      return {
        decision: "continue",
        reason: `【项目台账 · Stop 强追回】本回合修改了 ${st.touchedFilesThisTurn.length} 个工作区文件但尚未更新台账，请调用 ledger_write 与 ledger_log_write 完成落盘后再结束。`,
      };
    }
    return { decision: "stop" };
  }

  return {};
}

// 独立命令行运行（优先桥接本地 Daemon，不可达时毫秒级无缝降级内置 Core，绝不阻塞主循环）
if (process.argv[1] && process.argv[1].endsWith("dispatch.mjs")) {
  try {
    const ev = getEventArg();
    const payload = readStdinJson();
    const viaDaemon = await tryDispatchAgyHookViaDaemon(ev, payload);
    const out = viaDaemon.ok ? viaDaemon.output : handleHookEvent(ev, payload);
    process.stdout.write(JSON.stringify(out));
  } catch {
    process.stdout.write("{}");
  }
}
