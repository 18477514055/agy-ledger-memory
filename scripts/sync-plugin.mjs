/**
 * 一键同步安装插件至全局 ~/.gemini/config/plugins/agy-ledger-memory/ 并执行五条回读校验
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const pluginSrcDir = path.join(rootDir, "plugin");
const distSrcDir = path.join(rootDir, "dist");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "agy-ledger-memory");

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

// 1. 先触发最新构建
console.log("▶ 正在执行最新构建...");
execFileSync(process.execPath, [path.join(rootDir, "scripts/build.mjs")], { stdio: "inherit" });

// 2. 同步静态配置与构建产物到全局插件目录
console.log(`▶ 正在同步插件至 ${targetDir} ...`);
fs.mkdirSync(targetDir, { recursive: true });
copyDirRecursive(pluginSrcDir, targetDir);
copyDirRecursive(distSrcDir, path.join(targetDir, "dist"));

// 3. 五条回读校验（逐字节校验，防静默遗漏）
const checks = [
  ["plugin.json", path.join(pluginSrcDir, "plugin.json"), path.join(targetDir, "plugin.json")],
  ["mcp_config.json", path.join(pluginSrcDir, "mcp_config.json"), path.join(targetDir, "mcp_config.json")],
  ["hooks.json", path.join(pluginSrcDir, "hooks.json"), path.join(targetDir, "hooks.json")],
  ["rules/AGENTS.md", path.join(pluginSrcDir, "rules/AGENTS.md"), path.join(targetDir, "rules/AGENTS.md")],
  ["skills/ledger-workflow/SKILL.md", path.join(pluginSrcDir, "skills/ledger-workflow/SKILL.md"), path.join(targetDir, "skills/ledger-workflow/SKILL.md")],
  ["dist/mcp-server.mjs", path.join(distSrcDir, "mcp-server.mjs"), path.join(targetDir, "dist/mcp-server.mjs")],
  ["dist/hook-dispatch.mjs", path.join(distSrcDir, "hook-dispatch.mjs"), path.join(targetDir, "dist/hook-dispatch.mjs")],
  ["dist/workbench.html", path.join(distSrcDir, "workbench.html"), path.join(targetDir, "dist/workbench.html")],
];

for (const [label, src, dst] of checks) {
  if (!fs.existsSync(dst)) throw new Error(`回读校验失败：目标缺失 ${label}`);
  if (sha256File(src) !== sha256File(dst)) {
    throw new Error(`回读校验失败：${label} 哈希与构建产物不一致！`);
  }
}

const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, "plugin.json"), "utf8"));
if (manifest.name !== "agy-ledger-memory") {
  throw new Error(`plugin.json name 异常: ${manifest.name}`);
}

console.log(`✅ 同步并完成 ${checks.length}/${checks.length} 项逐字节回读校验！`);
console.log(`📦 已安装插件目录：${targetDir}`);
