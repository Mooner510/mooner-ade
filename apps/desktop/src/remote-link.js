// This PC as the *client* of another PC's ADE (docs/REMOTE_UI.md, "PC에서 PC로"): what the MoonerADE phone app does, in Node.
// - the Hub session (kind `desktop`): sign in with a device code, keep the tokens fresh, list the account's PCs;
// - pairing with a link the other PC made (`moonerade://pair?...`): Noise IKpsk2, the other PC's owner approves there;
// - the link itself: Noise IK through the Hub's relay, `start → hello`, then `api` calls and the ADE's `ws` messages, kept alive and
//   reconnected by itself. Protocol: mooner-ade-plugins/docs/REMOTE_ACCESS.md; the phone app's RemoteLink.kt is the same thing.
// Free of Electron: the stored state, `fetchImpl`, the socket (`dial`) and the clock are injected, so tests run it against a fake Hub.
import { createHash, randomBytes } from 'node:crypto';
import os from 'node:os';
import { DEFAULT_HUB_URL } from './hub-client.js';
import { listen, pkce } from './loopback.js';
import { approveId, createChannel, createHandshake, keyPair, pairingPsk, prologue } from './vendor/noise.js';

const SUBPROTOCOL = 'mooner-ade.v1';
// REQUEST_MS: a connection request waits for a phone to scan its QR code (the PC gives up after 10 minutes).
const REQUEST_MS = 11 * 60_000;
const DIAL_MS = 15_000, HANDSHAKE_MS = 10_000, HELLO_MS = 10_000, PAIR_MS = 180_000, OPEN_MS = 30_000, CALL_MS = 60_000, PING_MS = 30_000, IDLE_MS = 90_000;
const MAX_FAILURES = 120, NUDGE_MS = 10_000;
// A socket whose network went away says nothing: a request that waits on a silent link has it checked after QUIET_MS (an upload, whose bytes may still sit
// in the system's buffers, after QUIET_UPLOAD_MS), with ANSWER_MS to answer; when this PC's own addresses changed it is checked at once, with MOVED_MS.
const TICK_MS = 1000, QUIET_MS = 3_000, QUIET_UPLOAD_MS = 30_000, ANSWER_MS = 5_000, MOVED_MS = 3_000;
// A request that ran out of time while this much came in goes on waiting (a slow line delivers one after another), at most ROUNDS times.
const FLOWING = 64 * 1024, ROUNDS = 5;
const HOST_ID = /^[\w-]{1,64}$/;
// What a PC may give this one: view (read its screen), control (use it), peer (its agents' chats exchange messages with this PC's, nothing more).
export const SCOPES = ['view', 'control', 'peer'];
const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/;

export const fail = (message, code = 'REMOTE_FAILED') => Object.assign(new Error(message), { code });
const isLocal = origin => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const b64 = value => Buffer.from(value, 'base64');
// Which networks this PC is on: another Wi-Fi, a cable, a phone's hotspot.
const addresses = () => { try { return Object.values(os.networkInterfaces()).flat().filter(item => item && !item.internal && item.family === 'IPv4').map(item => item.address).sort().join(' '); } catch { return ''; } };

// ---- the pairing link --------------------------------------------------------------------------------------------------------
// moonerade://pair?v=1&k=<host key>&h=<host id>&t=<secret>&n=<name>: the same rules as the phone app (PairLink.kt). The key is what
// the PC is pinned to; the secret proves this link was made on that PC and is used once.
export function parsePairLink(text) {
  const bad = () => fail('페어링 링크가 올바르지 않습니다. 접속할 PC의 원격 접속 설정에 나온 링크를 그대로 붙여넣으세요.', 'BAD_LINK');
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 1024) throw bad();
  let url;
  try { url = new URL(raw); } catch { throw bad(); }
  if (url.protocol !== 'moonerade:' || url.hostname !== 'pair') throw bad();
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length) throw bad();
  const get = name => url.searchParams.get(name) ?? '';
  const hostId = get('h');
  if (get('v') !== '1' || !KEY_TEXT.test(get('k')) || !KEY_TEXT.test(get('t')) || !HOST_ID.test(hostId)) throw bad();
  const name = get('n').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return { hostKey: Buffer.from(get('k'), 'base64url'), secret: Buffer.from(get('t'), 'base64url'), hostId, name: name || 'PC' };
}

// ---- one socket --------------------------------------------------------------------------------------------------------------
// Frames and the close in order, for `await`: next(ms) is the next binary frame; once the socket closed it rejects with { code, reason }.
function attach(socket) {
  socket.binaryType = 'arraybuffer';
  const queue = [], waiters = [];
  let closed = null, frames = 0, bytes = 0, giveUp = null;
  socket.addEventListener('message', event => {
    frames++; bytes += event.data.byteLength ?? 0;
    if (typeof event.data === 'string') { socket.close(1003, 'binary only'); return; }
    const data = Buffer.from(event.data), waiter = waiters.shift();
    if (waiter) waiter.resolve(data); else queue.push(data);
  });
  socket.addEventListener('close', event => {
    closed = { code: event.code, reason: String(event.reason ?? '') };
    for (const waiter of waiters.splice(0)) waiter.reject(Object.assign(new Error(`closed ${closed.code}`), closed));
  });
  socket.addEventListener('error', () => {});
  return {
    get closed() { return closed; },
    // What came in so far, and what still waits to go out: whether the link is moving.
    get frames() { return frames; }, get bytes() { return bytes; }, get unsent() { return socket.bufferedAmount; },
    // Given up on from this side: whoever waits hears it now (a close on a dead socket may never be answered).
    abort(reason) { closed ??= { code: 'ABORTED', reason }; giveUp?.(Object.assign(new Error(reason), closed)); for (const waiter of waiters.splice(0)) waiter.reject(Object.assign(new Error(reason), closed)); },
    opened: () => new Promise((resolve, reject) => {
      if (socket.readyState === 1) return resolve();
      giveUp = reject;
      const timer = setTimeout(() => reject(Object.assign(new Error('Hub가 제때 응답하지 않았습니다.'), { code: 'TIMEOUT' })), DIAL_MS);
      for (const name of ['open', 'close']) socket.addEventListener(name, () => { clearTimeout(timer); giveUp = null; }, { once: true });
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('close', event => reject(Object.assign(new Error('Hub에 연결하지 못했습니다.'), { code: 'HUB_REFUSED', close: event.code })), { once: true });
    }),
    next(ms) {
      if (queue.length) return Promise.resolve(queue.shift());
      if (closed) return Promise.reject(Object.assign(new Error(`closed ${closed.code}`), closed));
      return new Promise((resolve, reject) => {
        const waiter = { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } };
        const timer = setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); reject(Object.assign(new Error('응답이 없습니다.'), { code: 'TIMEOUT' })); }, ms);
        waiters.push(waiter);
      });
    }
  };
}

