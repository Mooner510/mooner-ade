import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const BUS_DIR = path.resolve(import.meta.dirname, '../apps/desktop/builtin-plugins/agent-bus');

// An MCP client for mcp.mjs: what an agent's CLI does.
function mcpClient(args, env) {
  const child = spawn(process.execPath, [path.join(BUS_DIR, 'mcp.mjs'), '--stdio', ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const pending = new Map();
  readline.createInterface({ input: child.stdout }).on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message); });
  let next = 0;
  return {
    call: (method, params) => new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }),
    close: () => { child.stdin.end(); child.kill(); }
  };
}
const chatText = result => JSON.parse(result.result.content[0].text);

// The plugin process the way the app runs it: a Node child with an IPC channel. This test plays the app and the local server.
function spawnHost(t) {
  const child = fork(path.join(BUS_DIR, 'host.mjs'), [], { cwd: BUS_DIR, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }), log = [], waiters = [];
  child.on('message', message => {
    log.push(message);
    if (message.type === 'workspace' && message.op === 'api') {
      const reply = value => child.send({ type: 'workspace', op: 'api-result', session: 'bus', id: message.id, ok: true, value });
      if (message.action === 'chat/peers') reply([
        { id: 'claude-1', projectId: 'p1', project: 'proj', agent: 'claude', title: 'Backend', status: 'idle', cwd: 'C:\\w' },
        { id: 'codex-1', tabId: 'tab-9', projectId: 'p1', project: 'proj', agent: 'codex', title: '', status: 'idle', cwd: 'C:\\w' }]);
      else if (message.action === 'chat/send') reply({});
    }
    for (const waiter of [...waiters]) if (waiter.test(message)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  const next = test => log.find(test) ?? new Promise(resolve => waiters.push({ test, resolve }));
  const act = (action, values, item) => new Promise(resolve => {
    const id = `a${Math.random()}`, listener = message => { if (message.type === 'action-result' && message.id === id) { child.off('message', listener); resolve(message); } };
    child.on('message', listener); child.send({ type: 'action', id, action, values, ...(item && { item }) });
  });
  t.after(() => child.kill());
  return { child, log, next, act, init: storage => child.send({ type: 'init', apiVersion: 1, id: 'agent-bus', appVersion: '0', dataDir: os.tmpdir(), storage }) };
}

test('the host serves the MCP server over loopback, reaches the chats through its workspace session and applies its settings', async t => {
  const host = spawnHost(t);
  host.init({ settings: { maxLength: 300 } });
  const offered = await host.next(message => message.type === 'terminal');
  await host.next(message => message.type === 'ready');
  assert.deepEqual([offered.autoApprove, offered.mcpArgs[0], offered.mcpArgs[2]], [true, '--port', '--token']);
  assert.equal(host.log.some(message => message.type === 'workspace'), false, 'no workspace session is held while nothing happens (an open one blocks app updates)');
  const saved = host.log.find(message => message.type === 'storage').value;
  assert.deepEqual([saved.settings.maxLength, saved.link.port, saved.link.token], [300, Number(offered.mcpArgs[1]), offered.mcpArgs[3]]);
  const view = (await host.next(message => message.type === 'view')).view;
  assert.equal(view.fields.find(field => field.key === 'maxLength').value, '300');
  assert.deepEqual(view.actions.map(action => action.id), ['save', 'reset', 'clear-log']);

  const client = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'claude-1', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => client.close());
  await client.call('initialize', { protocolVersion: '2025-06-18' });
  const peers = chatText(await client.call('tools/call', { name: 'list_peers', arguments: {} }));
  assert.deepEqual([peers.you.title, peers.peers.map(peer => peer.id)], ['Backend', ['codex-1']]);
  assert.equal(host.log.filter(message => message.type === 'workspace' && message.op === 'open' && message.session === 'bus').length, 1, 'opened on the first call');
  const sent = chatText(await client.call('tools/call', { name: 'send_message', arguments: { to: 'codex', message: 'please review' } }));
  assert.equal(sent.results[0].status, 'delivered');
  const byTab = chatText(await client.call('tools/call', { name: 'send_message', arguments: { to: 'tab-9', message: 'by tab' } }));
  assert.equal(byTab.results[0].status, 'delivered', 'a sidebar tab id reaches its chat');
  const call = host.log.find(message => message.type === 'workspace' && message.action === 'chat/send');
  assert.deepEqual([call.input.projectId, call.input.id], ['p1', 'codex-1']);
  assert.match(call.input.text, /please review$/);
  assert.match((await client.call('tools/call', { name: 'send_message', arguments: { to: 'codex', message: 'x'.repeat(301) } })).result.content[0].text, /limit is 300/, 'the saved settings apply');

  // The settings page: a bad value is refused with its reason; a good one applies at once and is saved.
  const values = Object.fromEntries(view.fields.map(field => [field.key, field.value]));
  assert.match((await host.act('save', { ...values, maxLength: '99' })).error, /정수/);
  assert.equal((await host.act('save', { ...values, maxLength: '1000', autoApprove: 'false' })).ok, true);
  assert.equal(host.log.filter(message => message.type === 'terminal').at(-1).autoApprove, false, 'a changed auto-approval is offered to the chats again');
  assert.equal(host.log.filter(message => message.type === 'storage').at(-1).value.settings.maxLength, 1000);
  assert.equal(chatText(await client.call('tools/call', { name: 'send_message', arguments: { to: 'codex', message: 'x'.repeat(301) } })).results[0].status, 'delivered');
  assert.equal((await host.act('reset')).ok, true);
  assert.equal(host.log.filter(message => message.type === 'storage').at(-1).value.settings.maxLength, 8000);
  assert.equal((await host.act('nothing')).ok, false);
});

test('a restarted host listens on the same port with the same token, and a wrong token is refused', async t => {
  const first = spawnHost(t);
  first.init(null);
  const offered = await first.next(message => message.type === 'terminal');
  await first.next(message => message.type === 'ready');
  const storage = first.log.find(message => message.type === 'storage').value;
  first.child.send({ type: 'shutdown' });
  await new Promise(resolve => first.child.once('exit', resolve));

  const second = spawnHost(t);
  second.init(storage);
  const again = await second.next(message => message.type === 'terminal');
  assert.deepEqual(again.mcpArgs.slice(0, 4), offered.mcpArgs.slice(0, 4), 'chats started before the restart keep reaching the bus');
  const env = { ADE_CHAT_ID: 'claude-1', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' };
  const known = mcpClient(again.mcpArgs, env), intruder = mcpClient(['--port', again.mcpArgs[1], '--token', 'f'.repeat(48)], env);
  t.after(() => { known.close(); intruder.close(); });
  assert.notEqual((await known.call('tools/call', { name: 'list_peers', arguments: {} })).result.isError, true);
  const refused = await intruder.call('tools/call', { name: 'list_peers', arguments: {} });
  assert.deepEqual([refused.result.isError, refused.result.content[0].text], [true, 'Not allowed.']);
});

test('the host opens its workspace session again after the server restarted', async t => {
  const host = spawnHost(t);
  host.init(null);
  const offered = await host.next(message => message.type === 'terminal');
  await host.next(message => message.type === 'ready');
  const opens = () => host.log.filter(message => message.type === 'workspace' && message.op === 'open').length;
  const client = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'claude-1', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => client.close());
  assert.equal(chatText(await client.call('tools/call', { name: 'list_peers', arguments: {} })).peers.length, 1);
  assert.equal(opens(), 1);
  assert.equal(chatText(await client.call('tools/call', { name: 'list_peers', arguments: {} })).peers.length, 1);
  assert.equal(opens(), 1, 'the open session is reused');
  host.child.send({ type: 'workspace', op: 'reset' });
  assert.equal(chatText(await client.call('tools/call', { name: 'list_peers', arguments: {} })).peers.length, 1, 'works after the server restarted');
  assert.equal(opens(), 2, 'a new session was opened for it');
});

test('the host asks the app for the connected PCs, shows a row for each, lists their chats, and answers what a PC asks of it', async t => {
  const host = spawnHost(t);
  host.init({ settings: { remotePcs: { 'd:C': false } } });
  const offered = await host.next(message => message.type === 'terminal');
  await host.next(message => message.type === 'ready');
  // The app says which PCs are connected: each becomes a row on the settings page (on unless it was turned off), and is remembered.
  host.child.send({ type: 'peerbus', op: 'pcs', pcs: [{ id: 'h:B', name: 'PC-B' }, { id: 'd:C', name: 'PC-C' }, { id: 'bad id', name: 'x' }] });
  const view = (await host.next(message => message.type === 'view' && message.view.lists?.[0]?.items.length === 2)).view;
  assert.deepEqual(view.lists[0].items.map(item => [item.label, item.tag.text, item.actions.map(action => action.id)]), [['PC-B', '연결됨', ['pc-check', 'pc-off']], ['PC-C', '꺼짐', ['pc-on']]]);
  assert.deepEqual((await host.next(message => message.type === 'storage' && message.value.pcs?.['d:C'])).value.pcs, { 'h:B': 'PC-B', 'd:C': 'PC-C' });

  const client = mcpClient(offered.mcpArgs, { ADE_CHAT_ID: 'claude-1', ADE_PROJECT_ID: 'p1', ADE_CHAT_AGENT: 'claude' });
  t.after(() => client.close());
  const listing = client.call('tools/call', { name: 'list_peers', arguments: {} });
  const asked = await host.next(message => message.type === 'peerbus' && message.op === 'list');
  host.child.send({ type: 'peerbus', op: 'result', id: asked.id, ok: true, value: [{ id: 'h:B', name: 'PC-B' }, { id: 'd:C', name: 'PC-C' }] });
  const call = await host.next(message => message.type === 'peerbus' && message.op === 'call');
  assert.deepEqual([call.peer, call.action], ['h:B', 'peers'], 'only the PC that is switched on is asked');
  host.child.send({ type: 'peerbus', op: 'result', id: call.id, ok: true, value: [{ id: 'codex-b', projectId: 'pb', agent: 'codex', title: 'Reviewer', status: 'idle', cwd: '/their/path' }] });
  const listed = chatText(await listing), peers = listed.peers;
  assert.deepEqual(peers.map(peer => [peer.id, peer.pc, peer.cwd]), [['codex-1', undefined, 'C:\\w'], ['codex-b', 'PC-B', undefined]]);
  // The agent also sees why each PC shows what it shows: B is listed, C is switched off (and was not asked).
  assert.deepEqual(listed.pcs.map(item => [item.id, item.state, item.enabled]), [['h:B', 'connected', true], ['d:C', 'off', false]]);

  // What a PC asks of this one: answered with the peer the app names, and a PC that is off gets REMOTE_OFF.
  host.child.send({ type: 'peerbus', op: 'incoming', id: 5, peer: { id: 'h:B', name: 'PC-B' }, action: 'peers', input: {} });
  const reply = await host.next(message => message.type === 'peerbus' && message.op === 'reply' && message.id === 5);
  assert.deepEqual([reply.ok, reply.value.map(item => item.id), reply.value.some(item => 'cwd' in item)], [true, ['claude-1', 'codex-1'], false]);
  host.child.send({ type: 'peerbus', op: 'incoming', id: 6, peer: { id: 'd:C', name: 'PC-C' }, action: 'peers', input: {} });
  const off = await host.next(message => message.type === 'peerbus' && message.op === 'reply' && message.id === 6);
  assert.deepEqual([off.ok, off.error.code], [false, 'REMOTE_OFF']);
  // Turning a PC on from the page is saved like any other setting.
  const saved = await host.act('pc-on', {}, view.lists[0].items[1].id);
  assert.equal(saved.ok, true);
  host.child.send({ type: 'peerbus', op: 'incoming', id: 7, peer: { id: 'd:C', name: 'PC-C' }, action: 'peers', input: {} });
  assert.equal((await host.next(message => message.type === 'peerbus' && message.op === 'reply' && message.id === 7)).ok, true);
});

test('a PC connected both ways is one row; its buttons act at once on both connections, and the state comes from asking it', async t => {
  const host = spawnHost(t);
  // Off on purpose for the PC's own connection before: a reset of the form must not turn it back on.
  host.init({ settings: { maxLength: 300, remotePcs: { 'h:OFF': false } }, pcs: { 'h:OFF': 'OFF-PC' }, pcScopes: { 'h:OFF': 'peer' } });
  await host.next(message => message.type === 'ready');
  const answers = { peers: () => ({ ok: true, value: [] }), check: () => ({ ok: true, value: { check: 1, ok: true } }) };
  const asked = [];
  host.child.on('message', message => {
    if (message.type !== 'peerbus' || message.op === 'reply') return;
    asked.push(message);
    const pcs = [{ id: 'd:W', name: 'ADE - DESKTOP-W', scope: 'peer' }];
    const reply = message.op === 'list' ? { ok: true, value: pcs } : message.op === 'call' ? (message.input.check ? answers.check() : answers.peers()) : { ok: true, value: null };
    host.child.send({ type: 'peerbus', op: 'result', id: message.id, ...reply });
  });
  const rowOf = view => view.lists?.[0].items.find(item => item.label === 'DESKTOP-W');
  const rowWhen = async test => { for (;;) { const found = rowOf(host.log.findLast(message => message.type === 'view').view); if (found && test(found)) return found; await new Promise(resolve => setTimeout(resolve, 50)); } };
  host.child.send({ type: 'peerbus', op: 'pcs', pcs: [{ id: 'd:W', name: 'ADE - DESKTOP-W', scope: 'peer' }], links: [{ id: 'h:W2', name: 'DESKTOP-W', state: 'ended', reason: '그 PC에서 거절했습니다.' }] });
  const ready = await rowWhen(row => row.tag.text === '사용 가능');
  assert.match(ready.detail, /두 PC 모두/, 'asked by itself soon after it connected, both ways');
  // Turned off: at once, for both connections, and the PC's requests are refused.
  assert.equal((await host.act('pc-off', {}, ready.id)).ok, true);
  const stored = () => host.log.findLast(message => message.type === 'storage').value.settings.remotePcs;
  assert.deepEqual(stored(), { 'h:OFF': false, 'd:W': false, 'h:W2': false });
  assert.equal(rowOf(host.log.findLast(message => message.type === 'view').view).tag.text, '꺼짐');
  host.child.send({ type: 'peerbus', op: 'incoming', id: 90, peer: { id: 'd:W', name: 'ADE - DESKTOP-W', scope: 'peer' }, action: 'peers', input: {} });
  assert.equal((await host.next(message => message.op === 'reply' && message.id === 90)).error.code, 'REMOTE_OFF');
  await rowWhen(row => /거절했습니다/.test(row.detail));
  // Back on, and now that PC has this one off: the row says where to fix it.
  answers.peers = () => ({ ok: false, error: { code: 'REMOTE_OFF', message: 'off' } });
  assert.equal((await host.act('pc-on', {}, ready.id)).ok, true);
  assert.deepEqual(stored(), { 'h:OFF': false, 'd:W': true, 'h:W2': true });
  assert.match((await rowWhen(row => row.tag.text === '그 PC에서 꺼짐')).detail, /그 PC의 설정/);
  assert.equal((await host.act('pc-check', {}, ready.id)).ok, false);
  // Its person turned it on there: the first thing it asks ends the old state without anyone pressing anything here.
  answers.peers = () => ({ ok: true, value: [] });
  host.child.send({ type: 'peerbus', op: 'incoming', id: 91, peer: { id: 'd:W', name: 'ADE - DESKTOP-W', scope: 'peer' }, action: 'peers', input: {} });
  await rowWhen(row => row.tag.text === '사용 가능');
  // Connect again goes to the app with this PC's own connection.
  assert.equal((await host.act('pc-retry', {}, ready.id)).ok, true);
  assert.deepEqual(asked.filter(message => message.op === 'retry').map(message => message.peer), ['h:W2']);
  // The form's reset leaves the PCs alone; a connected PC cannot be forgotten, one that is not can, and its "off" stays.
  assert.equal((await host.act('reset')).ok, true);
  assert.deepEqual(stored(), { 'h:OFF': false, 'd:W': true, 'h:W2': true });
  assert.equal((await host.act('pc-forget', {}, ready.id)).ok, false);
  const other = host.log.findLast(message => message.type === 'view').view.lists[0].items.find(item => item.label === 'OFF-PC');
  assert.equal((await host.act('pc-forget', {}, other.id)).ok, true);
  assert.equal(stored()['h:OFF'], false);
  assert.ok(!host.log.findLast(message => message.type === 'view').view.lists[0].items.some(item => item.label === 'OFF-PC'));
  assert.equal((await host.act('pc-on', {}, 'pc-nothing')).ok, false);
});
