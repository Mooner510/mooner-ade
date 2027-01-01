// The plugins page on a device connected through the remote-access plugin (docs/REMOTE_UI.md): the same state and the same steps as the PC's own
// window, asked with `plugins/state` and `plugins/manage`. What a step has to confirm is asked on the device that started it, not in a dialog on a
// PC nobody sits at. The one exception is the remote-access plugin itself: the device came through it, so it is looked after at the PC.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const fail = (message, code) => Object.assign(new Error(message), { code });
const text = value => typeof value === 'string' ? value : '';

// The steps the settings page can start, with their inputs cleaned: the window's IPC (plugins.js) and a remote device use the same ones.
export const pluginOps = manager => ({
  setEnabled: value => manager.setEnabled(value === true),
  setBuiltin: (id, on) => manager.setBuiltin(String(id), on === true),
  rescan: () => manager.rescan(),
  approve: folder => manager.approve(String(folder)),
  revoke: (id, options) => manager.revoke(String(id), { forget: options?.forget === true }),
  restart: id => manager.restart(String(id)),
  revertBuiltin: id => manager.revertBuiltin(String(id)),
  action: (id, action, values, item) => manager.action(String(id), String(action), values, typeof item === 'string' ? item : undefined),
  setMcp: (id, change) => manager.setMcp(String(id), { ...(typeof change?.tool === 'string' && { tool: change.tool }), enabled: change?.enabled === true, ...(typeof change?.autoApprove === 'boolean' && { autoApprove: change.autoApprove }) }),
  refreshTools: id => manager.refreshTools(String(id)),
  checkUpdates: id => manager.checkUpdates(typeof id === 'string' ? id : undefined),
  installUpdate: (id, expected) => manager.installUpdate(String(id), { expected: expected ?? undefined }),
  setUpdateMode: mode => manager.setUpdateMode(String(mode)),
  connectGithub: token => manager.connectGithub(text(token)),
  disconnectGithub: () => manager.disconnectGithub(),
  signInGithub: () => manager.signInGithub(),
  cancelSignIn: () => manager.cancelSignIn(),
  probeGithub: () => manager.probeGithub(),
  selectGithubAccount: login => manager.selectGithubAccount(text(login)),
  // MoonerADE Hub: sign in with the browser, the market list, installing from it.
  signInHub: () => manager.signInHub(),
  cancelHubSignIn: () => manager.cancelHubSignIn(),
  signOutHub: () => manager.signOutHub(),
  hubCatalog: options => manager.hubCatalog({ force: options?.force === true }),
  hubInstall: (id, expected) => manager.installFromHub(String(id), expected ?? undefined),
  reloadDev: id => manager.reloadDev(String(id))
});

// Fields that are big and seldom change (an icon, the notes, the tools, the market's list): sent under their hash, once per device.
const HEAVY = ['icon', 'notes', 'tools', 'setup', 'commands', 'slash', 'palette'];
const hashOf = value => createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('base64url').slice(0, 22);
// `have`: the hashes the device still holds. The remote-access plugin's own settings (devices, pairing links) stay at the PC.
export function remotePluginState(state, have = []) {
  const held = new Set(Array.isArray(have) ? have.filter(item => typeof item === 'string').slice(0, 256) : []), parts = {};
  const part = value => { const hash = hashOf(value); if (!held.has(hash)) parts[hash] = value; return hash; };
  const plugins = state.plugins.map(item => {
    const light = Object.fromEntries(Object.entries(item).filter(([name]) => !HEAVY.includes(name)));
    const self = item.host?.includes('devices') === true;
    return { ...light, ...(self && { self: true, settingsOnPc: true, view: null, header: false, env: [] }), part: part(Object.fromEntries(HEAVY.filter(name => name in item).map(name => [name, item[name]]))) };
  });
  const catalog = state.hub?.catalog ?? null;
  return { state: { ...state, plugins, ...(state.hub && { hub: { ...state.hub, catalog: null, ...(catalog && { catalogPart: part(catalog) }) } }) }, parts };
}

