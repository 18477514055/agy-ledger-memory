/**
 * Antigravity 插件 ⇄ 本地 Ledger Memory Daemon 轻量协同桥（零三方依赖）
 *
 * 设计红线：
 * 1. 优先对接本机已运行的 ~/.ledger-memory/daemon.json（或按需拉起同级/已登记的 ledger-memory Daemon）；
 * 2. 若本机尚未安装管理器、或处于受限沙箱无法连本地端口：毫秒级超时并静默返回 { ok: false, fallback: true }，
 *    上层 Hook / MCP 无缝降级为内置 @ledger-memory/core 独立运行，绝不报错、绝不阻塞 Agent 主循环！
 */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getLedgerMemoryHome, readJsonSafe, withFileLock } from "@ledger-memory/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function readLocalDaemonState() {
  const p = path.join(getLedgerMemoryHome(), "daemon.json");
  const st = readJsonSafe(p, null);
  if (!st || !st.port || !st.token) return null;
  return st;
}

function findDaemonCliScript() {
  const candidates = [
    process.env.LEDGER_DAEMON_CLI,
    path.resolve(__dirname, "../../../ledger-memory/packages/daemon/bin/ledger-memory.mjs"),
    path.resolve(getLedgerMemoryHome(), "daemon-cli.mjs"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function httpPostJson({ port, urlPath, token, body, timeoutMs = 1200 }) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body ?? {});
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (raw += d));
        res.on("end", () => {
          try {
            const data = raw ? JSON.parse(raw) : null;
            resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
          } catch {
            resolve({ ok: false, status: res.statusCode });
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "timeout" });
    });
    req.on("error", (e) => resolve({ ok: false, error: String(e?.message || e) }));
    req.write(payload);
    req.end();
  });
}

/** 静默尝试拉起本地 Daemon（供 MCP Server 启动时异步非阻塞唤醒） */
export function triggerDaemonSpawnQuietly() {
  if (process.env.LEDGER_NO_AUTO_DAEMON === "1") return false;
  const st = readLocalDaemonState();
  if (st?.startedAtMs && Date.now() - st.startedAtMs < 5000) return false;
  const cli = findDaemonCliScript();
  if (!cli) return false;
  try {
    withFileLock("daemon-spawn", () => {
      const child = spawn(process.execPath, [cli, "serve", "--background"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env },
      });
      child.unref();
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 尝试通过本地运行中的 Daemon 派发 Antigravity Hook；
 * Daemon 未运行或超时立即返回 { ok: false, fallback: true }，由调用方降级本地内置 Core。
 */
export async function tryDispatchAgyHookViaDaemon(eventName, payload = {}, { timeoutMs = 900 } = {}) {
  if (process.env.LEDGER_NO_DAEMON_BRIDGE === "1") {
    return { ok: false, fallback: true };
  }
  const st = readLocalDaemonState();
  if (!st) {
    // 若本地已安装主仓则后台唤醒供下一次请求使用，本次立即降级本地避免拖慢当前 Hook
    triggerDaemonSpawnQuietly();
    return { ok: false, fallback: true };
  }
  const res = await httpPostJson({
    port: st.port,
    urlPath: "/api/hooks/dispatch",
    token: st.token,
    body: {
      event: eventName,
      payload: { ...payload, platform: "antigravity" },
    },
    timeoutMs,
  });
  if (!res.ok || !res.data?.ok) {
    return { ok: false, fallback: true };
  }
  const d = res.data;
  // 转换为 Antigravity 原生 Hook stdout 协议格式
  if (eventName === "SessionStart" || eventName === "PreInvocation") {
    return {
      ok: true,
      fallback: false,
      output: d.injectSteps?.length ? { injectSteps: d.injectSteps } : {},
    };
  }
  if (eventName === "PreToolUse") {
    return {
      ok: true,
      fallback: false,
      output: d.decision === "force_ask" ? { decision: "force_ask", reason: d.reason } : { decision: "allow" },
    };
  }
  if (eventName === "Stop") {
    return {
      ok: true,
      fallback: false,
      output: d.decision === "continue" ? { decision: "continue", reason: d.reason } : { decision: "stop" },
    };
  }
  return { ok: true, fallback: false, output: {} };
}
