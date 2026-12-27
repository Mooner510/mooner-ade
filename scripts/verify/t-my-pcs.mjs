// The user's own PCs end to end (docs/REMOTE_UI.md "내 PC끼리 자동 연결"): two real MoonerADEs, the real remote-access plugin in each, a real local Hub
// (mooner-ade-hub, dev login) and a phone. The person does what they do at home: sign each PC in once and pair the phone with each. Everything after
// that (the PCs reaching each other, agent messages, a closed chat, the remote window) has to work with nothing else set up.
//   the PCs   = Electron with its own profile, data and HOME, the fake `claude`, Chromium's mock keychain; native dialogs answered by my-pcs-hook.cjs;
//   the phone = this app's own link code signed in as a phone, introducing the PCs in the phone app's order (CircleSync.kt, mooner-webapps).
// Nothing touches the installed app, the real ~/.claude, the Keychain or the real Hub, and no browser or AI is used.
// Usage: node scripts/verify/t-my-pcs.mjs --hub <mooner-ade-hub> --plugins <mooner-ade-plugins> [--shots <dir>]   (needs apps/web/dist)
//   --android: the real phone app instead (a debug build installed on ANDROID_SERIAL, made with -PhubUrl=http://127.0.0.1:47213; it is signed in and paired by this).
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { buildKeychainGuard } from '../../apps/desktop/keychain-build.mjs';
import { createRemoteClient } from '../../apps/desktop/src/remote-link.js';
process.env.PHONE_E2E_RIG = 'ade-phone-my-pcs';
const { dir: rigDir, freePort, hubApprove, hubBinary, stagePlugin, startHub, ROOT, sleep, until, WebSocket } = await import('./phone-rig.mjs');

const argv = process.argv.slice(2), opt = (name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const hubDir = resolve(opt('--hub', join(ROOT, '../mooner-ade-hub'))), pluginsDir = resolve(opt('--plugins', join(ROOT, '../mooner-ade-plugins'))), shots = opt('--shots', '');
const android = argv.includes('--android');
const results = [], cleanups = [];
const assert = (value, message) => { if (!value) throw new Error(typeof message === 'string' ? message : JSON.stringify(message)); };
// Each step needs the one before it.
const check = async (name, fn) => {
  if (results.some(item => !item)) return;
  const at = Date.now();
  try { await fn(); results.push(true); console.log('PASS', name, `(${((Date.now() - at) / 1000).toFixed(1)}s)`); } catch (error) { results.push(false); console.log('FAIL', name, '—', error.stack?.split('\n').slice(0, 14).join('\n')); }
};
const temp = realpathSync(mkdtempSync(join(os.tmpdir(), 'ade-my-pcs-')));
cleanups.push(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }), () => rmSync(rigDir, { recursive: true, force: true }));

// ---- the Hub ---------------------------------------------------------------------------------------------------------------
const hubPort = android ? 47213 : await freePort(), hubUrl = `http://127.0.0.1:${hubPort}`;
const hub = startHub(hubBinary(hubDir), hubPort);
cleanups.push(() => hub.kill());
await until(async () => (await fetch(`${hubUrl}/healthz`)).ok, 15000, 100);
const plugin = stagePlugin(pluginsDir, join(temp, 'plugin'));

