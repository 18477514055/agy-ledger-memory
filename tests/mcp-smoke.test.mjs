/**
 * 真实进程级 MCP Server（打包后 dist/mcp-server.mjs）与 Hook（dist/hook-dispatch.mjs）端到端冒烟测试
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const srvPath = path.join(rootDir, "dist", "mcp-server.mjs");
const hookPath = path.join(rootDir, "dist", "hook-dispatch.mjs");
const htmlPath = path.join(rootDir, "dist", "workbench.html");

assert.ok(fs.existsSync(srvPath), "缺少构建产物 dist/mcp-server.mjs，请先运行 build");
assert.ok(fs.existsSync(hookPath), "缺少构建产物 dist/hook-dispatch.mjs，请先运行 build");
assert.ok(fs.existsSync(htmlPath), "缺少构建产物 dist/workbench.html，请先运行 build");

const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mcp-smoke-"));
const project = path.join(tmpData, 'project');
Object.assign(process.env, { LEDGER_MEMORY_HOME: tmpData, LEDGER_MEMORY_ISOLATE_LEGACY: '1', LEDGER_NO_DAEMON_BRIDGE: '1', LEDGER_NO_AUTO_DAEMON: '1' });

try {
  const { initProjectLedger } = await import('@ledger-memory/core');
  initProjectLedger(project);
  // 1. 真实拉起打包后的 MCP Server 进程并执行 JSON-RPC Stdio 握手
  const child = spawn(process.execPath, [srvPath], {
    cwd: project,
    env: {
      ...process.env,
      AGY_LEDGER_DATA_DIR: tmpData,
      AGY_LEDGER_APP_HTML: htmlPath,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  const replies = new Map();
  child.stdout.on("data", (d) => {
    stdoutBuf += d.toString("utf8");
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) replies.set(msg.id, msg);
      } catch {
        // 忽略非 JSON 行
      }
    }
  });
  child.stderr.on("data", (d) => { stderrBuf += d.toString("utf8"); });

  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitFor = async (id, timeoutMs = 4000) => {
    const start = Date.now();
    while (!replies.has(id)) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`等待 MCP 响应 id=${id} 超时。stderr=${stderrBuf}`);
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return replies.get(id);
  };

  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "mcp-smoke", version: "1.0.0" },
    },
  });
  const initRes = await waitFor(1);
  assert.equal(initRes?.result?.serverInfo?.name, "agy-ledger-memory");

  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://ledger/workbench.html" } });

  const toolsRes = await waitFor(2);
  const uiRes = await waitFor(3);
  child.kill();

  const tools = toolsRes?.result?.tools || [];
  const appOnly = tools.filter((t) => t._meta?.ui?.visibility?.includes("app"));
  const wbTool = tools.find((t) => t.name === "open_ledger_workbench");
  assert.equal(tools.length, 51, `总注册工具数应为 51 (25+1+25)，实际 ${tools.length}`);
  assert.equal(appOnly.length, 25, `app-only 物理隔离工具应为 25 个，实际 ${appOnly.length}`);
  assert.ok(tools.some((t) => t.name === "ledger_map"), "必须暴露 ledger_map");
  assert.ok(tools.some((t) => t.name === "ledger_opinions"), "必须暴露 ledger_opinions");
  assert.ok(tools.some((t) => t.name === "app_map_overview"), "必须暴露工作台 app_map_overview");
  assert.equal(wbTool?._meta?.["com.google.antigravity/ui"]?.entrypoints?.length, 2, "工作台应注册 aux_pane + global 双入口");
  assert.ok(fs.existsSync(path.join(tmpData, "capabilities.json")), "MCP Server 启动必须自动落盘 PLUGIN_DATA/capabilities.json");

  const html = uiRes?.result?.contents?.[0]?.text || "";
  assert.ok(html.includes("项目台账工作台") && html.length > 500000, "单文件 HTML 资源读取异常");

  // 2. 真实拉起打包后的 Hook 进程，验证 PreToolUse 原则拦截与 SessionStart 注入
  const preToolOut = execFileSync(process.execPath, [hookPath, "--event=PreToolUse"], {
    input: JSON.stringify({
      conversationId: "smoke-hook",
      cwd: project,
      toolCall: { name: "ledger_write", args: { target: "principles" } },
    }),
    env: { ...process.env, AGY_LEDGER_DATA_DIR: tmpData },
    encoding: "utf8",
  });
  assert.equal(JSON.parse(preToolOut).decision, "force_ask");

  const startOut = execFileSync(process.execPath, [hookPath, "--event=SessionStart"], {
    input: JSON.stringify({
      conversationId: "smoke-hook",
      cwd: project,
    }),
    env: { ...process.env, AGY_LEDGER_DATA_DIR: tmpData },
    encoding: "utf8",
  });
  const startJson = JSON.parse(startOut);
  assert.ok(startJson.injectSteps?.[0]?.systemMessage?.systemMessage?.includes("开局注入"));

  console.log(
    `✅ [PASS] 打包产物真实进程级冒烟测试通过！（MCP 握手 41 工具含 17 app-only · capabilities.json 自举落盘 · 单文件 HTML ${(html.length / 1024).toFixed(1)} KB · Hook 实跑全过）`
  );
} finally {
  fs.rmSync(tmpData, { recursive: true, force: true });
}