// Noise handshake as the initiator over an open socket → the channel. A wrong answer is the PC's key not being the one we pinned.
async function handshake({ socket, io, hostId, hostKey, key, mode, psk }) {
  const noise = createHandshake({ initiator: true, prologue: prologue({ pattern: mode, transport: 'relay', hostId }), s: key, rs: hostKey, psk });
  socket.send(noise.writeMessage());
  const reply = await io.next(HANDSHAKE_MS);
  try { noise.readMessage(reply); } catch { throw fail('이 PC의 키가 페어링할 때와 다릅니다. 접속할 PC를 다시 페어링하세요.', 'HOST_KEY'); }
  return createChannel(noise.split());
}
const sealer = (socket, channel) => value => { for (const part of channel.seal(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)))) socket.send(part); };
// The binary gate (the plugin's docs/REMOTE_ACCESS.md): what is bytes goes over the link as bytes, not as base64 inside the JSON (a third bigger).
// Byte 0, which no JSON starts with, the length of the JSON (uint32 BE), the JSON without its `data`, then the bytes.
// Out: an uploaded file and a pasted picture, to a PC whose hello lists `raw`; null: this message is plain JSON.
export function packRaw(message) {
  const key = message.t === 'api' && message.action === 'files/upload' ? 'input' : message.t === 'ws' && message.message?.type === 'terminal/paste-image' ? 'message' : null;
  if (!key || typeof message[key]?.data !== 'string') return null;
  const { data, ...rest } = message[key], head = Buffer.from(JSON.stringify({ ...message, [key]: rest })), start = Buffer.alloc(5);
  start.writeUInt32BE(head.length, 1);
  return Buffer.concat([start, head, Buffer.from(data, 'base64')]);
}
// In: a reply to a call that asked `raw` (a media piece, a file of the page, anything gzipped). The bytes become `value.data` as a Buffer.
const read = (channel, frame) => {
  const data = channel.open(frame);
  if (!data) return null;
  if (data[0] !== 0) return JSON.parse(data.toString('utf8'));
  const end = 5 + data.readUInt32BE(1), message = JSON.parse(data.subarray(5, end).toString('utf8'));
  message.value.data = data.subarray(end);
  return message;
};

// The first message after the handshake, waited for (hello, or the PC's answer to a pairing request).
async function firstMessage(io, channel, match, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const message = read(channel, await io.next(Math.max(1, end - Date.now())));
    if (message && match(message)) return message;
  }
}

