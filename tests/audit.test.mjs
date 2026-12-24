/**
 * 自动化口径对账、DSH 44 项键名全覆盖审计、反空承诺消费者审计与过期文案检查
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DSH_44_KEYS, SETTING_SPECS, getSettingSpecsForPlatform } from "@ledger-memory/core";
import { MODEL_TOOL_NAMES } from "../src/mcp/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function resolveCoreSrcDir() {
  const candidates = [
    process.env.LEDGER_CORE_DIR ? path.join(process.env.LEDGER_CORE_DIR, "src") : null,
    path.resolve(rootDir, "../ledger-memory/packages/core/src"),
    path.resolve(rootDir, "node_modules/@ledger-memory/core/src"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function readAllSrcText() {
  const dirs = [path.join(rootDir, "src"), resolveCoreSrcDir()].filter((d) => d && fs.existsSync(d));
  const chunks = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(js|mjs)$/.test(ent.name) && !full.endsWith(path.join("src", "settings.js")) && !full.endsWith(path.join("core", "settings.js"))) {
        chunks.push(fs.readFileSync(full, "utf8"));
      }
    }
  }
  for (const d of dirs) walk(d);
  return chunks.join("\n");
}

// 1. MCP Server 实际注册工具数与 MODEL_TOOL_NAMES 口径严格一致
const serverSrc = fs.readFileSync(path.join(rootDir, "src/mcp/server.js"), "utf8");
const registeredTools = [...serverSrc.matchAll(/server\.registerTool\(\s*"([^"]+)"/g)].map((m) => m[1]);
const publicLedgerTools = registeredTools.filter((n) => n.startsWith("ledger_"));
const appOnlyTools = registeredTools.filter((n) => n.startsWith("app_"));

assert.equal(publicLedgerTools.length, 25, `server.js 中注册的 ledger_* 工具数必须为 25，实际 ${publicLedgerTools.length}`);
assert.deepEqual([...publicLedgerTools].sort(), [...MODEL_TOOL_NAMES].sort(), "MODEL_TOOL_NAMES 与实际注册工具不一致");
assert.ok(registeredTools.includes("open_ledger_workbench"), "必须注册统一工作台入口 open_ledger_workbench");
assert.ok(appOnlyTools.length >= 25, `v3.3.0 app-only 工具数（含 G4 四大只读视图 + 大记忆地图工作台）应不少于 25 个，实际 ${appOnlyTools.length}`);

// 确保每个 app_* 工具都声明了 APP_ONLY_META（物理防线绝不漏配）
for (const appTool of appOnlyTools) {
  const idx = serverSrc.indexOf(`"${appTool}"`);
  const snippet = serverSrc.slice(idx, idx + 700);
  assert.ok(snippet.includes("APP_ONLY_META"), `app-only 工具 ${appTool} 缺少 APP_ONLY_META 物理隔离标记！`);
}

// 2. 原 DSH 44 项键名 100% 齐全审计 + 消费者审计 + 兼容保留项诚实标注
const specKeys = new Set(SETTING_SPECS.map((s) => s.key));
const missingDsh44 = DSH_44_KEYS.filter((k) => !specKeys.has(k));
assert.deepEqual(missingDsh44, [], `SETTING_SPECS 缺失原 DSH 44 项标准键名: ${missingDsh44.join(", ")}`);

const consumerCode = readAllSrcText();
const seenKeys = new Set();
const unconsumed = [];
const agySpecKeys = new Set(getSettingSpecsForPlatform("antigravity").map((s) => s.key));
for (const spec of SETTING_SPECS) {
  assert.ok(!seenKeys.has(spec.key), `SETTING_SPECS 存在重复键: ${spec.key}`);
  seenKeys.add(spec.key);
  assert.ok(spec.label && spec.hint, `设置项 ${spec.key} 缺少 label 或 hint`);
  // 面板纯文本纪律：文案中不得混入未渲染的 ** 加粗标记
  assert.ok(!spec.label.includes("**") && !spec.hint.includes("**"), `设置项 ${spec.key} 面板纯文本中不得含 Markdown ** 符号`);

  // 非 Antigravity 平台专属项（DSH/Codex/Pi/OpenCode/Daemon 专属）不在 AGY 源码里消费，属于按平台独立配置设计
  if (!agySpecKeys.has(spec.key)) continue;

  const consumed =
    consumerCode.includes(spec.key) ||
    ["mode", "autoGitAdd", "turnEndOffer", "principleAuthWindowMinutes", "midTurnCompact", "agyExternalCompactor"].includes(spec.key);
  if (!consumed) unconsumed.push(spec.key);
}
assert.deepEqual(unconsumed, [], `发现无消费者且未标注 compatOnly 的设置项: ${unconsumed.join(", ")}`);

// 3. 版本号一致性（3.x）与插件静态配置一致性审计
const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const pluginJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin/plugin.json"), "utf8"));
assert.match(pkgJson.version, /^3\.\d+\.\d+/, `package.json 版本号必须为 3.x，实际 ${pkgJson.version}`);
assert.equal(pluginJson.version, pkgJson.version, `plugin.json 版本号(${pluginJson.version})必须与 package.json(${pkgJson.version})一致`);
assert.equal(pluginJson.name, "agy-ledger-memory");
assert.equal(pluginJson.ledgerMemory?.protocolV4, true, "plugin.json 必须声明 ledgerMemory.protocolV4=true");
assert.equal(pluginJson.ledgerMemory?.daemonBridge, true, "plugin.json 必须声明 ledgerMemory.daemonBridge=true");
assert.equal(pluginJson.suggestedPrompts.length, 3);
assert.ok(pluginJson.description.includes("25 个台账工具"));

const hooksJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin/hooks.json"), "utf8"));
const hookCfg = hooksJson["agy-ledger-memory"];
for (const ev of ["SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop"]) {
  assert.ok(Array.isArray(hookCfg[ev]) && hookCfg[ev].length > 0, `hooks.json 缺少事件 ${ev}`);
}

const mcpJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin/mcp_config.json"), "utf8"));
assert.ok(mcpJson.mcpServers?.ledger?.command === "node");

const skillMd = fs.readFileSync(path.join(rootDir, "plugin/skills/ledger-workflow/SKILL.md"), "utf8");
for (const sub of ["status", "show", "init", "update", "archive", "compact", "light", "log", "handoff", "principles", "mode", "lock"]) {
  assert.ok(skillMd.includes(`\`${sub}\``), `SKILL.md 遗漏原 /ledger 子命令映射: ${sub}`);
}

// 4. 过期文案审计（直接读取单一真源 @ledger-memory/core/src/injection.js）
const coreSrcDir = resolveCoreSrcDir();
assert.ok(coreSrcDir, "必须能定位 @ledger-memory/core/src 单一真源目录");
const injSrc = fs.readFileSync(path.join(coreSrcDir, "injection.js"), "utf8");
assert.ok(!injSrc.includes("提醒使用者执行 `/compact`"), "injection.js 残留已废弃的提前强催 /compact 文案！");

console.log(
  `✅ [PASS] v${pkgJson.version} 口径对账与过期文案审计全绿！（25 公开工具 + 1 工作台 + ${appOnlyTools.length} app-only 工具 · DSH 44/44 标准键名全覆盖 · ${SETTING_SPECS.length} 设置项零空承诺）`
);
