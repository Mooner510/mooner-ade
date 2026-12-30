import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHubSession } from '../apps/ade-cli/hub.mjs';
import { conversations } from '../apps/ade-cli/conversations.mjs';
import { callHost, openHost } from '../apps/ade-cli/client.mjs';
import { listCommandHosts } from '../apps/ade-cli/hosts.mjs';
import { record, bytes } from '../apps/ade-cli/wire.mjs';

const requireRuntime = createRequire(new URL('../apps/local-server/package.json', import.meta.url));
const { WebSocketServer } = requireRuntime('ws');
const cli = fileURLToPath(new URL('../apps/ade-cli/ade.mjs', import.meta.url));

function next(emitter, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const listener = value => { if (predicate(value)) finish(null, value); };
    const timer = setTimeout(() => finish(new Error(`No matching ${event}`)), 8000);
    function finish(error, value) {
      clearTimeout(timer);
      emitter.off(event, listener);
      if (error) reject(error); else resolve(value);
    }
    emitter.on(event, listener);
  });
}

function fakeHub() {
  let serial = 0;
  let origin;
  const devices = new Map(), hosts = new Map(), relays = new Map();
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const data of req) body.push(data);
    const input = body.length ? JSON.parse(Buffer.concat(body)) : {};
    const send = value => res.end(JSON.stringify(value));
    switch (req.url) {
      case '/v1/enroll/start': {
        const id = `device-${++serial}`;
        devices.set(id, { id, ...input });
        send({ verifyUrl: origin + '/enroll', userCode: 'FAKECODE', enrollId: id, pollToken: id, interval: 1, expiresIn: 60 });
        break;
      }
      case '/v1/enroll/poll': send({ status: 'approved', account: { name: 'test-ade-account' },
        device: devices.get(input.enrollId), accessToken: input.enrollId, refreshToken: 'test', accessExpiresIn: 3600 }); break;
      case '/v1/hosts': send({ hosts: [...devices.values()].filter(device => device.kind === 'host').map(device => ({
        ...device, online: hosts.has(device.id), version: 'cli-1'
      })) }); break;
      default: res.writeHead(404).end();
    }
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const device = devices.get(req.headers.authorization?.slice(7));
    if (!device) return socket.destroy();
    const { pathname } = new URL(req.url, origin);
    wss.handleUpgrade(req, socket, head, ws => {
      if (pathname === '/v1/host') {
        ws.on('message', data => {
          const message = JSON.parse(data);
          if (message.type === 'presence') hosts.set(device.id, ws);
          if (message.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
        });
        ws.on('close', () => hosts.delete(device.id));
      } else if (pathname.startsWith('/v1/connect/')) {
        const host = hosts.get(pathname.split('/').at(-1));
        if (!host || device.kind !== 'desktop') return ws.close();
        const relayId = `relay-${++serial}`;
        const relay = { client: ws, queued: [] };
        relays.set(relayId, relay);
        ws.on('message', data => relay.host ? relay.host.send(data) : relay.queued.push(data));
        ws.on('close', () => { relays.delete(relayId); relay.host?.close(); });
        host.send(JSON.stringify({ type: 'relay/open', relayId, mode: 'session', device }));
      } else {
        const relay = relays.get(pathname.split('/').at(-1));
        if (!relay) return ws.close();
        relay.host = ws;
        ws.on('message', data => relay.client.send(data));
        ws.on('close', () => relay.client.close());
        for (const data of relay.queued) ws.send(data);
      }
    });
  });
  return {
    async start() {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin = `http://127.0.0.1:${server.address().port}`;
      return origin;
    },
    close() {
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections();
      server.close();
      wss.close();
    }
  };
}

