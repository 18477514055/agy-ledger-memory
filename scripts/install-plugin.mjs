#!/usr/bin/env node
/**
 * 一键安装 / 同步 agy-ledger-memory 自包含插件到 ~/.gemini/config/plugins/agy-ledger-memory/
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "agy-ledger-memory");

const pairs = [
  ["plugin/plugin.json", "plugin.json"],
  ["plugin/mcp_config.json", "mcp_config.json"],
  ["plugin/hooks.json", "hooks.json"],
  ["plugin/assets/logo.svg", "assets/logo.svg"],
  ["plugin/rules/AGENTS.md", "rules/AGENTS.md"],
  ["plugin/skills/ledger-workflow/SKILL.md", "skills/ledger-workflow/SKILL.md"],
  ["dist/mcp-server.mjs", "dist/mcp-server.mjs"],
  ["dist/hook-dispatch.mjs", "dist/hook-dispatch.mjs"],
  ["dist/workbench.html", "dist/workbench.html"],
];

let copied = 0;
for (const [srcRel, dstRel] of pairs) {
  const src = path.join(pkgRoot, srcRel);
  const dst = path.join(targetDir, dstRel);
  if (!fs.existsSync(src)) continue;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  copied++;
}

console.log(`✅ 已安装 agy-ledger-memory (${copied} 个文件) 至: ${targetDir}`);
console.log("💡 桌面可视化控制台「记忆枢纽」请从 GitHub Releases 获取: https://github.com/18477514055/ledger-memory/releases");
