/** node scripts/build.mjs && node tests/agy-parity.test.mjs — 所有数据、发现目录、监听器均隔离。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-parity-'));
const home = path.join(temp, 'runtime');
const bundle = fileURLToPath(new URL('../dist/hook-dispatch.mjs', import.meta.url));
Object.assign(process.env, {
  HOME: temp, USERPROFILE: temp, DSH_HOME: path.join(temp, '.dsh'), CODEX_HOME: path.join(temp, '.codex'),
  PI_CODING_AGENT_DIR: path.join(temp, '.pi'), LEDGER_MEMORY_HOME: home, AGY_LEDGER_DATA_DIR: home,
  LEDGER_MEMORY_ISOLATE_LEGACY: '1', LEDGER_NO_AUTO_DAEMON: '1', LEDGER_NO_DAEMON_BRIDGE: '0', AGY_CONVERSATION_ID: '',
});
const core = await import('@ledger-memory/core');
const { startDaemon } = await import('../../ledger-memory/packages/daemon/src/server.js');
const { dispatchAgyHook, handleHookEvent } = await import('../src/hooks/dispatch.mjs');
const { tryDispatchAgyHookViaDaemon } = await import('../src/core/daemon-bridge.js');
const text = output => output.injectSteps?.[0]?.systemMessage?.systemMessage || '';
const runCli = (event, data, id) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [bundle, `--event=${event}`], {
    cwd: temp, env: { ...process.env, AGY_CONVERSATION_ID: id }, timeout: 8000,
  });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', value => { out += value; });
  child.stderr.setEncoding('utf8').on('data', value => { err += value; });
  child.on('error', reject);
  child.on('close', code => {
    try { assert.equal(code, 0, err); assert.equal(err, ''); resolve(JSON.parse(out)); } catch (e) { reject(e); }
  });
  child.stdin.end(JSON.stringify(data));
});

async function exercise(mode, call) {
  const cwd = path.join(temp, mode);
  core.initProjectLedger(cwd, { initialActiveContent: '# ACTIVE_AGY\n\n## 当前任务\n- [ ] 保留工作区进度' });
  const cid = `${mode}-session`;
  const key = `antigravity:${cid}`;
  const transcriptPath = path.join(cwd, 'transcript.jsonl');
  const append = row => fs.appendFileSync(transcriptPath, JSON.stringify(row) + '\n');
  const state = () => core.loadSessionState(key);
  const cycle = () => core.loadCycleState(key);
  const base = { sessionId: cid, cwd, platform: 'ignored' };
  const send = (event, data = {}) => call(event, { ...base, ...data });
  const post = (name, args, extra) => send('PostToolUse', { toolCall: { name, args }, ...extra });
  const stop = async extra => (await send('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, ...extra })).decision;
  const card = core.writeCard(cwd, 'decisions', 'D71', { title: '有界批处理', body: '只处理当前工作区。',
    v5: { status: 'active', triggers: ['nebulaqueue'], summary: 'NEBULA_DECISION_SENTINEL' } });
  assert.equal(card.ok, true, card.error);
  assert.equal(core.writeCard(cwd, 'lessons', 'E72', { title: '读取配置', body: '确认项目路径。',
    v5: { status: 'active', files: ['src/nebula-reader.js'], summary: 'FILE_READ_SENTINEL' } }).ok, true);
  assert.match(text(await send('SessionStart', { transcriptPath })), /ACTIVE_AGY/);
  assert.equal(core.getSessionContext(cid, 'antigravity').sessionKey, key);
  assert.equal((await send('PreToolUse', { toolCall: { name: 'write_to_file', args: { TargetFile: 'PRINCIPLES.md' } } })).decision, 'force_ask');
  assert.equal((await send('PreToolUse', { toolCall: { name: 'view_file', args: { AbsolutePath: 'PRINCIPLES.md' } } })).decision, 'allow');
  const prompt = { invocationNum: 0, lastUserInput: '核实 nebulaqueue，查 D71 的阈值' };
  const first = text(await send('PreInvocation', prompt));
  assert.match(first, /V5 动态记忆唤醒/);
  assert.match(first, /NEBULA_DECISION_SENTINEL/);
  assert.match(first, /尾置回查自检/);
  assert.doesNotMatch(text(await send('PreInvocation', { ...prompt, invocationNum: 1 })), /动态记忆唤醒|尾置回查自检/);
  assert.equal(core.queryActivityLogs(cwd, { level: 'L4', conversationId: cid }).count, 1);
  await post('view_file', { AbsolutePath: path.join(cwd, 'src/nebula-reader.js') });
  const fromRead = text(await send('PreInvocation', { ...prompt, invocationNum: 2 }));
  assert.match(fromRead, /FILE_READ_SENTINEL/);
  assert.doesNotMatch(fromRead, /NEBULA_DECISION_SENTINEL|尾置回查自检/);
  await post('ledger_search', {}, { error: 'query unavailable' });
  assert.equal(state().queriedMemoryThisTurn, false);
  await post('ledger_search', {}, { error: '' });
  assert.equal(state().queriedMemoryThisTurn, true);
  await post('write_to_file', { TargetFile: 'failed.js' }, { error: 'ENOENT failed.js' });
  await post('edit_file', { Path: 'denied.js' }, { toolResult: { isError: true } });
  assert.equal(state().turnOwed, false);
  assert.ok(core.loadCapsule(key).errors.some(e => e.text.includes('ENOENT')));
  assert.deepEqual(core.loadCapsule(key).changedFiles, []);
  await post('write_to_file', { TargetFile: 'src/agy-ledger-memory.js' }, { error: '' });
  await post('multi_replace_file_content', { TargetFile: 'src/run.js' });
  assert.deepEqual(state().touchedFilesThisTurn, ['src/agy-ledger-memory.js', 'src/run.js']);
  await post('ledger_write', { target: 'active', conversationId: 'someone-else' });
  await post('ledger_write', { preview: true });
  await post('ledger_log_write', {}, { result: { structuredContent: { ok: false } } });
  await post('ledger_write', {}, { toolResponse: { skipped: true } });
  await post('ledger_triage', {}, { tool_response: '{"ok":false}' });
  assert.equal(cycle().triagedAt, 0);
  assert.equal(cycle().flushedAt, 0);
  await post('ledger_log_write', { title: 'L1 only' });
  assert.ok(cycle().flushedAt > 0, '成功的 L1 可记周期 flush');
  await post('ledger_write', { target: 'decisions' });
  assert.equal(state().needsLedgerWrite, true, 'L1 与卡片不等于正文');
  await send('PreInvocation', { ...prompt, invocationNum: 2 });
  assert.equal(state().turnOwed, true, '提醒不等于落盘');
  for (const guard of [{ continuationActive: true }, { executionNum: 1 }, { fullyIdle: false }, { terminationReason: 'ERROR' }, { terminationReason: 'USER_CANCELED' }]) assert.equal(await stop(guard), 'stop');
  assert.equal(await stop(), 'continue');
  assert.equal(await stop(), 'stop');
  await post('agy-ledger-memory_ledger_write', { target: 'active' }, { error: '' });
  assert.equal(state().needsLedgerWrite, false);
  assert.equal(state().turnOwed, true, '已写正文仍须分流');
  assert.equal(await stop(), 'stop', '同一轮不得再追回');
  await post('ledger_triage', { keep: ['checkpoint'] });
  assert.equal(state().turnOwed, false);
  assert.ok(cycle().flushedAt > 0);
  await send('PreInvocation', { lastUserInput: '下一轮' });
  await post('edit_file', { Path: 'next.js' });
  await post('ledger_triage', { keep: [] });
  await post('ledger_log_write', { title: 'L1' });
  const debt = await send('Stop', { terminationReason: 'NO_TOOL_CALL' });
  assert.equal(debt.decision, 'continue');
  assert.match(debt.reason, /ledger_write/);
  assert.doesNotMatch(debt.reason, /ledger_triage/);
  await post('ledger_write', { target: 'active' });
  assert.equal(state().turnOwed, false);
  assert.equal(await stop(), 'stop');
  assert.ok(core.queryActivityLogs(cwd, { level: 'L2', conversationId: cid }).items.some(x => x.kind.includes(':antigravity:')));
  assert.ok(core.queryActivityLogs(cwd, { level: 'L4', conversationId: cid }).items.some(x => x.kind.includes(':antigravity:')));
  assert.equal(core.loadSessionState(`pi:${cid}`).ledgerWrittenAt, 0);
  append({ type: 'PLANNER_RESPONSE', step_index: 10, input_tokens: 215000, cache_read_tokens: 15000, output_tokens: 37 });
  const high = text(await send('PreInvocation', { lastUserInput: '保留标记 CAP_123' }));
  assert.match(high, /保险逐字胶囊已提前落盘/);
  assert.ok(cycle().lastPreSolidifyAt > 0);
  assert.equal(cycle().cycleCount, 0);
  append({ type: 'CHECKPOINT', step_index: 11, source: 'SYSTEM', content: 'Conversation compacted' });
  append({ type: 'PLANNER_RESPONSE', step_index: 12, input_tokens: 17000, output_tokens: 13 });
  const after = text(await send('PreInvocation', { lastUserInput: '继续' }));
  assert.match(after, /压缩后高保真重注/);
  assert.match(after, /ACTIVE_AGY/);
  assert.match(after, /CAP_123/);
  assert.equal(cycle().cycleCount, 1);
  assert.doesNotMatch(text(await send('PreInvocation', { lastUserInput: '继续' })), /压缩后高保真重注/);
  assert.equal(core.readV5WorkMeter(core.v5Context(cwd).memBase).cumOutputTokens, 50);
  assert.equal(core.loadCapsule(key).transcriptPath, transcriptPath);
  const explicit = { ...base, conversationId: `antigravity:${mode}-explicit` };
  await call('PreCompact', explicit);
  assert.equal(core.loadCycleState(explicit.conversationId).cycleCount, 0);
  assert.match(text(await call('PostCompact', explicit)), /压缩后高保真重注/);
  assert.equal(core.loadCycleState(explicit.conversationId).cycleCount, 1);
  const cliOut = await runCli('SessionStart', { cwd }, `${mode}-env`);
  assert.match(text(cliOut), /ACTIVE_AGY/);
  assert.ok(core.loadSessionState(`antigravity:${mode}-env`).lastInjectedHash);
  console.log(`PASS ${mode}: native events, identity, V5, L4, success, Stop, pressure, recovery, CLI`);
}

let daemon, legacy;
try {
  core.savePlatformSettings('antigravity', { stopRecoveryGate: true, compactionLimitTokens: 250000, highFidelityCompactRatio: 0.9,
    pressureTiers: [0.3, 0.5, 0.9], highFidelityCompact: true, autoCompact: true, logLevels: { L2: true, L3: true, L4: true } });
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'agy-parity', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(path.dirname(bundle), 'mcp-server.mjs')],
    cwd: temp, env: { ...process.env }, stderr: 'pipe' });
  let diagnostics = '';
  transport.stderr.on('data', chunk => { diagnostics += chunk; });
  try {
    await client.connect(transport);
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(client.getServerVersion().version, pkg.version);
    assert.equal((await client.listTools()).tools.length, 51);
    console.log(`PASS bundled MCP: ${pkg.version}, 51 tools (25 model + 1 workbench + 25 app-only)`);
  } finally { await client.close(); }
  assert.equal(diagnostics, '');
  await exercise('local', handleHookEvent);
  daemon = await startDaemon({ preferredPort: 49318, idleExitMinutes: 0, autoAdoptOnStart: false, discoverOpts: { homeDir: temp } });
  await exercise('remote', async (event, data) => {
    const response = await tryDispatchAgyHookViaDaemon(event, data);
    assert.equal(response.fallback, false, `unexpected fallback: ${event}`);
    return response.output;
  });
  const cwd = path.join(temp, 'remote');
  const cid = 'switch-paths';
  const args = { conversationId: cid, cwd };
  await dispatchAgyHook('PostToolUse', { ...args, toolCall: { name: 'edit_file', args: { Path: 'a.js' } } });
  assert.equal(handleHookEvent('Stop', { ...args, terminationReason: 'NO_TOOL_CALL' }).decision, 'continue');
  await daemon.stop(); daemon = null;
  let observed = [];
  legacy = http.createServer((req, res) => {
    let buf = '';
    req.on('data', b => { buf += b; });
    req.on('end', () => { const { event } = JSON.parse(buf); observed.push(event); res.end(JSON.stringify({ ok: true, event, unhandled: true })); });
  });
  await new Promise(resolve => legacy.listen(0, '127.0.0.1', resolve));
  core.writeJsonAtomic(path.join(home, 'daemon.json'), { port: legacy.address().port, token: 'test-only' });
  assert.match(text(await dispatchAgyHook('SessionStart', args)), /ACTIVE_AGY/);
  assert.deepEqual(observed, ['HookLifecycleV5']);
  core.writeJsonAtomic(path.join(home, 'platform-state.json'), { enabled: { antigravity: false } });
  assert.deepEqual(await dispatchAgyHook('SessionStart', args), {});
  console.log('PASS online → offline, legacy daemon fallback, platform pause');
} finally {
  if (daemon) await daemon.stop();
  if (legacy) await new Promise(resolve => legacy.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