// ---- the PCs ---------------------------------------------------------------------------------------------------------------
const electron = createRequire(import.meta.url)(join(ROOT, 'apps/desktop/node_modules/electron'));
if (process.platform === 'darwin') buildKeychainGuard(join(ROOT, 'apps/desktop/dist/keychain-interaction.node'));
async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((open, reject) => { socket.once('open', open); socket.once('error', reject); });
  let id = 0; const waiting = new Map();
  socket.on('message', raw => { const message = JSON.parse(raw), item = waiting.get(message.id); if (!item) return; waiting.delete(message.id); if (message.error) item.reject(new Error(message.error.message)); else item.resolve(message.result); });
  const send = (method, params = {}) => new Promise((done, reject) => { const mine = ++id; waiting.set(mine, { resolve: done, reject }); socket.send(JSON.stringify({ id: mine, method, params })); });
  const ev = async code => {
    const result = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  await send('Runtime.enable');
  return { send, ev, waitFor: (code, ms = 20000) => until(() => ev(`return (${code})`), ms, 200),
    async shot(name) { if (!shots) return; mkdirSync(shots, { recursive: true }); const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64')); } };
}
async function pc(name) {
  const home = join(temp, name), data = join(home, 'data'), repo = join(home, 'project'), bin = join(ROOT, 'scripts/verify/bin');
  for (const path of [data, repo, join(home, 'user', 'plugins')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(repo, 'a.txt'), 'hello\n');
  cpSync(plugin.dir, join(home, 'user', 'plugins', plugin.id), { recursive: true });
  // A login shell of this HOME finds the fake `claude`, never the real one.
  for (const file of ['.zshrc', '.bash_profile', '.profile']) writeFileSync(join(home, file), `export PATH="${bin}:$PATH"\n`);
  writeFileSync(join(data, 'app-state.json'), JSON.stringify({ version: 1, openProjects: [], activeProjectId: '', settings: { theme: 'dark', onboarded: true, tourVersion: 2, defaultMode: 'chat', chatTipPending: false, chatPermissionAutoSet: true } }));
  const fakeLog = join(home, 'fake.jsonl'), dialogs = join(home, 'dialogs.jsonl'), port = await freePort();
  for (const [file, text] of [[fakeLog, ''], [dialogs, ''], [join(home, 'ctl.json'), '{}']]) writeFileSync(file, text);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ADE_|ELECTRON_|CLAUDE|ANTHROPIC|MOONER_|VERIFY_|PHONE_)/.test(key)));
  const child = spawn(electron, ['-r', join(ROOT, 'scripts/verify/my-pcs-hook.cjs'), join(ROOT, 'apps/desktop'), `--remote-debugging-port=${port}`, '--use-mock-keychain'], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: fakeLog, FAKE_CTL: join(home, 'ctl.json'), NODE_OPTIONS: `--require ${join(ROOT, 'scripts/verify/my-pcs-hook.cjs')}`, MY_PCS_NAME: name, MY_PCS_DIALOGS: dialogs,
      ADE_USER_DATA_DIR: join(home, 'user'), ADE_DATA_DIR: data, ADE_HUB_URL: hubUrl, MOONER_REMOTE_HUB_URL: hubUrl, ADE_REMOTE_NO_BROWSER: '1', MOONER_REMOTE_TEST_NO_BROWSER: '1', ADE_BUILTIN_UPDATES: 'off' } });
  const log = [];
  child.stdout.on('data', chunk => log.push(String(chunk))); child.stderr.on('data', chunk => log.push(String(chunk)));
  cleanups.unshift(() => new Promise(done => { if (child.exitCode !== null) return done(); const kill = setTimeout(() => child.kill('SIGKILL'), 5000); child.once('exit', () => { clearTimeout(kill); done(); }); child.kill('SIGTERM'); }));
  const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(item => item.type === 'page');
  const page = await until(async () => (await targets()).find(item => item.url.startsWith('http://127.0.0.1')), 30000, 300).then(attach).catch(error => { throw new Error(`${name}: ${error.message}\n${log.join('').slice(0, 1500)}`); });
  await page.waitFor('Boolean(window.adeDesktop?.remote && window.adeDesktop.plugins)');
  const lines = file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const api = (action, input = {}) => page.ev(`const response = await fetch('/api/${action}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(input))} }); const value = await response.json(); if (!response.ok) throw new Error('${action} ' + response.status + ' ' + JSON.stringify(value)); return value;`);
  const plugins = (call, ...args) => page.ev(`return await window.adeDesktop.plugins.${call}(${args.map(item => JSON.stringify(item)).join(', ')});`);
  const remote = (call, ...args) => page.ev(`return await window.adeDesktop.remote.${call}(${args.map(item => JSON.stringify(item)).join(', ')});`);
  const view = async () => (await plugins('state')).plugins.find(item => item.id === plugin.id)?.view ?? null;
  const me = { name, page, api, plugins, remote, view, targets, log, dialogs: () => lines(dialogs), starts: () => lines(fakeLog).filter(item => item.kind === 'stream'),
    info: async key => (await view())?.info?.find(item => item.key === key)?.value };
  // One of ADE's agent tools, called the way this chat's CLI calls it: over the address and key its own launch was given.
  me.tool = async (chatId, tool, args = {}) => {
    const file = join(data, me.projectId, 'chat', chatId, 'claude-mcp.json'), server = JSON.parse(readFileSync(file, 'utf8')).mcpServers.agent_bus;
    const response = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const text = await response.text(), answer = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
    assert(answer.result && !answer.result.isError, `${tool}: ${text.slice(0, 600)}`);
    return answer.result.content.map(item => item.text).join('\n');
  };
  me.thread = async chatId => JSON.stringify((await api('chat/history', { projectId: me.projectId, id: chatId }).catch(() => api('chat/open', { projectId: me.projectId, id: chatId, agent: 'claude', since: 0 }))));
  // An agent would outlive the app (pty-host.js): it is closed before the app is.
  const opened = new Set();
  cleanups.unshift(async () => { for (const id of opened) await api('chat/close', { projectId: me.projectId, id }).catch(() => {}); await sleep(500); });
  me.chat = async (chatId, text) => {
    opened.add(chatId);
    await api('chat/open', { projectId: me.projectId, id: chatId, agent: 'claude', since: 0 });
    await api('chat/send', { projectId: me.projectId, id: chatId, text });
    await until(() => existsSync(join(data, me.projectId, 'chat', chatId, 'claude-mcp.json')), 15000, 200);
  };
  me.projectId = (await until(() => api('project/open', { path: repo }), 20000, 300)).id; // the page signs in to its server first
  return me;
}

