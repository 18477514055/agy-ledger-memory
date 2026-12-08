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
import { getPluginDataDir, formatLocalTime } from "../core/utils.js";
import { resolveProjectRoot, readManifest, recordSessionContext } from "../core/project.js";
import { resolveEffectiveSettings } from "../core/settings.js";
import { appendActivityLog, recordCapsuleMatter } from "../core/logs-capsule.js";
import { isMemoryQueryTool, renderEpilogueHook } from "../core/epilogue.js";
import { tryDispatchAgyHookViaDaemon } from "../core/daemon-bridge.js";
import {
  buildPreInvocationInjection,
  buildSessionStartInjection,
  loadSessionState,
  markFileModified,
  markLedgerProgress,
  markMemoryQueried,
  saveSessionState,
} from "../core/injection.js";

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

function isPrincipleWriteAttempt(toolName = "", args = {}) {
  const n = String(toolName).toLowerCase();
  if (n.includes("ledger_write") && String(args?.target || "").toLowerCase() === "principles") {
    return true;
  }
  if (isFileMutationTool(n)) {
    const fp = extractFilePathFromToolArgs(args);
    if (fp && path.basename(String(fp)).toUpperCase() === "PRINCIPLES.MD") {
      return true;
    }
  }
  return false;
}

export function handleHookEvent(eventName, payload = {}) {
  const ev = eventName || payload.hookEventName || "";
  const conversationId = payload.conversationId || "default";
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : process.cwd());
  const workspacePaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  const transcriptPath = payload.transcriptPath || null;

  // 每次 Hook 触发同步真实 cwd / workspacePaths / transcriptPath 给 MCP Server 与工作台（带 platform 隔离）
  if (ev === "SessionStart" || ev === "PreInvocation" || ev === "PostToolUse") {
    recordSessionContext(conversationId, { cwd, workspacePaths, transcriptPath, platform: "antigravity" });
  }

  if (ev === "SessionStart") {
    const text = buildSessionStartInjection({ conversationId, cwd, workspacePaths });
    if (!text) return {};
    return {
      injectSteps: [{ systemMessage: { systemMessage: text } }],
    };
  }

  if (ev === "PreInvocation") {
    const resolved = resolveProjectRoot({ cwd, conversationId });
    const manifest = readManifest(resolved.projectRoot);
    const settings = resolveEffectiveSettings(manifest);
    const userText = payload.lastUserInput || "";

    // 检测新用户回合：lastUserInput 变化时重置 epilogue 状态，保证每回合最多触发一次
    const preSt = loadSessionState(conversationId);
    const userSig = `${payload.invocationNum ?? ""}:${userText.slice(0, 200)}`;
    if (userText && preSt.lastUserTurnSig !== userSig) {
      preSt.lastUserTurnSig = userSig;
      preSt.queriedMemoryThisTurn = false;
      preSt.epilogueSentThisTurn = false;
      saveSessionState(conversationId, preSt);
    }

    // 无条件写入逐字胶囊（含 transcriptPath 供 ledger_recall 使用）
    recordCapsuleMatter(conversationId, {
      userQuote: userText,
      transcriptPath,
      seq: payload.initialNumSteps,
    }, settings);

    // 实时写入 L4（用户原话，受 userMsgMaxChars 限流）
    if (userText.trim()) {
      appendActivityLog(resolved.projectRoot, "L4", {
        conversationId,
        invocationNum: payload.invocationNum,
        userInput: userText,
      });
    }

    const injectMeta = { justCompacted: false };
    const mainInject = buildPreInvocationInjection({
      conversationId,
      cwd,
      workspacePaths,
      transcriptPath,
      platform: "antigravity",
      outMeta: injectMeta,
    });

    // G1 选择性尾置自检钩子（独立于主注入指纹去重，仅扫用户输入，本回合查过记忆即静默）
    const curSt = loadSessionState(conversationId);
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
      saveSessionState(conversationId, curSt);
    }

    const finalParts = [mainInject, epilogueRes?.text].filter(Boolean);
    appendDiag(
      settings.diagFile,
      `PreInvocation cid=${conversationId.slice(0, 8)} mainLen=${mainInject ? mainInject.length : 0} epilogue=${epilogueRes ? epilogueRes.triggers.join(",") : "none"} compacted=${injectMeta.justCompacted}`
    );

    if (finalParts.length === 0) return {};
    return {
      injectSteps: [{ systemMessage: { systemMessage: finalParts.join("\n\n") } }],
    };
  }

  if (ev === "PreToolUse") {
    const toolCall = payload.toolCall || {};
    if (isPrincipleWriteAttempt(toolCall.name, toolCall.args)) {
      return {
        decision: "force_ask",
        reason: "【项目台账安全防线】检测到尝试修改根本原则（PRINCIPLES.md），必须经由使用者本人确认。",
      };
    }
    return { decision: "allow" };
  }

  if (ev === "PostToolUse") {
    const toolCall = payload.toolCall || {};
    const toolName = String(toolCall.name || "");
    const args = toolCall.args || {};
    const resolved = resolveProjectRoot({ cwd, conversationId });
    const manifest = readManifest(resolved.projectRoot);
    const settings = resolveEffectiveSettings(manifest);
    const filePath = extractFilePathFromToolArgs(args);

    // G1：本回合调用过任意记忆查询工具即静默后续 epilogue 提醒
    if (isMemoryQueryTool(toolName)) {
      markMemoryQueried(conversationId);
    }

    // 报错原文无条件进逐字胶囊
    if (payload.error) {
      recordCapsuleMatter(conversationId, {
        errorText: `[${toolName}] ${payload.error}`,
        transcriptPath,
        seq: payload.stepIdx,
      }, settings);
    }

    // 实时采集 L2（文件流向）与追踪变更文件
    if (filePath) {
      const isMut = isFileMutationTool(toolName);
      appendActivityLog(resolved.projectRoot, "L2", {
        conversationId,
        stepIdx: payload.stepIdx,
        tool: toolName,
        op: isMut ? "write" : "read",
        file: filePath,
      });
      if (isMut && !String(filePath).includes("-ledger-memory")) {
        markFileModified(conversationId, filePath);
        recordCapsuleMatter(conversationId, { changedFile: filePath, transcriptPath, seq: payload.stepIdx }, settings);
      }
    }

    // 实时采集 L3（工具调用流水，默认关闭，开启即落盘）
    appendActivityLog(resolved.projectRoot, "L3", {
      conversationId,
      stepIdx: payload.stepIdx,
      tool: toolName,
      error: payload.error || undefined,
    });

    // 记录台账落盘/分流进度
    if (toolName.includes("ledger_write") || toolName.includes("ledger_log_write")) {
      markLedgerProgress(conversationId, { kind: "write" });
    } else if (toolName.includes("ledger_triage")) {
      markLedgerProgress(conversationId, { kind: "triage" });
    }

    return {};
  }

  if (ev === "Stop") {
    const resolved = resolveProjectRoot({ cwd, conversationId });
    const manifest = readManifest(resolved.projectRoot);
    if (!manifest) return { decision: "stop" };
    const settings = resolveEffectiveSettings(manifest);
    const st = loadSessionState(conversationId);
    const shouldRecover =
      settings.stopRecoveryGate &&
      !payload.continuationActive &&
      payload.terminationReason === "NO_TOOL_CALL" &&
      st.turnOwed &&
      st.touchedFilesThisTurn.length > 0;

    appendDiag(
      settings.diagFile,
      `Stop cid=${conversationId.slice(0, 8)} recover=${shouldRecover} owed=${st.turnOwed} files=${st.touchedFilesThisTurn.length}`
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
