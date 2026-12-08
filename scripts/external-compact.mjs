#!/usr/bin/env node
/**
 * Antigravity 外部高保真压缩器 CLI 工具
 *
 * 用法：
 *   node scripts/external-compact.mjs inspect  --cid <conversationId>
 *   node scripts/external-compact.mjs pack     --project <projectRoot> --cid <conversationId> [--budget 12000] [--force] [--next "下一步"]
 *   node scripts/external-compact.mjs relay    --project <projectRoot> --cid <conversationId> [--model pro] [--force]
 */
import fs from "node:fs";
import path from "node:path";
import { resolveTranscriptPath } from "../src/core/logs-capsule.js";
import {
  buildExternalCompactionBundle,
  inspectCompactionHistory,
  launchRelayConversation,
} from "../src/core/external-compactor.js";

function parseArgs(argv) {
  const args = { cmd: argv[2] || "inspect" };
  for (let i = 3; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith("--")) {
      const name = k.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[name] = true;
      } else {
        args[name] = next;
        i++;
      }
    }
  }
  return args;
}

const args = parseArgs(process.argv);
const cid = args.cid || process.env.ANTIGRAVITY_CONVERSATION_ID || "default";
const projectRoot = args.project ? path.resolve(args.project) : process.cwd();

if (args.cmd === "inspect") {
  const tp = resolveTranscriptPath(cid, args.transcript || null);
  const res = inspectCompactionHistory(tp);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

if (args.cmd === "pack" || args.cmd === "relay") {
  const bundle = buildExternalCompactionBundle({
    projectRoot,
    conversationId: cid,
    transcriptPath: args.transcript || null,
    budgetChars: Number(args.budget) || 12000,
    force: Boolean(args.force),
    note: args.note || "",
    nextTaskHint: args.next || "",
  });

  if (!bundle.ok) {
    console.error(JSON.stringify(bundle, null, 2));
    process.exit(2);
  }

  if (args.out) {
    fs.writeFileSync(path.resolve(args.out), bundle.relayPrompt, "utf8");
  }

  if (args.cmd === "relay") {
    const launched = await launchRelayConversation({
      title: args.title || `高保真接力 · ${path.basename(projectRoot)}`,
      relayPrompt: bundle.relayPrompt,
      model: args.model || "pro",
    });
    console.log(JSON.stringify({ bundleMeta: { capsule: bundle.capsuleArtifact, chars: bundle.relayPromptChars }, launched }, null, 2));
    process.exit(launched.ok ? 0 : 1);
  }

  console.log(JSON.stringify({
    ok: true,
    capsuleArtifact: bundle.capsuleArtifact,
    relayPromptChars: bundle.relayPromptChars,
    slashCompactDirective: bundle.slashCompactDirective,
    relayPromptPreview: bundle.relayPrompt.slice(0, 600),
  }, null, 2));
  process.exit(0);
}

console.error("未知子命令，请使用 inspect / pack / relay");
process.exit(1);