// ---- the phone: kept to what the phone app does (CircleSync.kt) ---------------------------------------------------------------
let sealed = null;
const phone = createRemoteClient({ store: { read: () => sealed, write: value => { sealed = value; } }, baseUrl: hubUrl, name: () => 'Test phone', platform: 'android', minPollMs: 200,
  loopback: async () => null, fetchImpl: (url, init) => fetch(url, String(url).endsWith('/v1/enroll/start') ? { ...init, body: JSON.stringify({ ...JSON.parse(init.body), kind: 'phone' }) } : init) });
const once = async (hostId, action, input) => {
  const link = phone.link(hostId, {});
  try { await link.whenOpen(); assert(link.hello.scope === 'control', `the phone got ${link.hello.scope}`); return await link.call(action, input); } finally { link.close(); }
};
const paired = new Map(), cards = new Map(), given = new Map();
const introduce = async (hostId, removed = []) => {
  const members = [...paired].filter(([id]) => id !== hostId).map(([id, host]) => ({ hostId: id, hostKey: host.key, name: host.name, ...cards.get(id), ready: Boolean(cards.get(hostId)) && given.get(id)?.get(hostId) === cards.get(hostId).clientId }));
  const { self } = await once(hostId, 'circle/sync', { v: 1, members, removed });
  assert(self.hostId === hostId, self);
  given.set(hostId, new Map(members.map(item => [item.hostId, item.clientId])));
  if (self.clientId) cards.set(hostId, { clientId: self.clientId, clientKey: self.clientKey }); else cards.delete(hostId);
};

async function pictureDialog(me, name) {
  const button = 'document.querySelector(".welcome-remote") ?? [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "다른 PC에 접속")';
  for (let i = 0; i < 4 && await me.page.ev('return Boolean(document.querySelector(".changelog[open]"))'); i++) { await me.page.ev('document.querySelector(".changelog").dispatchEvent(new Event("cancel", { cancelable: true }));'); await sleep(700); }
  await me.page.waitFor(`Boolean(${button})`); await me.page.ev(`(${button}).click();`);
  await me.page.waitFor('Boolean(document.querySelector(".remote-pc-list button"))'); await sleep(800);
  await me.page.shot(name);
  await me.page.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 860, deviceScaleFactor: 1, mobile: false }); await sleep(600);
  await me.page.shot(`${name}-narrow`); await me.page.send('Emulation.clearDeviceMetricsOverride');
  await me.page.ev('[...document.querySelectorAll(".remote-pc header button")].find(item => item.getAttribute("aria-label") === "닫기").click();'); await sleep(500);
}

