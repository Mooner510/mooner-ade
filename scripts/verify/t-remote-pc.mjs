// PC ↔ PC remote end to end (docs/REMOTE_UI.md): an isolated MoonerADE (Electron, its own profile) opens the ADE of "another PC".
//   the other PC  = a throwaway ADE server (lib.mjs boot) behind a fake Hub that answers the link like the remote-access plugin does,
//                   through the plugin's real allowlist (remote/lib/dispatch.js);
//   this PC       = Electron with its own ADE_USER_DATA_DIR/ADE_DATA_DIR/HOME, driven over CDP.
// Nothing touches the installed app, the real ~/.claude or the Keychain (Chromium's mock keychain), and no browser is opened.
// Usage: node scripts/verify/t-remote-pc.mjs [--plugins <mooner-ade-plugins>] [--video <mp4>]   (needs apps/web/dist: pnpm --filter @mooner/ade-web build)
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fakeHub } from '../../tests/remote-helpers.mjs';
import { buildKeychainGuard } from '../../apps/desktop/keychain-build.mjs';
import { boot, ROOT, sleep, until, WebSocket } from './lib.mjs';
// The remote-access plugin runs in a plugin session of API v1: what goes to the ADE and comes back is that contract's shape, so the fake applies it too.
import * as contract from '../../apps/plugin-api/v1/workspace.js';

const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const plugins = resolve(opt('--plugins', join(ROOT, '../mooner-ade-plugins')));
const { remoteApi, remoteMessage, scopeSummary } = await import(pathToFileURL(join(plugins, 'remote/lib/dispatch.js')).href);
const results = [];
const check = async (name, fn) => { try { await fn(); results.push([true, name]); console.log('PASS', name); } catch (error) { results.push([false, name]); console.log('FAIL', name, '—', error.message); } };
const assert = (value, message) => { if (!value) throw new Error(message); };
const cleanups = [];
const t = { after: fn => cleanups.push(fn) };

