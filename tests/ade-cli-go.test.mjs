import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const { ADE_GO_BIN, ADE_TEST_HUB_BIN, ADE_TEST_GATE_DIR } = process.env;
const jsCli = new URL('../apps/ade-cli/', import.meta.url);

async function retry(fn) {
  let error;
  for (let attempt = 0; attempt < 80; attempt++) {
    try { return await fn(); } catch (e) { error = e; }
    await delay(125);
  }
  throw error;
}

function next(emitter, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const listener = value => {
      try {
        if (predicate(value)) finish(null, value);
      } catch (error) { finish(error); }
    };
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${event}`)), 12000);
    function finish(error, value) {
      clearTimeout(timer);
      emitter.off(event, listener);
      if (error) reject(error);
      else resolve(value);
    }
    emitter.on(event, listener);
  });
}

// DEV_LOGIN is available only on a local development Hub. Use its actual enrollment
// forms, including the cookies and CSRF tokens normally supplied by the browser.
async function approve(origin, code) {
  const cookies = new Map();
  const request = async (path, form) => {
    const res = await fetch(origin + path, {
      method: form ? 'POST' : 'GET',
      redirect: 'manual',
      headers: { Cookie: [...cookies.values()].join('; '), ...(form && { Origin: origin }) },
      body: form && new URLSearchParams(form)
    });
    for (const cookie of res.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      cookies.set(pair.split('=', 1)[0], pair);
    }
    return { status: res.status, text: await res.text() };
  };
  const url = '/enroll?code=' + encodeURIComponent(code);
  const csrf = response => response.text.match(/name="csrf" value="([^"]+)"/)?.[1];
  const login = await request(url);
  assert.ok(csrf(login));
  assert.equal((await request('/enroll/dev-login', { csrf: csrf(login), name: 'ade-go-test', code })).status, 303);
  const confirm = await request(url);
  const enrollId = confirm.text.match(/name="enrollId" value="([^"]+)"/)?.[1];
  assert.ok(enrollId);
  assert.equal((await request('/enroll/decide', {
    csrf: csrf(confirm), enrollId, deviceCode: code, decision: 'approve'
  })).status, 200);
}

test('Go CLI interoperates with deployed CLI Gate 0.2.0 through the local Hub', {
  timeout: 150000,
  skip: !ADE_GO_BIN || !ADE_TEST_HUB_BIN || !ADE_TEST_GATE_DIR ? 'Set the Go binary, development Hub binary and extracted CLI Gate paths' : false
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-go-test-'));
  const children = [];
  function track(child) {
    children.push(child);
    const exit = once(child, 'exit');
    // Capture stderr for assertions without printing fixture enrollment codes or tokens.
    child.errText = '';
    child.stderr.on('data', data => { child.errText += data; });
    child.done = exit;
    return child;
  }
  t.after(async () => {
    for (const child of [...children].reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        child.stdin?.end();
        child.kill();
      }
    }
    await Promise.all(children.map(child => child.done));
    rmSync(dir, { recursive: true, force: true });
  });
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const address = `127.0.0.1:${free.address().port}`;
  await new Promise(resolve => free.close(resolve));
  const origin = 'http://' + address;
  track(spawn(resolve(ADE_TEST_HUB_BIN), [], {
    env: { PATH: process.env.PATH, DEV_LOGIN: '1', HUB_ADDR: address },
    stdio: ['ignore', 'ignore', 'pipe']
  }));
  await retry(async () => assert.equal((await fetch(origin + '/readyz')).status, 200));
  const hostState = join(dir, 'node-host');
  const clientState = join(dir, 'go-client');
  const freshState = join(dir, 'go-host');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const prompt = require('node:fs').readFileSync(0, 'utf8');
const args = process.argv.slice(2);
const resume = args.includes('--resume') ? args[args.indexOf('--resume')+1] : null;
if (args[args.indexOf('--tools')+1] !== '' ||
    args[args.indexOf('--mcp-config')+1] !== '{"mcpServers":{}}') process.exit(2);
console.log(JSON.stringify({result: (resume ? 'resumed: ' : 'new: ') + prompt,
  session_id: resume || require('node:crypto').randomUUID()}));
`, { mode: 0o700 });

  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, ZDOTDIR: dir, SHELL: '/bin/sh',
    LANG: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
    ADE_HUB_URL: origin };
  const go = (args, state = hostState, executable = ADE_GO_BIN) => track(spawn(resolve(executable), args, {
    env: { ...env, ADE_CLI_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe']
  }));
  const node = (script, args = []) => track(spawn(process.execPath, ['--input-type=module', '-e', script, ...args], {
    env: { ...env, ADE_CLI_STATE_DIR: hostState }, stdio: ['pipe', 'pipe', 'pipe']
  }));
  async function finish(child, input = '', expected = 0) {
    let out = '';
    child.stdout.setEncoding('utf8').on('data', data => { out += data; });
    child.stdin.end(input);
    const [code] = await child.done;
    assert.equal(code, expected, child.errText);
    return out;
  }
  async function enroll(child) {
    const lines = createInterface({ input: child.stderr });
    try {
      const line = await next(lines, 'line', line => /approve code [A-Z0-9-]+/.test(line));
      await approve(origin, line.match(/approve code ([A-Z0-9-]+)/)[1]);
    } finally {
      lines.close();
    }
    await finish(child);
  }
  const legacyID = randomUUID();
  const codeSession = randomUUID();
  await enroll(node(`
    import { createHubSession } from ${JSON.stringify(new URL('hub.mjs', jsCli).href)};
    import { conversations } from ${JSON.stringify(new URL('conversations.mjs', jsCli).href)};
    import { randomUUID } from 'node:crypto';
    const hub = createHubSession('host');
    const registered = await hub.login('fixture-pc', (_, code) => console.error('approve code ' + code));
    const store = conversations(hub.origin + '|' + registered.id);
    store.setProfile({alias:'Node 별명',note:'Node 메모',memory:'Node 기억'});
    store.send('desktop', process.argv[1], 'Saved by Node');
    const task = store.send('code', randomUUID(), 'Prior Claude Code turn');
    store.claimCode();
    store.reply('code', task.id, 'Prior Claude Code reply', process.argv[2]);
    store.close();
    hub.close();
  `, [legacyID, codeSession]));

  // Force the first Go process to rotate the Node-written registration token.
  const db = new DatabaseSync(join(hostState, 'host.sqlite'));
  const registration = JSON.parse(db.prepare('SELECT session FROM login WHERE origin = ?').get(origin).session);
  db.prepare('UPDATE login SET session = ? WHERE origin = ?').run(JSON.stringify({ ...registration, expires: 0 }), origin);
  db.close();

  await enroll(go(['login', '--host', '--name', 'fresh-pc'], freshState));
  await enroll(go(['login'], clientState));
  const gateManifest = await import(pathToFileURL(join(resolve(ADE_TEST_GATE_DIR), 'plugin.json')), { with: { type: 'json' } });
  assert.equal(gateManifest.default.version, '0.2.0');
  const gate = track(fork(join(resolve(ADE_TEST_GATE_DIR), 'host.mjs'), [], {
    env, stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  }));
  function ipc(predicate) { return next(gate, 'message', predicate); }
  const ready = ipc(m => m.type === 'terminal');
  gate.send({ type: 'init', features: ['console.pty'] });
  const { mcpArgs: [port, key] } = await ready;
  function sendPage(data) {
    const request = randomUUID();
    const reply = ipc(m => m.type === 'page' && m.data?.request === request);
    gate.send({ type: 'page', panel: 'devices', op: 'message', data: { ...data, request } });
    return reply.then(({ data }) => {
      if (data.error) throw new Error(data.error);
      return data.value;
    });
  }
  const approval = ipc(m => m.type === 'page' && m.data?.enrollment);
  const login = sendPage({ op: 'login' });
  await approve(origin, (await approval).data.enrollment.code);
  assert.equal((await login).account, 'ade-go-test');
  async function gateTool(name, args = {}) {
    const res = await fetch(`http://127.0.0.1:${port}/tool`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key },
      body: JSON.stringify({ name, arguments: args })
    });
    return res.json();
  }
  const opt = ['host', '--messages-only', '--claude-code'];
  let host = go(opt);
  const hostID = registration.id;
  const fresh = go(opt, freshState);
  let freshID;
  await retry(async () => {
    const { result } = await gateTool('list_hosts');
    assert.ok(result.hosts.find(h => h.id === hostID && h.online && h.name === 'fixture-pc'));
    freshID = result.hosts.find(h => h.online && h.name === 'fresh-pc')?.id;
    assert.ok(freshID);
  });
  // Each conversation operation opens a relay. Stay within the Hub's 30/minute
  // client relay quota while testing against its unmodified development server.
  let lastRelay = 0;
  const panel = async (op, values = {}) => {
    await delay(Math.max(0, 2100 - (Date.now() - lastRelay)));
    lastRelay = Date.now();
    return sendPage({ op, host: hostID, ...values });
  };
  assert.deepEqual(await panel('profile'), {
    alias: 'Node 별명', note: 'Node 메모', memory: 'Node 기억', commands: false, code: true
  });
  assert.equal((await panel('messages', { provider: 'desktop' })).messages[0].id, legacyID);
  assert.equal((await panel('messages', { provider: 'code' })).messages[1].text, 'Prior Claude Code reply');
  assert.equal((await panel('profile/save', { alias: 'Go 별명' })).alias, 'Go 별명');
  assert.equal(JSON.parse(await finish(go(['profile']))).note, 'Node 메모');
  const configured = JSON.parse(await finish(go(['desktop-config']))).mcpServers.ade_cli;
  assert.equal(configured.env.ADE_CLI_STATE_DIR, hostState);
  assert.equal(configured.env.ADE_HUB_URL, origin);
  assert.deepEqual(configured.args, ['desktop-mcp']);
  const desktop = go(configured.args, hostState, configured.command);
  const lines = createInterface({ input: desktop.stdout });
  let id = 0;
  async function rpc(method, params) {
    const call = ++id;
    const response = next(lines, 'line', line => JSON.parse(line).id === call);
    desktop.stdin.write(JSON.stringify({ jsonrpc:'2.0', id:call, method, params }) + '\n');
    const { result } = JSON.parse(await response);
    assert.ok(result);
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    return result;
  }
  const tool = async (name, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments:args })).content[0].text);
  assert.equal((await rpc('initialize', { protocolVersion: '2025-11-25' })).protocolVersion, '2025-11-25');
  assert.equal((await rpc('tools/list')).tools.length, 4);
  assert.equal(await tool('read_device_memory'), 'Node 기억');
  const delivery = { provider:'desktop', id:randomUUID(), text:'Gate → Desktop' };
  await panel('send', delivery);
  await panel('send', delivery);
  assert.equal((await tool('read_inbox')).length, 2);
  const reply = await tool('reply', { id:delivery.id, text:'Desktop → Gate' });
  assert.equal((await tool('reply', { id:delivery.id, text:'Repeated reply' })).id, reply.id);
  await tool('send', { text:'Desktop initiated' });
  assert.deepEqual((await panel('messages', { provider:'desktop' })).messages.map(row => row.text),
    ['Saved by Node', 'Gate → Desktop', 'Desktop → Gate', 'Desktop initiated']);
  assert.ok(JSON.parse(await finish(go(['hosts','--json'], clientState))).some(h => h.id === hostID));
  const sent = JSON.parse(await finish(go(['message',hostID,'--text','Go client → Host'], clientState)));
  assert.equal(sent.text, 'Go client → Host');
  const history = await panel('messages', { provider:'desktop' });
  assert.ok(history.more);
  assert.equal((await panel('messages', { provider:'desktop', before:history.messages[0].seq })).messages[0].id, legacyID);

  for (const text of ['Code prompt', 'Follow up']) {
    const incoming = randomUUID();
    await panel('send', { provider:'code', id:incoming, text });
    let reply;
    for (let attempt = 0; attempt < 6; attempt++) {
      await delay(1100);
      const { messages } = await panel('messages', { provider:'code' });
      assert.notEqual(messages.find(row => row.id === incoming)?.state, 'failed', host.errText);
      reply = messages.find(row => row.replyTo === incoming);
      if (reply) break;
    }
    assert.match(reply?.text ?? '', /resumed: .*Node 기억/s);
    assert.ok(reply.text.endsWith(text));
  }
  for (const expected of ['new:', 'resumed:']) {
    const incoming = JSON.parse(await finish(go(['message',freshID,'--provider','code','--text','Fresh Code turn'], clientState)));
    let reply;
    for (let attempt = 0; attempt < 5; attempt++) {
      await delay(1100);
      const { messages } = JSON.parse(await finish(go(['message',freshID,'--provider','code'], clientState)));
      assert.notEqual(messages.find(row => row.id === incoming.id)?.state, 'failed', fresh.errText);
      reply = messages.find(row => row.replyTo === incoming.id);
      if (reply) break;
    }
    assert.equal(reply?.text, expected + ' Fresh Code turn');
  }

  const denied = await gateTool('run_command', { host:hostID, command:'printf unexpected' });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /messages only/);
  await assert.rejects(panel('terminal'), /메시지만/);

  host.kill();
  await host.done;
  await retry(async () => {
    const { result } = await gateTool('list_hosts');
    assert.equal(result.hosts.find(h => h.id === hostID).online, false);
  });
  host = go(['host']);
  await retry(async () => assert.equal((await panel('profile')).commands, true));
  assert.equal((await panel('profile')).alias, 'Go 별명');
  const remote = await gateTool('run_command', {
    host:hostID, command:"printf stdout; printf stderr >&2; exit 7"
  });
  assert.equal(remote.ok, true, remote.error);
  assert.deepEqual([remote.result.stdout, remote.result.stderr, remote.result.exitCode], ['stdout','stderr',7]);
  assert.equal(await finish(go(['run',hostID,'--','cat; exit 8'], clientState), 'piped 입력', 8), 'piped 입력');

  await panel('terminal');
  const run = randomUUID();
  const console = m => m.type === 'console' && m.run === run;
  const started = ipc(m => console(m) && m.op === 'started');
  const exited = ipc(m => console(m) && m.op === 'exit');
  let output = '';
  const onOutput = m => { if (console(m) && m.op === 'out') output += m.data; };
  gate.on('message', onOutput);
  gate.send({ type:'console', op:'pty', run, cols:80, rows:24 });
  await started;
  gate.send({ type:'console', op:'resize', run, cols:97, rows:36 });
  gate.send({ type:'console', op:'input', run, data:"stty size; printf '\\n%s\\n' '대화형 출력'; exit 9\r" });
  assert.equal((await exited).code, 9);
  assert.match(output, /36 97/);
  assert.match(output, /\r?\n대화형 출력\r?\n/);
  gate.off('message', onOutput);
  fresh.kill();
});