test('ADE CLI persists device profiles and exchanges Desktop and Code messages through the Hub', {
  timeout: 30000, skip: process.platform === 'win32'
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-cli-gate-test-'));
  const hub = fakeHub();
  const origin = await hub.start();
  const stateDir = join(dir, 'host');
  const secondDir = join(dir, 'second-host');
  const hostLogin = createHubSession('host', origin, { directory: stateDir });
  const secondLogin = createHubSession('host', origin, { directory: secondDir });
  const client = createHubSession('client', origin, { directory: join(dir, 'client') });
  const signal = AbortSignal.timeout(25_000);
  const children = [];
  t.after(async () => {
    for (const child of children) child.stdin?.end();
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(children.map(child => child.exitCode !== null || child.signalCode !== null ? undefined : once(child, 'exit')));
    hostLogin.close();
    secondLogin.close();
    client.close();
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await Promise.all([
    hostLogin.login('Fixture PC', () => {}, signal),
    secondLogin.login('Fixture PC', () => {}, signal),
    client.login('Fixture client', () => {}, signal)
  ]);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}\nconst resumed = process.argv.includes('--resume');\nconst prompt = require('node:fs').readFileSync(0, 'utf8');\nconsole.log(JSON.stringify({ result: (resumed ? 'resumed: ' : 'new: ') + prompt, session_id: '1a2b3c4d-0000-0000-0000-123456789abc' }));\n`, { mode: 0o700 });
  const env = { ...process.env, ADE_CLI_STATE_DIR: stateDir, ADE_HUB_URL: origin, ZDOTDIR: dir, PATH: `${bin}:${process.env.PATH}` };
  const run = (args, directory = stateDir) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...env, ADE_CLI_STATE_DIR: directory }, stdio: ['pipe', 'pipe', 'pipe']
    });
    children.push(child);
    return child;
  };

  let host = run(['host', '--messages-only', '--claude-code']);
  await next(host.stderr, 'data', chunk => String(chunk).includes('is online'));
  const secondHost = run(['host', '--messages-only'], secondDir);
  await next(secondHost.stderr, 'data', chunk => String(chunk).includes('is online'));
  const devices = await listCommandHosts(client);
  const device = devices.find(item => item.id === hostLogin.get().id);
  const secondDevice = devices.find(item => item.id === secondLogin.get().id);
  const request = payload => callHost(client, device, payload, signal);

  await request({ op: 'profile/save', alias: 'Desk', note: 'Local note', memory: 'Local memory' });
  assert.equal((await request({ op: 'profile' })).commands, false);
  const denied = await openHost(client, device, signal);
  await denied.channel.send(record.RUN, { command: 'echo unexpected', tty: false });
  const refusal = await denied.channel.receive();
  assert.equal(refusal.type, record.ERROR);
  assert.match(bytes(refusal.data).message, /messages only/);
  denied.link.close();

  const desktop = run(['desktop-mcp']);
  const lines = createInterface({ input: desktop.stdout });
  let id = 0;
  async function tool(name, args = {}) {
    const callId = ++id;
    const response = next(lines, 'line', line => JSON.parse(line).id === callId);
    desktop.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: callId, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    const result = JSON.parse(await response).result;
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const delivery = { op: 'send', provider: 'desktop', id: 'aabbccdd-0000-0000-0000-123456789abc', text: 'Hello Desktop' };
  await request(delivery);
  await request(delivery);
  assert.equal((await tool('read_inbox')).length, 1);
  const reply = await tool('reply', { id: delivery.id, text: 'Desktop reply' });
  assert.equal((await tool('reply', { id: delivery.id, text: 'Duplicate attempt' })).id, reply.id);
  await tool('send', { text: 'Desktop started this message' });
  assert.deepEqual((await request({ op: 'messages', provider: 'desktop' })).messages.map(row => row.text),
    ['Hello Desktop', 'Desktop reply', 'Desktop started this message']);
  assert.equal(await tool('read_device_memory'), 'Local memory');

  async function codeReply(id, text) {
    await request({ op: 'send', provider: 'code', id, text });
    for (let attempt = 0; attempt < 30; attempt++) {
      const { messages } = await request({ op: 'messages', provider: 'code' });
      const response = messages.find(message => message.replyTo === id);
      if (response) return response.text;
      await delay(100);
    }
    assert.fail('No Claude Code reply');
  }
  assert.match(await codeReply('11111111-0000-0000-0000-123456789abc', 'Code prompt'), /new: .*Local memory/s);
  assert.match(await codeReply('22222222-0000-0000-0000-123456789abc', 'Follow up'), /^resumed:/);

  host.kill();
  await once(host, 'exit');
  host = run(['host']);
  await next(host.stderr, 'data', chunk => String(chunk).includes('is online'));
  const local = conversations(`${origin}|${device.id}`, stateDir);
  assert.deepEqual(local.getProfile(), { alias: 'Desk', note: 'Local note', memory: 'Local memory' });
  local.close();

  assert.deepEqual(new Set((await listCommandHosts(client)).map(item => item.id)), new Set([device.id, secondDevice.id]));
  await callHost(client, secondDevice, { ...delivery, text: 'Hello second host' }, signal);
  assert.equal((await callHost(client, secondDevice, { op: 'messages', provider: 'desktop' }, signal)).messages[0].text, 'Hello second host');

  const terminal = await openHost(client, device, signal);
  try {
    await terminal.channel.send(record.RUN, { shell: true, tty: true, cols: 80, rows: 24 });
    await terminal.channel.send(record.INPUT, Buffer.from("printf '\npty-connected\n'; exit 0\r"));
    let output = '';
    for (;;) {
      const frame = await terminal.channel.receive();
      if (frame.type === record.EXIT) {
        assert.equal(bytes(frame.data).code, 0);
        break;
      }
      assert.equal(frame.type, record.STDOUT, frame.type === record.ERROR ? bytes(frame.data).message : undefined);
      output += frame.data.toString('utf8');
    }
    assert.match(output, /\r?\npty-connected/);
  } finally {
    terminal.link.close();
  }
});
