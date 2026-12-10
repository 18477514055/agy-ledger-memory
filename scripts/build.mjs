/**
 * 构建自包含插件产物脚本（esbuild）
 * 输出到 dist/：
 *   - dist/mcp-server.mjs   （自包含 MCP Server）
 *   - dist/hook-dispatch.mjs（极速冷启动 Hook 分发器）
 *   - dist/workbench.html   （单文件自包含 MCP App HTML）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

function resolveCoreEntry() {
  const candidates = [
    process.env.LEDGER_CORE_DIR ? path.join(process.env.LEDGER_CORE_DIR, "src", "index.js") : null,
    process.env.LEDGER_CORE_DIR ? path.join(process.env.LEDGER_CORE_DIR, "index.js") : null,
    path.resolve(rootDir, "../ledger-memory/packages/core/src/index.js"),
    path.resolve(rootDir, "node_modules/@ledger-memory/core/src/index.js"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(
    "未找到 @ledger-memory/core 单一真源！请将主仓库 ledger-memory 放在同级目录，或设置环境变量 LEDGER_CORE_DIR。"
  );
}

const coreEntryPath = resolveCoreEntry();
const coreAliasPlugin = {
  name: "ledger-core-single-source",
  setup(build) {
    build.onResolve({ filter: /^@ledger-memory\/core$/ }, () => ({ path: coreEntryPath }));
  },
};

fs.mkdirSync(distDir, { recursive: true });

// 1. 打包自包含 MCP Server（ESM + createRequire 垫片兼容 CJS 子依赖）
await esbuild.build({
  entryPoints: [path.join(rootDir, "src/mcp/server.js")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: path.join(distDir, "mcp-server.mjs"),
  plugins: [coreAliasPlugin],
  banner: {
    js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);`,
  },
  minify: false,
});

// 2. 打包极速冷启动 Hook 分发器（纯零依赖 core，体积极小）
await esbuild.build({
  entryPoints: [path.join(rootDir, "src/hooks/dispatch.mjs")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: path.join(distDir, "hook-dispatch.mjs"),
  plugins: [coreAliasPlugin],
  minify: false,
});

// 3. 打包前端 MCP App 并内联生成单文件 workbench.html
const appBuild = await esbuild.build({
  entryPoints: [path.join(rootDir, "src/app/workbench-entry.js")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  write: false,
  minify: true,
});

const bundledJs = appBuild.outputFiles[0].text;
const template = fs.readFileSync(path.join(rootDir, "src/app/workbench-template.html"), "utf8");
const finalHtml = template.replace("/*__WORKBENCH_BUNDLE__*/", () => bundledJs);
const htmlOutPath = path.join(distDir, "workbench.html");
fs.writeFileSync(htmlOutPath, finalHtml, "utf8");

const sizes = {
  "mcp-server.mjs": fs.statSync(path.join(distDir, "mcp-server.mjs")).size,
  "hook-dispatch.mjs": fs.statSync(path.join(distDir, "hook-dispatch.mjs")).size,
  "workbench.html": fs.statSync(htmlOutPath).size,
};

if (sizes["workbench.html"] > 10 * 1024 * 1024) {
  throw new Error("workbench.html 超出 Antigravity 10 MiB 限制！");
}

console.log("✅ 构建完成:", JSON.stringify(sizes));