// ---- the link to one PC ------------------------------------------------------------------------------------------------------
// `connect(refresh)` opens a socket to the Hub's relay (refresh: the last try may have failed on an expired token). The link keeps one
// session at a time and starts the next after a drop: 1 s, 2 s, 4 s … up to 10 s with jitter, 120 tries in a row. A close the PC
// meant (not allowed any more, protocol error, a different key) ends it for good; `on.closed` says why.
// `bus`: a message link (the agent bus only). The PC gives it the bus and nothing else, and takes it with remote access off too.
export function createLink({ connect, hostId, hostKey, key, backoff = { baseMs: 1000, maxMs: 10_000 }, random = Math.random, on = {}, bus = false, nudgeMs = NUDGE_MS, network = addresses,
  quiet: { tickMs = TICK_MS, quietMs = QUIET_MS, uploadMs = QUIET_UPLOAD_MS, answerMs = ANSWER_MS, movedMs = MOVED_MS } = {} }) {
  const pending = new Map();
  let ids = 0, send = null, hello = null, open = false, stopped = false, final = null, socket = null, waiting = [], sessionUp = false;
  let dialing = null, current = null, probe = null, skip = null; // the socket being opened, the open session's socket reader, a check of it in flight, and the wait before the next try
  // Every tick: did this PC move to another network, and is a request waiting on a link that went silent?
  let where = network(), seen = null, silentSince = 0;
  const watch = setInterval(() => {
    const here = network(), moved = here && here !== where;
    if (here) where = here;
    if (moved) { if (dialing) dialing.abort('moved to another network'); else check(movedMs); return; }
    if (!current) { seen = null; return; }
    const now = Date.now(), moving = `${current.frames} ${current.unsent}`;
    if (moving !== seen || !pending.size) { seen = moving; silentSince = now; return; }
    if (now - silentSince >= ([...pending.values()].some(item => item.upload) ? uploadMs : quietMs)) check(answerMs);
  }, tickMs);
  watch.unref?.();
  const setOpen = value => { if (open === value) return; open = value; on.state?.(value); if (value) for (const waiter of waiting.splice(0)) waiter.resolve(); };
  const endPending = error => { for (const [id, item] of pending) { pending.delete(id); clearTimeout(item.timer); item.reject(error); } };
  const finish = error => {
    final = error; stopped = true; clearInterval(watch); setOpen(false);
    endPending(error);
    for (const waiter of waiting.splice(0)) waiter.reject(error);
    on.closed?.({ code: error.code, message: error.message });
  };

  async function session(refresh) {
    socket = await connect(refresh);
    const io = attach(socket);
    dialing = io;
    await io.opened();
    const channel = await handshake({ socket, io, hostId, hostKey, key, mode: 'session' });
    send = sealer(socket, channel);
    // `replaces`: the session before this one, which the PC may still think is alive (this PC changed networks): it ends there now.
    send({ t: 'start', ...(bus && { bus: true }), ...(hello?.session && { replaces: hello.session }) });
    hello = await firstMessage(io, channel, message => message.t === 'hello', HELLO_MS);
    current = io; dialing = null;
    setOpen(true); sessionUp = true;
    const ping = setInterval(() => { try { send({ t: 'ping' }); } catch { /* the read loop sees the close */ } }, PING_MS);
    try {
      for (;;) {
        const frame = await io.next(IDLE_MS);
        clearTimeout(probe); probe = null;
        const message = read(channel, frame);
        if (!message) continue;
        if (message.t === 'api' && pending.has(message.id)) {
          const item = pending.get(message.id);
          pending.delete(message.id); clearTimeout(item.timer);
          if (message.ok) item.resolve(message.value);
          else item.reject(Object.assign(new Error(message.error?.message ?? '원격 요청이 실패했습니다.'), { code: message.error?.code ?? 'REMOTE_ERROR', files: message.error?.files }));
        } else if (message.t === 'ws') on.message?.(JSON.stringify(message.message));
        else if (message.t === 'clipboard') on.clipboard?.(message.clip);
        // The PC asks something of this one (the agent bus: `peers`, `send`). `on.peer` says what is allowed and answers; a request it cannot
        // answer gets an error back, so the PC is never left waiting.
        else if (message.t === 'peer' && Number.isSafeInteger(message.id) && typeof message.action === 'string') {
          const answer = send;
          Promise.resolve().then(() => { if (!on.peer) throw fail('이 앱은 이 요청을 받지 않습니다.', 'UNSUPPORTED'); return on.peer(message.action, message.input ?? {}); })
            .then(value => ({ t: 'peer', id: message.id, ok: true, value: value ?? null }), error => ({ t: 'peer', id: message.id, ok: false, error: { code: typeof error?.code === 'string' ? error.code : 'ERROR', message: String(error?.message ?? error).slice(0, 300) } }))
            .then(reply => { try { answer?.(reply); } catch { /* the session ended: the PC's call ends with it */ } });
        }
      }
    } finally { clearInterval(ping); clearTimeout(probe); probe = null; current = null; send = null; setOpen(false); endPending(fail('PC와의 연결이 끊겼습니다.', 'REMOTE_DISCONNECTED')); }
  }
  function check(ms) {
    if (stopped) return;
    if (skip) { skip(); return; }
    if (!current || probe) return;
    const io = current;
    try { send({ t: 'ping' }); } catch { return; }
    probe = setTimeout(() => { probe = null; io.abort('no answer after a check'); }, ms);
    probe.unref?.();
  }
  // A socket that is not used any more is closed, whichever step ended the session.
  const run1 = async refresh => { try { await session(refresh); } finally { dialing = null; try { socket?.close(1000); } catch { /* closed */ } } };

  (async () => {
    let failures = 0, refresh = false;
    while (!stopped) {
      let immediate = false;
      sessionUp = false;
      try { await run1(refresh); }
      catch (error) {
        if (stopped) break;
        if (error.code === 'HOST_KEY') return finish(error);
        if (error.code === 4002 || error.code === 4003) {
          // 4003 "access changed" / "busy" come back when the PC settles; anything else means this device may not connect.
          if (error.code === 4002 || !/access changed|busy/.test(error.reason ?? '')) return finish(fail(error.code === 4003 ? '그 PC에서 이 기기의 접속을 허용하지 않습니다. 다시 페어링하세요.' : 'PC가 이 기기의 연결을 받아들이지 못했습니다. PC의 키가 바뀌었거나 통신 규칙이 맞지 않습니다. 다시 페어링하세요.', error.code === 4003 ? 'DENIED' : 'PROTOCOL'));
        }
        if (error.code === 'HUB_REFUSED' && !refresh) { refresh = true; immediate = true; }   // maybe the token ran out: refresh it once, try again at once
        else if (error.code === 4000 || error.code === 4001) { immediate = true; failures = 0; }
        else failures = sessionUp ? 1 : failures + 1;   // a session that had been up starts the backoff low again
        if (sessionUp) refresh = false;
        if (failures > MAX_FAILURES) return finish(fail('PC에 다시 연결하지 못했습니다.', 'GAVE_UP'));
      }
      if (stopped) break;
      if (!immediate) {
        const step = Math.min(backoff.maxMs, backoff.baseMs * 2 ** Math.max(0, failures - 1));
        const nudged = await new Promise(resolve => { const timer = setTimeout(() => resolve(false), step / 2 + random() * (step / 2)); skip = () => { clearTimeout(timer); resolve(true); }; });
        skip = null;
        if (nudged) failures = 0;
      }
    }
  })();

  const gated = message => (hello?.features?.includes('raw') ? packRaw(message) : null) ?? message;
  const link = {
    get open() { return open; },
    get hello() { return hello; },
    get final() { return final; },
    // Resolves once a session is up (the first one, or the one after a drop); rejects when the link is over.
    whenOpen(ms = OPEN_MS) {
      if (open) return Promise.resolve();
      if (final) return Promise.reject(final);
      return new Promise((resolve, reject) => {
        const waiter = { resolve: () => { clearTimeout(timer); resolve(); }, reject: error => { clearTimeout(timer); reject(error); } };
        const timer = setTimeout(() => { waiting.splice(waiting.indexOf(waiter), 1); reject(fail('PC에 연결하지 못했습니다. PC가 켜져 있고 원격 접속이 켜져 있는지 확인하세요.', 'REMOTE_TIMEOUT')); }, ms);
        waiting.push(waiter);
      });
    },
    async call(action, input = {}, ms = CALL_MS) {
      const value = await link.callRaw(action, input, ms);
      if (Buffer.isBuffer(value?.data)) value.data = value.data.toString('base64');
      return value;
    },
    // Like `call`, but `data` that is bytes is a Buffer when the PC can send it so (base64 text from an older plugin).
    async callRaw(action, input = {}, ms = CALL_MS) {
      await link.whenOpen();
      const id = ++ids;
      return new Promise((resolve, reject) => {
        const item = { resolve, reject, timer: null, upload: action === 'files/upload' };
        let rounds = 0;
        const arm = () => {
          const before = current?.bytes ?? 0;
          item.timer = setTimeout(() => {
            if (++rounds < ROUNDS && (current?.bytes ?? 0) - before >= FLOWING) return arm();
            pending.delete(id); reject(fail('PC가 제때 응답하지 않았습니다.', 'REMOTE_TIMEOUT'));
          }, ms);
        };
        arm(); pending.set(id, item);
        try { send(gated({ t: 'api', id, action, input, raw: true })); } catch (error) { pending.delete(id); clearTimeout(item.timer); reject(error); }
      });
    },
    // Look at the link now (the PC just woke up): a try that waits goes at once; an open session has to answer a ping within 10 s or is started over.
    nudge() { check(nudgeMs); },
    // A message for the ADE's `/ws` (subscribe, terminal input, …). false when there is no session right now.
    send(message) { try { if (!send) return false; send(gated({ t: 'ws', message })); return true; } catch { return false; } },
    close() {
      if (!stopped) { stopped = true; final = final ?? fail('연결을 닫았습니다.', 'CLOSED'); }
      skip?.(); clearInterval(watch);
      setOpen(false); endPending(fail('연결을 닫았습니다.', 'CLOSED'));
      for (const waiter of waiting.splice(0)) waiter.reject(final);
      try { socket?.close(1000); } catch { /* already closed */ } }
  };
  return link;
}

