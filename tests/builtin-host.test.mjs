import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSharedHost } from '../apps/desktop/src/builtin-host.js';
import { probeMcpHttp } from '../apps/desktop/src/plugin-core.js';

const DIR = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins');
const IDS = ['ade-control', 'agent-bus', 'orchestrator', 'scheduler'];

// The built-ins as the app runs them: one real shared process, each plugin a stand-in the test talks to as the plugin manager would.
function setup(t) {
  const launched = [], data = mkdtempSync(path.join(tmpdir(), 'ade-builtin-host-'));
  const shared = createSharedHost({ killAfterMs: 500, launch: () => {
    const child = spawn(process.execPath, [path.join(DIR, 'shared-host.mjs')], { cwd: DIR, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    launched.push(child);
    return child;
  } });
  t.after(() => { for (const child of launched) if (child.exitCode === null) child.kill(); rmSync(data, { recursive: true, force: true }); });
  const start = id => {
    const child = shared.spawn({ id, main: path.join(DIR, id, 'host.mjs') }), log = [], waiters = [];
    child.on('message', message => { log.push(message); for (const waiter of [...waiters]) if (waiter.test(message)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); } });
    const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
    child.send({ type: 'init', apiVersion: 3, id, appVersion: '9.9.9', dataDir: data, storage: null, apiVersions: [1, 2, 3] });
    return { child, log, exited, next: test => log.find(test) ?? new Promise(resolve => waiters.push({ test, resolve })) };
  };
  return { shared, launched, start };
}

test('the built-ins run in one process, each with its own channel, tools and stop', { timeout: 30_000 }, async t => {
  const { launched, start } = setup(t);
  const hosts = Object.fromEntries(IDS.map(id => [id, start(id)]));
  for (const id of IDS) await hosts[id].next(message => message.type === 'ready');
  assert.equal(launched.length, 1, 'one process for all of them');
  assert.ok(IDS.every(id => hosts[id].child.pid === launched[0].pid));

  // Each plugin's messages come back on its own stand-in: one HTTP server each, the tools listed without starting anything.
  const offers = Object.fromEntries(await Promise.all(IDS.map(async id => [id, await hosts[id].next(message => message.type === 'terminal')])));
  assert.equal(new Set(IDS.map(id => offers[id].mcpHttp.port)).size, IDS.length);
  const control = await probeMcpHttp({ url: `http://127.0.0.1:${offers['ade-control'].mcpHttp.port}/mcp`, token: offers['ade-control'].mcpHttp.token });
  assert.ok(control.some(tool => tool.name === 'ade_state'));
  const bus = await probeMcpHttp({ url: `http://127.0.0.1:${offers['agent-bus'].mcpHttp.port}/mcp`, token: offers['agent-bus'].mcpHttp.token });
  assert.ok(bus.some(tool => tool.name === 'list_peers'));
  await assert.rejects(probeMcpHttp({ url: `http://127.0.0.1:${offers['ade-control'].mcpHttp.port}/mcp`, token: 'f'.repeat(48) }), /HTTP 403/);

  // One stopped: only it exits, its listener closes, the others keep answering.
  hosts['agent-bus'].child.send({ type: 'shutdown' });
  assert.equal(await hosts['agent-bus'].exited, 0);
  assert.equal(hosts['agent-bus'].child.connected, false);
  await assert.rejects(probeMcpHttp({ url: `http://127.0.0.1:${offers['agent-bus'].mcpHttp.port}/mcp`, token: offers['agent-bus'].mcpHttp.token, timeoutMs: 2000 }));
  assert.ok((await probeMcpHttp({ url: `http://127.0.0.1:${offers['ade-control'].mcpHttp.port}/mcp`, token: offers['ade-control'].mcpHttp.token })).length > 0);
  assert.equal(launched[0].exitCode, null);

  // Started again in the same process: a fresh module (its state from the first run is gone), on the port it saved.
  const again = start('agent-bus');
  await again.next(message => message.type === 'ready');
  assert.equal(launched.length, 1);
  assert.ok((await probeMcpHttp({ url: `http://127.0.0.1:${(await again.next(message => message.type === 'terminal')).mcpHttp.port}/mcp`, token: (await again.next(message => message.type === 'terminal')).mcpHttp.token })).length > 0);

  // The last one stopped ends the process.
  const rest = [...IDS.filter(id => id !== 'agent-bus').map(id => hosts[id]), again];
  for (const host of rest) host.child.send({ type: 'shutdown' });
  await Promise.all(rest.map(host => host.exited));
  // It is asked to quit (and killed if it does not); the OS can take a moment to report the exit on a busy machine.
  // Under load it may not quit within the grace period, and is then ended with a signal (exitCode stays null, signalCode is set).
  if (launched[0].exitCode === null && launched[0].signalCode === null) await new Promise(resolve => launched[0].once('exit', resolve));
  assert.ok(launched[0].exitCode !== null || launched[0].signalCode !== null, 'no built-in left: the process is gone');
  // The next start launches a new one.
  const later = start('ade-control');
  await later.next(message => message.type === 'ready');
  assert.equal(launched.length, 2);
});

test('the shared process dying ends every built-in in it with its exit code', { timeout: 30_000 }, async t => {
  const { launched, start } = setup(t);
  const hosts = IDS.map(id => start(id));
  for (const host of hosts) await host.next(message => message.type === 'ready');
  launched[0].kill('SIGKILL');
  const codes = await Promise.all(hosts.map(host => host.exited));
  assert.ok(codes.every(code => Number.isInteger(code) && code !== 0), `every stand-in exited with a code: ${codes}`);
  assert.ok(hosts.every(host => host.child.connected === false && host.child.exitCode !== null));
});

test('a stand-in: messages before the module has loaded wait for it, kill cuts one plugin off, sends after exit fail', async () => {
  // A fake process: records envelopes, answers like the shared host would.
  const proc = Object.assign(new EventEmitter(), { pid: 42, connected: true, exitCode: null, signalCode: null, sent: [], send(envelope, done) { proc.sent.push(envelope); done?.(); return true; }, kill() { proc.exitCode = 0; proc.emit('exit', 0, null); } });
  const shared = createSharedHost({ launch: () => proc, killAfterMs: 50 });
  const a = shared.spawn({ id: 'a', main: '/x/a/host.mjs' }), b = shared.spawn({ id: 'b', main: '/x/b/host.mjs' });
  const [loadA, loadB] = proc.sent;
  assert.deepEqual([loadA.op, loadB.op], ['load', 'load']);
  assert.notEqual(loadA.key, loadB.key);
  a.send({ type: 'init' });
  assert.deepEqual(proc.sent.at(-1), { to: loadA.key, message: { type: 'init' } });
  const got = [];
  b.on('message', message => got.push(message));
  proc.emit('message', { from: loadB.key, message: { type: 'ready' } });
  proc.emit('message', { from: 'nobody', message: { type: 'ready' } });
  assert.deepEqual(got, [{ type: 'ready' }]);

  // Killed: the process is asked to cut it off; when it does not answer, the stand-in ends anyway.
  const exitA = new Promise(resolve => a.once('exit', resolve));
  a.kill();
  assert.deepEqual(proc.sent.at(-1), { op: 'kill', key: loadA.key });
  assert.equal(await exitA, 1);
  let error = null;
  a.send({ type: 'late' }, failure => { error = failure; });
  assert.ok(error, 'a send after exit fails');
  // The last one ending asks the process to quit.
  proc.emit('message', { from: loadB.key, exit: 0 });
  assert.equal(b.exitCode, 0);
  assert.deepEqual(proc.sent.at(-1), { op: 'quit' });
});