const WAIT_MS = 20_000, ASK_MS = 2 * 60_000, KEEP_MS = 5 * 60_000, TELL_MS = 1000, MAX_ASKS = 8, MAX_JOBS = 16;
// How long after a device's action a plugin's own confirmation still goes to that device.
const CONFIRM_MS = 10 * 60_000;
// selfId(): the plugin the devices come through (`devices`), or null.
// ops: pluginOps plus what only a device needs (addDev, installZip). ask / openExternal: the PC's own dialog and browser.
// tell(): something a device shows changed (called at most once per TELL_MS). maxZip: the largest zip a device may send.
export function createPluginRemote({ ops, snapshot, ask, openExternal, tell, stagingRoot, maxZip, after = () => {}, selfId, waitMs = WAIT_MS, askMs = ASK_MS }) {
  const calls = new AsyncLocalStorage(); // { session, opened }: the step a device started
  const sessions = new Set(), asks = new Map(), jobs = new Map(), uploads = new Map();
  let toldAt = 0, tellTimer = null;
  // `now`: a question a person is waiting for, or its end; everything else is gathered.
  function changed(now = false) {
    if (!sessions.size || (tellTimer && !now)) return;
    clearTimeout(tellTimer);
    const send = () => { tellTimer = null; toldAt = Date.now(); tell(); };
    const wait = now ? 0 : toldAt + TELL_MS - Date.now();
    if (wait <= 0) send(); else { tellTimer = setTimeout(send, wait); tellTimer.unref?.(); }
  }
  const current = () => calls.getStore() ?? null;
  function askHere(options) {
    const from = current();
    if (!from) return ask(options);
    const cancel = options.cancelId ?? options.buttons.length - 1;
    if (!sessions.has(from.session) || [...asks.values()].filter(item => item.session === from.session).length >= MAX_ASKS) return Promise.resolve(cancel);
    return new Promise(resolve => {
      const id = randomUUID();
      const finish = answer => { if (!asks.delete(id)) return; clearTimeout(timer); resolve(answer); changed(true); };
      const timer = setTimeout(() => finish(cancel), askMs); timer.unref?.();
      asks.set(id, { session: from.session, finish, cancel, view: { id, title: options.title ?? '', message: options.message ?? '', detail: options.detail ?? '', buttons: options.buttons, cancelId: cancel, warning: options.type === 'warning' } });
      changed(true);
    });
  }
  function dropUpload(id) { const upload = uploads.get(id); uploads.delete(id); if (upload) { clearTimeout(upload.timer); fs.rmSync(upload.file, { force: true }); } }
  // A plugin zip from the device, in pieces that fit one request. The last piece leaves a file for installZip.
  function upload(session, id, index, data) {
    if (!/^[\w-]{8,64}$/.test(text(id)) || !Number.isSafeInteger(index) || index < 0 || typeof data !== 'string') throw fail('잘못된 파일 조각입니다.', 'INVALID_INPUT');
    let held = uploads.get(id);
    if (!held) {
      if (index !== 0) throw fail('파일을 처음부터 다시 보내 주세요.', 'INVALID_INPUT');
      if (uploads.size >= 4) throw fail('다른 파일을 받는 중입니다. 잠시 뒤 다시 시도하세요.', 'BUSY');
      fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
      held = { session, file: path.join(stagingRoot, `upload-${randomUUID()}.zip`), next: 0, size: 0 };
      fs.writeFileSync(held.file, '', { flag: 'wx', mode: 0o600 });
      held.timer = setTimeout(() => dropUpload(id), KEEP_MS); held.timer.unref?.();
      uploads.set(id, held);
    }
    if (held.session !== session || held.next !== index) throw fail('파일을 처음부터 다시 보내 주세요.', 'INVALID_INPUT');
    const bytes = Buffer.from(data, 'base64');
    held.size += bytes.length;
    if (held.size > maxZip) { dropUpload(id); throw fail('플러그인 zip이 너무 큽니다.', 'PLUGIN_ZIP'); }
    fs.appendFileSync(held.file, bytes);
    held.next++;
    return {};
  }
  async function wait(job) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), waitMs); });
    const done = await Promise.race([job.run, late]);
    clearTimeout(timer);
    if (!done) return { job: job.id };
    jobs.delete(job.id);
    if (done.error) throw done.error;
    return done.value;
  }
  // One step from a device: its result, or `{ job }` while it still runs (a download, a question the device has not answered), asked again with `job`.
  async function manage(session, op, args) {
    sessions.add(session);
    const list = Array.isArray(args) ? args : [];
    if (op === 'job') {
      const job = jobs.get(list[0]);
      if (!job || job.session !== session) throw fail('이미 끝난 작업입니다.', 'NOT_FOUND');
      return wait(job);
    }
    if (op === 'answer') {
      const item = asks.get(list[0]);
      if (!item || item.session !== session) throw fail('확인 요청이 만료됐습니다.', 'NOT_FOUND');
      item.finish(Number.isSafeInteger(list[1]) && list[1] >= 0 && list[1] < item.view.buttons.length ? list[1] : item.cancel);
      return {};
    }
    if (op === 'upload') return upload(session, ...list);
    if (op !== 'installZip' && !Object.hasOwn(ops, op)) throw fail('지원하지 않는 작업입니다.', 'NOT_FOUND');
    if ([...jobs.values()].filter(job => job.session === session).length >= MAX_JOBS) throw fail('진행 중인 작업이 많습니다. 잠시 뒤 다시 시도하세요.', 'BUSY');
    const from = { session, opened: null };
    const step = async () => {
      if (op !== 'installZip') return ops[op](...list);
      const held = uploads.get(list[0]);
      if (!held || held.session !== session) throw fail('zip 파일을 찾을 수 없습니다.', 'NOT_FOUND');
      clearTimeout(held.timer);
      try { return await ops.installZip(held.file); } finally { dropUpload(list[0]); }
    };
    const run = calls.run(from, step).then(
      result => ({ value: { message: typeof result?.message === 'string' ? result.message : null, ...(from.opened && { open: from.opened }) } }),
      error => ({ error })
    ).finally(() => { try { after(); } catch { /* the watchers' own business */ } });
    const job = { id: randomUUID(), session, run };
    jobs.set(job.id, job);
    void run.then(() => { setTimeout(() => jobs.delete(job.id), KEEP_MS).unref?.(); });
    return wait(job);
  }
  function drop(session) {
    if (!sessions.delete(session)) return;
    for (const item of [...asks.values()]) if (item.session === session) item.finish(item.cancel);
    for (const [id, item] of [...uploads]) if (item.session === session) dropUpload(id);
  }
  return {
    manage, drop, changed, ask: askHere,
    dropAll: () => { for (const session of [...sessions]) drop(session); },
    state(session, have) {
      sessions.add(session);
      const found = remotePluginState(snapshot(), have);
      return { ...found, asks: [...asks.values()].filter(item => item.session === session).map(item => item.view) };
    },
    // GitHub's and the Hub's sign-in pages open where the person is.
    openExternal(url) { const from = current(); if (from) from.opened = url; else openExternal(url); },
    current,
    // Runs `step` as the PC's own (a process started by a device's step outlives it: what that plugin asks later is not that device's).
    outside: step => calls.run(null, step),
    // What a plugin asks because of a device's action goes to that device, for a while.
    asking(from, at, step) { return calls.run(from && sessions.has(from.session) && Date.now() - at < CONFIRM_MS ? from : null, step); },
    // A device whose message reached a plugin outside `manage` (a plugin's own screen): what `asking` takes as `from`.
    device(session) { sessions.add(session); return { session, opened: null }; },
    guard(id) { if (current() && id !== null && id === selfId()) throw fail('원격 접속 플러그인은 PC에서만 바꿀 수 있습니다. 여기서 바꾸면 이 연결이 끊길 수 있습니다.', 'REMOTE_SELF'); }
  };
}