const app = {};
try {
  let a, b;
  await check('two PCs start', async () => { [a, b] = await Promise.all([pc('STUDIO-MAC'), pc('DESKTOP-WIN')]); });
  for (const which of ['a', 'b']) await check(`PC ${which}: one sign-in in the browser turns remote access on, shows the QR code, and signs in the other two roles`, async () => {
    const me = which === 'a' ? a : b;
    if (!(await me.plugins('state')).enabled) await me.plugins('setEnabled', true);
    const item = (await me.plugins('rescan')).plugins.find(entry => entry.id === plugin.id);
    if (['new', 'changed'].includes(item.state)) await me.plugins('approve', item.folder);
    await until(async () => (await me.view())?.actions?.some(action => action.id === 'connect'), 20000, 200);
    await me.plugins('action', plugin.id, 'connect', {});
    const verifyUrl = await until(() => me.info('loginUrl'), 10000, 200);
    const { loopbackLink } = await hubApprove(hubUrl, { verifyUrl, userCode: await me.info('code') ?? '', name: 'e2e' });
    if (loopbackLink) assert((await fetch(loopbackLink, { redirect: 'manual' })).status < 400, 'the browser did not get back');
    await until(async () => (await me.view()).actions.some(action => action.id === 'disable'), 15000, 200);
    assert(!me.dialogs().some(entry => /원격 접속을 켤까요/.test(entry.message)), 'asked again to turn it on');
    await until(async () => (await me.remote('state')).signedIn, 15000, 200).catch(() => { throw new Error('"다른 PC에 접속" is not signed in'); });
    me.pairing = await until(() => me.info('pairing'), 10000, 200);
  });
  if (android) await check('the phone app signs in and pairs with both PCs', async () => {
    const { adbTool, findPage } = await import('./phone-adb.mjs'), { isMain } = await import('./phone-steps.mjs'), adb = app.adb = adbTool();
    adb.reverse(hubPort); cleanups.unshift(() => adb.unreverse(hubPort));
    adb.start();
    const page = app.page = await findPage(adb, isMain, 60000);
    await page.waitFor('document.querySelector("#root")?.children.length > 0', 30000);
    await page.tap('nav.bottom-nav button', '설정'); await sleep(500);
    if (!await page.ev('return Boolean(document.querySelector(".gate-card"))')) await page.tap('button.btn', '계정으로 로그인');
    const { code, url } = await page.waitFor(`(() => { const code = document.querySelector('.user-code')?.textContent; if (code) return { code };
      const el = document.querySelector('.signin-panel'); for (let f = el?.[Object.keys(el).find(k => k.startsWith('__reactFiber'))]; f; f = f.return) if (f.memoizedProps?.state?.verifyUrl) return { url: f.memoizedProps.state.verifyUrl }; })()`, 20000);
    const { appLink } = await hubApprove(hubUrl, { verifyUrl: url ?? `${hubUrl}/enroll?code=${code}`, userCode: code ?? '', name: 'e2e' });
    if (appLink) adb.view(appLink); else adb.start();
    await page.waitFor(`[...document.querySelectorAll('nav.bottom-nav button')].some(b => b.textContent.trim() === 'PC')`, 60000);
    for (const me of [a, b]) {
      adb.view(me.pairing);
      await page.waitFor('[...document.querySelectorAll("button")].some(b => b.textContent.includes("페어링 요청") && !b.disabled)', 20000); await sleep(500);
      await page.tap('button', '페어링 요청');
      await page.waitFor('document.body.innerText.includes("페어링했습니다")', 30000);
      await page.tap('button', '확인'); await sleep(500);
    }
    // Nothing more is done on the phone: the app introduces the two by itself.
    for (const [me, other] of [[b, a], [a, b]]) other.hostId = (await until(async () => (await me.remote('hosts')).find(item => item.name.includes(other.name)), 15000, 300)).hostId;
  });
  else await check('the phone signs in and pairs with both PCs', async () => {
    const started = await phone.signInStart(), waiting = phone.signInWait();
    await hubApprove(hubUrl, { verifyUrl: started.verifyUrl, userCode: started.userCode ?? '', name: 'e2e' });
    await waiting;
    for (const me of [a, b]) {
      const host = await phone.pair(me.pairing);
      assert(host.scope === 'control', host);
      me.hostId = host.hostId; paired.set(host.hostId, { key: sealed.hosts.find(item => item.hostId === host.hostId).key, name: me.name });
      assert(me.dialogs().at(-1).button === '제어 허용', me.dialogs().at(-1));
    }
  });
  if (!android) await check('before the phone introduces them neither PC knows the other', async () => {
    for (const [me, other] of [[a, b], [b, a]]) assert(!(await me.remote('hosts')).find(item => item.hostId === other.hostId)?.paired, 'paired already');
    if (shots) await pictureDialog(a, 'pcs-dialog-before');
  });
  await check('opening the phone app is enough: both PCs are paired with control and their message links are up', async () => {
    // The phone app's three looks: it learns both cards, hands each to the other, and says that the other knows.
    if (!android) for (let look = 0; look < 3; look++) await Promise.all([a.hostId, b.hostId].map(id => introduce(id)));
    for (const [me, other] of [[a, b], [b, a]]) {
      const host = await until(async () => { const found = (await me.remote('hosts')).find(item => item.hostId === other.hostId); return found?.paired && found.link === 'open' && found; }, 30000, 300)
        .catch(async error => { throw new Error(`${me.name}: ${error.message} ${JSON.stringify(await me.remote('hosts'))}\n${me.log.join('').slice(-800)}`); });
      assert(host.scope === 'control', host);
    }
    for (const me of [a, b]) assert(!/거부|막았습니다/.test(me.log.join('')), `${me.name} turned the other PC away first`);
  });
  await check('the agents see each other and exchange messages both ways, with no switch turned on', async () => {
    await Promise.all([a.chat('chat-a', 'hello from a'), b.chat('chat-b', 'hello from b')]);
    for (const [me, own, other, theirs] of [[a, 'chat-a', b, 'chat-b'], [b, 'chat-b', a, 'chat-a']]) {
      const peers = await until(async () => { const text = await me.tool(own, 'list_peers'); return text.includes(theirs) && text; }, 20000, 500).catch(async () => { throw new Error(`${me.name}: ${await me.tool(own, 'list_peers')}`); });
      assert(peers.includes(other.name), peers.slice(0, 800));
      const said = await me.tool(own, 'send_message', { to: theirs, message: `ping-from-${me.name}` });
      await until(async () => (await other.thread(theirs)).includes(`ping-from-${me.name}`), 15000, 300).catch(() => { throw new Error(`not delivered: ${said}`); });
    }
  });
  await check('a message opens a chat that was closed on the other PC', async () => {
    await b.chat('chat-old', 'an earlier talk');
    await sleep(1500);
    await b.api('chat/close', { projectId: b.projectId, id: 'chat-old' });
    const peers = await until(async () => { const text = await a.tool('chat-a', 'list_peers'); return /chat-old/.test(text) && /closed/.test(text) && text; }, 20000, 500).catch(async () => { throw new Error(await a.tool('chat-a', 'list_peers')); });
    const said = await a.tool('chat-a', 'send_message', { to: 'chat-old', message: 'wake-up-call' });
    await until(async () => (await b.thread('chat-old')).includes('wake-up-call'), 15000, 300).catch(() => { throw new Error(`not delivered: ${said}\n${peers.slice(0, 400)}`); });
  });
  await check('the other PC opens in a window of its own, with control', async () => {
    await a.remote('open', b.hostId);
    const win = await until(async () => (await a.targets()).find(item => item.url.startsWith('ade-remote://')), 30000, 300).then(attach);
    await win.waitFor('Boolean(document.querySelector(".shell, .welcome"))', 40000);
    assert(await win.ev('return document.documentElement.dataset.remote') === 'control', 'not with control');
    await sleep(3500); await win.shot('pcs-window');
  });
  if (shots) await check('pictures: the dialog and the agent bus settings', async () => {
    await pictureDialog(a, 'pcs-dialog');
    if (await a.page.ev('return !document.querySelector("button[aria-label=\\"설정\\"]")')) {
      await a.page.ev('location.reload();').catch(() => {}); await sleep(2500);
      await a.page.waitFor('Boolean(document.querySelector("button.recent-open"))'); await a.page.ev('document.querySelector("button.recent-open").click();');
      await a.page.waitFor('Boolean(document.querySelector("button[aria-label=\\"설정\\"]"))'); await sleep(1000);
    }
    await a.page.ev(`[...document.querySelectorAll('button')].find(item => item.getAttribute('aria-label')?.startsWith('설정')).click();`);
    await a.page.waitFor(`[...document.querySelectorAll('.settings-nav button')].some(item => item.textContent.includes('플러그인'))`);
    await a.page.ev(`[...document.querySelectorAll('.settings-nav button')].find(item => item.textContent.includes('플러그인')).click();`); await sleep(1200);
    await a.page.ev(`[...document.querySelectorAll('.settings-modal [role="tab"], .settings-modal button')].find(item => /^내장/.test(item.textContent))?.click();`); await sleep(600);
    await a.page.ev(`[...document.querySelectorAll('.plugin-row')].find(item => item.textContent.includes('에이전트 버스')).click();`);
    await a.page.waitFor(`document.querySelectorAll('.plugin-items > li').length > 0`);
    await a.page.ev(`document.querySelector('.plugin-list-group').scrollIntoView({ block: 'start' });`); await sleep(600);
    await a.page.shot('pcs-bus');
  });
  if (!android) await check('a PC removed on this PC stays away when the phone comes again', async () => {
    await b.remote('forget', a.hostId);
    await introduce(b.hostId); await sleep(1000);
    assert(!(await b.remote('hosts')).find(item => item.hostId === a.hostId)?.paired, 'it came back');
    assert((await a.remote('hosts')).find(item => item.hostId === b.hostId)?.paired, 'the other direction was lost');
  });
  await check('a PC unpaired on the phone goes from the other PC too', async () => {
    if (android) {
      if (shots) { mkdirSync(shots, { recursive: true }); writeFileSync(join(shots, 'phone-pcs.png'), app.adb.run(['exec-out', 'screencap', '-p'], { buffer: true })); }
      const card = await until(() => app.adb.uiNodes().find(node => (node.text || node.desc).includes(b.name)), 15000, 500);
      app.adb.swipePx(card.x, card.y, card.x, card.y, 900);
      await app.page.waitFor('Boolean(document.querySelector(".sheet"))', 5000); await sleep(400);
      await app.page.tap('.sheet button', '페어링 해제'); await sleep(600);
      if (shots) writeFileSync(join(shots, 'phone-unpair.png'), app.adb.run(['exec-out', 'screencap', '-p'], { buffer: true }));
      await app.page.tap('.sheet button.danger', '페어링 해제');
      await until(async () => !(await a.remote('hosts')).find(item => item.hostId === b.hostId)?.paired, 25000, 300);
      return;
    }
    const gone = { hostId: b.hostId, ...(cards.get(b.hostId) && { clientId: cards.get(b.hostId).clientId }) };
    paired.delete(b.hostId); cards.delete(b.hostId);
    await introduce(a.hostId, [gone]);
    await until(async () => !(await a.remote('hosts')).find(item => item.hostId === b.hostId)?.paired, 10000, 300);
    assert(!(await a.tool('chat-a', 'list_peers')).includes('chat-b'), 'its chats are still listed');
  });
  if (results.some(item => !item)) for (const me of [a, b]) if (me) console.log(`---- ${me.name}\n${me.log.join('').slice(-2500)}\n${JSON.stringify(me.dialogs(), null, 1)}`);
} finally { for (const clean of cleanups) { try { await clean(); } catch (error) { console.log('정리 실패', error.message); } } }
console.log(`${results.filter(Boolean).length}/${results.length}`);
process.exit(results.every(Boolean) ? 0 : 1);
