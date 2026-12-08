/**
 * 高保真压缩编排器本地参数配置、端到端模拟执行与全指标自动化校验脚本（compaction-engine.test.mjs）
 *
 * 覆盖原 DSH 插件压缩理念核心指标：
 * 1. 先记台账，再压缩（D47/D131 周期判据 + hardMaintenanceGate 收尾硬门）
 * 2. D165 唯一胶囊目录出口 + V3 规范胶囊成品落盘（含三处指纹与磁盘真源副本清单）
 * 3. D160/D182 被压段索引（shadowed.json 永久只追加不删 + 渲染侧有界如实报告折叠段数）
 * 4. 90% 警戒线保险预固化 + 100% 官方自动压缩双重捕获 + 自适应窗口预算高保真重注（含 D208 设置快照）
 * 5. 短版同步（selfWritten）附带极简被压段路标
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { savePanelSettings, loadPanelSettings } from "../src/core/settings.js";
import { initProjectLedger } from "../src/core/project.js";
import { executeTriage, writeActiveLedger } from "../src/core/ledger.js";
import { extractFingerprint } from "../src/core/fingerprint.js";
import { recordCapsuleMatter, writeTurnSummaryL1 } from "../src/core/logs-capsule.js";
import {
  CAPSULE_DIR_NAME,
  capsuleDirRel,
  evaluateCompactionGate,
  getShadowedSegments,
  loadCycleState,
  markCycleEvent,
  recordShadowedSegment,
  renderShadowedIndex,
  runHighFidelityCompaction,
} from "../src/core/compactor.js";
import {
  buildPreInvocationInjection,
  buildSessionStartInjection,
  markFileModified,
  markLedgerProgress,
} from "../src/core/injection.js";
import {
  buildExternalCompactionBundle,
  inspectCompactionHistory,
} from "../src/core/external-compactor.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-compactor-eval-"));
process.env.AGY_LEDGER_DATA_DIR = path.join(tmpRoot, "plugin-data");

const metrics = [];
function verifyMetric(id, label, actual, expectedDesc, fn) {
  try {
    fn();
    metrics.push({ id, label, status: "PASS", actual, expected: expectedDesc });
  } catch (err) {
    metrics.push({ id, label, status: "FAIL", actual, expected: expectedDesc, error: err.message });
    throw err;
  }
}

try {
  // ── 1. 本地测试参数配置（同时验证旧键自动迁移 + 新标准键名） ──────────────
  const testConfig = {
    compactionLimitTokens: 734000,
    highFidelityCompactRatio: 0.9,
    pressureTiers: [0.3, 0.5, 0.9],
    requireFlushBeforeCompact: true,
    hardMaintenanceGate: true,
    highFidelityCompact: true,
    shadowedIndexMax: 5,
    reinjectMaxChars: 0, // 按窗口自适应（734k -> 14000 字符硬顶；256k -> 6000 字符硬顶）
    injectSettingsSnapshot: true,
    injectRecentWorkOnCompact: true,
  };
  const savedCfg = savePanelSettings(testConfig);

  const projDir = path.join(tmpRoot, "compactor-demo");
  const initRes = initProjectLedger(projDir);
  const cid = "sess-compactor-verify-01";
  const transcriptPath = path.join(tmpRoot, "transcript.jsonl");

  fs.writeFileSync(
    transcriptPath,
    [
      JSON.stringify({ step_index: 1, type: "USER_INPUT", content: "先不要动原插件源码，改造压缩器符合原插件理念" }),
      JSON.stringify({ step_index: 10, type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", input_tokens: 120000, cache_read_tokens: 80000 }),
    ].join("\n") + "\n",
    "utf8"
  );

  recordCapsuleMatter(cid, {
    userQuote: "先不要动原插件源码，改造压缩器符合原插件理念",
    errorText: "Error: ENOENT sample error trace",
    changedFile: "src/core/compactor.js",
    transcriptPath,
    seq: 10,
  });
  markFileModified(cid, "src/core/compactor.js");

  // ── 2. 指标 M1：收尾硬门与周期判据（D47 / D131） ─────────────────────────
  const blockedRes = runHighFidelityCompaction({
    projectRoot: projDir,
    conversationId: cid,
    source: "manual",
    transcriptPath,
  });
  verifyMetric(
    "M1-gate-block",
    "未落盘且未分流时收尾硬门拦截",
    `blocked=${blockedRes.blockedByGate}, missing=${blockedRes.missing?.length}`,
    "blocked=true, missing=2",
    () => {
      assert.equal(blockedRes.ok, false);
      assert.equal(blockedRes.blockedByGate, true);
      assert.equal(blockedRes.missing.length, 2);
    }
  );

  // 完成写台账 + L1，但尚未执行分流 -> 仍拦截（缺分流）
  writeActiveLedger(projDir, { mode: "append", content: "完成压缩器架构设计与实现", summary: "实现压缩器", conversationId: cid });
  writeTurnSummaryL1(projDir, { summary: "实现高保真压缩编排器", nextStep: "执行分流与压缩验证", conversationId: cid });
  markLedgerProgress(cid, { kind: "write" });

  const blockedNoTriage = runHighFidelityCompaction({
    projectRoot: projDir,
    conversationId: cid,
    source: "manual",
    transcriptPath,
  });
  verifyMetric(
    "M1-gate-triage",
    "仅落盘未分流时硬门拦截（单一方式：分流后压缩）",
    `blocked=${blockedNoTriage.blockedByGate}, missing=${blockedNoTriage.missing?.length}`,
    "blocked=true, missing=1",
    () => {
      assert.equal(blockedNoTriage.ok, false);
      assert.equal(blockedNoTriage.missing.length, 1);
      assert.ok(blockedNoTriage.missing[0].includes("ledger_triage"));
    }
  );

  // 执行分流 -> 硬门放行，落盘 V3 胶囊成品并追加 shadowedIndex
  executeTriage(projDir, {
    keep: ["严禁修改原 DSH 源码", "压缩线已设为 90% 警戒"],
    stash: [{ title: "压缩器设计细节", content: "采用 D165 唯一出口与 D182 只追加索引" }],
    drop: ["中间调试输出"],
    conversationId: cid,
  });
  markLedgerProgress(cid, { kind: "triage" });

  const manualRes = runHighFidelityCompaction({
    projectRoot: projDir,
    conversationId: cid,
    source: "manual",
    transcriptPath,
    note: "首次高保真手动固化",
  });

  // ── 3. 指标 M2：D165 唯一路径出口 & V3 成品胶囊（带三处指纹） ─────────────
  const expectedDirRel = capsuleDirRel(initRes.manifest, new Date());
  verifyMetric(
    "M2-capsule-artifact",
    "D165 唯一出口 + V3 逐字胶囊成品落盘与三处指纹校验",
    manualRes.capsuleArtifact?.capRelFromProj || "missing",
    `位于 ${expectedDirRel}/ 且通过三处指纹校验`,
    () => {
      assert.equal(manualRes.ok, true);
      assert.ok(expectedDirRel.endsWith(`/${CAPSULE_DIR_NAME}`) && !expectedDirRel.includes("\\"));
      assert.equal(manualRes.capsuleArtifact.ok, true);
      assert.ok(fs.existsSync(manualRes.capsuleArtifact.absPath));
      const rawCap = fs.readFileSync(manualRes.capsuleArtifact.absPath, "utf8");
      const fp = extractFingerprint(rawCap);
      assert.equal(fp?.valid, true, "胶囊成品必须带有效三处指纹");
      assert.equal(fp.kind, "capsule");
      assert.ok(rawCap.includes("严禁修改原 DSH 源码"), "胶囊成品必须包含 keep 保留清单");
      assert.ok(rawCap.includes("先不要动原插件源码"), "胶囊成品必须包含用户原话");
      assert.ok(rawCap.includes("Error: ENOENT sample error trace"), "胶囊成品必须包含报错原文");
      assert.ok(rawCap.includes("可确定性重读的副本"), "胶囊成品必须列出磁盘真源副本");
      assert.ok(manualRes.compactFocusBrief.includes("严禁修改原 DSH 源码"));
    }
  );

  // ── 4. 指标 M3：D182 被压段索引（存储永久只追加 + 渲染有界折叠提示） ───────
  const cidShadow = "sess-shadow-append-only";
  for (let i = 1; i <= 15; i++) {
    recordShadowedSegment({
      conversationId: cidShadow,
      startSeq: (i - 1) * 10 + 1,
      endSeq: i * 10,
      summarySeq: i * 10,
      nodes: 10,
      shadowedTokens: 45000,
      source: "auto:official-captured",
      capRel: `_ledger-log/2026-11/week4/capsules/cap-${i}.md`,
    });
  }
  const allSegs = getShadowedSegments(cidShadow);
  const renderedFull = renderShadowedIndex(cidShadow, { transcriptPath, maxShown: savedCfg.shadowedIndexMax });
  const renderedCompact = renderShadowedIndex(cidShadow, { compact: true });
  verifyMetric(
    "M3-shadowed-index",
    "D182 存储永久只追加(15段) + 渲染有界(5段) + 如实报折叠(10段)",
    `stored=${allSegs.length}, shown=5, folded=10`,
    "stored=15 且渲染如实报告更早 10 段未展开",
    () => {
      assert.equal(allSegs.length, 15, "存储侧绝不可截断旧记录");
      assert.ok(renderedFull.includes("更早的 **10** 段未展开但**从未删除**"));
      assert.ok(renderedFull.includes("seq 141–150") && !renderedFull.includes("seq 1–10"));
      assert.ok(renderedFull.includes("官方会话原件"));
      assert.ok(renderedCompact.includes("共 15 段") && renderedCompact.includes("ledger_recall"));
    }
  );

  // ── 5. 指标 M4：90% 警戒线保险预固化 + 100% 官方自动压缩高保真重注 ───────
  const cidFlow = "sess-90-to-100-flow";
  const flowTranscript = path.join(tmpRoot, "transcript-flow.jsonl");
  fs.writeFileSync(
    flowTranscript,
    JSON.stringify({ step_index: 20, type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", input_tokens: 600000, cache_read_tokens: 75000 }) + "\n",
    "utf8"
  );
  recordCapsuleMatter(cidFlow, { userQuote: "90% 警戒线后迎接 100% 官方压缩", transcriptPath: flowTranscript, seq: 20 });
  executeTriage(projDir, { keep: ["保留核心约束 ALPHA"], stash: [], drop: [], conversationId: cidFlow });
  buildSessionStartInjection({ conversationId: cidFlow, cwd: projDir });

  // 推进至 92%（675k / 734k） -> 应触发 90% 警戒线并提前落盘保险胶囊
  const at92Inj = buildPreInvocationInjection({ conversationId: cidFlow, cwd: projDir, transcriptPath: flowTranscript });
  verifyMetric(
    "M4-pre-solidify-90",
    "90% 警戒线提醒 + 静默提前落盘保险胶囊成品",
    at92Inj ? `${at92Inj.length} chars` : "null",
    "含 90% 警戒文案与保险逐字胶囊落盘路径",
    () => {
      assert.ok(at92Inj && at92Inj.includes("≥ 90%"));
      assert.ok(at92Inj.includes("保险逐字胶囊已提前落盘"));
    }
  );

  // 模拟撞上官方 100% 自动压缩（CHECKPOINT + Token 跌至 35k）
  fs.appendFileSync(
    flowTranscript,
    [
      JSON.stringify({ step_index: 21, type: "CHECKPOINT", source: "SYSTEM", content: "Conversation compacted" }),
      JSON.stringify({ step_index: 22, type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", input_tokens: 25000, cache_read_tokens: 10000 }),
    ].join("\n") + "\n",
    "utf8"
  );
  const afterCompactInj = buildPreInvocationInjection({ conversationId: cidFlow, cwd: projDir, transcriptPath: flowTranscript });
  const flowCycle = loadCycleState(cidFlow);
  verifyMetric(
    "M4-post-official-reinject",
    "官方 100% 压缩自动捕获 + 完整高保真重注（L1/被压路标/keep/台账/胶囊/D208快照）",
    `reinjectChars=${afterCompactInj?.length}, anchorTok=${flowCycle.postCompactAnchorTokens}`,
    "含全部 6 大恢复段且压后锚点重置为 35000 且 <= 14000 字符",
    () => {
      assert.ok(afterCompactInj && afterCompactInj.includes("压缩后高保真重注"));
      assert.ok(afterCompactInj.includes("主动回想"));
      assert.ok(afterCompactInj.includes("压前末尾 16% 尾段唯一活跃焦点"));
      assert.ok(afterCompactInj.includes("最近的工作（已经做过了，不要重做）"));
      assert.ok(afterCompactInj.includes("被压掉的历史：可以按需读回原文"));
      assert.ok(afterCompactInj.includes("保留核心约束 ALPHA"));
      assert.ok(afterCompactInj.includes("高保真逐字胶囊"));
      assert.ok(afterCompactInj.includes("当前生效设置"));
      assert.ok(afterCompactInj.length <= 14100, `734k 窗口重注必须受 14000 硬顶约束，实际 ${afterCompactInj.length}`);
      assert.equal(flowCycle.postCompactAnchorTokens, 35000, "防错①：压后锚点必须取压后水位");
    }
  );

  // ── 6. 指标 M5：短版同步带出极简被压段路标 ──────────────────────────────
  writeActiveLedger(projDir, { mode: "append", content: "压后新进展一条", summary: "压后推进", conversationId: cidFlow });
  const shortSyncInj = buildPreInvocationInjection({ conversationId: cidFlow, cwd: projDir, transcriptPath: flowTranscript });
  verifyMetric(
    "M5-short-sync-shadow-pointer",
    "本会话自写短版同步保留极简被压段路标（防忘回查）",
    `${shortSyncInj?.length} chars`,
    "短版同步含「被压段路标」且精简短小",
    () => {
      assert.ok(shortSyncInj && shortSyncInj.includes("短版同步") && shortSyncInj.includes("被压段路标"));
      assert.ok(shortSyncInj.length < 600);
    }
  );

  // ── 6b. 指标 M6：外部高保真压缩器（pack 接力包 + 自动/手动 /compact 分类诊断） ─
  const mixedTp = path.join(tmpRoot, "mixed-compact.jsonl");
  fs.writeFileSync(
    mixedTp,
    [
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 400000, cache_read_tokens: 100000 }),
      JSON.stringify({ step_index: 2, type: "USER_INPUT", source: "USER_EXPLICIT", content: "<USER_REQUEST>\n/compact\n</USER_REQUEST>" }),
      JSON.stringify({ step_index: 3, type: "CHECKPOINT", source: "SYSTEM", input_tokens: 500000, output_tokens: 6000, content: "# Resuming from a compaction" }),
      JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", input_tokens: 25000, cache_read_tokens: 0 }),
      JSON.stringify({ step_index: 10, type: "PLANNER_RESPONSE", input_tokens: 730000, cache_read_tokens: 4000 }),
      JSON.stringify({ step_index: 11, type: "CHECKPOINT", source: "SYSTEM", content: "# Resuming from a compaction" }),
      JSON.stringify({ step_index: 12, type: "PLANNER_RESPONSE", input_tokens: 28000, cache_read_tokens: 0 }),
    ].join("\n") + "\n",
    "utf8"
  );
  const inspected = inspectCompactionHistory(mixedTp);
  const extBundle = buildExternalCompactionBundle({
    projectRoot: projDir,
    conversationId: cid,
    transcriptPath: mixedTp,
    budgetChars: 10000,
    force: true,
    nextTaskHint: "继续验收 G8 全套探针",
  });
  verifyMetric(
    "M6-external-compactor",
    "外部高保真压缩器（精准区分自动/手动 /compact + 生成接力包与聚焦指令）",
    `events=${inspected.compactionCount}, relayChars=${extBundle.relayPromptChars}`,
    "准确分类 manual-slash-compact 与 official-auto-compact 且生成有界接力包",
    () => {
      assert.equal(inspected.ok, true);
      assert.equal(inspected.events.length, 2);
      assert.equal(inspected.events[0].kind, "manual-slash-compact");
      assert.equal(inspected.events[1].kind, "official-auto-compact");
      assert.equal(extBundle.ok, true);
      assert.ok(extBundle.relayPrompt.includes("高保真外部压缩接力包"));
      assert.ok(extBundle.relayPrompt.includes("继续验收 G8 全套探针"));
      assert.ok(extBundle.slashCompactDirective.startsWith("/compact "));
      assert.ok(extBundle.relayPromptChars <= 10050);
    }
  );

  // ── 7. 输出本地测试配置与自动化指标验收汇总表 ───────────────────────────
  console.log("\n════════════ 高保真压缩编排器 · 本地参数配置与指标自动化校验报告 ════════════");
  console.log("测试参数配置:", JSON.stringify({
    compactionLimitTokens: savedCfg.compactionLimitTokens,
    highFidelityCompactRatio: savedCfg.highFidelityCompactRatio,
    pressureTiers: savedCfg.pressureTiers,
    requireFlushBeforeCompact: savedCfg.requireFlushBeforeCompact,
    hardMaintenanceGate: savedCfg.hardMaintenanceGate,
    shadowedIndexMax: savedCfg.shadowedIndexMax,
  }));
  for (const m of metrics) {
    console.log(`✅ [${m.status}] ${m.id} | ${m.label} | 实测: ${m.actual}`);
  }
  console.log(`🎉 压缩器全指标校验全部通过：${metrics.length}/${metrics.length} PASS！\n`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