// ---- the other PC ---------------------------------------------------------------------------------------------------------
// An onboarded profile (as a real PC has), so its tour is not on screen in the window.
const otherData = realpathSync(mkdtempSync(join(os.tmpdir(), 'ade-remote-other-')));
cleanups.push(() => rmSync(otherData, { recursive: true, force: true }));
mkdirSync(otherData, { recursive: true });
writeFileSync(join(otherData, 'app-state.json'), JSON.stringify({ version: 1, openProjects: [], activeProjectId: '', settings: { theme: 'dark', onboarded: true, tourVersion: 2, defaultMode: 'cli', chatTipPending: false, chatPermissionAutoSet: true } }));
const other = await boot({ data: otherData });
cleanups.push(() => other.stop());
const summary = scopeSummary('control');
// 1 × 1 and 2 × 1 pixels: which one is on screen says whether it is the preview or the original.
const PREVIEW = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwaDjwHwAFBAKAPJ4DgAAAAABJRU5ErkJggg==', 'base64'), shots = [], medias = [];
const calls = [], forwards = new Set(), typed = [], outside = new Set();
const hub = await fakeHub(t, {
  hostName: 'Other PC', hello: { ...summary, features: [...summary.features, 'raw'], host: { id: 'host-1', name: 'Other PC', platform: process.platform } },
  api: async (action, input) => {
    calls.push(action); if (action.endsWith('/media')) medias.push(input);
    const request = remoteApi(action, input, 'control');
    const shaped = contract.request(request.action, request.input ?? {});
    if (!shaped) outside.add(request.action); // not in the plugin contract: the real ADE would answer NOT_FOUND
    const response = await fetch(`${other.origin}/api/${request.action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: other.origin, Cookie: other.cookie }, body: JSON.stringify(shaped ?? request.input ?? {}) });
    const value = await response.json();
    // The server alone has no codec (the app makes the preview): stand in for it, so the window gets a reduced picture first.
    if (request.action === 'project/media' && input.path === 'shot.png') { shots.push(input); if (input.fit) return { type: 'image/png', size: PREVIEW.length, version: 'x', reduced: true, original: 600_000, start: 0, end: PREVIEW.length, data: PREVIEW.toString('base64') }; }
    if (!response.ok) throw Object.assign(new Error(value.error?.message ?? 'failed'), { code: value.error?.code ?? 'ERROR' });
    return shaped ? contract.result(request.action, value) : value;
  },
  // The plugin forwards the window's /ws to the session and filters what a phone may send (remoteMessage).
  onWs: (message, session) => {
    if (!session.hostSocket) {
      const socket = session.hostSocket = new WebSocket(`${other.origin.replace(/^http/, 'ws')}/ws`, { headers: { Origin: other.origin, Cookie: other.cookie } });
      session.queue = [];
      socket.on('open', () => { for (const item of session.queue.splice(0)) socket.send(item); });
      socket.on('message', data => { const text = String(data); if (text.startsWith('{"type":"fs",')) return; const message = contract.event(JSON.parse(text)); if (message) session.send({ t: 'ws', message }); });
      forwards.add(socket);
    }
    typed.push(JSON.stringify(message));
    const clean = JSON.stringify(remoteMessage(message, 'control'));
    if (session.hostSocket.readyState === 1) session.hostSocket.send(clean); else session.queue.push(clean);
  }
});
cleanups.push(() => { for (const socket of forwards) socket.close(); });

// ---- this PC: an isolated Electron ----------------------------------------------------------------------------------------
const temp = realpathSync(mkdtempSync(join(os.tmpdir(), 'ade-remote-pc-')));
cleanups.push(() => rmSync(temp, { recursive: true, force: true }));
// Onboarded too: the first-run welcome would cover the dialog.
mkdirSync(join(temp, 'data'), { recursive: true });
writeFileSync(join(temp, 'data', 'app-state.json'), JSON.stringify({ version: 1, openProjects: [], activeProjectId: '', settings: { theme: 'dark', onboarded: true, tourVersion: 2, defaultMode: 'cli', chatTipPending: false, chatPermissionAutoSet: true } }));
const port = 20000 + Math.floor(Math.random() * 20000);
const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ADE_') && !name.startsWith('ELECTRON_')));
const electron = createRequire(import.meta.url)(join(ROOT, 'apps/desktop/node_modules/electron'));
if (process.platform === 'darwin') buildKeychainGuard(join(ROOT, 'apps/desktop/dist/keychain-interaction.node'));
const app = spawn(electron, [join(ROOT, 'apps/desktop'), `--remote-debugging-port=${port}`, '--use-mock-keychain'], {
  env: { ...clean, HOME: join(temp, 'home'), ADE_USER_DATA_DIR: join(temp, 'user'), ADE_DATA_DIR: join(temp, 'data'), ADE_HUB_URL: hub.url, ADE_REMOTE_NO_BROWSER: '1' }, stdio: ['ignore', 'pipe', 'pipe']
});
const appLog = [];
app.stdout.on('data', chunk => appLog.push(String(chunk))); app.stderr.on('data', chunk => appLog.push(String(chunk)));
cleanups.push(() => new Promise(done => { if (app.exitCode !== null) return done(); app.once('exit', done); app.kill('SIGTERM'); setTimeout(() => { app.kill('SIGKILL'); done(); }, 5000).unref(); }));

const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(item => item.type === 'page');
async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => { socket.once('open', resolveOpen); socket.once('error', reject); });
  let id = 0; const waiting = new Map(), logs = [];
  socket.on('message', raw => { const message = JSON.parse(raw); if (message.method === 'Runtime.consoleAPICalled') logs.push(`${message.params.type}: ${message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ')}`.slice(0, 200)); else if (message.method === 'Runtime.exceptionThrown') logs.push(`EXC ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`.slice(0, 300)); if (message.id && waiting.has(message.id)) { const item = waiting.get(message.id); waiting.delete(message.id); message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result); } });
  const send = (method, params = {}) => new Promise((resolveSend, reject) => { const mine = ++id; waiting.set(mine, { resolve: resolveSend, reject }); socket.send(JSON.stringify({ id: mine, method, params })); });
  const ev = async expression => {
    const result = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  await send('Runtime.enable');
  return { send, ev, logs, close: () => socket.close(), waitFor: async (expression, ms = 15000) => until(() => ev(`return (${expression})`), ms, 200) };
}

try {
  const main = await until(async () => (await targets()).find(item => item.url.startsWith('http://127.0.0.1') && !item.url.includes('about:blank')), 60000, 500).then(attach);
  await main.waitFor('Boolean(window.adeDesktop?.remote)');
  const remote = name => `window.adeDesktop.remote.${name}`;

  await check('signed out at first', async () => {
    const state = await main.ev(`return await ${remote('state()')}`);
    assert(state.available && !state.signedIn, JSON.stringify(state));
  });
  const remoteButton = 'document.querySelector(".welcome-remote") ?? [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "다른 PC에 접속")';
  const openDialog = async () => { await main.waitFor(`Boolean(${remoteButton})`, 30000); return main.ev('const button = document.querySelector(".welcome-remote") ?? [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "다른 PC에 접속"); if (!button) throw new Error("no 다른 PC에 접속 button"); button.click();'); };
  const closeDialog = async () => {
    await main.ev('[...document.querySelectorAll(".remote-pc header button")].find(item => item.getAttribute("aria-label") === "닫기").click();');
    await main.waitFor('!document.querySelector(".remote-pc")');
  };
  await check('sign in through the browser coming back to this PC (PKCE, loopback): no code is shown or typed', async () => {
    hub.state.pkce = true;
    await openDialog();
    await main.waitFor('[...document.querySelectorAll(".remote-pc button")].some(item => item.textContent.endsWith("로그인"))');
    await main.ev('[...document.querySelectorAll(".remote-pc button")].find(item => item.textContent.endsWith("로그인")).click();');
    await main.waitFor('document.querySelector(".remote-pc")?.textContent.includes("브라우저에서 로그인하고 승인하세요.")');
    assert(!(await main.ev('return Boolean(document.querySelector(".remote-pc .remote-pc-code"))')), 'a code is shown');
    assert(/^http:\/\/127\.0\.0\.1:\d+\/enrolled$/.test(hub.state.enrollBody.redirect), JSON.stringify(hub.state.enrollBody));
    assert((await hub.approveLoopback()).status === 200, 'the loopback did not take the code');
    await main.waitFor('Boolean(document.querySelector(".remote-pc-account"))');
    assert(hub.state.enrollBody.kind === 'desktop' && hub.state.polls === 0, JSON.stringify({ kind: hub.state.enrollBody.kind, polls: hub.state.polls }));
    await closeDialog();
  });
  await check('ask to connect without a link: the dialog shows a QR code, and the PC is paired once a phone scanned it', async () => {
    hub.state.answerRequest = null;
    await openDialog();
    await main.waitFor('[...document.querySelectorAll(".remote-pc-list button")].some(item => item.textContent === "연결 요청")');
    await main.ev('[...document.querySelectorAll(".remote-pc-list button")].find(item => item.textContent === "연결 요청").click();');
    await main.waitFor('Boolean(document.querySelector(".remote-pc-asking svg.plugin-qr"))');
    assert(!(await main.ev('return Boolean(document.querySelector(".remote-pc-asking .remote-pc-code"))')), 'a code to compare is shown');
    assert(hub.state.requests.length === 1 && hub.state.requests[0].scope === 'control' && hub.state.requests[0].v === 2, JSON.stringify(hub.state.requests));
    // Closing the dialog does not withdraw it: opened again, the same request and QR code are there.
    await closeDialog();
    const asking = (await main.ev(`return await ${remote('state()')}`)).asking;
    assert(asking?.hostId === 'host-1' && asking.link.startsWith('moonerade://approve?'), JSON.stringify(asking));
    await openDialog();
    await main.waitFor('Boolean(document.querySelector(".remote-pc-asking svg.plugin-qr"))');
    // The phone scans it: the fake PC takes the psk and the dialog's request pairs with it.
    hub.approveRequest(asking.link);
    await main.waitFor('[...document.querySelectorAll(".remote-pc-list button")].some(item => item.textContent === "접속") && !document.querySelector(".remote-pc-asking")');
    const hosts = await main.ev(`return await ${remote('hosts()')}`);
    assert(hosts[0]?.paired && hosts[0].scope === 'control', JSON.stringify(hosts));
    assert(!(await main.ev(`return await ${remote('state()')}`)).asking, 'the request is still listed after it ended');
    await closeDialog();
  });
  await check('pair with the link the other PC made (it approves in the fake)', async () => {
    const paired = await main.ev(`return await ${remote(`pair(${JSON.stringify(hub.pairLink())})`)}`);
    assert(paired.scope === 'control', JSON.stringify(paired));
    const hosts = await main.ev(`return await ${remote('hosts()')}`);
    assert(hosts[0]?.paired && hosts[0].online && hosts[0].name === 'Other PC', JSON.stringify(hosts));
  });

  let win;
  await check('opening the PC shows its ADE in a new window of its own', async () => {
    await main.ev(`return await ${remote('open("host-1")')}`);
    const target = await until(async () => (await targets()).find(item => item.url.startsWith('ade-remote://')), 30000, 300);
    win = await attach(target);
    await win.waitFor('Boolean(document.querySelector(".shell, .welcome"))', 30000)
      .catch(async error => { throw new Error(`${error.message}; page: ${(await win.ev('return document.documentElement.outerHTML.slice(0, 400)').catch(e => e.message))}; log: ${appLog.join('').slice(-400)}`); });
  });
  await check('the window knows it is a desktop remote and has no desktop bridge', async () => {
    const info = await win.ev('return { remote: document.documentElement.dataset.remote, client: document.documentElement.dataset.remoteClient, bridge: typeof window.adeDesktop, native: typeof window.AdeRemoteNative, origin: location.origin }');
    assert(info.remote === 'control' && info.client === 'desktop' && info.bridge === 'undefined' && info.native === 'object', JSON.stringify(info));
  });
  await check('the green frame is drawn around the page', async () => {
    const frame = await win.ev('const style = getComputedStyle(document.body, "::after"); return { width: style.borderTopWidth, color: style.borderTopColor, position: style.position, events: style.pointerEvents }');
    assert(frame.width === '3px' && frame.color === 'rgb(34, 197, 94)' && frame.position === 'fixed' && frame.events === 'none', JSON.stringify(frame));
  });
  await check('the other PC\'s recent project is listed, and opening it works through the link', async () => {
    const name = other.repo.split(/[\\/]/).pop();
    await win.waitFor(`document.body.innerText.includes(${JSON.stringify(other.repo)})`, 30000);
    // The picker of the other PC: its recent project row opens the project there (control scope may; the plugin checks it is a known project).
    await win.ev(`const row = [...document.querySelectorAll("button")].find(item => item.textContent.includes(${JSON.stringify(other.repo)})); if (!row) throw new Error("no recent row"); row.click();`);
    await win.waitFor(`document.querySelector(".projects")?.textContent.includes(${JSON.stringify(name)})`, 30000)
      .catch(async error => { throw new Error(`${error.message}; calls ${calls.join(',')}; page: ${(await win.ev('return document.body.innerText.slice(0, 300)')).replace(/\n/g, ' | ')}`); });
    assert(calls.includes('project/open'), 'project/open never went through');
  });
  await check('the project sidebar and an open recent picker follow the host live', async () => {
    const name = 'sidebar-sync-check';
    assert((await other.api('app/state')).openProjects.some(entry => entry.id === other.projectId), 'the remote open did not reach the shared sidebar');
    await until(() => forwards.size > 0, 10000);
    await win.ev(`document.querySelector('button[aria-label="프로젝트 열기"]').click();`);
    await win.waitFor('Boolean(document.querySelector(".project-modal"))');
    const created = await other.api('project/create', { name, parent: other.temp });
    await win.waitFor(`document.querySelector(".projects")?.textContent.includes(${JSON.stringify(name)}) && [...document.querySelectorAll(".recent-open")].some(button => button.textContent.includes(${JSON.stringify(name)}))`);
    await other.api('recent/pin', { root: created.root, pinned: true });
    await win.waitFor(`[...document.querySelectorAll(".recent.pinned .recent-open")].some(button => button.textContent.includes(${JSON.stringify(name)}))`);
    await win.ev('document.querySelector(".project-modal").dispatchEvent(new Event("cancel", { cancelable: true }));');
    await win.ev(`document.querySelector('button[aria-label="${name} 프로젝트 닫기"]').click();`);
    await until(async () => !(await other.api('app/state')).openProjects.some(entry => entry.id === created.id), 10000);
    await win.waitFor(`!document.querySelector(".projects")?.textContent.includes(${JSON.stringify(name)})`);
    assert((await other.api('snapshot', { projectId: created.id })).id === created.id, 'hiding the project stopped its workspace');
  });
  await check('a terminal opened in the window runs on the other PC, and the events stream is open', async () => {
    // The workspace may still be loading its project when the button first shows: press again until the call goes out.
    // A new project shows the launcher (terminal, Claude, Codex, Grok Build); "터미널 zsh" starts a plain shell on the other PC.
    await win.waitFor('[...document.querySelectorAll("button")].some(item => /터미널/.test(item.textContent) && /zsh|bash|sh|PowerShell|cmd/i.test(item.textContent))', 30000);
    await win.ev(`const button = [...document.querySelectorAll("button")].find(item => /터미널/.test(item.textContent) && /zsh|bash|sh|PowerShell|cmd/i.test(item.textContent)); button.click();`);
    await win.waitFor('Boolean(document.querySelector(".xterm"))', 30000).catch(async () => { throw new Error(`no terminal in the page; console: ${win.logs.slice(-6).join(' || ')}; text: ${(await win.ev('return document.body.innerText.replace(/\\s+/g, " ").slice(0, 700)'))}`); });
    await until(() => calls.includes('terminal/open'), 10000, 200).catch(() => { throw new Error(`terminal/open never reached the other PC; calls ${calls.slice(-8).join(',')}`); });
    assert(forwards.size >= 1, 'the window never opened the events stream');
    await until(async () => (await other.api('snapshot', { projectId: other.projectId })).terminals?.length > 0 || (await other.api('snapshot', { projectId: other.projectId })).tabs?.length > 0, 10000, 300);
  });
  await check('a file dropped on the terminal goes up to the other PC and its path there is typed', async () => {
    await win.ev('const data = new DataTransfer(); data.items.add(new File(["hello"], "note one.txt", { type: "text/plain" })); const target = document.querySelector(".xterm"); for (const type of ["dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));');
    await until(() => calls.includes('files/upload'), 10000, 200).catch(() => { throw new Error(`files/upload never reached the other PC; calls ${calls.slice(-8).join(',')}`); });
    // What the window types into the terminal on the other PC: the copy's path there (the server makes the name shell-safe).
    await until(() => typed.some(item => /terminal\/input.*\/paste\/upload-[\w-]+-note_one\.txt /.test(item)), 15000, 200)
      .catch(() => { throw new Error(`the path was not typed: ${typed.slice(-3).join(' | ').slice(-400)}`); });
  });
  await check('the uploaded file went over the link as bytes, not base64', async () => {
    assert(hub.state.sessions.some(item => item.raws > 0), 'no frame of the binary gate');
  });
  const video = opt('--video', '');
  if (video) await check('a video of the project plays and seeks in the window, and no part of it is asked for twice', async () => {
    copyFileSync(video, join(other.repo, 'clip.mp4'));
    const from = medias.length;
    const seen = await win.ev(`const video = document.createElement("video"); const on = name => new Promise((ok, no) => { video.addEventListener(name, ok, { once: true }); video.addEventListener("error", () => no(new Error(video.error?.message)), { once: true }); setTimeout(() => no(new Error("no " + name)), 10000); });
      video.muted = true; video.src = "/remote-video/project/media?" + new URLSearchParams({ projectId: ${JSON.stringify(other.projectId)}, path: "clip.mp4", v: "0" }); document.body.append(video);
      await on("loadeddata"); const middle = video.duration * 0.8; video.currentTime = middle; await on("seeked"); await video.play(); await on("timeupdate"); const at = video.currentTime; video.remove(); return { at, middle, width: video.videoWidth };`);
    assert(seen.width > 0 && seen.at >= seen.middle, JSON.stringify(seen));
    const starts = medias.slice(from).filter(item => item.path === 'clip.mp4' && item.start !== undefined).map(item => item.start);
    assert(starts.length > 0 && new Set(starts).size === starts.length, starts.join(','));
  });
  await check('a picture of the project shows its preview, and its original once it is opened big', async () => {
    writeFileSync(join(other.repo, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNwaDjwH4QBFAME/2wRjcoAAAAASUVORK5CYII=', 'base64'));
    await win.ev('[...document.querySelectorAll("button[aria-label=\\"프로젝트 파일 트리\\"]")].find(item => item.getClientRects().length).click();');
    const row = '[...document.querySelectorAll("[role=treeitem]")].find(item => item.getAttribute("aria-label") === "shot.png")';
    await win.waitFor(`Boolean(${row})`, 15000);
    await win.ev(`const row = ${row}.querySelector(".project-tree-row"); row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));`);
    await win.waitFor('document.querySelector(".md-media img")?.naturalWidth === 1', 15000);
    assert(shots.length === 1 && shots[0].fit === 256 * 1024, JSON.stringify(shots));
    await win.ev('document.querySelector(".md-media img").closest("button").click();');
    await win.waitFor('document.querySelector(".image-modal img")?.naturalWidth === 2', 10000);
    assert(shots.some(item => item.start === 0), JSON.stringify(shots));
    await win.ev('[...document.querySelectorAll(".image-modal button")].find(item => item.getAttribute("aria-label") === "닫기").click();');
  });
  await check('a modal keeps the frame on its backdrop', async () => {
    await win.ev('const dialog = document.createElement("dialog"); dialog.id = "probe"; dialog.textContent = "x"; document.body.append(dialog); dialog.showModal();');
    const shadow = await win.ev('return getComputedStyle(document.getElementById("probe"), "::backdrop").boxShadow');
    assert(shadow.includes('rgb(34, 197, 94)'), shadow);
    await win.ev('document.getElementById("probe").close(); document.getElementById("probe").remove();');
  });
  await check('the page cannot reach any network of this PC', async () => {
    const blocked = await win.ev('try { await fetch("https://example.com/", { mode: "no-cors" }); return false; } catch { return true; }');
    assert(blocked, 'a fetch to the internet was not blocked');
  });
  await check('the orchestration mode opens in the window, its requests are in the plugin contract, and a setting made there is saved on the other PC', async () => {
    await win.ev('const tab = [...document.querySelectorAll(".mode-switch [role=tab]")].find(item => item.getAttribute("aria-label") === "오케스트레이션"); if (!tab) throw new Error("no mode switch"); tab.click();');
    await win.waitFor('Boolean(document.querySelector(".orch:not([hidden])"))', 15000);
    // The first page: "다른 프로젝트도 스스로 찾기" on lists the dev folders it proposes, which are confirmed (saved on the other PC) with the first orchestrator.
    const otherApi = async (action, input = {}) => (await fetch(`${other.origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: other.origin, Cookie: other.cookie }, body: JSON.stringify(input) })).json();
    const had = new Set(((await otherApi('orch/state')).orchestrators ?? []).map(item => item.id));
    await win.waitFor('[...document.querySelectorAll(".orch-card h2")].some(item => item.textContent === "오케스트레이션 시작하기")', 15000);
    await win.ev('document.querySelector(".orch-start .orch-switch-row input[role=switch]").click();');
    await win.waitFor('document.querySelectorAll(".orch-start .orch-folder-list").length === 2 && !document.querySelector(".orch-start .primary")?.disabled', 15000);
    await win.ev('document.querySelector(".orch-start .primary").click();');
    await until(() => calls.includes('orch/settings/set'), 10000, 100).catch(() => { throw new Error(`no orch/settings/set; calls ${calls.filter(item => item.startsWith('orch')).join(',')}`); });
    const saved = await until(async () => { const state = await otherApi('app/state'); return state.settings?.orchestration?.devFoldersSet ? state : null; }, 10000, 200);
    assert(saved.settings.appMode !== 'orchestration', 'the window changed the other PC\'s own mode');
    // The orchestrator the page made goes again: the other PC is left as it was.
    for (const item of (await otherApi('orch/state')).orchestrators ?? []) if (!had.has(item.id)) await otherApi('orch/delete', { id: item.id });
    const orch = [...outside].filter(action => action.startsWith('orch/') || action === 'chat/media' || action === 'git/show');
    assert(!orch.length, `outside the contract: ${orch.join(',')}`);
    await win.ev('[...document.querySelectorAll(".mode-switch [role=tab]")].find(item => item.getAttribute("aria-label") === "ADE").click();');
  });
  await check('the window did nothing to the other PC that a window may not (no app/state write, ui, project/close)', async () => {
    assert(calls.length > 3, `calls ${calls.join(',')}`);
    for (const forbidden of ['ui', 'project/close', 'dialog/folder']) assert(!calls.includes(forbidden), `${forbidden} was called`);
  });
  await check('opening it again focuses the same window', async () => {
    const answer = await main.ev(`return await ${remote('open("host-1")')}`);
    assert(answer.reused === true, JSON.stringify(answer));
    assert((await targets()).filter(item => item.url.startsWith('ade-remote://')).length === 1, 'a second window opened');
  });
  await check('"나가기" asks first, then closes only the remote window; this ADE stays', async () => {
    await win.ev('const button = [...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "나가기"); if (!button) throw new Error("no exit button"); button.click();');
    await until(async () => await win.ev('return [...document.querySelectorAll(".quick *")].some(item => item.textContent.trim() === "확인")'), 5000, 100);
    assert((await targets()).some(item => item.url.startsWith('ade-remote://')), 'the window closed before the answer');
    await win.ev('const item = [...document.querySelectorAll(".quick *")].reverse().find(node => node.textContent.trim() === "확인"); item.click();');
    await until(async () => !(await targets()).some(item => item.url.startsWith('ade-remote://')), 10000, 200);
    assert((await targets()).some(item => item.url.startsWith('http://127.0.0.1')), 'the main window is gone');
    const hosts = await main.ev(`return await ${remote('state()')}`);
    assert(hosts.open.length === 0, JSON.stringify(hosts));
  });
  await check('forget removes the pairing', async () => {
    await main.ev(`await ${remote('forget("host-1")')}`);
    const hosts = await main.ev(`return await ${remote('hosts()')}`);
    assert(!hosts[0]?.paired, JSON.stringify(hosts));
  });
} catch (error) {
  console.log('ERROR', error.message);
  console.log(appLog.join('').split('\n').slice(-25).join('\n'));
  results.push([false, `run: ${error.message}`]);
} finally {
  for (const cleanup of cleanups.reverse()) { try { await cleanup(); } catch { /* best effort */ } }
}
const failed = results.filter(([passed]) => !passed).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
await sleep(100);
process.exit(failed ? 1 : 0);
