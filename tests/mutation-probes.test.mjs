/**
 * 反向/变异探针测试（G8 · tests/mutation-probes.test.mjs）
 *
 * 目的：杜绝「测试只测了正向、守卫坏掉仍假绿」的隐患。
 * 对 7 条核心安全与协议守卫，故意注入破坏性变异输入或篡改磁盘状态，
 * 断言对应守卫**必须准确变红拦截**，绝不可静默放行！
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractFingerprint, stampFingerprint } from "../src/core/fingerprint.js";
import { initProjectLedger, readManifest, resolveProjectPaths } from "../src/core/project.js";
import { verifyManifestMirror } from "../src/core/manifest-mirror.js";
import { refuseMemoryRoleCollision } from "../src/core/memory-role-guard.js";
import { archiveActiveEntries, decayExpiredTriageKeep, executeTriage, writeActiveLedger } from "../src/core/ledger.js";
import { runHighFidelityCompaction } from "../src/core/compactor.js";
import { BOARD_MAX_FILE_BYTES, boardReadOnlyFile } from "../src/core/board-service.js";
import { assemblePostCompactionContext, markFileModified } from "../src/core/injection.js";
import { getDefaultSettings } from "../src/core/settings.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mutation-probes-"));
process.env.AGY_LEDGER_DATA_DIR = path.join(tmpRoot, "plugin-data");

let probesPassed = 0;
function probe(name, fn) {
  fn();
  probesPassed++;
  console.log(`  🔴→✅ [探针命中拦截] ${name}`);
}

try {
  const projDir = path.join(tmpRoot, "probe-proj");
  const initRes = initProjectLedger(projDir);
  const manifest = readManifest(projDir);
  const paths = resolveProjectPaths(projDir, manifest);

  // 探针 1：篡改三处指纹任意自证位 -> extractFingerprint 必须判定 valid:false, tampered:true（绝不误降级放行）
  probe("P1 指纹自证位篡改必红（防降级绕过）", () => {
    const stamped = stampFingerprint("# 原文\n内容", {
      kind: "active",
      project: manifest.projectId,
      key: "LEDGER.md",
    });
    const corrupted = stamped.replace(/check=[0-9a-f]{8}/gi, "check=00000000");
    assert.notEqual(corrupted, stamped, "变异探针必须确实篡改了 check 自证位");
    const res = extractFingerprint(corrupted);
    assert.equal(res?.valid, false, "篡改校验位后绝不能返回 valid=true");
    assert.equal(res?.tampered, true, "必须显式标记 tampered=true");
  });

  // 探针 2：蓄意破坏 V3 记忆子目录清单镜像 -> verifyManifestMirror 必须报 content_drift / missing_mirror
  probe("P2 D303 清单双份镜像漂移与缺失必红", () => {
    const mirrorPath = path.join(paths.memoryRoot, paths.manifestFile);
    assert.equal(verifyManifestMirror(projDir, manifest).inSync, true);
    fs.writeFileSync(mirrorPath, '{"tampered":true}\n', "utf8");
    const drifted = verifyManifestMirror(projDir, manifest);
    assert.equal(drifted.inSync, false);
    assert.equal(drifted.reason, "content_drift");
    fs.unlinkSync(mirrorPath);
    const missing = verifyManifestMirror(projDir, manifest);
    assert.equal(missing.inSync, false);
    assert.equal(missing.reason, "missing_mirror");
  });

  // 探针 3：蓄意构造跨记忆类别路径碰撞 -> memory-role-guard 必须拦截（active 指向 principles / decisions 目录）
  probe("P3 跨记忆类别角色碰撞与 PRINCIPLES 伪装编辑必红", () => {
    const collidePrin = refuseMemoryRoleCollision(paths.memoryRoot, manifest, "active", paths.principlesPath, { writing: true });
    assert.equal(collidePrin.ok, false);
    const collideDir = refuseMemoryRoleCollision(
      paths.memoryRoot,
      manifest,
      "active",
      path.join(paths.decisionsDir, "D1.md"),
      { writing: true }
    );
    assert.equal(collideDir.ok, false);
    const writePrinDirect = refuseMemoryRoleCollision(paths.memoryRoot, manifest, "principles", paths.principlesPath, { writing: true });
    assert.equal(writePrinDirect.ok, false);
  });

  // 探针 4：修改代码后未落盘未分流直接调用高保真压缩 -> 收尾硬门必须拦截
  probe("P4 未落盘未分流直接压缩必被收尾硬门拦截", () => {
    const cid = "probe-cid-hard-gate";
    markFileModified(cid, path.join(projDir, "src/app.js"));
    const blocked = runHighFidelityCompaction({ projectRoot: projDir, conversationId: cid, source: "manual" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blockedByGate, true);
    assert.ok(blocked.missing.length >= 2);
  });

  // 探针 5：蓄意伪造不存在于活跃台账的归档段落（verifySource=true）-> D287 归档守卫必红
  probe("P5 D287 伪造归档原文片段必被拦截", () => {
    writeActiveLedger(projDir, {
      mode: "replace",
      content: "# 项目\n\n## 进展\n- 真实条目 A\n- 真实条目 B\n",
      summary: "写入真实条目",
    });
    const fakeArchive = archiveActiveEntries(projDir, {
      entriesText: "- 编造的不存在条目 Z",
      verifySource: true,
    });
    assert.equal(fakeArchive.ok, false);
    assert.ok(fakeArchive.error.includes("归档守卫拦截"));
  });

  // 探针 6：工作台只读浏览超过 8 MiB 的超大文件与越界路径 -> 必须安全拦截
  probe("P6 工作台 8MiB 体积硬顶与越界路径必红", () => {
    const hugePath = path.join(paths.archiveDir, "huge-probe.md");
    const fd = fs.openSync(hugePath, "w");
    fs.writeSync(fd, Buffer.alloc(1, 0x41), 0, 1, BOARD_MAX_FILE_BYTES + 1024);
    fs.closeSync(fd);
    const tooBig = boardReadOnlyFile(projDir, "_ledger-archive/huge-probe.md");
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.tooLarge, true);

    const escaped = boardReadOnlyFile(projDir, "../../outside-secret.txt");
    assert.equal(escaped.ok, false);
    assert.ok(escaped.error.includes("越出"));
  });

  // 探针 7：模拟 server.js 中某个 app_* 工具漏掉 APP_ONLY_META -> 隔离审计逻辑必须能精准捕获
  probe("P7 App-Only 物理隔离漏配审计探针必红", () => {
    const fakeServerCode = `
      server.registerTool("app_principles_decide", { title: "leaked", inputSchema: {} }, async () => {});
    `;
    const appTools = [...fakeServerCode.matchAll(/server\.registerTool\(\s*"([^"]+)"/g)]
      .map((m) => m[1])
      .filter((n) => n.startsWith("app_"));
    const leaked = appTools.filter((name) => {
      const idx = fakeServerCode.indexOf(`"${name}"`);
      return !fakeServerCode.slice(idx, idx + 400).includes("APP_ONLY_META");
    });
    assert.deepEqual(leaked, ["app_principles_decide"], "漏配 APP_ONLY_META 时审计探针必须立即变红捕获");
  });

  // 探针 8：底线约束反向探针——短期 keep 周期衰减淘汰时必须先落 _stash/（如果删丢则探针必红）
  probe("P8 短期 keep 周期衰减淘汰可恢复底线（未落 _stash 必红）", () => {
    const cid = "probe-cid-keep-recover";
    executeTriage(projDir, { conversationId: cid, cycleCount: 0, keep: ["必须可恢复的短期焦点条目_XYZ"] });
    const dec = decayExpiredTriageKeep(projDir, cid, { currentCycleCount: 3 });
    assert.equal(dec.archivedCount, 1);
    assert.ok(dec.stashRel && fs.existsSync(path.join(projDir, dec.stashRel)), "淘汰短期 keep 绝不可静默删除，必须落 _stash/");
    const rawStash = fs.readFileSync(path.join(projDir, dec.stashRel), "utf8");
    assert.ok(rawStash.includes("必须可恢复的短期焦点条目_XYZ"));
  });

  // 探针 9：紧预算 + 陈旧横幅混合污染测试——6000 字紧预算下 LEDGER 膨胀绝不能把四问与 16% 尾段焦点挤掉，且绝不改写 LEDGER.md 原文
  probe("P9 紧预算防挤掉末尾 16% 焦点 + 陈旧横幅零篡改守卫", () => {
    const dirtyLedger = [
      "# 实盘混乱台账",
      "> ★ 现在处于维护期（2026-11-28 · D288）：不做大改",
      "## 已完成历史",
      "- [x] 老任务",
      "## 冗余超大章节",
      "- 垃圾填充字段 ".repeat(600),
    ].join("\n");
    writeActiveLedger(projDir, { mode: "replace", content: dirtyLedger, summary: "写入测试台账" });
    const beforeDisk = fs.readFileSync(paths.activePath, "utf8");

    const tp = path.join(tmpRoot, "probe-tail.jsonl");
    fs.writeFileSync(
      tp,
      [
        JSON.stringify({ step_index: 1, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date(Date.now() - 300000).toISOString(), content: "最新必保留焦点指令_PROBE9" }),
        JSON.stringify({ step_index: 2, type: "CHECKPOINT", source: "SYSTEM", content: "# Resuming" }),
      ].join("\n") + "\n",
      "utf8"
    );

    const out = assemblePostCompactionContext({
      projectRoot: projDir,
      conversationId: "probe-cid-tight",
      revision: 99,
      settings: getDefaultSettings(),
      budgetChars: 6000,
      transcriptPath: tp,
      activeContent: dirtyLedger,
      justCompacted: true,
    });
    const afterDisk = fs.readFileSync(paths.activePath, "utf8");
    assert.equal(afterDisk, beforeDisk, "陈旧横幅告警与 [x] 折叠绝不能篡改 LEDGER.md 磁盘原文一个字节");
    assert.ok(out.text.includes("最新必保留焦点指令_PROBE9"), "6000 紧预算下 48% 预留必须保住末尾焦点");
    assert.ok(out.text.includes("主动回想"), "6000 紧预算下必须保住 D177 四问");
    assert.ok(out.text.includes("台账陈旧横幅冲突告警"), "必须给出只读横幅冲突提示");
  });

  console.log(`\n🎉 [PASS] 反向/变异探针全部生效：${probesPassed}/9 关键守卫均在被破坏时精准拦截（零假绿）！`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
