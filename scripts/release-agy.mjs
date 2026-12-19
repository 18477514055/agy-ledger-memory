#!/usr/bin/env node
/**
 * agy-ledger-memory 单一真源脱敏打包与发布脚本
 *
 * 直接以当前工作目录为真源，严格按白名单组装干净发布树至 dist-release/agy-ledger-memory/
 *（自动剔除 docs/、*-ledger-memory/、.dsh-ledger.json、.ledger-memory.json、.agents/、node_modules/），
 * 支持一键预演、快进同步 GitHub（18477514055/agy-ledger-memory）与发布 npm。
 *
 * 用法（默认仅预演，绝不自动推送）：
 *   node scripts/release-agy.mjs
 *   node scripts/release-agy.mjs --push-github --publish-npm
 *   node scripts/release-agy.mjs --push-github --publish-npm --notes="同步新版 README"
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist-release", "agy-ledger-memory");
const IS_WIN = process.platform === "win32";
const NPM_BIN = IS_WIN ? "npm.cmd" : "npm";

const args = process.argv.slice(2);
const PUSH_GITHUB = args.includes("--push-github");
const PUBLISH_NPM = args.includes("--publish-npm");
const SOURCE_ONLY = args.includes("--source-only");
if (SOURCE_ONLY && (PUSH_GITHUB || PUBLISH_NPM)) throw Error('--source-only is build-only; do not combine with release flags');
const notesArg = args.find((a) => a.startsWith("--notes="));
const CUSTOM_NOTES = notesArg ? notesArg.slice("--notes=".length) : "";

const INCLUDE_ITEMS = ["README.md", "LICENSE", "package.json", ".gitignore", ".github", "plugin", "src", "dist", "scripts", "tests"];

function resolveNpmUserConfig() {
  if (process.env.NPM_CONFIG_USERCONFIG && fs.existsSync(process.env.NPM_CONFIG_USERCONFIG)) {
    return process.env.NPM_CONFIG_USERCONFIG;
  }
  if (IS_WIN && process.env.LOCALAPPDATA) {
    const uploaderRc = path.join(process.env.LOCALAPPDATA, "dsh-plugin-uploader", "npmrc");
    if (fs.existsSync(uploaderRc)) return uploaderRc;
  }
  return "";
}

function runCmd(cmd, cmdArgs, opts = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    encoding: "utf8",
    shell: IS_WIN && cmd === "npm.cmd",
    ...opts,
  });
  if (res.status !== 0) {
    console.error(`❌ 命令失败: ${cmd} ${cmdArgs.join(" ")}`);
    if (res.stdout) process.stderr.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    process.exit(res.status || 1);
  }
  return res.stdout || "";
}

const SENSITIVE_PATTERNS = [
  { name: "Windows 本机用户目录路径", re: /C:\\Users\\[A-Za-z0-9_.-]+/i },
  { name: "OpenAI 风格密钥", re: /sk-[a-zA-Z0-9]{20,}/ },
  { name: "GitHub Token", re: /(?:ghp|gho)_[a-zA-Z0-9]{20,}/ },
  { name: "Bearer 静态令牌", re: /Bearer\s+[0-9a-f]{32,}/i },
];

function sanitizeScan(dir) {
  const hits = [];
  function walk(cur) {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = path.join(cur, ent.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (ent.name.endsWith("-ledger-memory")) hits.push(`记忆目录禁止发布: ${rel}`);
        else walk(full);
      } else if (ent.isFile() && /\.(js|mjs|cjs|ts|json|md|yml|yaml|txt)$/i.test(ent.name)) {
        const txt = fs.readFileSync(full, "utf8");
        for (const p of SENSITIVE_PATTERNS) {
          if (p.re.test(txt)) hits.push(`[${p.name}] ${rel}`);
        }
      }
    }
  }
  walk(dir);
  if (hits.length > 0) {
    console.error("❌ 脱敏扫描未通过：\n" + hits.map((h) => "  - " + h).join("\n"));
    process.exit(1);
  }
  console.log("  ✅ 脱敏扫描通过（0 本地路径 · 0 记忆目录 · 0 凭据）");
}

const pkgMeta = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
console.log(`═══ 构建 ${pkgMeta.name}@${pkgMeta.version}（白名单脱敏树）═══`);

// 1. 先执行构建确保 dist 最新
runCmd(NPM_BIN, ["run", "build"], { cwd: ROOT });

// 2. 按白名单组装发布目录
if (fs.existsSync(OUT_DIR)) fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const item of INCLUDE_ITEMS) {
  const src = path.join(ROOT, item);
  if (!fs.existsSync(src)) continue;
  fs.cpSync(src, path.join(OUT_DIR, item), { recursive: true });
}
// 清理任何临时残留
function pruneStray(cur) {
  for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
    const full = path.join(cur, ent.name);
    if (ent.isDirectory()) pruneStray(full);
    else if (/\.(bak|local\..*)$/i.test(ent.name)) fs.rmSync(full, { force: true });
  }
}
pruneStray(OUT_DIR);

// 3. 脱敏与 README 一致性核对
sanitizeScan(OUT_DIR);
const srcBytes = fs.statSync(path.join(ROOT, "README.md")).size;
const outBytes = fs.statSync(path.join(OUT_DIR, "README.md")).size;
if (srcBytes !== outBytes) {
  console.error(`❌ README 字节不一致：源 ${srcBytes} B vs 产物 ${outBytes} B`);
  process.exit(1);
}
console.log(`  ✅ README 单一真源核对通过（${outBytes} B）`);

// 4. npm pack --dry-run 产物结构断言（防止缺 dist/plugin/bin 文件发布事故）
const packOut = runCmd(NPM_BIN, ["pack", "--dry-run", "--json"], { cwd: OUT_DIR });
const packInfo = JSON.parse(packOut);
const packedPaths = new Set((packInfo?.[0]?.files || []).map((f) => f.path));
const mustHave = [
  "README.md",
  "LICENSE",
  "scripts/install-plugin.mjs",
  "plugin/plugin.json",
  "plugin/hooks.json",
  "plugin/mcp_config.json",
  "dist/mcp-server.mjs",
  "dist/hook-dispatch.mjs",
  "dist/workbench.html",
];
const missing = mustHave.filter((f) => !packedPaths.has(f));
if (missing.length > 0) {
  console.error(`❌ npm pack 产物缺失必选文件：${missing.join(", ")}`);
  process.exit(1);
}
console.log(`  ✅ npm pack 产物结构断言通过（${packedPaths.size} 个文件，必选文件齐全）`);

if (SOURCE_ONLY) {
  console.log('Source tree ready; no tag, release, push or npm publish.');
  process.exit(0);
}
// 5. npm publish --dry-run 校验
runCmd(NPM_BIN, ["publish", "--dry-run"], { cwd: OUT_DIR });
console.log(`  ✅ npm publish --dry-run 通过（目录：${path.relative(ROOT, OUT_DIR)}）`);

if (!PUSH_GITHUB && !PUBLISH_NPM) {
  console.log("\n🏁 预演模式结束（未推送 GitHub、未发布 npm）。如需正式发布请追加 --push-github 和/或 --publish-npm。");
  process.exit(0);
}

if (PUSH_GITHUB) {
  const repoSlug = `18477514055/${pkgMeta.name}`;
  const repoUrl = `https://github.com/${repoSlug}.git`;
  const tmpGit = fs.mkdtempSync(path.join(os.tmpdir(), `sync-${pkgMeta.name}-`));
  try {
    console.log(`  → 同步至 GitHub 仓库 ${repoSlug}（保留历史快进提交）...`);
    runCmd("git", ["clone", "--depth", "1", repoUrl, tmpGit]);
    for (const ent of fs.readdirSync(tmpGit)) {
      if (ent === ".git") continue;
      fs.rmSync(path.join(tmpGit, ent), { recursive: true, force: true });
    }
    for (const ent of fs.readdirSync(OUT_DIR)) {
      if (ent === ".git" || ent === "dist") continue; // 源码仓保持 .gitignore 忽略 dist/
      fs.cpSync(path.join(OUT_DIR, ent), path.join(tmpGit, ent), { recursive: true });
    }
    runCmd("git", ["add", "-A"], { cwd: tmpGit });
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: tmpGit, encoding: "utf8" }).trim();
    if (!status) {
      console.log(`  ℹ️ ${repoSlug} 工作树无差异，跳过提交`);
    } else {
      const msg = CUSTOM_NOTES
        ? `release(v${pkgMeta.version}): ${CUSTOM_NOTES}`
        : `release(v${pkgMeta.version}): 同步源码、新版 README 与脱敏发布脚本`;
      runCmd("git", ["commit", "-m", msg], { cwd: tmpGit });
      runCmd("git", ["push", "origin", "main"], { cwd: tmpGit });
      console.log(`  ✅ 已推送 ${repoSlug} main`);
    }

    const tagName = `v${pkgMeta.version}`;
    const existingTag = execFileSync("git", ["ls-remote", "--tags", "origin", `refs/tags/${tagName}`], {
      cwd: tmpGit,
      encoding: "utf8",
    }).trim();
    if (!existingTag) {
      runCmd("git", ["tag", tagName], { cwd: tmpGit });
      runCmd("git", ["push", "origin", tagName], { cwd: tmpGit });
      const notes = CUSTOM_NOTES || `同步新版 README 与脱敏发布脚本（${pkgMeta.name}@${pkgMeta.version}）。`;
      runCmd(
        "gh",
        ["release", "create", tagName, "--repo", repoSlug, "--title", `${tagName} — ${pkgMeta.name}`, "--notes", notes],
        { cwd: tmpGit }
      );
      console.log(`  ✅ 已创建 GitHub Release ${repoSlug}@${tagName}`);
    } else {
      console.log(`  ℹ️ Tag ${tagName} 已存在于 ${repoSlug}，跳过新建 Release`);
    }
  } finally {
    fs.rmSync(tmpGit, { recursive: true, force: true });
  }
}

if (PUBLISH_NPM) {
  const userConfig = resolveNpmUserConfig();
  const publishArgs = ["publish"];
  if (userConfig) publishArgs.push("--userconfig", userConfig);
  console.log(`  → 发布 ${pkgMeta.name}@${pkgMeta.version} 至 npm...`);
  const out = runCmd(NPM_BIN, publishArgs, { cwd: OUT_DIR });
  const tail = out.trim().split(/\r?\n/).slice(-3).join("\n");
  console.log(`  ✅ npm 发布完成：\n${tail}`);
}

console.log("\n🎉 agy-ledger-memory 处理完毕。");
