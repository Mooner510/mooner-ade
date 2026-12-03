import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openChatSession } from '../apps/local-server/src/chat.js';
import { normalizeClaude } from '../apps/local-server/src/chat-claude.js';

const removeDir = dir => fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
const until = async predicate => { for (let i = 0; i < 300; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail('chat did not settle'); };

test('the init event names the MCP servers that did not connect, and only those', () => {
  const init = servers => normalizeClaude({ type: 'system', subtype: 'init', session_id: 's', model: 'm', mcp_servers: servers })[0];
  assert.equal(init([{ name: 'a', status: 'connected' }]).mcpProblems, undefined);
  assert.equal(init(undefined).mcpProblems, undefined);
  assert.deepEqual(init([{ name: 'a', status: 'connected' }, { name: 'b', status: 'needs-auth' }, { name: 'c', status: 'failed' }, { name: 'd', status: 'pending' }]).mcpProblems, [{ name: 'b', status: 'needs-auth' }, { name: 'c', status: 'failed' }]);
});

test('after a chat changes account, the MCP servers its next start could not connect are told once', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-acct-mcp-'));
  // A stand-in for `claude`: reports the servers its environment says are broken, answers every line with a result.
  const script = path.join(dir, 'claude.mjs');
  await fs.writeFile(script, `
    import readline from 'node:readline';
    const bad = process.env.FAKE_MCP_BAD ? process.env.FAKE_MCP_BAD.split(',').map(name => ({ name, status: name === 'auth' ? 'needs-auth' : 'failed' })) : [];
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    send({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'm', cwd: process.cwd(), tools: [], slash_commands: [], mcp_servers: [{ name: 'ok', status: 'connected' }, ...bad] });
    readline.createInterface({ input: process.stdin }).on('line', () => send({ type: 'result', is_error: false, result: 'ok', session_id: 'sess-1', total_cost_usd: 0, duration_ms: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } }));
  `);
  const known = { cli: { id: 'cli', kind: 'cli', label: 'CLI 로그인' }, other: { id: 'other', kind: 'claude-login', label: '다른 계정' } };
  const adapter = { get: id => known[id], legacyId: () => 'cli', authOf: () => 'login', keyId: () => null, identity: () => null, prepare: async () => ({}) };
  const chat = await openChatSession({ directory: dir, id: 'c1', cwd: dir, agent: 'claude', executable: process.execPath, executableArgs: [script], accounts: adapter, defaults: { account: 'cli' },
    env: account => ({ FAKE_MCP_BAD: account === 'other' ? 'docs,auth' : '' }), spawnProcess: (file, args, options) => spawn(file, args, options) });
  const notices = () => chat.replay().events.filter(event => event.subtype === 'account_mcp');
  try {
    await chat.send('one'); await until(() => chat.state().status === 'idle');
    assert.equal(notices().length, 0, 'the first start is not an account change');
    await chat.set({ account: 'other' });
    await chat.send('two'); await until(() => chat.state().status === 'idle' && chat.replay().events.filter(event => event.kind === 'user').length === 2);
    assert.equal(notices().length, 1);
    assert.match(notices()[0].text, /MCP 2개.*docs \(연결 실패\), auth \(로그인 필요\)/);
    assert.doesNotMatch(notices()[0].text, /ok \(/);
    // Back on an account whose servers all connect: nothing to tell.
    await chat.set({ account: 'cli' });
    await chat.send('three'); await until(() => chat.state().status === 'idle' && chat.replay().events.filter(event => event.kind === 'user').length === 3);
    assert.equal(notices().length, 1);
  } finally { await chat.close().catch(() => {}); await removeDir(dir); }
});
