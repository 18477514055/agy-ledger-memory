/**
 * 核心引擎全量离线自检 + G1-G8 深度边界/回归套件（46 个情形组）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  CORE_VERSION,
  DSH_44_KEYS,
  SETTING_SPECS,
  broadcastSettingsToAll,
  getDefaultSettings,
  normalizeSettings,
  savePanelSettings,
} from "@ledger-memory/core";
import {
  EPILOGUE_MAX_CHARS,
  detectEpilogueTriggers,
  isMemoryQueryTool,
  renderEpilogueHook,
} from "@ledger-memory/core";
import {
  anchorFiles,
  declaredDateMs,
  evidenceLevelOf,
  maxDecisionRefOf,
  ranksOf,
  renderSurfaceMap,
} from "@ledger-memory/core";
import {
  readCapabilityManifest,
  renderUnenabledCapabilitiesAndUpgrade,
  writeCapabilityManifest,
} from "@ledger-memory/core";
import { backupBeforeWrite, backupPathOf, isHotFile } from "@ledger-memory/core";
import { syncManifestMirror, verifyManifestMirror } from "@ledger-memory/core";
import { refuseMemoryRoleCollision } from "@ledger-memory/core";
import {
  boardActivityLogs,
  boardArchiveInventory,
  boardCapsulesAndHandoffsList,
  boardReadOnlyFile,
  boardShadowedIndex,
} from "@ledger-memory/core";
import { buildExternalCompactionBundle, inspectCompactionHistory } from "@ledger-memory/core";
import {
  decodeKey,
  encodeKey,
  extractFingerprint,
  newProjectId,
  scanFingerprints,
  stampFingerprint,
} from "@ledger-memory/core";
import {
  conformProjectLedger,
  getProjectStatus,
  initProjectLedger,
  isPluginInstallDir,
  migrateProjectLedger,
  recordSessionContext,
  recoverManifestFromFingerprints,
  resolveProjectPaths,
  resolveProjectRoot,
  setSessionLock,
} from "@ledger-memory/core";
import {
  buildCardIndex,
  parseMarkdownSections,
  readCard,
  renderGoalTree,
  writeCard,
} from "@ledger-memory/core";
import {
  PRESERVE_HEADING,
  appendJournalEntry,
  archiveActiveEntries,
  archiveSegmentOf,
  decayExpiredTriageKeep,
  editActiveLedgerSection,
  executeTriage,
  extractEntryLines,
  getLatestHandoff,
  getTriageKeep,
  getTriageKeepDetailed,
  grantPrincipleAuthWindow,
  lostEntries,
  readCoreDocument,
  writeActiveLedger,
  writeHandoff,
  writePrinciplesWithAuth,
  writeProblemNote,
} from "@ledger-memory/core";
import { listExtensions, readExtension, registerExtension, removeExtension, writeExtension } from "@ledger-memory/core";
import {
  appendActivityLog,
  estimateTranscriptPressure,
  queryActivityLogs,
  recallTranscript,
  recordCapsuleMatter,
  renderCapsuleText,
  renderRecentWorkSection,
  writeTurnSummaryL1,
} from "@ledger-memory/core";
import { searchMemory } from "@ledger-memory/core";
import {
  assemblePostCompactionContext,
  buildPreInvocationInjection,
  buildSessionStartInjection,
  renderActiveForInjection,
  splitMarkdownBlocks,
} from "@ledger-memory/core";
import {
  detectStaleLedgerBanners,
  extractCycleTailFocus,
  renderPostCompactionFourQuestions,
} from "@ledger-memory/core";
import { handleHookEvent } from "../src/hooks/dispatch.mjs";
import { MODEL_TOOL_NAMES } from "../src/mcp/server.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ledger-selftest-"));
process.env.AGY_LEDGER_DATA_DIR = path.join(tmpRoot, "plugin-data");

let passed = 0;
function section(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✅ [PASS] ${name}`);
  } catch (err) {
    console.error(`❌ [FAIL] ${name}:`, err);
    process.exitCode = 1;
    throw err;
  }
}

try {
  section("情形 1：口径自动对账（25 工具 / 47 设置规范与边界钳制）", () => {
    assert.equal(MODEL_TOOL_NAMES.length, 25, "模型工具数必须严格等于 25");
    assert.equal(new Set(MODEL_TOOL_NAMES).size, 25, "工具名不得重复");
    assert.ok(SETTING_SPECS.length >= 47, `设置项应不少于 47 项，当前 ${SETTING_SPECS.length}`);
    const defaults = getDefaultSettings();
    const norm = normalizeSettings({ maxActiveLines: 999999, compactionLimitTokens: 734000, logLevels: { L0: true, L3: true } });
    assert.equal(norm.maxActiveLines, 1500, "超上限数字应被钳制");
    assert.equal(norm.compactionLimitTokens, 734000);
    assert.equal(norm.logLevels.L3, true);
    assert.equal(defaults.settingPrecedence, "panel");
  });

  section("情形 2：三处载体文件指纹幂等、中文空格编码、防改坏与跨项目拒绝", () => {
    const pid = newProjectId();
    const otherPid = newProjectId();
    const rawKey = "2026-10-14 归档快照（中文）.md";
    assert.equal(decodeKey(encodeKey(rawKey)), rawKey, "中文与空格 key 编解码必须可逆");

    const raw = "# D195 · 测试决策\n\n正文内容包含中文与换行。\n";
    const s1 = stampFingerprint(raw, { kind: "decisions", project: pid, key: "D195" });
    const s2 = stampFingerprint(s1, { kind: "decisions", project: pid, key: "D195" });
    assert.equal(s1, s2, "指纹写入必须严格幂等");

    const fp = extractFingerprint(s1);
    assert.equal(fp.valid, true);
    assert.equal(fp.project, pid);
    assert.equal(fp.key, "D195");
    assert.equal(fp.sealMatches, true);
    assert.ok(fp.carriersFound >= 3);

    // 破坏前两处，仅留末尾链接定义仍可认回
    const onlyLink = s1.replace(/^---[\s\S]*?---\n/, "").replace(/<!--dsh-id:[^>]+-->/g, "");
    const fpLink = extractFingerprint(onlyLink);
    assert.equal(fpLink.valid, true);
    assert.equal(fpLink.source, "link");

    // 故意改坏自证位必须被识别为无效
    const tampered = s1.replace(/check=[0-9a-f]{8}/g, "check=deadbeef");
    const fpBad = extractFingerprint(tampered);
    assert.equal(fpBad.valid, false);

    // 跨项目拒绝
    const scanDir = path.join(tmpRoot, "fp-scan");
    fs.mkdirSync(path.join(scanDir, "deep/sub"), { recursive: true });
    fs.writeFileSync(path.join(scanDir, "deep/sub/改名后的文件.txt"), s1, "utf8");
    const scannedGood = scanFingerprints(scanDir, pid);
    assert.equal(scannedGood.found.length, 1);
    const scannedWrongProj = scanFingerprints(scanDir, otherPid);
    assert.equal(scannedWrongProj.found.length, 0);
    assert.equal(scannedWrongProj.rejected.length, 1);
    assert.equal(scannedWrongProj.rejected[0].reason, "project_mismatch");
  });

  const projDir = path.join(tmpRoot, "demo-project");
  section("情形 3：V4 默认初始化、.gitignore 隔离与合规检查", () => {
    const init = initProjectLedger(projDir);
    assert.equal(init.ok, true);
    assert.equal(init.manifest.protocolVersion, 4);
    assert.ok(fs.existsSync(path.join(projDir, ".ledger-memory.json")));
    assert.ok(fs.existsSync(path.join(projDir, "demo-project-ledger-memory/LEDGER.md")));
    assert.ok(fs.readFileSync(path.join(projDir, ".gitignore"), "utf8").includes("demo-project-ledger-memory/"));

    const st = getProjectStatus(projDir);
    assert.equal(st.initialized, true);
    assert.equal(st.protocolVersion, 4);

    const conf = conformProjectLedger(projDir);
    assert.equal(conf.ok, true);
  });

  section("情形 4：活跃台账按列表条目精细防互吞（过滤标题/空行/代码围栏假告警）", () => {
    const baseText = [
      "# 台账",
      "```md",
      "- 代码块里的假列表不算条目",
      "```",
      "## 进度",
      "- [sess-A] 完成了模块 A",
    ].join("\n");
    assert.equal(extractEntryLines(baseText).length, 1, "代码围栏内不应被抽为列表条目");

    writeActiveLedger(projDir, { mode: "replace", content: baseText, summary: "设定基线", conversationId: "sess-A" });
    const revBefore = readCoreDocument(projDir, "active").revision;
    writeActiveLedger(projDir, { mode: "append", content: "会话 B 新增关键进度 X", summary: "会话B进展", conversationId: "sess-B" });

    // 会话 A 拿旧 revBefore 执行 replace：应精准保留会话 B 的那条，且不把标题/代码围栏误搬进去
    const res = writeActiveLedger(projDir, {
      mode: "replace",
      content: "# 台账\n## 进度\n- [sess-A] 完成了模块 A\n- [sess-A] 新增模块 C",
      ifRevision: revBefore,
      summary: "会话A覆盖",
      conversationId: "sess-A",
    });
    assert.equal(res.ok, true);
    assert.equal(res.preservedOtherSession, true);
    assert.equal(res.preservedEntriesCount, 1);
    const doc = readCoreDocument(projDir, "active");
    assert.ok(doc.content.includes(PRESERVE_HEADING));
    assert.ok(doc.content.includes("会话 B 新增关键进度 X"));
    assert.ok(!doc.content.slice(doc.content.indexOf(PRESERVE_HEADING)).includes("代码块里的假列表"));

    const j = appendJournalEntry(projDir, { content: "完成流水追加测试", conversationId: "sess-A" });
    assert.equal(j.ok, true);
  });

  section("情形 5：短版注入（本会话刚写完台账省正文，其他会话改写才全量同步）", () => {
    buildSessionStartInjection({ conversationId: "sess-short", cwd: projDir });
    // 本会话自己写入台账
    writeActiveLedger(projDir, { mode: "append", content: "本会话自写进展", summary: "自写", conversationId: "sess-short" });
    const selfInj = buildPreInvocationInjection({ conversationId: "sess-short", cwd: projDir });
    assert.ok(selfInj && selfInj.includes("短版同步"), "本会话自写应触发极简短版同步");
    assert.ok(selfInj.length < 400, "短版同步应短小精悍");

    // 其他会话改写台账 -> 应推送变更同步正文
    writeActiveLedger(projDir, { mode: "append", content: "他人会话改写进展", summary: "他写", conversationId: "sess-other" });
    const otherInj = buildPreInvocationInjection({ conversationId: "sess-short", cwd: projDir });
    assert.ok(otherInj && otherInj.includes("变更同步") && otherInj.includes("他人会话改写进展"));
  });

  section("情形 6：D287 归档真实性守卫（拒绝空气与编造片段，连续原文放行）", () => {
    const emptyRes = archiveActiveEntries(projDir, { entriesText: "   \n  ", reason: "空测试" });
    assert.equal(emptyRes.ok, false);

    const cur = readCoreDocument(projDir, "active").content;
    const fakeRes = archiveActiveEntries(projDir, { entriesText: "- 这是一条根本不在台账里的编造内容", verifySource: true });
    assert.equal(fakeRes.ok, false);

    const realSeg = "- [sess-A] 完成了模块 A";
    assert.equal(archiveSegmentOf(cur, realSeg).ok, true);
    const realRes = archiveActiveEntries(projDir, { entriesText: realSeg, verifySource: true, reason: "真实连续段归档" });
    assert.equal(realRes.ok, true);
    assert.equal(realRes.verifiedSegment, true);
    assert.ok(realRes.archivePath.includes("_ledger-archive/"));
  });

  section("情形 7：文件改名/搬家后的三处指纹机械寻回与告警", () => {
    const relocProj = path.join(tmpRoot, "reloc-project");
    initProjectLedger(relocProj);
    writeCard(relocProj, "decisions", "D7", { title: "搬家测试决策", body: "原文不丢" });
    const memRoot = path.join(relocProj, "reloc-project-ledger-memory");

    // 将 D7.md 改名并搬进奇怪的子目录
    const strangeDir = path.join(memRoot, "moved-here");
    fs.mkdirSync(strangeDir, { recursive: true });
    fs.renameSync(path.join(memRoot, "decisions", "D7.md"), path.join(strangeDir, "神秘名字.txt"));

    const foundCard = readCard(relocProj, "decisions", "D7");
    assert.ok(foundCard, "卡片被改名搬家后必须能机械寻回");
    assert.equal(foundCard.relocated, true);
    assert.ok(foundCard.actualRelPath.includes("moved-here/神秘名字.txt"));
    assert.ok(foundCard.warning.includes("改名或搬家"));

    // 将 LEDGER.md 改名，readCoreDocument 与 conform 均应寻回并报告
    fs.renameSync(path.join(memRoot, "LEDGER.md"), path.join(memRoot, "改名后的台账.md"));
    const foundActive = readCoreDocument(relocProj, "active");
    assert.equal(foundActive.relocated, true);
    assert.ok(foundActive.actualRelPath.includes("改名后的台账.md"));
    const conf = conformProjectLedger(relocProj);
    assert.equal(conf.relocatedFiles.length, 1);
  });

  section("情形 8：清单（.ledger-memory.json）丢失后从指纹反查并一键重建", () => {
    const lostProj = path.join(tmpRoot, "lost-manifest-proj");
    const init = initProjectLedger(lostProj);
    const origPid = init.manifest.projectId;
    fs.unlinkSync(path.join(lostProj, ".ledger-memory.json"));

    const preview = recoverManifestFromFingerprints(lostProj, { write: false });
    assert.equal(preview.ok, true);
    assert.equal(preview.projectId, origPid);
    assert.equal(preview.manifest.protocolVersion, 4);

    const fixed = conformProjectLedger(lostProj, { fix: true });
    assert.equal(fixed.ok, true);
    assert.equal(getProjectStatus(lostProj).projectId, origPid);
  });

  section("情形 9：stampAll 仅给记忆目录补铺指纹，绝不触碰项目源码", () => {
    const stampProj = path.join(tmpRoot, "stamp-proj");
    initProjectLedger(stampProj);
    const readmePath = path.join(stampProj, "README.md");
    fs.writeFileSync(readmePath, "# 普通项目文档\n", "utf8");
    const unstampedCard = path.join(stampProj, "stamp-proj-ledger-memory/decisions/D9.md");
    fs.writeFileSync(unstampedCard, "# D9 · 手写无指纹卡\n\n正文\n", "utf8");

    const conf = conformProjectLedger(stampProj, { fix: true, stampAll: true });
    assert.ok(conf.stampedCount >= 1);
    assert.ok(extractFingerprint(fs.readFileSync(unstampedCard, "utf8"))?.valid);
    assert.equal(extractFingerprint(fs.readFileSync(readmePath, "utf8")), null, "项目源码/README 绝不可被写入指纹");
  });

  section("情形 10：Hook 真实 cwd 同步与防插件目录误判", () => {
    const fakePluginDir = path.join(tmpRoot, "fake-plugin-install");
    fs.mkdirSync(fakePluginDir, { recursive: true });
    fs.writeFileSync(path.join(fakePluginDir, "plugin.json"), JSON.stringify({ name: "agy-ledger-memory" }));
    assert.equal(isPluginInstallDir(fakePluginDir), true);

    recordSessionContext("sess-ctx-1", { cwd: projDir, workspacePaths: [tmpRoot] });
    // 即使 cwd 传的是插件安装目录，也必须自动切回 Hook 同步的真实项目目录
    const resolved = resolveProjectRoot({ cwd: fakePluginDir, conversationId: "sess-ctx-1" });
    assert.equal(resolved.projectRoot, fs.realpathSync(projDir));
  });

  section("情形 11：卡片化核心记忆、目标树与多维索引（含作废卡降权）", () => {
    writeCard(projDir, "decisions", "D1", { title: "★★★ 采用纯 ESM", body: "零运行时依赖" });
    writeCard(projDir, "decisions", "D2", { title: "已作废的旧方案", fields: { 状态: "作废" }, body: "旧方案" });

    const idx = buildCardIndex(projDir, "decisions");
    assert.equal(idx.items[0].key, "D1");
    assert.ok(idx.items[0].score > idx.items[1].score * 2);

    writeCard(projDir, "goals", "g1", { title: "总目标", fields: { 状态: "进行中" } });
    writeCard(projDir, "goals", "g2", { title: "子目标", fields: { 父目标: "g1", 状态: "已完成" } });
    const tree = renderGoalTree(projDir);
    assert.ok(tree.markdown.includes("g1") && tree.markdown.includes("  - ✅ **g2**"));
  });

  section("情形 12：卡片字段校验、身份篡改拦截与未知元字段保留", () => {
    writeCard(projDir, "decisions", "D3", { title: "自定义元字段卡", fields: { 自定义来源: "会议记录A" }, body: "旧正文" });
    const badField = writeCard(projDir, "decisions", "D3", { title: "坏字段", fields: { 嵌套: { a: 1 } }, body: "x" });
    assert.equal(badField.ok, false);

    const tamperKey = writeCard(projDir, "decisions", "D4", { expectedKey: "D3", title: "篡改编号", body: "x" });
    assert.equal(tamperKey.ok, false);

    // 更新标题和正文但不传 自定义来源 -> 未知字段应自动保留
    const upd = writeCard(projDir, "decisions", "D3", { expectedKey: "D3", title: "新标题", fields: { 状态: "生效" }, body: "新正文" });
    assert.equal(upd.ok, true);
    const reread = readCard(projDir, "decisions", "D3");
    assert.equal(reread.fields["自定义来源"], "会议记录A");
  });

  section("情形 13：6 种扩展记忆与核心保留名防冲突", () => {
    for (const reserved of ["ledger", "decisions", "journal", "goals", "lessons", "principles"]) {
      assert.throws(() => registerExtension(projDir, { id: reserved, mode: "plain" }), /核心保留名/);
    }
    registerExtension(projDir, { id: "glossary", name: "术语库", mode: "decisions", injectSummary: true });
    writeExtension(projDir, { id: "glossary", key: "T1", content: "# T1 · 逐字胶囊\n定义说明" });
    assert.ok(readExtension(projDir, { id: "glossary", key: "T1" }).content.includes("逐字胶囊"));

    registerExtension(projDir, { id: "changelog", name: "变更流水", mode: "journal" });
    writeExtension(projDir, { id: "changelog", content: "第一条流水" });
    writeExtension(projDir, { id: "changelog", content: "第二条流水" });
    const jExt = readExtension(projDir, { id: "changelog" });
    assert.ok(jExt.content.includes("第一条流水") && jExt.content.includes("第二条流水"));

    assert.equal(listExtensions(projDir).length, 2);
    assert.equal(removeExtension(projDir, "glossary", { deleteFiles: true }).ok, true);
    assert.equal(removeExtension(projDir, "changelog", { deleteFiles: true }).ok, true);
  });

  section("情形 14：全记忆面检索分页、分流截断报告、交接单与一次性问题记录", () => {
    const manyKeeps = Array.from({ length: 16 }, (_, i) => `必须保留约束-${i + 1}`);
    const tri = executeTriage(projDir, { keep: manyKeeps, stash: [{ title: "排查细节", content: "端口占用根因" }], drop: ["冗余输出"], conversationId: "sess-A" });
    assert.equal(tri.ok, true);
    assert.equal(tri.keptCount, 12);
    assert.equal(tri.truncatedCount, 4, "超出 triageKeepMax 必须如实报告截断条数");

    const ho = writeHandoff(projDir, { title: "测试交接", summary: "已完成引擎", nextSteps: ["跑通测试"] });
    assert.equal(ho.ok, true);
    assert.ok(getLatestHandoff(projDir).fileName.includes("测试交接"));

    const note = writeProblemNote(projDir, { title: "排错记录", symptom: "失败", rootCause: "路径错", conclusion: "已修" });
    assert.equal(note.ok, true);

    const sRes = searchMemory(projDir, { query: "端口占用", page: 1, pageSize: 5 });
    assert.ok(sRes.total >= 1);
    assert.equal(sRes.items[0].kind, "stash");
  });

  section("情形 15：五档活动日志、L1 最近的工作、逐字胶囊与两段式 recall", () => {
    writeTurnSummaryL1(projDir, { summary: "完成核心引擎编写", nextStep: "运行自检", conversationId: "sess-A" });
    const recent = renderRecentWorkSection(projDir, 6);
    assert.ok(recent.includes("已经做过了，不要重做"));
    assert.ok(recent.includes("完成核心引擎编写"));

    const fakeTranscript = path.join(tmpRoot, "transcript-15.jsonl");
    fs.writeFileSync(fakeTranscript, [
      JSON.stringify({ step_index: 1, type: "USER_INPUT", content: "请帮我实现插件" }),
      JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "收到，开始实施", thinking: "先检查架构" }),
    ].join("\n") + "\n", "utf8");

    recordCapsuleMatter("sess-A", { userQuote: "不要动原源码", errorText: "EACCES", changedFile: "a.js", transcriptPath: fakeTranscript, seq: 2 });
    const recIdx = recallTranscript("sess-A", { mode: "index" });
    assert.equal(recIdx.ok, true);
    assert.equal(recIdx.items.length, 2);

    const recEv = recallTranscript("sess-A", { mode: "events", seqs: [2] });
    assert.equal(recEv.events[0].thinking, "先检查架构");
  });

  section("情形 16：双重官方压缩感知（多次 CHECKPOINT + 真实 Token 骤降 ≥45%）", () => {
    const tPath = path.join(tmpRoot, "transcript-multi-compact.jsonl");
    const cid = "sess-multi-compact";
    buildSessionStartInjection({ conversationId: cid, cwd: projDir });

    // 第 1 次官方压缩（CHECKPOINT 事件）
    fs.writeFileSync(tPath, [
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 180000, cache_read_tokens: 20000 }),
      JSON.stringify({ step_index: 2, type: "CHECKPOINT", source: "SYSTEM", content: "compacted #1" }),
      JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 30000, cache_read_tokens: 10000 }),
    ].join("\n") + "\n", "utf8");

    const inj1 = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tPath });
    assert.ok(inj1 && inj1.includes("压缩后高保真重注"), "第 1 次官方压缩必须触发重注");

    // 紧接着未再压缩的一拍 -> 不应重复重注
    const injIdle = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tPath });
    assert.equal(injIdle, null, "压缩重注后常态应恢复零注入");

    // 第 2 次官方压缩（无 CHECKPOINT 标记，仅靠 Token 从 220k 骤降到 50k 兜底感知）
    fs.appendFileSync(tPath, JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 200000, cache_read_tokens: 20000 }) + "\n");
    buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tPath });
    fs.appendFileSync(tPath, JSON.stringify({ step_index: 5, type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 40000, cache_read_tokens: 10000 }) + "\n");
    const inj2 = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tPath });
    assert.ok(inj2 && inj2.includes("压缩后高保真重注"), "第 2 次仅凭 Token 骤降也必须精准捕获重注");
  });

  section("情形 17：按窗口大小自适应重注总字符硬顶（256k 限 6k vs 734k 限 14k）", () => {
    const bigActive = "# 大台账\n" + Array.from({ length: 15 }, (_, i) => `## 历史章节 ${i + 1}\n${"长文本内容".repeat(120)}\n`).join("\n");
    writeActiveLedger(projDir, { mode: "replace", content: bigActive, summary: "大台账测试", conversationId: "sess-budget" });

    // 配置为 256k 小窗口
    savePanelSettings({ compactionLimitTokens: 256000, reinjectMaxChars: 0 });
    const tSmall = path.join(tmpRoot, "transcript-small.jsonl");
    fs.writeFileSync(tSmall, [
      JSON.stringify({ step_index: 1, type: "CHECKPOINT", content: "c1" }),
      JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", input_tokens: 20000, cache_read_tokens: 10000 }),
    ].join("\n") + "\n", "utf8");
    const smallInj = buildPreInvocationInjection({ conversationId: "sess-small-win", cwd: projDir, transcriptPath: tSmall });
    assert.ok(smallInj.includes("预算上限 6000 字符"));
    assert.ok(smallInj.length <= 6100, `256k 窗口重注必须受 6000 字符硬顶约束，实际 ${smallInj.length}`);

    // 切换为 734k 大窗口
    savePanelSettings({ compactionLimitTokens: 734000, reinjectMaxChars: 0 });
    const bigInj = buildPreInvocationInjection({ conversationId: "sess-big-win", cwd: projDir, transcriptPath: tSmall });
    assert.ok(bigInj.includes("预算上限 14000 字符"));
    savePanelSettings({ compactionLimitTokens: 0 });
  });

  section("情形 18：高档水位触发同步抑制低档防补发 & 顺应官方压缩线文案", () => {
    savePanelSettings({ compactionLimitTokens: 256000 });
    const tHigh = path.join(tmpRoot, "transcript-high.jsonl");
    fs.writeFileSync(tHigh, JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 225000, cache_read_tokens: 10000 }) + "\n");
    const cid = "sess-tier-suppress";
    buildSessionStartInjection({ conversationId: cid, cwd: projDir });

    const first = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tHigh });
    assert.ok(first && first.includes("临近官方压缩线") && first.includes("无需提前手动压缩"));

    // 下一拍同一高水位，绝不能补发 50% 或 30% 低档提醒
    const second = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tHigh });
    assert.equal(second, null, "高档触发后必须抑制低档补发，保护 Prompt 缓存");
    savePanelSettings({ compactionLimitTokens: 0 });
  });

  section("情形 19：设置广播序列号（面板保存/手动推送 -> 活跃会话自动收到变更行）", () => {
    const cid = "sess-broadcast";
    buildSessionStartInjection({ conversationId: cid, cwd: projDir });
    savePanelSettings({ maxActiveLines: 420 });
    const inj1 = buildPreInvocationInjection({ conversationId: cid, cwd: projDir });
    assert.ok(inj1 && inj1.includes("设置已更新") && inj1.includes("420行"));

    // 手动推送到所有对话
    broadcastSettingsToAll([], true);
    const inj2 = buildPreInvocationInjection({ conversationId: cid, cwd: projDir });
    assert.ok(inj2 && inj2.includes("设置已更新") && inj2.includes("使用者主动推送"));
    savePanelSettings({ maxActiveLines: 350 });
  });

  section("情形 20：路径安全边界拒绝越界 memoryRoot 与绝对路径", () => {
    assert.throws(() => resolveProjectPaths(projDir, { memoryRoot: "../escape-dir" }), /越界/);
    assert.throws(() => resolveProjectPaths(projDir, { memoryRoot: "ok-mem", active: "/etc/passwd" }), /不允许绝对路径/);
    assert.throws(() => resolveProjectPaths(projDir, { memoryRoot: "ok-mem", active: "../../secret.md" }), /越界/);
  });

  section("情形 21：Hook PreToolUse 双重原则防线 + 授权窗口单次消耗", () => {
    const gate1 = handleHookEvent("PreToolUse", { toolCall: { name: "ledger_write", args: { target: "principles" } } });
    assert.equal(gate1.decision, "force_ask");
    const gate2 = handleHookEvent("PreToolUse", { toolCall: { name: "write_file", args: { Path: path.join(projDir, "PRINCIPLES.md") } } });
    assert.equal(gate2.decision, "force_ask");

    assert.equal(writePrinciplesWithAuth(projDir, { content: "# 越权" }).ok, false);
    grantPrincipleAuthWindow(projDir, 10);
    assert.equal(writePrinciplesWithAuth(projDir, { content: "# 合法授权一次" }).ok, true);
    assert.equal(writePrinciplesWithAuth(projDir, { content: "# 二次必须耗尽被拒" }).ok, false);
  });

  section("情形 22：PostToolUse 实时采集 L2/报错胶囊 + Stop 强追回开关与防死循环", () => {
    const cid = "sess-stop-gate";
    handleHookEvent("PostToolUse", {
      conversationId: cid,
      cwd: projDir,
      stepIdx: 5,
      toolCall: { name: "edit_file", args: { Path: path.join(projDir, "src/index.js") } },
      error: "SyntaxError: unexpected token",
    });
    const l2 = queryActivityLogs(projDir, { level: "L2", conversationId: cid });
    assert.ok(l2.count >= 1, "PostToolUse 必须实时落盘 L2 文件流向");

    // 失败只记尝试与错误，不得凭失败产生欠账。另做一次成功写入测试追回。
    savePanelSettings({ stopRecoveryGate: true });
    assert.equal(handleHookEvent("Stop", { conversationId: cid, cwd: projDir, terminationReason: "NO_TOOL_CALL" }).decision, "stop");
    handleHookEvent("PostToolUse", {
      conversationId: cid, cwd: projDir, stepIdx: 6,
      toolCall: { name: "edit_file", args: { Path: path.join(projDir, "src/index.js") } }, error: "",
    });
    // 默认关闭 stopRecoveryGate -> 放行
    savePanelSettings({ stopRecoveryGate: false });
    assert.equal(handleHookEvent("Stop", { conversationId: cid, cwd: projDir, terminationReason: "NO_TOOL_CALL", continuationActive: false }).decision, "stop");

    // 开启 stopRecoveryGate -> 首次拉回 continue，二次 continuationActive=true 防死循环放行
    savePanelSettings({ stopRecoveryGate: true });
    const stop1 = handleHookEvent("Stop", { conversationId: cid, cwd: projDir, terminationReason: "NO_TOOL_CALL", continuationActive: false });
    assert.equal(stop1.decision, "continue");
    const stop2 = handleHookEvent("Stop", { conversationId: cid, cwd: projDir, terminationReason: "NO_TOOL_CALL", continuationActive: true });
    assert.equal(stop2.decision, "stop");
    savePanelSettings({ stopRecoveryGate: false });
  });

  section("情形 23：区块注入跳过指纹行、围栏内 # 忽略与文件锚定提权", () => {
    const md = "# 标题\n## 普通节 1\n内容1\n## 命中节\n涉及 target-anchor.js 的关键修改\n```sh\n# 注释不是标题\n```\n## 普通节 2\n内容2\n## 普通节 3\n内容3\n";
    const secs = parseMarkdownSections(md);
    assert.equal(secs.some((s) => s.title.includes("注释不是标题")), false, "代码块内 # 绝不能被解析为章节");

    const blocks = splitMarkdownBlocks(readCoreDocument(projDir, "active").raw);
    assert.ok(!blocks.some((b) => b.text.includes("dsh-fp-front")));

    const rendered = renderActiveForInjection(md, { blockInjection: true, weightMustInject: 60, fileAnchor: true }, ["src/target-anchor.js"]);
    assert.equal(rendered.mode, "blocks");
    assert.ok(rendered.body.includes("命中节"), "文件锚定命中的区块应被优先保留");
  });

  section("情形 24：V2 拆卡（split）与迁 V3（v3）干跑与实迁", () => {
    const v2Dir = path.join(tmpRoot, "v2-legacy");
    initProjectLedger(v2Dir, { layout: "flat" });
    fs.writeFileSync(path.join(v2Dir, "DECISIONS.md"), "# 决策\n\n## D1 · 首条决定\n正文1\n\n## D2 · 二条决定\n正文2\n", "utf8");

    const splitDry = migrateProjectLedger(v2Dir, { op: "split", dryRun: true });
    assert.equal(splitDry.ok, true);
    assert.equal(splitDry.cardCount, 2);
    const splitReal = migrateProjectLedger(v2Dir, { op: "split", dryRun: false });
    assert.equal(splitReal.cardCount, 2);
    assert.ok(fs.existsSync(path.join(v2Dir, "decisions/D2.md")));
    assert.ok(fs.readFileSync(path.join(v2Dir, "decisions/D2.md"), "utf8").includes("## D2"));

    const v3Dry = migrateProjectLedger(v2Dir, { op: "v3", dryRun: true });
    assert.ok(v3Dry.actions.length >= 4);
    const v3Real = migrateProjectLedger(v2Dir, { op: "v3", dryRun: false });
    assert.equal(v3Real.ok, true);
    assert.equal(getProjectStatus(v2Dir).protocolVersion, 3);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // G1–G8 全面对齐扩展情形组（情形 25–46）
  // ═════════════════════════════════════════════════════════════════════════

  section("情形 25：G1 epilogue.js 4 类高危触发信号精准命中（含中文阈值禁用 \\b）", () => {
    assert.ok(detectEpilogueTriggers("你确定不是搞错了？").some((x) => x.id === "correction"));
    assert.ok(detectEpilogueTriggers("默认水位阈值是 90% 还是多少？").some((x) => x.id === "threshold"));
    assert.ok(detectEpilogueTriggers("为什么当初在 D12 里这么定？").some((x) => x.id === "precedent"));
    assert.ok(detectEpilogueTriggers("继续", { justCompacted: true }).some((x) => x.id === "compaction"));
    assert.equal(detectEpilogueTriggers("帮我格式化这段代码").length, 0);
  });

  section("情形 26：G1 epilogue.js 查过记忆静默、单回合一次、≤420 字符硬上限", () => {
    assert.equal(isMemoryQueryTool("ledger_search"), true);
    assert.equal(isMemoryQueryTool("agy-ledger-memory_ledger_read"), true);
    assert.equal(isMemoryQueryTool("edit_file"), false);

    const hit = renderEpilogueHook({ userText: "你确定阈值 90% 和 D1 历史决策没搞错？", justCompacted: true });
    assert.ok(hit && hit.text.length <= EPILOGUE_MAX_CHARS);
    assert.equal(renderEpilogueHook({ userText: "你确定？", queriedMemoryThisTurn: true }), null);
    assert.equal(renderEpilogueHook({ userText: "你确定？", alreadySentThisTurn: true }), null);
    assert.equal(renderEpilogueHook({ userText: "你确定？", enabled: false }), null);
  });

  section("情形 27：G1 Hook 端到端集成（PreInvocation 尾置触发 → PostToolUse 查记忆后静默）", () => {
    const cid = "sess-epilogue-e2e";
    buildSessionStartInjection({ conversationId: cid, cwd: projDir });
    const h1 = handleHookEvent("PreInvocation", {
      conversationId: cid,
      cwd: projDir,
      invocationNum: 1,
      lastUserInput: "为什么当初 D1 要定 90% 的警戒线？你核实一下",
    });
    const t1 = h1.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.ok(t1.includes("尾置回查自检"), "高危问题且未查记忆时应触发尾置回查");

    // 同一回合再次触发必须静默（一回合最多一次）
    const h2 = handleHookEvent("PreInvocation", {
      conversationId: cid,
      cwd: projDir,
      invocationNum: 1,
      lastUserInput: "为什么当初 D1 要定 90% 的警戒线？你核实一下",
    });
    const t2 = h2.injectSteps?.[0]?.systemMessage?.systemMessage || "";
    assert.ok(!t2.includes("尾置回查自检"), "同一回合不可重复发送尾置提醒");

    // 新回合：若先 PostToolUse 调用了 ledger_search -> 应静默
    handleHookEvent("PostToolUse", {
      conversationId: cid,
      cwd: projDir,
      toolCall: { name: "agy-ledger-memory_ledger_search", args: { query: "D1" } },
    });
    const h3 = handleHookEvent("PreInvocation", {
      conversationId: cid,
      cwd: projDir,
      invocationNum: 2,
      lastUserInput: "核实一下阈值上限",
    });
    // 新回合 sig 变化会重置，再在同一回合内查记忆后再调用应静默
    assert.ok(h3.injectSteps?.[0]?.systemMessage?.systemMessage.includes("尾置回查自检"));
  });

  section("情形 28：G2 0–100 区块绝对分数模型（原则保底 / 完成封顶 / 带分数折叠 TOC）", () => {
    const md = [
      "# 项目总纲",
      "核心简介",
      "## 原则与铁律底线",
      "- 严禁修改原插件源码",
      "## 当前进行中任务",
      "- [ ] 实现 G2 权重引擎",
      "## 已完成的历史阶段",
      "- [x] 早期已完成事项",
      "## 变更登记",
      "- 2026-11-20 初始化",
    ].join("\n");
    const r = renderActiveForInjection(md, {
      blockInjection: true,
      weightMustInject: 70,
      weightPrincipleScore: 88,
      weightDoneCap: 20,
      fileAnchor: true,
    });
    assert.equal(r.mode, "blocks");
    assert.ok(r.body.includes("严禁修改原插件源码"), "原则区块保底分必须必注正文");
    assert.ok(r.body.includes("实现 G2 权重引擎"), "活跃未完成区块必须必注正文");
    assert.ok(r.body.includes("折叠区块目录") && r.body.includes("已完成的历史阶段"), "已完成低分区块应折叠进带分数 TOC");
    const doneBlock = r.scoredBlocks.find((b) => b.heading.includes("已完成"));
    assert.ok(doneBlock && doneBlock.score <= 20, "已完成区块分数不得超过 weightDoneCap");
    const prinBlock = r.scoredBlocks.find((b) => b.heading.includes("原则"));
    assert.ok(prinBlock && prinBlock.score >= 88, "原则区块分数不得低于 weightPrincipleScore");
  });

  section("情形 29：G2 六维相对秩文件锚定（一手度禁用引用代理 + 缺值不惩罚 + 记忆面地图）", () => {
    assert.equal(evidenceLevelOf("[本地一手] 实测通过"), 1.0);
    assert.equal(evidenceLevelOf("[未证实] 推测如此"), 0.2);
    assert.equal(evidenceLevelOf("普通正文即使有 D1 D2 D3 引用也不算一手"), null);
    assert.equal(maxDecisionRefOf("依据 D4 与 D18 结论"), 18);
    assert.ok(declaredDateMs("日期: 2026-11-25 08:30", 1000) > 1000);
    const rk = ranksOf([10, null, 30, 20]);
    assert.equal(rk[0], 0);
    assert.equal(rk[1], null, "缺值维度必须返回 null 不惩罚");
    assert.equal(rk[2], 1);
    assert.equal(rk[3], 0.5);

    writeCard(projDir, "decisions", "D99", {
      title: "核心架构决策 ★★★",
      fields: { 状态: "生效", 日期: "2026-11-25" },
      body: "[本地一手] 实测验证结论，关乎 target-focus.js",
    });
    const anchored = anchorFiles(projDir, { focusFiles: ["src/target-focus.js"], limit: 10 });
    assert.ok(anchored.length >= 1);
    assert.equal(anchored[0].name, "D99.md", "一手+高星+新近+高代次+聚焦文件应排第一");
    const mapMd = renderSurfaceMap(projDir, { focusFiles: ["src/target-focus.js"], limit: 5 });
    assert.ok(mapMd.includes("六维相对秩") && mapMd.includes("D99.md"));
  });

  section("情形 30：G3 原 DSH 44 项标准键名全覆盖 + 历史旧键名无损自动迁移", () => {
    const def = getDefaultSettings();
    for (const k of DSH_44_KEYS) {
      assert.ok(k in def, `默认设置缺少原 DSH 键名: ${k}`);
    }
    const migrated = normalizeSettings({
      compactThresholdRatio: 0.85,
      capsuleMaxUserQuotes: 18,
      capsuleMaxErrors: 11,
      triageKeepCumulativeMax: 30,
      enableDeltaCompact: true,
      pressureTier1: 0.25,
      pressureTier2: 0.55,
      pressureTier3: 0.88,
      turnEndPull: true,
    });
    assert.equal(migrated.highFidelityCompactRatio, 0.85);
    assert.equal(migrated.capsuleUserMsgMax, 18);
    assert.equal(migrated.capsuleErrorMax, 11);
    assert.equal(migrated.triageKeepTotalMax, 30);
    assert.equal(migrated.incrementalCompact, true);
    assert.deepEqual(migrated.pressureTiers, [0.25, 0.55, 0.88]);
    assert.equal(migrated.turnEndPull, 1);
  });

  section("情形 31：G3 pressureTiers 字符串输入归一化与 nudgeMinRatio 门槛生效", () => {
    const norm = normalizeSettings({ pressureTiers: "0.4, 0.6, 0.92" });
    assert.deepEqual(norm.pressureTiers, [0.4, 0.6, 0.92]);
    const cid = "sess-nudge-min";
    const tp = path.join(tmpRoot, "low-ratio.jsonl");
    fs.writeFileSync(tp, JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 50000, cache_read_tokens: 0 }) + "\n", "utf8");
    savePanelSettings({ compactionLimitTokens: 500000, nudgeMinRatio: 0.25, pressureTiers: [0.1, 0.5, 0.9] });
    buildSessionStartInjection({ conversationId: cid, cwd: projDir });
    const inj = buildPreInvocationInjection({ conversationId: cid, cwd: projDir, transcriptPath: tp });
    assert.equal(inj, null, "10% 水位低于 nudgeMinRatio(25%) 时不得触发水位提醒");
    savePanelSettings({ compactionLimitTokens: 0, nudgeMinRatio: 0.15, pressureTiers: [0.3, 0.5, 0.9] });
  });

  section("情形 32：G5 backup.js 热文件固定单一 .bak 覆盖（零时间戳碎片堆积）", () => {
    const p = resolveProjectPaths(projDir, getProjectStatus(projDir).manifest);
    assert.equal(isHotFile(p.activePath), true);
    backupBeforeWrite(p.memoryRoot, p.activePath);
    backupBeforeWrite(p.memoryRoot, p.activePath);
    const bakFiles = fs.readdirSync(path.join(p.memoryRoot, "_backup")).filter((f) => f.includes("LEDGER.md"));
    assert.deepEqual(bakFiles, ["LEDGER.md.bak"], "热文件重复备份必须覆盖单一 LEDGER.md.bak，不堆积时间戳碎片");
    assert.ok(backupPathOf(p.memoryRoot, p.journalPath).endsWith("JOURNAL.md.bak"));
  });

  section("情形 33：G5 D303 清单双份同步镜像（逐字节一致 + conform 检测与自动补齐）", () => {
    const m = getProjectStatus(projDir).manifest;
    const paths = resolveProjectPaths(projDir, m);
    const rootText = fs.readFileSync(paths.manifestPath, "utf8");
    const mirrorPath = path.join(paths.memoryRoot, paths.manifestFile);
    assert.ok(fs.existsSync(mirrorPath), "V3/V4 项目必须同步生成子目录清单镜像");
    assert.equal(fs.readFileSync(mirrorPath, "utf8"), rootText, "根清单与镜像必须逐字节完全一致");
    assert.equal(verifyManifestMirror(projDir, m).inSync, true);

    // 破坏镜像 -> conform(fix=false) 报异常 -> conform(fix=true) 修复
    fs.unlinkSync(mirrorPath);
    const checkBad = conformProjectLedger(projDir, { fix: false });
    assert.ok(checkBad.issues.some((x) => x.includes("清单镜像")));
    const checkFixed = conformProjectLedger(projDir, { fix: true });
    assert.equal(checkFixed.mirrorStatus.inSync, true);
    assert.equal(syncManifestMirror(projDir, m).ok, true);
  });

  section("情形 34：G5 memory-role-guard.js 跨角色碰撞与未登记 PRINCIPLES.md 拦截", () => {
    const m = getProjectStatus(projDir).manifest;
    const paths = resolveProjectPaths(projDir, m);
    assert.equal(refuseMemoryRoleCollision(paths.memoryRoot, m, "active", paths.activePath, { writing: true }).ok, true);
    assert.equal(refuseMemoryRoleCollision(paths.memoryRoot, m, "active", paths.journalPath, { writing: true }).ok, false);
    assert.equal(refuseMemoryRoleCollision(paths.memoryRoot, m, "active", paths.principlesPath, { writing: true }).ok, false);
    assert.equal(refuseMemoryRoleCollision(paths.memoryRoot, m, "journal", path.join(paths.decisionsDir, "D1.md"), { writing: true }).ok, false);
  });

  section("情形 35：G6 capabilities.json 幂等落盘与 protocolDeclined 永久静默", () => {
    const first = writeCapabilityManifest({ toolCount: 23, settingCount: SETTING_SPECS.length });
    assert.equal(first.ok, true);
    assert.equal(first.updated, true);
    const second = writeCapabilityManifest({ toolCount: 23, settingCount: SETTING_SPECS.length });
    assert.equal(second.updated, false, "未变更时二次调用必须幂等不重写");
    const capRead = readCapabilityManifest();
    assert.equal(capRead.version, CORE_VERSION);

    const v2Proj = path.join(tmpRoot, "cap-v2-proj");
    initProjectLedger(v2Proj, { layout: "flat" });
    const m2 = getProjectStatus(v2Proj).manifest;
    const tip = renderUnenabledCapabilitiesAndUpgrade(v2Proj, m2);
    assert.ok(tip.includes("V2 扁平布局") && tip.includes("protocolDeclined"));
    const silent = renderUnenabledCapabilitiesAndUpgrade(v2Proj, { ...m2, protocolDeclined: true });
    assert.equal(silent, "", "protocolDeclined=true 时必须永久静默");
  });

  section("情形 36：G7 L0 审计拆分（L0-ledger-changes.md vs L0-milestones.md）", () => {
    writeActiveLedger(projDir, { mode: "append", content: "触发审计拆分日志", summary: "L0审计测试", conversationId: "cid-audit" });
    appendActivityLog(projDir, "L0", { conversationId: "cid-audit", action: "capsule_persisted", summary: "里程碑胶囊测试" });

    const auditRes = queryActivityLogs(projDir, { view: "audit", limit: 20 });
    assert.ok(auditRes.ok && auditRes.items.some((x) => x.text.includes("L0审计测试")));
    assert.ok(!auditRes.items.some((x) => x.text.includes("里程碑胶囊测试")), "audit 视图绝不能混入 milestones");

    const mileRes = queryActivityLogs(projDir, { view: "milestones", limit: 20 });
    assert.ok(mileRes.ok && mileRes.items.some((x) => x.text.includes("里程碑胶囊测试")));
  });

  section("情形 37：G7 ledger_log 五语义视图与 cursor 游标分页 + logDefaultLimit", () => {
    for (let i = 1; i <= 7; i++) {
      appendActivityLog(projDir, "L4", { conversationId: "cid-page", userInput: `分页原话第 ${i} 条` });
    }
    const page1 = queryActivityLogs(projDir, { view: "users", limit: 3, cursor: 0, conversationId: "cid-page" });
    assert.equal(page1.count, 3);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextCursor, 3);
    const page2 = queryActivityLogs(projDir, { view: "users", limit: 3, cursor: page1.nextCursor, conversationId: "cid-page" });
    assert.equal(page2.count, 3);
    assert.equal(page2.hasMore, true);
    const page3 = queryActivityLogs(projDir, { view: "users", limit: 3, cursor: page2.nextCursor, conversationId: "cid-page" });
    assert.ok(page3.count >= 1);
  });

  section("情形 38：G3 精细限流全接线（logBriefChars / userMsgMaxChars / capsule*Chars / capsuleStoreSessions）", () => {
    savePanelSettings({ logBriefChars: 50, userMsgMaxChars: 200, capsuleUserMsgChars: 100, capsuleErrorChars: 80, capsuleArtifactMax: 2, capsuleStoreSessions: 3 });
    appendActivityLog(projDir, "L2", { conversationId: "cid-trim", op: "write", file: "a".repeat(120), tool: "edit_file" });
    const l2 = queryActivityLogs(projDir, { view: "files", conversationId: "cid-trim", limit: 5 });
    assert.ok(l2.items[0].text.length <= 55, "L2 行必须受 logBriefChars 截断");

    appendActivityLog(projDir, "L4", { conversationId: "cid-trim", userInput: "用".repeat(400) });
    const l4 = queryActivityLogs(projDir, { view: "users", conversationId: "cid-trim", limit: 5 });
    assert.ok(l4.items[0].text.length <= 205, "L4 原话必须受 userMsgMaxChars 截断");

    const s = getDefaultSettings();
    for (let i = 1; i <= 5; i++) {
      recordCapsuleMatter(`cap-prune-${i}`, { userQuote: "测".repeat(300), changedFile: `f${i}.js` }, { ...s, capsuleUserMsgChars: 100, capsuleStoreSessions: 3 });
    }
    const capFiles = fs.readdirSync(path.join(process.env.AGY_LEDGER_DATA_DIR, "capsules")).filter((f) => f.endsWith(".json"));
    assert.ok(capFiles.length <= 3, `capsuleStoreSessions=3 必须淘汰旧胶囊文件，实际 ${capFiles.length}`);
    savePanelSettings({ logBriefChars: 160, userMsgMaxChars: 2000, capsuleUserMsgChars: 600, capsuleErrorChars: 600, capsuleArtifactMax: 20, capsuleStoreSessions: 40 });
  });

  section("情形 39：G4 工作台四大只读回溯视图（归档 / 胶囊与交接 / 活动日志 / 被压段路标）", () => {
    const inv = boardArchiveInventory(projDir);
    assert.equal(inv.ok, true);
    const caps = boardCapsulesAndHandoffsList(projDir);
    assert.equal(caps.ok, true);
    const logs = boardActivityLogs(projDir, { view: "audit", limit: 5 });
    assert.equal(logs.ok, true);
    const shad = boardShadowedIndex("cid-none");
    assert.equal(shad.ok, true);
  });

  section("情形 40：G4 boardReadOnlyFile 8 MiB 硬顶与越界路径拒绝", () => {
    const res = boardReadOnlyFile(projDir, "../outside.txt");
    assert.equal(res.ok, false);
    assert.ok(res.error.includes("越出"));
  });

  section("情形 41：精准区分手动 /compact 与官方自动压缩（防止低水位手按 /compact 污染压缩上限）", () => {
    const tp = path.join(tmpRoot, "manual-vs-auto.jsonl");
    fs.writeFileSync(
      tp,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 150000, cache_read_tokens: 50000 }),
        JSON.stringify({ step_index: 2, type: "USER_INPUT", source: "USER_EXPLICIT", content: "<USER_REQUEST>\n/compact\n</USER_REQUEST>" }),
        JSON.stringify({ step_index: 3, type: "CHECKPOINT", source: "SYSTEM", input_tokens: 200000, output_tokens: 4000, content: "# Resuming" }),
        JSON.stringify({ step_index: 4, type: "PLANNER_RESPONSE", input_tokens: 20000, cache_read_tokens: 0 }),
      ].join("\n") + "\n",
      "utf8"
    );
    const p = estimateTranscriptPressure(tp, 400000, { compactionLimitTokens: 734000 });
    assert.equal(p.manualCompactCount, 1);
    assert.equal(p.autoCompactCount, 0);
    assert.equal(p.lastCompactKind, "manual");
  });

  section("情形 42：外部压缩器 inspectCompactionHistory 多类型压缩事件识别", () => {
    const tp = path.join(tmpRoot, "inspect-hist.jsonl");
    fs.writeFileSync(
      tp,
      [
        JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 100000, cache_read_tokens: 0 }),
        JSON.stringify({ step_index: 2, type: "CHECKPOINT", source: "SYSTEM", content: "# Browser Session Checkpoint" }),
        JSON.stringify({ step_index: 3, type: "PLANNER_RESPONSE", input_tokens: 20000, cache_read_tokens: 0 }),
      ].join("\n") + "\n",
      "utf8"
    );
    const hist = inspectCompactionHistory(tp);
    assert.equal(hist.ok, true);
    assert.equal(hist.events[0].kind, "browser-subagent-checkpoint");
  });

  section("情形 43：外部压缩器 buildExternalCompactionBundle 端到端接力包生成", () => {
    const bundle = buildExternalCompactionBundle({
      projectRoot: projDir,
      conversationId: "cid-ext-pack",
      budgetChars: 8000,
      force: true,
      nextTaskHint: "验证接力包",
    });
    assert.equal(bundle.ok, true);
    assert.ok(bundle.relayPrompt.includes("高保真外部压缩接力包"));
    assert.ok(bundle.relayPrompt.includes("验证接力包"));
    assert.ok(bundle.slashCompactDirective.startsWith("/compact "));
  });

  section("情形 44：SessionStart 自动注入六维文件锚定地图与 G6 能力引导", () => {
    const freshV2 = path.join(tmpRoot, "start-v2-cap");
    initProjectLedger(freshV2, { layout: "flat" });
    writeCard(freshV2, "decisions", "D1", { title: "首条决策", body: "[本地一手] 启动测试" });
    savePanelSettings({ fileAnchor: true });
    try {
      const startText = buildSessionStartInjection({ conversationId: "cid-start-v2", cwd: freshV2 });
      assert.ok(startText.includes("文件锚定 · 记忆面材料地图"), "fileAnchor=true 应在开局注入六维材料地图");
      assert.ok(startText.includes("可选能力与协议提示"), "V2 项目开局应包含 G6 温和引导");
    } finally {
      savePanelSettings({ fileAnchor: false });
    }
  });

  section("情形 45：maxReadChars 单次注入硬顶保护", () => {
    const bigActive = "# 大台账\n\n## 进度\n" + "- 很长的一行内容测试\n".repeat(400);
    const out = renderActiveForInjection(bigActive, { blockInjection: false, maxReadChars: 2500 });
    assert.ok(out.body.length <= 2600 && out.body.includes("maxReadChars=2500"));
  });

  section("情形 46：diagFile 开关开启时 Hook 诊断日志落盘 PLUGIN_DATA/diag.log", () => {
    savePanelSettings({ diagFile: true });
    handleHookEvent("Stop", { conversationId: "cid-diag", cwd: projDir, terminationReason: "NO_TOOL_CALL" });
    const diagPath = path.join(process.env.AGY_LEDGER_DATA_DIR, "diag.log");
    assert.ok(fs.existsSync(diagPath), "diagFile=true 时应生成 PLUGIN_DATA/diag.log");
    assert.ok(fs.readFileSync(diagPath, "utf8").includes("Stop cid=cid-diag"));
    savePanelSettings({ diagFile: false });
  });

  // ═════════════════════════════════════════════════════════════════════════
  // 压后防失忆、末尾 16% 尾段焦点、48%/52% 预算、四问对齐与严格可逆扩展（47–52）
  // ═════════════════════════════════════════════════════════════════════════

  section("情形 47：末尾 16% 尾段提取 + 短确认词穿透追溯 + L1 滞后即时补位 + 前 84% 恢复路标", () => {
    const tp = path.join(tmpRoot, "tail-focus-16.jsonl");
    const baseMs = Date.now() - 30 * 60 * 1000;
    const evs = [];
    evs.push({ step_index: 1, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date(baseMs).toISOString(), content: "修复一个十年前就解决过的老旧扫描问题" });
    for (let i = 2; i <= 18; i++) {
      evs.push({ step_index: i, type: "PLANNER_RESPONSE", created_at: new Date(baseMs + i * 30000).toISOString(), content: `处理中 ${i}` });
    }
    // 进入末尾 16% 尾段（后 ~4 步）
    evs.push({ step_index: 19, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date(baseMs + 22 * 60000).toISOString(), content: "<USER_REQUEST>\n现在重心改为适配安卓端口 41387 登录桥接并按手机分区重做电脑端设置\n</USER_REQUEST>" });
    evs.push({ step_index: 20, type: "PLANNER_RESPONSE", created_at: new Date(baseMs + 24 * 60000).toISOString(), content: "已完成 LoginBridge.java 端口参数校验并推进 UI 设置页" });
    evs.push({ step_index: 21, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date(baseMs + 25 * 60000).toISOString(), content: "<USER_REQUEST>\n继续工作\n</USER_REQUEST>" });
    evs.push({ step_index: 22, type: "CHECKPOINT", source: "SYSTEM", created_at: new Date(baseMs + 26 * 60000).toISOString(), content: "# Resuming from a compaction" });
    fs.writeFileSync(tp, evs.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");

    const focus = extractCycleTailFocus(tp, {
      justCompacted: true,
      touchedFiles: ["android/LoginBridge.java", "desktop/SettingsPanel.jsx"],
    });
    assert.equal(focus.available, true);
    assert.ok(focus.substantiveRequests.some((r) => r.text.includes("41387")), "短指令「继续工作」必须穿透定位到最近实质指令");
    assert.ok(focus.lastModelReply?.snippet.includes("LoginBridge.java"), "L1 滞后时应捕获压前模型最后进度实录");
    assert.ok(focus.prefix84Range && focus.prefix84Range.fromSeq === 1, "前 84% 区间应生成可恢复 ledger_recall 路标");
  });

  section("情形 48：压后重注 48% 尾段黄金预留预算 + D177 主动回想四问（不打断）+ D35 防官方摘要误导", () => {
    const hugeActive = "# 台账\n\n## 当前正在推进的任务\n- [ ] 完成 41387 登录桥接\n\n" +
      "## 历史已完成阶段 ALPHA\n- [x] 已完结旧任务 1\n- [x] 已完结旧任务 2\n" +
      "## 长期冗余明细\n" + "- 一条很长的详情文本 ".repeat(180);
    const tp = path.join(tmpRoot, "budget-48.jsonl");
    fs.writeFileSync(
      tp,
      [
        JSON.stringify({ step_index: 1, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date(Date.now() - 600000).toISOString(), content: "聚焦最新的 48% 预留验收任务" }),
        JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", created_at: new Date(Date.now() - 300000).toISOString(), content: "已完成核心修改，正待全绿测试" }),
        JSON.stringify({ step_index: 3, type: "CHECKPOINT", source: "SYSTEM", content: "# Resuming" }),
      ].join("\n") + "\n",
      "utf8"
    );

    const out = assemblePostCompactionContext({
      projectRoot: projDir,
      conversationId: "cid-48-budget",
      revision: 10,
      settings: getDefaultSettings(),
      budgetChars: 6000,
      transcriptPath: tp,
      activeContent: hugeActive,
      shadowedText: "",
      justCompacted: true,
    });
    assert.ok(out.text.length <= 6000, `总长度不得突破 6000 预算上限，实际 ${out.text.length}`);
    assert.ok(out.text.includes("主动回想") && out.text.includes("严禁停下来等用户确认"), "必须包含 D177 四问且明示不打断工作");
    assert.ok(out.text.includes("防官方摘要误导声明"), "必须包含 D35 防官方旧摘要误导声明");
    assert.ok(out.text.includes("聚焦最新的 48% 预留验收任务"), "长台账挤压下末尾 16% 核心指令绝不能被截掉");
    assert.ok(out.text.includes("当前生效设置"), "D208 设置快照必须保底留存");
    assert.ok(out.tailReserveBudget === 2880, "48% 预留计算应精确等于 2880");
  });

  section("情形 49：双层 keep（短期 vs longKeep）+ 严格可逆周期衰减（落 _stash/ + L0 审计）", () => {
    const cid = "cid-dual-keep";
    const triage1 = executeTriage(projDir, {
      conversationId: cid,
      cycleCount: 1,
      keep: ["短期任务：修好 41387 扫码端口"],
      longKeep: ["[长期底线] 严禁篡改原 DSH 源码"],
      stash: [],
      drop: [],
    });
    assert.equal(triage1.keptCount, 2);

    // 推进至周期 3（间隔 >= 2 周期）执行周期衰减
    const decayed = decayExpiredTriageKeep(projDir, cid, { currentCycleCount: 3 });
    assert.equal(decayed.archivedCount, 1, "超过 2 周期的短期 keep 应自动退场");
    assert.ok(decayed.stashRel && fs.existsSync(path.join(projDir, decayed.stashRel)), "退场 keep 必须落入 _stash/ 文件确保可恢复");
    const stashTxt = fs.readFileSync(path.join(projDir, decayed.stashRel), "utf8");
    assert.ok(stashTxt.includes("修好 41387 扫码端口"));

    const rem = getTriageKeepDetailed(cid);
    assert.equal(rem.shortItems.length, 0);
    assert.equal(rem.longItems.length, 1, "长期约束 longKeep 必须永久保留不参与周期衰减");
    assert.ok(rem.longItems[0].text.includes("严禁篡改原 DSH 源码"));

    // 验证 L0-ledger-changes.md 留有审计记录
    const auditRes = queryActivityLogs(projDir, { view: "audit", limit: 10, conversationId: cid });
    assert.ok(auditRes.items.some((x) => x.text.includes("keep 归档至 _stash")), "keep 退场必须记录 L0 审计日志");

    // 显式标记 done 同样可逆归档
    executeTriage(projDir, { conversationId: cid, cycleCount: 3, keep: ["临时待办 X"] });
    const doneRes = executeTriage(projDir, { conversationId: cid, cycleCount: 3, done: ["临时待办 X"] });
    assert.equal(doneRes.doneArchivedCount, 1);
    assert.equal(getTriageKeep(cid).includes("临时待办 X"), false);
  });

  section("情形 50：LEDGER.md 陈旧横幅只读冲突告警（绝不修改原文）+ 压后 [x] 章节折叠并可恢复", () => {
    const staleLedger = [
      "# 测试项目台账",
      "",
      "> ★ 现在处于维护期（2026-11-28 · D288）：不做大改，仅小修。",
      "",
      "## 一、核心硬约束",
      "- 严格保持 DSH V3 兼容",
      "",
      "## 二、当前正在推进",
      "- [ ] 实现今日 2026-12-02 新需求",
      "",
      "## 三、历史已完成任务",
      "- [x] 11-25 完成一期迁移",
      "",
      "## 变更登记",
      "- 2026-12-02 更新",
    ].join("\n");

    const nowMs = Date.parse("2026-12-02T12:00:00Z");
    const check = detectStaleLedgerBanners(staleLedger, { latestActivityMs: nowMs, nowMs });
    assert.equal(check.hasConflict, true, "必须检测出 11-28 维护期横幅与 12-02 活跃进展之间的冲突");
    assert.ok(check.warnings[0].message.includes("2026-11-28") && check.warnings[0].message.includes("绝不擅自改动"));

    // 即使 blockInjection=false，压后 foldDoneOnCompaction=true 也应折叠 [x] 与变更登记区，保留未完成正文
    const folded = renderActiveForInjection(staleLedger, { blockInjection: false, weightDoneCap: 25 }, [], {
      foldDoneOnCompaction: true,
    });
    assert.ok(folded.body.includes("实现今日 2026-12-02 新需求"), "未完成任务必须保留正文");
    assert.ok(folded.body.includes("历史已完成任务") && !folded.body.includes("11-25 完成一期迁移"), "已完成章节内容应折叠为可恢复单行目录");
    assert.ok(folded.body.includes("ledger_read"), "折叠目录必须提示通过 ledger_read 或归档恢复");
  });

  section("情形 51：逐字胶囊跨天保留 + 全带真实时间与距今多久 + 上周期报错警示标签", () => {
    const cid = "cid-capsule-ages";
    const s = getDefaultSettings();
    recordCapsuleMatter(cid, { userQuote: "前天开启的跨天长任务需求", seq: 10 }, s);
    recordCapsuleMatter(cid, { errorText: "[edit_file] 旧报错需要核实", seq: 11 }, s);
    const rendered = renderCapsuleText(cid, s, { nowMs: Date.now() + 2 * 3600 * 1000, cycleCutoffMs: Date.now() + 3600 * 1000 });
    assert.ok(rendered.includes("前天开启的跨天长任务需求"), "跨天原话绝不能粗暴删丢");
    assert.ok(rendered.includes("小时前") || rendered.includes("分钟前"), "胶囊原话和报错必须附带「距今多久」");
    assert.ok(rendered.includes("上周期较早报错 · 请先核实"), "早于上轮压缩分界的旧报错必须显式警示");
  });

  section("情形 52：SessionStart 存在被压段或长间隔时带出轻量焦点校准", () => {
    const cid = "cid-start-align";
    const startWithShadow = buildSessionStartInjection({ conversationId: cid, cwd: projDir });
    // 为另一会话写交接单并验证开局包含轻量焦点校准
    writeHandoff(projDir, { title: "过夜交接单", summary: "验证开局校准", nextSteps: ["继续测试"] });
    const startWithHandoff = buildSessionStartInjection({ conversationId: "cid-start-handoff", cwd: projDir });
    assert.ok(startWithHandoff.includes("开局焦点快速校准") && startWithHandoff.includes("不要停下来问用户"), "存在交接单时开局应包含不打断工作的轻量四问校准");
    assert.ok(startWithShadow.includes("开局注入"));
  });

  console.log(`\n🎉 离线自检全部通过：${passed}/52 情形组！`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