// ---- the Hub session and this PC's pairings ---------------------------------------------------------------------------------
const deviceName = () => `ADE - ${String(os.hostname() || 'PC').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40).trim() || 'PC'}`;
// accountId: whose PCs `hosts` are. Signing in again to the same account keeps them (and the key); another account starts over.
// off: the person signed out here, so nothing signs in by itself (remote-circle.js). left: the PCs of the phone's list they removed here.
const emptyState = () => ({ account: null, accountId: null, deviceId: null, tokens: null, key: null, hosts: [], off: false, left: [] });
const MAX_LEFT = 64;

// `store`: { read() → state | null, write(state) }. The state holds secrets (Hub tokens, this PC's Noise key): the caller seals it.
export function createRemoteClient({ store, baseUrl = process.env.ADE_HUB_URL || DEFAULT_HUB_URL, fetchImpl = globalThis.fetch, dial = (url, options) => new globalThis.WebSocket(url, options), now = Date.now, name = deviceName, platform = process.platform, ownHostId = () => null, backoff, minPollMs = 2000, loopback = listen } = {}) {
  let base = null;
  try { base = new URL(baseUrl); } catch { /* unusable below */ }
  if (base && base.protocol !== 'https:' && !isLocal(base.origin)) base = null;
  const origin = base?.origin ?? null;
  let loaded = null;
  const state = () => {
    if (loaded) return loaded;
    const saved = { ...emptyState(), ...(store.read() ?? {}) };
    if (!store.unavailable) loaded = saved;
    return saved;
  };
  const save = next => { store.write(next); loaded = next; };

  async function request(path, { method = 'GET', body, token = null, timeout = 15_000 } = {}) {
    if (!origin) throw fail('Hub 주소가 올바르지 않습니다(https 주소여야 합니다).', 'HUB_UNAVAILABLE');
    let response;
    try {
      response = await fetchImpl(new URL(path, origin), { method, redirect: 'manual', signal: AbortSignal.timeout(timeout),
        headers: { Accept: 'application/json', 'User-Agent': 'MoonerADE-remote', ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
        body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (error) { throw fail(error?.name === 'TimeoutError' ? 'Hub가 제때 응답하지 않았습니다.' : 'Hub에 연결할 수 없습니다. 인터넷 연결을 확인하세요.', error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK'); }
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel().catch(() => {}); throw fail('Hub가 예상하지 못한 주소로 보내 요청을 중단했습니다.', 'HTTP'); }
    return response;
  }
  const json = async response => { try { return await response.json(); } catch { throw fail('Hub의 응답이 올바르지 않습니다.', 'HTTP'); } };
  const httpError = async (response, what) => {
    let detail = '';
    try { detail = (await response.json())?.error?.message ?? ''; } catch { /* no body */ }
    if (response.status === 403) return fail('이 계정은 MoonerADE 원격 접속을 쓸 수 없습니다. 계정 권한을 확인하세요.', 'FORBIDDEN');
    if (response.status === 429) return fail('요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.', 'RATE_LIMITED');
    return fail(`${what}하지 못했습니다${detail ? ` (${String(detail).slice(0, 120)})` : ` (HTTP ${response.status})`}.`, 'HTTP');
  };
  const signedOut = () => fail('Hub에 로그인하지 않았습니다. 먼저 로그인하세요.', 'NOT_SIGNED_IN');

  let refreshing = null;
  // One refresh at a time; the rotated refresh token is saved before anything uses the new access token.
  const refresh = () => refreshing ??= (async () => {
    const current = state();
    if (!current.tokens) throw signedOut();
    const response = await request('/v1/token/refresh', { method: 'POST', body: { refreshToken: current.tokens.refresh } });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      // Only the tokens go: signing in again with the same key keeps the pairings (the PCs move them to the new device id).
      save({ ...state(), tokens: null });
      throw fail('Hub 로그인이 끝났습니다. 다시 로그인하세요.', 'UNAUTHORIZED');
    }
    if (!response.ok) throw await httpError(response, '로그인을 갱신');
    const body = await json(response);
    if (typeof body?.accessToken !== 'string' || typeof body.refreshToken !== 'string' || !(body.accessExpiresIn > 0)) throw fail('Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
    const tokens = { access: body.accessToken, refresh: body.refreshToken, accessExpiresAt: now() + body.accessExpiresIn * 1000 };
    save({ ...state(), tokens });
    return tokens;
  })().finally(() => { refreshing = null; });
  async function accessToken(force = false) {
    const tokens = state().tokens;
    if (!tokens) throw signedOut();
    return !force && tokens.accessExpiresAt - now() > 60_000 ? tokens.access : (await refresh()).access;
  }
  async function authed(path, options) {
    let response = await request(path, { ...options, token: await accessToken() });
    if (response.status === 401) { await response.body?.cancel().catch(() => {}); response = await request(path, { ...options, token: await accessToken(true) }); }
    return response;
  }

  // The key this PC already had stays: the PCs that approved it keep doing so after a new sign-in to the same account.
  const ownPair = () => state().key ? keyPair(b64(state().key.privateKey)) : keyPair();
  // The Hub's answer to a sign-in, saved: { account }. Another account than before starts with no paired PCs.
  function signedInAs(body, pair) {
    const deviceId = typeof body?.device?.id === 'string' && /^[\w.-]{1,64}$/.test(body.device.id) ? body.device.id : null;
    if (!deviceId || typeof body.accessToken !== 'string' || typeof body.refreshToken !== 'string' || !(body.accessExpiresIn > 0)) throw fail('Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
    const account = String(body.account?.name ?? '').trim().slice(0, 100) || String(body.account?.email ?? '').trim().slice(0, 100) || '계정';
    const accountId = typeof body.account?.id === 'string' ? body.account.id.slice(0, 64) : null;
    const before = state(), same = Boolean(accountId) && before.accountId === accountId;
    save({ account, accountId, deviceId, tokens: { access: body.accessToken, refresh: body.refreshToken, accessExpiresAt: now() + body.accessExpiresIn * 1000 },
      key: { privateKey: pair.privateKey.toString('base64'), publicKey: pair.publicKey.toString('base64') }, hosts: same ? before.hosts : [], left: same ? before.left : [], off: false });
    return { account };
  }

  let enrolling = null, requesting = null;
  // The PCs' keys as the Hub listed them (GET /v1/hosts), to ask one to connect. Not trusted: the pairing that follows a request proves
  // the key with the secret of the QR code this PC shows.
  const listedKeys = new Map();
  const keyOf = () => { const stored = state().key; if (!stored) throw signedOut(); return keyPair(b64(stored.privateKey)); };
  // The key's hash as the Hub shows it for a PC (hex of the first 16 bytes of SHA-256 over the raw key).
  const keyHash = key => createHash('sha256').update(key).digest('hex').slice(0, 32);

  // Pairs with a psk (a link's secret, or the QR code a phone approved) and saves the PC: { hostId, name, scope }. `wrong`: the psk or
  // the PC key did not match; `unanswered`: the PC hung up or did not answer in time.
  // `expect`: the scope a connection request asked for. A PC that answers with another one is not trusted with it: nothing is saved.
  async function pairWith({ hostId, hostKey, psk, label, wrong, unanswered, expect = null }) {
    if (!state().tokens) throw signedOut();
    const key = keyOf();
    let socket;
    try {
      socket = await dial(`${origin.replace(/^http/, 'ws')}/v1/connect/${hostId}?mode=pair`, { protocols: [SUBPROTOCOL], headers: { Authorization: `Bearer ${await accessToken()}` } });
      const io = attach(socket);
      await io.opened().catch(error => { throw fail(error.close === 404 ? '이 계정에서 그 PC를 찾지 못했습니다. 같은 계정으로 로그인했는지 확인하세요.' : 'PC에 연결하지 못했습니다. PC가 켜져 있고 원격 접속이 켜져 있는지 확인하세요.', 'HUB_REFUSED'); });
      // A secret that does not match is seen as the PC's answer not opening (the psk is mixed in at its second handshake message).
      const channel = await handshake({ socket, io, hostId, hostKey, key, mode: 'pair', psk })
        .catch(error => { throw error.code === 'HOST_KEY' ? fail(wrong, 'DENIED') : error; });
      sealer(socket, channel)({ t: 'pair', name: name() });
      // For a link the other PC asks its owner, who has 2 minutes; a wrong or used link makes it hang up before that.
      const answer = await firstMessage(io, channel, message => message.t === 'paired' || message.t === 'pair-denied', PAIR_MS).catch(error => {
        throw error.code === 'TIMEOUT' || typeof error.code === 'number' ? fail(unanswered, 'DENIED') : error;
      });
      if (answer.t !== 'paired') throw fail('PC에서 연결을 거부했습니다.', 'DENIED');
      if (expect && answer.scope !== expect) throw fail('그 PC가 요청한 것과 다른 권한을 줬습니다. 연결을 저장하지 않았습니다. 그 PC의 설정 → 플러그인 → 원격 접속에서 이 PC를 해제한 뒤 다시 요청하세요.', 'SCOPE_MISMATCH');
      const host = { hostId, name: String(answer.host?.name ?? label).slice(0, 80) || label, key: hostKey.toString('base64'), scope: SCOPES.includes(answer.scope) ? answer.scope : 'view', pairedAt: now() };
      // Paired by hand: a PC removed here before comes back for good.
      save({ ...state(), hosts: [...state().hosts.filter(item => item.hostId !== host.hostId), host], left: state().left.filter(id => id !== host.hostId) });
      return { hostId: host.hostId, name: host.name, scope: host.scope };
    } finally { try { socket?.close(1000); } catch { /* closed */ } }
  }

  return {
    get available() { return Boolean(origin); },
    get hubHost() { return base?.host ?? null; },
    get signedIn() { return Boolean(state().tokens); },
    get account() { return state().account; },
    get accountId() { return state().accountId; },
    get optedOut() { return state().off === true; },
    optIn() { if (state().off) save({ ...state(), off: false }); },
    // The sealed store can not be read right now: what is not known is not the same as not there.
    get locked() { state(); return store.unavailable === true; },

    // ---- sign in: the browser page to open, and the code to type there when the Hub cannot send the browser back ----------------
    // PKCE with a loopback return first (loopback.js): the browser comes back to this PC, so `userCode` is null and nothing is typed.
    // A Hub that does not know it answers 400, and the device code way goes on as before.
    async signInStart() {
      const pair = ownPair();
      const input = { kind: 'desktop', name: name(), platform: String(platform).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32) || 'unknown', key: pair.publicKey.toString('base64') };
      const loop = await loopback(), secret = pkce();
      let response = loop && await request('/v1/enroll/start', { method: 'POST', body: { ...input, codeChallenge: secret.challenge, redirect: loop.redirect } }).catch(error => { loop.close(); throw error; });
      if (response?.status === 400) { await response.body?.cancel().catch(() => {}); response = null; }
      if (!response) { loop?.close(); response = await request('/v1/enroll/start', { method: 'POST', body: input }); }
      if (!response.ok) { loop?.close(); throw await httpError(response, '로그인을 시작'); }
      const body = await json(response);
      let verify = null;
      try { verify = new URL(body?.verifyUrl); } catch { /* checked below */ }
      const viaCode = typeof body?.pollToken === 'string';
      // Only the Hub's own page: the sign-in is approved there.
      if (typeof body?.enrollId !== 'string' || (viaCode && typeof body.userCode !== 'string') || verify?.origin !== origin) { loop?.close(); throw fail('Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP'); }
      if (viaCode) loop?.close(); else loop.expect(body.enrollId);
      enrolling = { enrollId: body.enrollId, pollToken: viaCode ? body.pollToken : null, loop: viaCode ? null : loop, verifier: secret.verifier, pair,
        intervalMs: Math.max(minPollMs, (Number(body.interval) || 5) * 1000), endsAt: now() + Math.min(900, Number(body.expiresIn) || 600) * 1000, cancelled: false };
      return { userCode: viaCode ? body.userCode.slice(0, 20) : null, verifyUrl: verify.href, expiresAt: enrolling.endsAt };
    },
    // Waits for the approval in the browser: { account }. Another account than before starts with no paired PCs.
    async signInWait() {
      const current = enrolling;
      if (!current) throw fail('로그인을 먼저 시작하세요.', 'NOT_STARTED');
      const denied = () => fail('로그인이 거부되었거나 시간이 지났습니다. 다시 시도하세요.', 'DENIED');
      const finish = body => {
        if (body?.status !== 'approved') throw fail('Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
        return signedInAs(body, current.pair);
      };
      try {
        if (current.loop) {
          // null once cancelled, or when the loopback gives up (10 minutes, as long as the Hub keeps a sign-in).
          const code = await current.loop.received;
          if (current.cancelled || !code) throw fail(current.cancelled ? '로그인을 취소했습니다.' : '로그인 시간이 지났습니다. 다시 시도하세요.', current.cancelled ? 'CANCELLED' : 'DENIED');
          const response = await request('/v1/enroll/exchange', { method: 'POST', body: { enrollId: current.enrollId, code, codeVerifier: current.verifier } });
          if (response.status === 410) { await response.body?.cancel().catch(() => {}); throw denied(); }
          if (!response.ok) throw await httpError(response, '로그인을 확인');
          return finish(await json(response));
        }
        while (!current.cancelled && now() < current.endsAt) {
          await sleep(current.intervalMs);
          if (current.cancelled) break;
          const response = await request('/v1/enroll/poll', { method: 'POST', body: { enrollId: current.enrollId, pollToken: current.pollToken } });
          if (response.status === 429) { await response.body?.cancel().catch(() => {}); current.intervalMs += 5000; continue; }
          if (response.status === 410) { await response.body?.cancel().catch(() => {}); throw denied(); }
          if (!response.ok) throw await httpError(response, '로그인을 확인');
          const body = await json(response);
          if (body?.status === 'pending') continue;
          return finish(body);
        }
        throw fail(current.cancelled ? '로그인을 취소했습니다.' : '로그인 시간이 지났습니다. 다시 시도하세요.', current.cancelled ? 'CANCELLED' : 'DENIED');
      } finally { current.loop?.close(); if (enrolling === current) enrolling = null; }
    },
    signInCancel() { if (enrolling) { enrolling.cancelled = true; enrolling.loop?.close(); } },
    async signOut() {
      const tokens = state().tokens;
      if (tokens) { try { const response = await request('/v1/me', { method: 'DELETE', token: tokens.access, timeout: 10_000 }); await response.body?.cancel().catch(() => {}); } catch { /* it stays on the account's list until removed there */ } }
      save({ ...emptyState(), off: true });
    },
    // ---- one sign-in for the whole PC (remote-circle.js) ---------------------------------------------------------------------------
    // Another role of this PC (the remote-access plugin, the plugin market) is signed in: `ask({ kind, name, key })` gets this one a sign-in from it, or
    // null. The Hub gives it only to a PC of the same account (POST /v1/enroll/sibling).
    async signInWith(ask) {
      const pair = ownPair(), body = await ask({ kind: 'desktop', name: name(), key: pair.publicKey.toString('base64') });
      return body ? signedInAs(body, pair) : null;
    },
    // The other way: a sign-in for the plugin or the market from this one. null when this one is signed out or the Hub does not know it.
    async enrollSibling({ kind, name: label, key }) {
      if (!state().tokens) return null;
      const response = await authed('/v1/enroll/sibling', { method: 'POST', body: { kind, name: label, key } });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
      return json(response);
    },
    // What another PC has to know to take this one's connection: the Hub device id and the public key.
    card() { const { deviceId, key } = state(); return deviceId && key ? { clientId: deviceId, clientKey: key.publicKey, name: name() } : null; },
    // The PCs the user's phone vouches for ({ hostId, hostKey, name }, keys the phone pinned itself): paired with control and a message link. A PC the person removed
    // here stays away; one that was taken before keeps the scope that PC gives now (setScope). `gone`: the ones removed on the phone.
    // → { gone, rekeyed } (host ids), or null when nothing changed.
    adoptHosts(list, removed = []) {
      const own = ownHostId(), before = state();
      let hosts = before.hosts;
      const rekeyed = [];
      for (const item of list) {
        if (item.hostId === own || before.left.includes(item.hostId)) continue;
        const known = hosts.find(host => host.hostId === item.hostId);
        if (known?.via === 'circle' && known.key === item.hostKey && known.name === item.name) continue;
        if (known && known.key !== item.hostKey) rekeyed.push(item.hostId);
        const kept = known?.via === 'circle' && known.key === item.hostKey ? known : { scope: 'control', bus: true };
        // The same key under an earlier id is the same PC.
        hosts = [...hosts.filter(host => host.hostId !== item.hostId && host.key !== item.hostKey), { ...kept, hostId: item.hostId, name: item.name, key: item.hostKey, via: 'circle', pairedAt: known?.pairedAt ?? now() }];
      }
      const gone = hosts.filter(host => host.via === 'circle' && removed.includes(host.hostId)).map(host => host.hostId);
      hosts = hosts.filter(host => !gone.includes(host.hostId));
      if (JSON.stringify(hosts) === JSON.stringify(before.hosts)) return null;
      const lost = before.hosts.filter(host => !hosts.some(item => item.hostId === host.hostId)).map(host => host.hostId);
      save({ ...before, hosts });
      return { gone: lost, rekeyed };
    },

    // ---- the account's PCs, with what this PC knows about each -----------------------------------------------------------------
    async hosts() {
      const response = await authed('/v1/hosts');
      if (!response.ok) throw await httpError(response, 'PC 목록을 받지');
      const body = await json(response), paired = state().hosts;
      // This PC's own remote access (if it runs one) is in the list too. It is told apart by its Hub id (the one the remote-access plugin
      // of this app is registered under), never by its name: another PC may share the name. It is left out; nobody connects to themself.
      const own = ownHostId();
      const listed = (Array.isArray(body?.hosts) ? body.hosts : []).filter(item => typeof item?.id === 'string' && HOST_ID.test(item.id) && item.id !== own).map(item => {
        const known = paired.find(host => host.hostId === item.id);
        if (typeof item.key === 'string' && b64(item.key).length === 32) listedKeys.set(item.id, item.key);
        // gate 'bus': the PC's remote access is off and it takes message links only (its screen can not be opened now).
        return { hostId: item.id, name: String(item.name ?? '').slice(0, 80) || 'PC', platform: String(item.platform ?? '').slice(0, 20), online: item.online === true, ...(item.gate === 'bus' && { gate: 'bus' }), paired: Boolean(known), scope: known?.scope ?? null, ...(known?.bus === true && { bus: true }), ...(known?.via === 'circle' && { auto: true }),
          keyChanged: Boolean(known && typeof item.keyHash === 'string' && item.keyHash !== keyHash(b64(known.key))), inAccount: true, canRequest: listedKeys.has(item.id) };
      });
      const extra = paired.filter(host => host.hostId !== own && !listed.some(item => item.hostId === host.hostId)).map(host => ({ hostId: host.hostId, name: host.name, platform: '', online: false, paired: true, scope: host.scope, keyChanged: false, inAccount: false, canRequest: false }));
      return [...listed, ...extra];
    },

    // ---- pairing with a link the other PC made: its owner approves there ---------------------------------------------------------
    async pair(text) {
      const link = parsePairLink(text);
      return pairWith({ hostId: link.hostId, hostKey: link.hostKey, psk: pairingPsk(link.secret), label: link.name,
        wrong: '페어링 링크가 맞지 않거나 이미 쓴 링크입니다. PC에서 새 링크를 만드세요.',
        unanswered: 'PC에서 연결을 승인하지 않았습니다. 링크가 만료되었거나 이미 쓴 링크일 수 있습니다. PC에서 새 링크를 만드세요.' });
    },
    // ---- asking to connect without a link: a phone paired there with control scans the QR code this PC shows ---------------------
    // requestStart → { hostId, link }: `link` (moonerade://approve?…) is the QR code. Its secret is the psk this PC pairs with once the
    // phone approved (`pair-now`), so the PC key the Hub listed is proven then. requestWait → the pairing.
    // scope: 'view', 'control' or 'peer' (message only: this PC's agents and that PC's agents exchange messages, nothing else).
    async requestStart(hostId, scope = 'control') {
      if (!state().tokens) throw signedOut();
      // The QR code names this PC's Hub device id: the approving PC grants only the request that came from that device.
      const { deviceId } = state();
      if (!/^[\w-]{1,64}$/.test(deviceId ?? '')) throw fail('이 PC의 기기 id를 알 수 없습니다. 로그아웃한 뒤 다시 로그인하세요.', 'NOT_SIGNED_IN');
      const listed = listedKeys.get(hostId);
      if (!listed) throw fail('PC 목록을 다시 불러온 뒤 시도하세요.', 'NOT_LISTED');
      this.requestCancel();
      const key = keyOf(), hostKey = b64(listed), secret = randomBytes(32), psk = pairingPsk(secret);
      const current = requesting = { hostId, hostKey, psk, scope: 'control', socket: null, io: null, channel: null, ping: null, cancelled: false };
      try {
        current.socket = await dial(`${origin.replace(/^http/, 'ws')}/v1/connect/${hostId}?mode=request`, { protocols: [SUBPROTOCOL], headers: { Authorization: `Bearer ${await accessToken()}` } });
        current.io = attach(current.socket);
        await current.io.opened().catch(error => { throw fail(error.close === 409 ? '그 PC가 꺼져 있거나 원격 접속이 꺼져 있습니다.' : 'PC에 연결하지 못했습니다. PC가 켜져 있고 원격 접속이 켜져 있는지 확인하세요.', 'HUB_REFUSED'); });
        current.channel = await handshake({ socket: current.socket, io: current.io, hostId, hostKey, key, mode: 'request', psk: null });
        // `peer` is asked with v 3: a plugin from before it refuses a v it does not know, where it would have read the scope as control.
        current.scope = SCOPES.includes(scope) ? scope : 'control';
        const version = current.scope === 'peer' ? 3 : 2;
        sealer(current.socket, current.channel)({ t: 'request', v: version, name: name(), scope: current.scope, approve: approveId(psk) });
        const update = () => fail('그 PC의 원격 접속 플러그인을 업데이트하세요.', 'UPDATE');
        const pending = await firstMessage(current.io, current.channel, message => message.t === 'request-pending', HELLO_MS).catch(error => {
          throw typeof error.code === 'number' ? (error.reason === 'busy' ? fail('그 PC에 대기 중인 요청이 많습니다. 잠시 뒤 다시 시도하세요.', 'DENIED') : update()) : error;
        });
        // An older plugin approves by comparing codes, which this PC no longer shows.
        if (pending.v !== version) throw update();
        // Kept alive while the phone scans (the PC closes a silent connection after 90 s).
        current.ping = setInterval(() => { try { sealer(current.socket, current.channel)({ t: 'ping' }); } catch { /* closing */ } }, PING_MS);
        const link = `moonerade://approve?v=1&h=${encodeURIComponent(hostId)}&t=${secret.toString('base64url')}&d=${encodeURIComponent(deviceId)}&n=${encodeURIComponent(name())}`;
        return { hostId, link };
      } catch (error) { this.requestCancel(); throw error; }
    },
    async requestWait() {
      const current = requesting;
      if (!current?.channel) throw fail('연결 요청을 먼저 시작하세요.', 'NOT_STARTED');
      try {
        const answer = await firstMessage(current.io, current.channel, message => message.t === 'pair-now' || message.t === 'pair-denied', REQUEST_MS).catch(() => {
          throw fail(current.cancelled ? '연결 요청을 취소했습니다.' : '연결 요청이 승인되지 않았습니다. 다시 요청하세요.', current.cancelled ? 'CANCELLED' : 'DENIED');
        });
        if (answer.t !== 'pair-now') throw fail('연결 요청이 거부되었습니다.', 'DENIED');
        clearInterval(current.ping);
        // The PC holds the psk the phone handed it for this one pairing; a PC key the Hub swapped fails here.
        return await pairWith({ hostId: current.hostId, hostKey: current.hostKey, psk: current.psk, label: 'PC',
          wrong: '그 PC의 키가 맞지 않아 연결을 중단했습니다. PC 목록을 다시 불러온 뒤 다시 요청하세요.', unanswered: '연결을 마치지 못했습니다. 다시 요청하세요.', expect: current.scope });
      } finally { if (requesting === current) this.requestCancel(); }
    },
    // Closing the connection withdraws the request on the PC.
    requestCancel() {
      const current = requesting;
      if (!current) return;
      requesting = null; current.cancelled = true;
      clearInterval(current.ping);
      try { current.socket?.close(1000); } catch { /* closed */ }
    },
    forget(hostId) {
      const { hosts, left } = state(), auto = hosts.some(host => host.hostId === hostId && host.via === 'circle');
      save({ ...state(), hosts: hosts.filter(host => host.hostId !== hostId), ...(auto && { left: [...left.filter(id => id !== hostId), hostId].slice(-MAX_LEFT) }) });
    },
    pairedHost: hostId => state().hosts.find(host => host.hostId === hostId) ?? null,
    pairedHosts: () => state().hosts.map(host => ({ ...host })),
    // A PC paired with control keeps a message link too (it agreed, `bus/keep`): remote-peer-links.js keeps it up like a message-only PC's.
    setBus(hostId, on) {
      const hosts = state().hosts;
      if (!hosts.some(host => host.hostId === hostId)) throw fail('페어링하지 않은 PC입니다.', 'NOT_PAIRED');
      save({ ...state(), hosts: hosts.map(host => host.hostId !== hostId ? host : on ? { ...host, bus: true } : (({ bus, ...rest }) => rest)(host)) });
    },
    // The other PC changed what it gives this one (its 원격 접속 settings: "메시지 전용으로", "제어 허용"…), seen in the hello of a link that pinned its key.
    // The pairing follows, so this PC opens a window or keeps a message link as that PC now allows. Nothing widens here: that PC enforces its own scope.
    // false when nothing changed. A message-only pairing needs no `bus` mark (its link is kept anyway).
    setScope(hostId, scope) {
      if (!SCOPES.includes(scope)) return false;
      const hosts = state().hosts, host = hosts.find(item => item.hostId === hostId);
      if (!host || host.scope === scope) return false;
      save({ ...state(), hosts: hosts.map(item => item.hostId !== hostId ? item : (({ bus, ...rest }) => ({ ...rest, scope, ...(scope === 'control' && (bus === true || rest.via === 'circle') && { bus: true }) }))(item)) });
      return true;
    },

    // The link to a paired PC. `on`: { state(open), message(text), closed({ code, message }) }.
    // `options.backoff`: a link that is meant to stay up all day (message only) waits longer between tries than a window the person is looking at.
    link(hostId, on = {}, options = {}) {
      const host = state().hosts.find(item => item.hostId === hostId);
      if (!host) throw fail('페어링하지 않은 PC입니다.', 'NOT_PAIRED');
      return createLink({ hostId, hostKey: b64(host.key), key: keyOf(), backoff: options.backoff ?? backoff, on, bus: options.bus === true, nudgeMs: options.nudgeMs, network: options.network, quiet: options.quiet,
        connect: async forceRefresh => dial(`${origin.replace(/^http/, 'ws')}/v1/connect/${hostId}?mode=session`, { protocols: [SUBPROTOCOL], headers: { Authorization: `Bearer ${await accessToken(forceRefresh)}` } }) });
    }
  };
}
