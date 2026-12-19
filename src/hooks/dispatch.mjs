/** Antigravity stdin → daemon / 内置同一生命周期内核 → 原生 JSON。 */
import fs from 'node:fs';
import { dispatchHookLifecycle } from '@ledger-memory/core';
import { agyOutput, agyPayload, tryDispatchAgyHookViaDaemon } from '../core/daemon-bridge.js';

export function handleHookEvent(eventName, payload = {}) {
  return agyOutput(dispatchHookLifecycle(eventName, agyPayload(eventName, payload)));
}

export async function dispatchAgyHook(eventName, payload = {}) {
  const remote = await tryDispatchAgyHookViaDaemon(eventName, payload).catch(() => null);
  return remote?.ok ? remote.output : handleHookEvent(eventName, payload);
}

if (process.argv[1]?.endsWith('dispatch.mjs')) {
  let output = {};
  try {
    const payload = JSON.parse(fs.readFileSync(0, 'utf8').trim());
    const event = process.argv.find(a => a.startsWith('--event='))?.slice(8) || payload.hookEventName;
    output = await dispatchAgyHook(event, payload);
  } catch { /* 畸形输入或不可用的本地存储不打断宿主 */ }
  process.stdout.write(JSON.stringify(output));
}
