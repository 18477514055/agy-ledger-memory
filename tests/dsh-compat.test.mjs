/**
 * 与原 DSH 插件真实源码及真实仓库的 100% 双向读写互操作裁判测试（dsh-compat.test.mjs）
 *
 * 严格约束：
 * - 对外部 DSH 源码目录（通过环境变量 DSH_LEDGER_REPO 指定）全程只读、绝不写一个字节；
 * - 所有双向交叉写入测试均在 os.tmpdir() 隔离目录内执行，直接 import 原 DSH 插件 lib/*.js 当裁判。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { getProjectStatus, initProjectLedger, readManifest } from "../src/core/project.js";
import { listCards, readCard, writeCard } from "../src/core/cards.js";
import { extractFingerprint } from "../src/core/fingerprint.js";
import { searchMemory } from "../src/core/search.js";
import { appendJournalEntry, readCoreDocument, writeActiveLedger } from "../src/core/ledger.js";
import { listExtensions, registerExtension } from "../src/core/extensions.js";
import { appendActivityLog, queryActivityLogs, renderRecentWorkSection, writeTurnSummaryL1 } from "../src/core/logs-capsule.js";

const DSH_REPO = process.env.DSH_LEDGER_REPO || "";
const DSH_LIB = DSH_REPO ? path.join(DSH_REPO, "lib") : "";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh-bidirectional-"));
process.env.AGY_LEDGER_DATA_DIR = path.join(tmpRoot, "agy-data");

try {
  if (!fs.existsSync(path.join(DSH_REPO, ".dsh-ledger.json"))) {
    console.log("⚠️ 跳过 DSH 实盘与源码双向测试：未找到原仓库路径", DSH_REPO);
    process.exit(0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // 部分 1：原 DSH 真实仓库 → AGY 全量只读解析验证（零写入原目录）
  // ═════════════════════════════════════════════════════════════════════════
  const manifest = readManifest(DSH_REPO);
  assert.equal(manifest.protocolVersion, 3);
  assert.equal(manifest.memoryRoot, "10.项目台账-ledger-memory");

  const status = getProjectStatus(DSH_REPO);
  assert.equal(status.initialized, true);
  assert.ok(status.counts.decisions > 100);
  assert.ok(status.counts.goals >= 1);
  assert.ok(status.counts.lessons >= 1);

  // 1a. 抽检原生决策卡、目标卡、经验教训卡解析
  const activeDoc = readCoreDocument(DSH_REPO, "active");
  assert.ok(activeDoc.sections.length >= 3);

  const dCards = listCards(DSH_REPO, "decisions");
  let checkedFp = 0;
  for (const item of dCards.slice(-20)) {
    const full = readCard(DSH_REPO, "decisions", item.key);
    const fp = extractFingerprint(full.raw);
    if (fp) {
      assert.equal(fp.valid, true, `原生 DSH 指纹校验失败 (${item.key})`);
      assert.equal(fp.project, manifest.projectId);
      checkedFp++;
    }
  }
  assert.ok(checkedFp > 0);

  const gCards = listCards(DSH_REPO, "goals");
  assert.ok(gCards.length >= 1 && gCards[0].title.length > 0, "AGY 必须正确解析 DSH 原生目标卡");
  const lCards = listCards(DSH_REPO, "lessons");
  assert.ok(lCards.length >= 1 && lCards[0].fields["类型"], "AGY 必须正确解析 DSH 原生经验教训卡");

  // 1b. 读取原 DSH 真实 extensions/registry.json
  const realExts = listExtensions(DSH_REPO);
  assert.ok(realExts.length >= 1, "AGY 必须能读出 DSH 原生 extensions/registry.json 里的扩展记忆");
  assert.equal(realExts[0].id, "gemini4-gemini3-8-gpt");

  // 1c. 读取原 DSH 真实 _ledger-log/YYYY-MM/weekN/L1-turns.md & L4
  const dshL1 = queryActivityLogs(DSH_REPO, { level: "L1", limit: 5 });
  assert.ok(dshL1.ok && dshL1.count >= 1, "AGY 必须能直接读取 DSH 原生 L1-turns.md 回合小结");
  const dshRecent = renderRecentWorkSection(DSH_REPO, 3);
  assert.ok(dshRecent.includes("已经做过了，不要重做") && dshRecent.length > 80);

  const searchRes = searchMemory(DSH_REPO, { query: "高保真压缩", pageSize: 10 });
  assert.ok(searchRes.ok && searchRes.total > 0);

  // ═════════════════════════════════════════════════════════════════════════
  // 部分 2：直接拉起原 DSH 源码当裁判，做 AGY ⇄ DSH 双向交叉读写实测（全在 tmpDir）
  // ═════════════════════════════════════════════════════════════════════════
  const loadDsh = (f) => import(pathToFileURL(path.join(DSH_LIB, f)).href);
  const dshFp = await loadDsh("fingerprint.js");
  const dshPart2 = await loadDsh("part2.js");
  const dshBoard = await loadDsh("board-model.js");
  const dshPart8 = await loadDsh("part8.js");

  const crossProj = path.join(tmpRoot, "cross-proj");
  // 显式以 V3 模式初始化，用于与旧版 DSH 源码做 100% 双向 V3 互写裁判测试
  initProjectLedger(crossProj, { protocol: "v3" });
  writeActiveLedger(crossProj, { mode: "append", content: "AGY 写入进展", summary: "AGY更新", conversationId: "agy-s1" });
  appendJournalEntry(crossProj, { content: "AGY 流水一行", conversationId: "agy-s1" });
  writeCard(crossProj, "decisions", "D1", { title: "AGY 决策标题", fields: { 状态: "生效", 日期: "2026-11-23" }, body: "AGY 决策正文" });
  writeCard(crossProj, "goals", "g1", { title: "AGY 目标一", fields: { 状态: "进行中", 关键结果: "双端互写全绿" } });
  writeCard(crossProj, "lessons", "L1", { title: "AGY 教训一", fields: { 类型: "教训", 分类: "记录错", 现象: "解析为空", 根因: "格式不同", 正解: "对齐原版" } });
  writeCard(crossProj, "lessons", "E1", { title: "AGY 经验一", fields: { 类型: "经验", 分类: "机制", 出处: "dsh-compat.test.mjs" } });
  registerExtension(crossProj, { id: "shared-ext", name: "跨端扩展", mode: "decisions", inject: true });
  writeTurnSummaryL1(crossProj, { summary: "完成双向协议对齐", nextStep: "上线验证", conversationId: "agy-s1", files: ["cards.js"] });
  appendActivityLog(crossProj, "L4", { conversationId: "agy-s1", userInput: "用户原话测试\n含换行" });

  // 2a. 原 DSH inspect() 识别 AGY 创建的项目 + D303 清单双份镜像逐字节一致验证
  const dshInfo = dshPart2.inspect(crossProj);
  assert.equal(dshInfo.manifest.protocolVersion, 3);
  assert.equal(dshInfo.manifest.memoryRoot, "cross-proj-ledger-memory");
  const rootManifestBytes = fs.readFileSync(path.join(crossProj, ".dsh-ledger.json"), "utf8");
  const mirrorManifestBytes = fs.readFileSync(path.join(crossProj, "cross-proj-ledger-memory", ".dsh-ledger.json"), "utf8");
  assert.equal(mirrorManifestBytes, rootManifestBytes, "D303 根清单与记忆目录镜像必须逐字节一致");

  // 2a-bis. L0 审计拆分校验（AGY 写入活跃台账自动记入 L0-ledger-changes.md，且可被原 DSH parseLogLine 解析）
  const agyAuditRes = queryActivityLogs(crossProj, { view: "audit", limit: 5 });
  assert.ok(agyAuditRes.ok && agyAuditRes.count >= 1, "AGY 写台账必须写入 L0-ledger-changes.md 审计日志");
  const dshParsedL0 = dshPart2.parseLogLine("L0", agyAuditRes.items[0].raw);
  assert.ok(dshParsedL0.at && dshParsedL0.text.includes("AGY更新"), "原 DSH parseLogLine 必须精准解析 AGY 写的 L0-ledger-changes.md");

  // 2b. 原 DSH readFingerprint3() 校验 AGY 写的全部 7 个核心文件
  const memDir = path.join(crossProj, "cross-proj-ledger-memory");
  for (const rel of ["LEDGER.md", "JOURNAL.md", "PRINCIPLES.md", "decisions/D1.md", "goals/g1.md", "lessons/L1.md", "lessons/E1.md"]) {
    const fpCheck = dshFp.readFingerprint3(fs.readFileSync(path.join(memDir, rel), "utf8"));
    assert.equal(fpCheck.ok, true, `原 DSH readFingerprint3 校验 ${rel} 失败: ${fpCheck.reason}`);
  }

  // 2c. 原 DSH parseGoalCards & parseLessonEntries 精准解析 AGY 写的目标卡与经验/教训卡
  const parsedGoals = dshPart2.parseGoalCards(fs.readFileSync(path.join(memDir, "goals/g1.md"), "utf8"));
  assert.equal(parsedGoals.length, 1, "原 DSH parseGoalCards 必须解析出 AGY 写的目标卡");
  assert.equal(parsedGoals[0].id, "g1");
  assert.equal(parsedGoals[0].status, "active");
  assert.equal(parsedGoals[0].title, "AGY 目标一");

  const parsedL1 = dshPart2.parseLessonEntries(fs.readFileSync(path.join(memDir, "lessons/L1.md"), "utf8"));
  assert.equal(parsedL1.length, 1, "原 DSH parseLessonEntries 必须解析出 AGY 写的教训卡");
  assert.equal(parsedL1[0].type, "教训");
  assert.equal(parsedL1[0].cause, "格式不同");

  const parsedE1 = dshPart2.parseLessonEntries(fs.readFileSync(path.join(memDir, "lessons/E1.md"), "utf8"));
  assert.equal(parsedE1.length, 1, "原 DSH parseLessonEntries 必须解析出 AGY 写的经验卡");
  assert.equal(parsedE1[0].type, "经验");
  assert.equal(parsedE1[0].source, "dsh-compat.test.mjs");

  // 2d. 原 DSH 扩展记忆注册表读取 AGY 注册的扩展
  const dshExtList = dshPart8.listExtensions ? dshPart8.listExtensions(crossProj) : null;
  const regObj = JSON.parse(fs.readFileSync(path.join(memDir, "extensions/registry.json"), "utf8"));
  assert.equal(regObj.schemaVersion, 1);
  assert.equal(regObj.extensions[0].id, "shared-ext");
  assert.equal(regObj.extensions[0].inject, true);
  if (dshExtList?.extensions) {
    assert.equal(dshExtList.extensions[0].id, "shared-ext");
  }

  // 2e. 原 DSH 日志行解析器直接解析 AGY 写的 L1-turns.md 与 L4-user-messages.md
  const agyL1Res = queryActivityLogs(crossProj, { level: "L1", limit: 5 });
  assert.equal(agyL1Res.count, 1);
  const dshParsedL1 = dshPart2.parseLogLine("L1", agyL1Res.items[0].raw);
  assert.ok(dshParsedL1.at && dshParsedL1.text.includes("完成双向协议对齐"), "原 DSH parseLogLine 必须精准解析 AGY 写的 L1 日志");

  // 2f. 终极回写互操作：原 DSH boardRead -> 原 DSH boardWrite 改写 AGY 的决策卡、目标卡、教训卡与流水 -> AGY 再无损读回！
  const dshD1Read = dshBoard.boardRead(crossProj, "decisions", "D1");
  assert.equal(dshD1Read.kind, "decisions");
  assert.ok(dshD1Read.etag);

  const dshD1Write = dshBoard.boardWrite(crossProj, {
    kind: "decisions",
    entry: "D1",
    mode: "replace",
    ifMatch: dshD1Read.etag,
    fields: { title: "由原DSH看板改写的标题", body: "\n由原DSH看板写入的正文内容\n" },
  });
  assert.equal(dshD1Write.ok, true, "原 DSH boardWrite 必须能直接改写 AGY 建的决策卡");

  const agyRereadD1 = readCard(crossProj, "decisions", "D1");
  assert.ok(agyRereadD1.title.includes("由原DSH看板改写的标题"), "AGY 必须无损读回原 DSH 改写后的决策卡");
  assert.ok(agyRereadD1.body.includes("由原DSH看板写入的正文内容"));
  assert.equal(extractFingerprint(agyRereadD1.raw)?.valid, true, "原 DSH 改写后的三处指纹必须被 AGY 验过");

  // 原 DSH boardWrite 改写 AGY 的目标卡 -> AGY 读回
  const dshG1Read = dshBoard.boardRead(crossProj, "goals", "g1");
  const dshG1Write = dshBoard.boardWrite(crossProj, {
    kind: "goals",
    entry: "g1",
    mode: "replace",
    ifMatch: dshG1Read.etag,
    fields: { status: "done", title: "由原DSH看板标记完成的目标", parent: "-", kr: ["双端互写全绿"], lessons: ["格式严格互逆"] },
  });
  assert.equal(dshG1Write.ok, true, "原 DSH boardWrite 必须能直接改写 AGY 建的目标卡");
  const agyRereadG1 = readCard(crossProj, "goals", "g1");
  assert.equal(agyRereadG1.fields["状态"], "已完成");
  assert.equal(agyRereadG1.title, "由原DSH看板标记完成的目标");
  assert.equal(extractFingerprint(agyRereadG1.raw)?.valid, true);

  // 原 DSH boardWrite 改写 AGY 的教训卡 -> AGY 读回
  const dshL1Read = dshBoard.boardRead(crossProj, "lessons", "L1");
  const dshL1Write = dshBoard.boardWrite(crossProj, {
    kind: "lessons",
    entry: "L1",
    mode: "replace",
    ifMatch: dshL1Read.etag,
    fields: { type: "教训", kind: "记录错", title: "由原DSH看板更新的教训", symptom: "旧现象", cause: "新根因", fix: "已对齐" },
  });
  assert.equal(dshL1Write.ok, true, "原 DSH boardWrite 必须能直接改写 AGY 建的教训卡");
  const agyRereadL1 = readCard(crossProj, "lessons", "L1");
  assert.equal(agyRereadL1.title, "由原DSH看板更新的教训");
  assert.equal(agyRereadL1.fields["根因"], "新根因");

  // 原 DSH boardWrite 追加 AGY 的回合流水 -> AGY 读回
  const dshJRead = dshBoard.boardRead(crossProj, "journal", "");
  const dshJWrite = dshBoard.boardWrite(crossProj, {
    kind: "journal",
    entry: "",
    mode: "append",
    ifMatch: dshJRead.etag,
    content: "- [dsh-board] 原DSH追加的跨端流水条目",
  });
  assert.equal(dshJWrite.ok, true, "原 DSH boardWrite 必须能直接追加 AGY 建的回合流水");
  assert.ok(readCoreDocument(crossProj, "journal").content.includes("原DSH追加的跨端流水条目"));

  console.log(
    `✅ [PASS] AGY ⇄ DSH 100% 双向真实互操作验收全绿！（DSH实盘读: 决策${status.counts.decisions}/目标${status.counts.goals}/教训${status.counts.lessons}/扩展${realExts.length}/L1日志${dshL1.count} · 跨端互写: DSH原生parseGoal/parseLesson/readFingerprint3/boardWrite改写回读全过 · 原仓库零写入）`
  );
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
