import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { descendantsOf, killAgentTree, stopAgents, trackAgent } from '../apps/local-server/src/agent-tree.js';

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (test, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await new Promise(resolve => setTimeout(resolve, 25)); } return false; };

test('descendantsOf lists everything below a process, deepest first', () => {
  const table = [[10, 1], [11, 10], [12, 11], [13, 10], [20, 1], [21, 20]];
  assert.deepEqual(descendantsOf(10, table), [12, 11, 13]);
  assert.deepEqual(descendantsOf(99, table), []);
});

test('stopAgents stops the tracked CLI and what it started, and leaves other processes alone', () => {
  const child = { pid: 10, exitCode: null, signalCode: null, once() {} };
  const done = { pid: 20, exitCode: 0, signalCode: null, once() {} };
  trackAgent(child); trackAgent(done);
  const killed = [];
  const roots = stopAgents('SIGTERM', { platform: 'darwin', kill: (pid, signal) => killed.push([pid, signal]), table: [[10, 1], [11, 10], [12, 11], [20, 1], [21, 20], [30, 1]] });
  assert.deepEqual(roots, [10], 'a CLI that already ended is not touched');
  assert.deepEqual(killed, [[12, 'SIGTERM'], [11, 'SIGTERM'], [10, 'SIGTERM']], 'children first, the CLI last, nothing else');
  assert.deepEqual(stopAgents('SIGTERM', { platform: 'darwin', kill: () => assert.fail('nothing is tracked any more') }), []);
});

test('on Windows the tree is taken down with taskkill', () => {
  trackAgent({ pid: 77, exitCode: null, signalCode: null, once() {} });
  const runs = [];
  stopAgents('SIGTERM', { platform: 'win32', run: (...args) => runs.push(args.slice(0, 2)) });
  assert.deepEqual(runs, [['taskkill', ['/pid', '77', '/T', '/F']]]);
});

test('a real CLI and the server it started both end', { skip: process.platform === 'win32' }, async t => {
  // The "CLI" starts a helper of its own, like cursor-agent does with an MCP server, then idles.
  const script = "const { spawn } = require('node:child_process'); const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); process.stdout.write(String(helper.pid) + '\\n'); setInterval(() => {}, 1000);";
  const child = trackAgent(spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'] }));
  const helper = await new Promise(resolve => child.stdout.once('data', chunk => resolve(Number(String(chunk).trim()))));
  t.after(() => { for (const pid of [child.pid, helper]) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } });
  assert.ok(alive(child.pid) && alive(helper));
  stopAgents('SIGKILL');
  assert.ok(await until(() => !alive(child.pid) && !alive(helper)), 'neither is left behind');
});

test('killAgentTree ends a CLI with what it started: by pid on macOS and Linux, with taskkill on Windows', () => {
  const killed = [], proc = { pid: 10, exitCode: null, signalCode: null, kill: signal => killed.push(['proc', signal]) };
  killAgentTree(proc, 'SIGTERM', { platform: 'darwin', kill: (pid, signal) => killed.push([pid, signal]), table: [[10, 1], [11, 10], [12, 11], [30, 1]] });
  assert.deepEqual(killed, [['proc', 'SIGTERM'], [12, 'SIGTERM'], [11, 'SIGTERM']]);
  const runs = [], windows = { pid: 77, exitCode: null, signalCode: null, kill() {} };
  killAgentTree(windows, 'SIGTERM', { platform: 'win32', run: (...args) => runs.push(args.slice(0, 2)) });
  assert.deepEqual(runs, [['taskkill', ['/pid', '77', '/T', '/F']]]);
  killAgentTree({ pid: 78, exitCode: 0, signalCode: null, kill() {} }, 'SIGTERM', { platform: 'win32', run: () => assert.fail('an ended process has no tree to take down') });
  killAgentTree({ kill: () => killed.push('fake') }, 'SIGTERM', { platform: 'darwin' });
  assert.equal(killed.at(-1), 'fake', 'a process object without a pid is still killed');
});
