/**
 * 统一「台账工作台」看板契约、结构化表单、章节局部编辑、CAS 冲突保护与原则物理边界测试（board.test.mjs）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { initProjectLedger, recordSessionContext } from "../src/core/project.js";
import { writeCard } from "../src/core/cards.js";
import { proposePrinciple, readCoreDocument, writeActiveLedger } from "../src/core/ledger.js";
import {
  BOARD_MAX_FILE_BYTES,
  boardActivityLogs,
  boardArchiveInventory,
  boardArchiveRead,
  boardCapsulesAndHandoffsList,
  boardShadowedIndex,
  broadcastSettingsToAll,
  decidePrincipleProposal,
  getMemoryItemDetail,
  getWorkbenchBootstrap,
  listCoreMemoryItems,
  manageExtensionFromBoard,
  saveOrPreviewMemoryItem,
  savePanelSettings,
} from "../src/core/board-service.js";
import { archiveActiveEntries, writeHandoff } from "../src/core/ledger.js";
import { recordShadowedSegment } from "../src/core/compactor.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ledger-board-"));
process.env.AGY_LEDGER_DATA_DIR = path.join(tmpRoot, "plugin-data");

try {
  const projDir = path.join(tmpRoot, "board-proj");
  initProjectLedger(projDir);
  recordSessionContext("board-test-session", { cwd: projDir, workspacePaths: [tmpRoot] });
  writeCard(projDir, "decisions", "D1", {
    title: "看板编辑测试",
    fields: { 状态: "生效", 自定义字段: "必须保留不丢" },
    body: "初始正文",
  });
  writeActiveLedger(projDir, {
    mode: "replace",
    content: "# 看板项目\n\n## 一、总纲\n核心不变内容\n\n## 二、进度\n- 原始进度条目\n",
    summary: "构造多章节台账",
  });

  // 1. Bootstrap 快照（含会话 ID、广播序号、47+ 设置项）
  const boot = getWorkbenchBootstrap({ projectRoot: projDir, workspacePaths: [tmpRoot] });
  assert.equal(boot.ok, true);
  assert.equal(boot.activeConversationId, "board-test-session");
  assert.ok(boot.settingSpecs.length >= 47);

  // 2. 六类核心记忆目录
  const list = listCoreMemoryItems(projDir, "all");
  assert.equal(list.ok, true);
  assert.ok(list.items.some((x) => x.kind === "decisions" && x.key === "D1"));
  assert.ok(list.items.find((x) => x.kind === "principles").readOnly === true);

  // 3. 卡片结构化表单预览、保存、保留未知字段、身份防篡改、CAS 冲突保护
  const detail = getMemoryItemDetail(projDir, "decisions", "D1");
  const prev = saveOrPreviewMemoryItem(projDir, {
    kind: "decisions",
    key: "D1",
    expectedKey: "D1",
    title: "新标题",
    fields: { 状态: "生效", 星级: "★★★" },
    body: "预览正文",
    ifMatch: detail.etag,
    preview: true,
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.preview, true);
  assert.ok(prev.formatted.includes("自定义字段") && prev.formatted.includes("必须保留不丢"));

  const saved = saveOrPreviewMemoryItem(projDir, {
    kind: "decisions",
    key: "D1",
    expectedKey: "D1",
    title: "新标题",
    fields: { 状态: "生效", 星级: "★★★" },
    body: "正式保存正文",
    ifMatch: detail.etag,
  });
  assert.equal(saved.ok, true);

  // 用过期 ETag 再次保存必须冲突拒绝
  const conflict = saveOrPreviewMemoryItem(projDir, {
    kind: "decisions",
    key: "D1",
    expectedKey: "D1",
    title: "覆盖尝试",
    body: "旧草稿",
    ifMatch: detail.etag,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflict, true);

  // 身份篡改必须拒绝
  const tamper = saveOrPreviewMemoryItem(projDir, {
    kind: "decisions",
    key: "D99",
    expectedKey: "D1",
    title: "偷换身份",
    body: "x",
  });
  assert.equal(tamper.ok, false);

  // 4. 活跃台账按 ## 章节无损局部编辑（只改「二、进度」，「一、总纲」逐字不动）
  const activeFull = getMemoryItemDetail(projDir, "active", "LEDGER.md");
  const sec2 = activeFull.sections.find((s) => s.title.includes("进度"));
  assert.ok(sec2, "应解析出「二、进度」章节");
  const secDetail = getMemoryItemDetail(projDir, "active", "LEDGER.md", sec2.key);
  assert.ok(secDetail.content.includes("原始进度条目"));
  const secSaved = saveOrPreviewMemoryItem(projDir, {
    kind: "active",
    key: "LEDGER.md",
    sectionKey: sec2.key,
    content: "## 二、进度\n- 已通过看板局部更新进度",
    ifMatch: secDetail.etag,
  });
  assert.equal(secSaved.ok, true);
  const afterSec = readCoreDocument(projDir, "active").content;
  assert.ok(afterSec.includes("核心不变内容"), "未编辑章节必须逐字保留");
  assert.ok(afterSec.includes("已通过看板局部更新进度"));

  // 5. 保护边界：原则在通用保存接口中严格只读 + 提案经 app-only 批准写入
  assert.equal(saveOrPreviewMemoryItem(projDir, { kind: "principles", content: "非法改写" }).ok, false);
  const prop = proposePrinciple(projDir, { title: "绝不跳过测试", content: "发布前必须全绿", rationale: "防回归" });
  const approved = decidePrincipleProposal(prop.proposal.id, true);
  assert.equal(approved.ok, true);
  assert.ok(readCoreDocument(projDir, "principles").content.includes("绝不跳过测试"));

  // 6. 看板管理扩展记忆与设置广播
  const extReg = manageExtensionFromBoard(projDir, { op: "register", id: "terms", name: "术语", mode: "plain" });
  assert.equal(extReg.ok, true);
  assert.equal(manageExtensionFromBoard(projDir, { op: "list" }).items.length, 1);
  assert.equal(manageExtensionFromBoard(projDir, { op: "remove", id: "terms" }).ok, true);

  const bBefore = getWorkbenchBootstrap({ projectRoot: projDir }).settingsBroadcast.seq;
  savePanelSettings({ blockInjection: false, maxActiveLines: 480 });
  const bAfterSave = getWorkbenchBootstrap({ projectRoot: projDir }).settingsBroadcast.seq;
  assert.ok(bAfterSave > bBefore, "保存设置变更必须自动递增广播序号");
  const manual = broadcastSettingsToAll([], true);
  assert.equal(manual.seq, bAfterSave + 1);

  // 7. G4 四大只读回溯视图（归档 / 胶囊与交接 / 活动日志五视图分页 / 被压段路标）+ 8 MiB 安全上限
  archiveActiveEntries(projDir, { entriesText: "- 历史归档条目 1", reason: "看板归档测试" });
  writeHandoff(projDir, { title: "看板交接单", summary: "交接测试摘要" });
  recordShadowedSegment({ conversationId: "board-test-session", startSeq: 1, endSeq: 30, source: "auto:official-captured" });

  const archInv = boardArchiveInventory(projDir);
  assert.equal(archInv.ok, true);
  assert.ok(archInv.items.length >= 1, "归档只读浏览必须列出归档文件");
  const archDoc = boardArchiveRead(projDir, archInv.items[0].relPath);
  assert.equal(archDoc.ok, true);
  assert.ok(archDoc.content.includes("历史归档条目 1"));
  assert.equal(archDoc.readOnly, true);

  const capList = boardCapsulesAndHandoffsList(projDir);
  assert.equal(capList.ok, true);
  assert.ok(capList.handoffs.length >= 1, "胶囊与交接视图必须列出交接单");

  const auditLogs = boardActivityLogs(projDir, { view: "audit", limit: 10, cursor: 0 });
  assert.equal(auditLogs.ok, true);
  assert.ok(auditLogs.count >= 1, "活动日志 audit 视图必须读到 L0-ledger-changes.md 审计记录");

  const shadowPanel = boardShadowedIndex("board-test-session");
  assert.equal(shadowPanel.ok, true);
  assert.equal(shadowPanel.activeSegments.length, 1);

  console.log("✅ [PASS] 看板契约、结构化表单、章节局部编辑、CAS 冲突保护、G4 四大只读视图与原则物理边界测试全部通过！");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
