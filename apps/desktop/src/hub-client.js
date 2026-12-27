// MoonerADE Hub as a place plugins come from (docs/PLUGINS.md "Hub 마켓"). The Hub lists the plugins it serves to signed-in
// accounts, MoonerADE installs one the way it installs a zip (plugin-core.js), and checks the Hub for newer versions of the
// ones whose plugin.json says `source.hub`.
//
// The app signs in to the Hub as its own device (kind `app`): the browser opens the Hub's page, the user approves the code
// shown in MoonerADE, and the Hub hands over an access token (1 hour) and a refresh token (30 days, rotated at every use).
// The session is sealed in plugins.bin next to the GitHub token (plugin-core.js createPluginStore). A token is only ever sent
// to the Hub's own address, which is the app's setting (ADE_HUB_URL), never something a plugin names; redirects are not
// followed; the tokens are never logged, shown or given to a plugin.
//
// `latest` and `download` resolve what plugin-updates.js createGithub resolves, so the update code treats both the same way.
// Kept free of Electron: `fetchImpl` and `now` are injectable for tests.
import { createHash } from 'node:crypto';
import os from 'node:os';
import { listen, pkce } from './loopback.js';
import { MAX_ASSET, readBody, sha256, versionText } from './plugin-updates.js';
import { MAX_PLUGIN_NOTES, validNote, validNotes } from './release-notes.js';

export const DEFAULT_HUB_URL = 'https://ade-hub.mooner510.kr';
const USER_AGENT = 'MoonerADE-hub';
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
// Refresh this long before the access token runs out.
export const REFRESH_MARGIN_MS = 5 * 60_000;
const MAX_JSON = 2 * 1024 * 1024;
const MAX_PLUGINS = 100;

const fail = (message, code = 'HUB_FAILED') => Object.assign(new Error(message), { code });
const isLocal = origin => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin);
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
// Hub JSON is data, not trusted: every field is checked to be the shape the page and the installer expect.
const GRANTS = ['terminal', 'mcp', 'workspace', 'feedback', 'header'];
export function validEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const version = versionText(value.version);
  if (typeof value.id !== 'string' || !PLUGIN_ID.test(value.id) || !version) return null;
  if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) return null;
  if (value.apiVersion !== undefined && (!Number.isSafeInteger(value.apiVersion) || value.apiVersion < 1)) return null;
  const grants = Object.fromEntries(GRANTS.map(key => [key, value.grants?.[key] === true]));
  return {
    id: value.id, version, ...(value.apiVersion !== undefined && { apiVersion: value.apiVersion }), ...(value.sig === true && { sig: true }), sha256: value.sha256, name: text(value.name, 60) || value.id, description: text(value.description, 300),
    size: Number.isSafeInteger(value.size) && value.size >= 0 ? value.size : 0, grants,
    publishedAt: Number.isFinite(value.publishedAt) ? value.publishedAt : null,
    // The plugin's own history (the changelog.json in its package, newest first), when the Hub sends it.
    ...(Array.isArray(value.notes) && { notes: validNotes(value.notes, MAX_PLUGIN_NOTES) })
  };
}

// Release notes that only a signed-in account sees. They live on the Hub, never in this public repository (docs/RELEASING.md).
// Like everything the Hub sends, they are data: release-notes.js cuts each field to the shape the changelog window draws (plain text only).
export { validNote };
const MAX_NOTES = 200;

// The name this PC has in the account's device list.
const deviceName = () => `ADE - ${String(os.hostname() || 'PC').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40).trim() || 'PC'}`;
// The same for this user on this PC every time (a hash of the host and user name, not a secret). The Hub replaces an earlier device of
// the account that has the same key, so signing in again does not leave another copy in the account's device list.
const deviceKey = () => {
  let user = '';
  try { user = os.userInfo().username; } catch { /* no user information here */ }
  return createHash('sha256').update(`mooner-ade-app\0${os.hostname()}\0${user}`).digest('base64');
};

// `store` is plugin-core.js createPluginStore: `store.state.hub` is { account, at } (not secret) with a non-enumerable `secret`
// ({ access, refresh, accessExpiresAt, deviceId }, which opens the sealed file), and update() seals what is written.
export function createHubClient({ store, baseUrl = process.env.ADE_HUB_URL || DEFAULT_HUB_URL, fetchImpl = globalThis.fetch, now = Date.now, name = deviceName, key = deviceKey, platform = process.platform, timeoutMs = 30_000, downloadTimeoutMs = 5 * 60_000, refreshMarginMs = REFRESH_MARGIN_MS, loopback = listen } = {}) {
  let base;
  try { base = new URL(baseUrl); } catch { base = null; }
  if (base && base.protocol !== 'https:' && !isLocal(base.origin)) base = null;
  const origin = base?.origin ?? null;
  const unavailable = () => fail('MoonerADE Hub 주소가 올바르지 않습니다(https 주소여야 합니다).', 'HUB_UNAVAILABLE');

  async function request(path, { method = 'GET', body, token = null, accept = 'application/json', timeout = timeoutMs, what = '요청', headers: extra } = {}) {
    if (!origin) throw unavailable();
    const headers = { ...extra, Accept: accept, 'User-Agent': USER_AGENT, ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) };
    let response;
    try { response = await fetchImpl(new URL(path, origin), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(timeout) }); }
    catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw fail(`MoonerADE Hub가 제때 응답하지 않아 ${what}하지 못했습니다.`, 'TIMEOUT');
      throw fail(`MoonerADE Hub에 연결할 수 없어 ${what}하지 못했습니다. 인터넷 연결을 확인하세요.`, 'NETWORK');
    }
    // The Hub answers directly; a redirect would carry the token somewhere else (a 304 is no redirect: it answers an If-None-Match).
    if (response.status >= 300 && response.status < 400 && response.status !== 304) { await response.body?.cancel().catch(() => {}); throw fail('MoonerADE Hub가 예상하지 못한 주소로 보내 요청을 중단했습니다.', 'HTTP'); }
    return response;
  }
  // { code, message } of the Hub's error body (`{"error":{"code","message"}}`), codes with dashes and underscores alike.
  async function errorOf(response) {
    try {
      const body = JSON.parse((await readBody(response, 'Hub 응답', 64 * 1024)).toString('utf8'));
      return { code: typeof body?.error?.code === 'string' ? body.error.code.replace(/_/g, '-').slice(0, 40) : '', message: text(body?.error?.message, 300) };
    } catch { return { code: '', message: '' }; }
  }
  async function readJson(response, what) {
    try { return JSON.parse((await readBody(response, `Hub ${what}`, MAX_JSON)).toString('utf8')); }
    catch (error) { if (error.code) throw error; throw fail(`MoonerADE Hub의 ${what} 응답이 올바르지 않습니다.`, 'HTTP'); }
  }
  async function statusError(response, what) {
    const { code, message } = await errorOf(response);
    if (response.status === 401) return fail('MoonerADE Hub 로그인이 끝났습니다. 다시 로그인하세요.', 'UNAUTHORIZED');
    if (response.status === 403) return fail('이 계정은 MoonerADE Hub를 쓸 수 없습니다. 계정 권한을 확인하세요.', 'FORBIDDEN');
    if (response.status === 404) return fail(message || `MoonerADE Hub에서 ${what}을(를) 찾지 못했습니다.`, 'NOT_FOUND');
    if (response.status === 429) return fail('MoonerADE Hub 요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.', 'RATE_LIMITED');
    if (code === 'plugins-disabled') return fail('이 MoonerADE Hub는 플러그인을 제공하지 않습니다.', 'HUB_DISABLED');
    if (code === 'plugins-unavailable') return fail('MoonerADE Hub가 플러그인 목록을 아직 준비하지 못했습니다. 잠시 뒤 다시 시도하세요.', 'HUB_BUSY');
    if (code === 'auth-unavailable') return fail('MoonerADE Hub가 계정 서버(Authentik)에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.', 'HUB_BUSY');
    return fail(`MoonerADE Hub에서 ${what}하지 못했습니다 (HTTP ${response.status}).`, 'HTTP');
  }

  // ---- the session -----------------------------------------------------------------------------------------------------
  // null when signed out. A session whose sealed half cannot be read (plugins.bin lost) is signed out too, and forgotten.
  function session() {
    const meta = store.state.hub;
    if (!meta) return null;
    const secret = meta.secret;
    if (secret?.access && secret.refresh) return { ...meta, ...secret };
    try { store.update(state => ({ ...state, hub: null })); } catch { /* no encryption: nothing to forget */ }
    return null;
  }
  const save = next => store.update(state => ({ ...state, hub: next }));
  const signedOut = () => fail('MoonerADE Hub에 로그인하지 않았습니다. 설정 → 플러그인 → 마켓에서 로그인하세요.', 'NOT_SIGNED_IN');

  let refreshing = null;
  // One refresh at a time, and the rotated refresh token is sealed before anything uses the new access token: the Hub revokes a
  // device that sends an old refresh token again after a short grace period.
  function refresh() {
    refreshing ??= (async () => {
      const current = session();
      if (!current) throw signedOut();
      let response;
      for (let attempt = 0; ; attempt++) {
        try { response = await request('/v1/token/refresh', { method: 'POST', body: { refreshToken: current.refresh }, what: '로그인을 갱신' }); break; }
        catch (error) { if (error.code !== 'NETWORK' || attempt >= 1) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        try { save(null); } catch { /* nothing sealed */ }
        throw fail(response.status === 403 ? '이 계정은 MoonerADE Hub를 쓸 수 없어 로그아웃했습니다.' : 'MoonerADE Hub 로그인이 끝나 로그아웃했습니다. 다시 로그인하세요.', 'UNAUTHORIZED');
      }
      if (!response.ok) throw await statusError(response, '로그인을 갱신');
      const body = await readJson(response, '로그인');
      const ok = typeof body?.accessToken === 'string' && typeof body.refreshToken === 'string' && Number.isFinite(body.accessExpiresIn) && body.accessExpiresIn > 0;
      if (!ok) throw fail('MoonerADE Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
      const next = { account: current.account, at: current.at, deviceId: current.deviceId, access: body.accessToken, refresh: body.refreshToken, accessExpiresAt: now() + body.accessExpiresIn * 1000 };
      save(next);
      return next;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function accessToken() {
    const current = session();
    if (!current) throw signedOut();
    return current.accessExpiresAt - now() > refreshMarginMs ? current.access : (await refresh()).access;
  }
  // A call with the access token; a 401 refreshes once and retries (the token may have been revoked or aged out early).
  async function authed(path, options) {
    let response = await request(path, { ...options, token: await accessToken() });
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      response = await request(path, { ...options, token: (await refresh()).access });
      if (response.status === 401) {
        // A token the Hub just handed out is refused too: the account's session is gone there. Shown as signed out, not as signed in with an error.
        await response.body?.cancel().catch(() => {});
        try { save(null); } catch { /* nothing sealed */ }
        throw fail('MoonerADE Hub 로그인이 끝나 로그아웃했습니다. 다시 로그인하세요.', 'UNAUTHORIZED');
      }
    }
    if (response.status === 403) {
      // The account lost its access: the Hub revoked this device with it.
      const { code } = await errorOf(response);
      if (code === 'access-denied') { try { save(null); } catch { /* nothing sealed */ } }
      throw fail('이 계정은 MoonerADE Hub를 쓸 수 없습니다. 계정 권한을 확인하세요.', 'FORBIDDEN');
    }
    return response;
  }

  // A GET the Hub may answer with 304 (If-None-Match, from the ETag of the last answer): `{ cached }` is what was parsed from that answer, `{ response }` a
  // new one. Kept in memory per path and device, a few at most; a Hub that sends no ETag is simply asked in full every time.
  const etags = new Map();
  async function authedCached(path, options) {
    const device = session()?.deviceId ?? '', hit = etags.get(path);
    const usable = hit && hit.device === device ? hit : null;
    const response = await authed(path, { ...options, ...(usable && { headers: { 'If-None-Match': usable.etag } }) });
    if (response.status === 304 && usable) { await response.body?.cancel().catch(() => {}); return { cached: usable.value }; }
    return { response };
  }
  // What was parsed from `response` is kept for the next conditional request, when the Hub sent an ETag.
  function rememberEtag(path, response, value) {
    const etag = response.headers.get('etag');
    etags.delete(path);
    if (!etag || etag.length > 200) return;
    etags.set(path, { etag, device: session()?.deviceId ?? '', value });
    if (etags.size > 32) etags.delete(etags.keys().next().value);
  }

  // The Hub's answer to a sign-in, sealed: { account }.
  function signedInAs(body) {
    const deviceId = typeof body?.device?.id === 'string' && /^[\w.-]{1,64}$/.test(body.device.id) ? body.device.id : null;
    const ok = deviceId && typeof body.accessToken === 'string' && typeof body.refreshToken === 'string' && Number.isFinite(body.accessExpiresIn) && body.accessExpiresIn > 0;
    if (!ok) throw fail('MoonerADE Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
    const account = text(body.account?.name, 100).trim() || text(body.account?.email, 100).trim() || '계정';
    save({ account, at: now(), deviceId, access: body.accessToken, refresh: body.refreshToken, accessExpiresAt: now() + body.accessExpiresIn * 1000 });
    return { account };
  }

  const versionQuery = versions => versions?.length ? `?apiVersions=${versions.join(',')}` : '';
  const assetQuery = found => found.apiVersion === undefined ? '' : '?' + new URLSearchParams({
    apiVersion: String(found.apiVersion), version: found.version, sha256: found.sha256
  });

  return {
    get available() { return Boolean(origin); },
    get url() { return origin; },
    get host() { return base?.host ?? null; },
    get signedIn() { return Boolean(store.state.hub); },
    get account() { return store.state.hub?.account ?? null; },

    // ---- signing in -------------------------------------------------------------------------------------------------
    // The browser page to open: { enrollId, pollToken, userCode, verifyUrl, interval, expiresAt, loop, verifier }. PKCE with a loopback
    // return first (loopback.js): the browser comes back to this PC, `userCode` is null and nothing is typed. A Hub that does not know
    // it answers 400, and the device code way (pollToken, userCode) goes on as before. `loop` must be closed when the sign-in ends.
    // `code`: the browser is on another device, so the return to this PC cannot be used and the code is typed.
    async deviceStart({ code = false } = {}) {
      const input = { kind: 'app', name: name(), platform: String(platform).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32) || 'unknown', key: key() };
      const loop = code ? null : await loopback(), secret = pkce();
      let response = loop && await request('/v1/enroll/start', { method: 'POST', body: { ...input, codeChallenge: secret.challenge, redirect: loop.redirect }, what: '로그인을 시작' }).catch(error => { loop.close(); throw error; });
      if (response?.status === 400) { await response.body?.cancel().catch(() => {}); response = null; }
      if (!response) { loop?.close(); response = await request('/v1/enroll/start', { method: 'POST', body: input, what: '로그인을 시작' }); }
      if (!response.ok) { loop?.close(); throw await statusError(response, '로그인을 시작'); }
      const body = await readJson(response, '로그인').catch(error => { loop?.close(); throw error; });
      let verify = null;
      try { verify = new URL(body?.verifyUrl); } catch { /* checked below */ }
      const viaCode = typeof body?.pollToken === 'string';
      // Only the Hub's own page: the sign-in is approved there.
      if (typeof body?.enrollId !== 'string' || (viaCode && typeof body.userCode !== 'string') || verify?.origin !== origin) { loop?.close(); throw fail('MoonerADE Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP'); }
      if (viaCode) loop?.close(); else loop.expect(body.enrollId);
      return { enrollId: body.enrollId, pollToken: viaCode ? body.pollToken : null, userCode: viaCode ? body.userCode.slice(0, 20) : null, verifyUrl: verify.href,
        interval: Math.max(2, Number(body.interval) || 5), expiresAt: now() + Math.min(900, Number(body.expiresIn) || 600) * 1000,
        loop: viaCode ? null : loop, verifier: viaCode ? null : secret.verifier };
    },
    // One poll: { account } once approved (the session is sealed), { wait: seconds } while pending; throws when denied or expired.
    // With PKCE it waits for the browser to come back to the loopback, then trades the code for the session.
    async devicePoll({ enrollId, pollToken, loop, verifier }) {
      if (loop && !loop.got) return { wait: 0 };
      const response = loop
        ? await request('/v1/enroll/exchange', { method: 'POST', body: { enrollId, code: loop.got, codeVerifier: verifier }, what: '로그인을 확인' })
        : await request('/v1/enroll/poll', { method: 'POST', body: { enrollId, pollToken }, what: '로그인을 확인' });
      if (response.status === 429) { await response.body?.cancel().catch(() => {}); return { wait: 5 }; }
      if (response.status === 410) { await response.body?.cancel().catch(() => {}); throw fail('로그인이 거부되었거나 시간이 지났습니다. 다시 시도하세요.', 'DENIED'); }
      if (!response.ok) throw await statusError(response, '로그인을 확인');
      const body = await readJson(response, '로그인');
      if (body?.status === 'pending') return { wait: 0 };
      if (body?.status !== 'approved') throw fail('MoonerADE Hub의 로그인 응답이 올바르지 않습니다.', 'HTTP');
      return signedInAs(body);
    },
    // One sign-in for the whole PC: `ask({ kind, name, key })` gets this app a sign-in from another role of this PC that has one (the remote-access plugin,
    // "다른 PC에 접속"), or null.
    async signInWith(ask) {
      const body = await ask({ kind: 'app', name: name(), key: key() });
      return body ? signedInAs(body) : null;
    },
    // The other way: a sign-in for one of them from this one. null when signed out, or when the Hub does not know it.
    async enrollSibling({ kind, name: label, key: ownKey }) {
      if (!session()) return null;
      const response = await authed('/v1/enroll/sibling', { method: 'POST', body: { kind, name: label, key: ownKey }, what: '로그인' });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return null; }
      return readJson(response, '로그인');
    },
    // Ends the session: the Hub is told to drop this device (best effort), the sealed tokens are always removed.
    async signOut() {
      const current = session();
      if (current) {
        try { const response = await request('/v1/me', { method: 'DELETE', token: current.access, timeout: 10_000, what: '로그아웃' }); await response.body?.cancel().catch(() => {}); } catch { /* the device stays on the account's list until it is removed there */ }
      }
      save(null);
      etags.clear();
    },

    // ---- plugins ------------------------------------------------------------------------------------------------------
    // Everything the Hub serves this account: { plugins: [entry], checkedAt }.
    async catalog(versions) {
      const path = `/v1/plugins${versionQuery(versions)}`;
      const { response, cached } = await authedCached(path, { what: '플러그인 목록을 받지' });
      if (cached) return { ...cached, checkedAt: now() };
      if (!response.ok) throw await statusError(response, '플러그인 목록을 받지');
      const body = await readJson(response, '플러그인 목록');
      if (!Array.isArray(body?.plugins)) throw fail('MoonerADE Hub의 플러그인 목록이 올바르지 않습니다.', 'HTTP');
      const entries = value => Array.isArray(value) ? value.slice(0, MAX_PLUGINS).map(validEntry).filter(Boolean) : [];
      const plugins = entries(body.plugins);
      const managedIds = Array.isArray(body.managedIds)
        ? body.managedIds.slice(0, MAX_PLUGINS).filter(id => typeof id === 'string' && PLUGIN_ID.test(id))
        : plugins.map(entry => entry.id);
      const list = { plugins, managedIds, incompatible: entries(body.incompatible), checkedAt: now() };
      rememberEtag(path, response, list);
      return list;
    },
    // The notes this account may read for app version `appVersion`: [{ version, date, items }], newest first. The Hub already holds back newer
    // versions and betas this app may not see, and the window shows them only on the entries that exist in the public changelog.
    async notes(appVersion) {
      const version = versionText(appVersion);
      if (!version) throw fail('앱 버전이 올바르지 않습니다.', 'HTTP');
      const response = await authed(`/v1/notes?app=${encodeURIComponent(version)}`, { what: '변경 노트를 받지' });
      if (!response.ok) throw await statusError(response, '변경 노트를 받지');
      const body = await readJson(response, '변경 노트');
      if (!Array.isArray(body?.notes)) throw fail('MoonerADE Hub의 변경 노트가 올바르지 않습니다.', 'HTTP');
      return body.notes.slice(0, MAX_NOTES).map(validNote).filter(Boolean);
    },
    // The same call plugin-updates.js createGithub().latest makes: what the Hub has now for plugin `id`.
    async latest(_source, id, { apiVersions } = {}) {
      if (!PLUGIN_ID.test(String(id))) throw fail('플러그인 id가 올바르지 않습니다.', 'NOT_FOUND');
      const path = `/v1/plugins/${id}${versionQuery(apiVersions)}`;
      const { response, cached } = await authedCached(path, { what: '업데이트를 확인' });
      if (cached) return { ...cached };
      if (response.status === 404) { await response.body?.cancel().catch(() => {}); throw fail(`MoonerADE Hub에 ${id} 플러그인이 없습니다.`, 'MISSING'); }
      if (!response.ok) throw await statusError(response, '업데이트를 확인');
      const entry = validEntry(await readJson(response, '플러그인 정보'));
      if (!entry || entry.id !== id) throw fail('MoonerADE Hub의 플러그인 정보가 올바르지 않습니다.', 'HTTP');
      const found = { ...entry, via: 'hub', asset: { name: `${id}-${entry.version}.zip` } };
      rememberEtag(path, response, found);
      return found;
    },
    // The zip `latest` found, checked against the checksum the Hub listed: { data, sha256 }.
    async download(found) {
      if (!found || !PLUGIN_ID.test(String(found.id))) throw fail('받을 플러그인이 올바르지 않습니다.', 'NOT_FOUND');
      const query = assetQuery(found);
      const response = await authed(`/v1/plugins/${found.id}/download${query}`, { accept: 'application/zip', timeout: downloadTimeoutMs, what: '파일을 받지' });
      if (response.status === 404 && query) {
        await response.body?.cancel();
        throw fail('MoonerADE Hub의 플러그인 목록이 바뀌었습니다. 새로고침하고 다시 시도하세요.', 'CHANGED');
      }
      if (!response.ok) throw await statusError(response, '파일을 받지');
      // Published again between the check and the download: ask again instead of installing something nobody looked at.
      if (response.headers.get('x-plugin-version') !== found.version || response.headers.get('x-plugin-sha256') !== found.sha256 || (query && response.headers.get('x-plugin-api-version') !== String(found.apiVersion))) {
        await response.body?.cancel().catch(() => {});
        throw fail('그 사이 MoonerADE Hub의 플러그인이 새로 올라왔습니다. 목록을 새로고침하고 다시 시도하세요.', 'CHANGED');
      }
      const data = await readBody(response, `${found.id}.zip`, MAX_ASSET), actual = sha256(data);
      if (actual !== found.sha256) throw fail(`받은 ${found.id}.zip이 MoonerADE Hub가 알려 준 체크섬과 맞지 않습니다. 설치하지 않았습니다.`, 'CHECKSUM');
      let signature;
      if (found.sig) {
        try {
          const res = await authed(`/v1/plugins/${found.id}/signature${query}`, { what: '서명을 받지' });
          if (res.ok) signature = (await readBody(res, 'signature', 4096)).toString('utf8');
          else { await res.body?.cancel(); signature = ''; }
        } catch { signature = ''; }
      }
      return { data, sha256: actual, ...(signature !== undefined && { signature }) };
    },
    // Usage rows contain counts only. A 400 is one bad row: split until that row can be skipped. A network failure throws, so the desktop does not acknowledge the batch.
    async pushUsage({ localId, name, platform, records }) {
      if (!session()) return { signedIn: false, accepted: 0, skipped: [] };
      const accepted = [];
      const skipped = [];
      const send = async batch => {
        if (!batch.length) return;
        const response = await authed('/v1/usage/batch', { method: 'POST', body: { localId, name, platform, records: batch }, what: '사용 기록을 보내지' });
        if (response.status === 400) {
          await response.body?.cancel().catch(() => {});
          if (batch.length === 1) { skipped.push(batch[0]?.id || ''); return; }
          const mid = Math.ceil(batch.length / 2);
          await send(batch.slice(0, mid));
          await send(batch.slice(mid));
          return;
        }
        if (!response.ok) throw await statusError(response, '사용 기록을 보내지');
        await response.body?.cancel().catch(() => {});
        accepted.push(...batch);
      };
      await send(Array.isArray(records) ? records : []);
      return { signedIn: true, accepted: accepted.length, skipped };
    },
    async pullUsage({ localId, since, after }) {
      if (!session()) return { signedIn: false, batches: [] };
      const listed = await authed('/v1/usage/devices', { what: '사용 기기 목록을 받지' });
      if (!listed.ok) throw await statusError(listed, '사용 기기 목록을 받지');
      const body = await readJson(listed, '사용 기기 목록');
      const batches = [];
      for (const device of Array.isArray(body?.devices) ? body.devices : []) {
        if (!device || typeof device.localId !== 'string' || device.localId === localId) continue;
        const records = [];
        let cursor = Number(since?.[device.localId]) || 0;
        let cursorId = typeof after?.[device.localId] === 'string' ? after[device.localId] : '';
        for (let page = 0; page < 25; page++) {
          const response = await authed(`/v1/usage/records?localId=${encodeURIComponent(device.localId)}&since=${cursor}&after=${encodeURIComponent(cursorId)}&limit=200`, { what: '사용 기록을 받지' });
          if (!response.ok) throw await statusError(response, '사용 기록을 받지');
          const got = await readJson(response, '사용 기록');
          const rows = Array.isArray(got?.records) ? got.records : [];
          records.push(...rows);
          if (rows.length < 200) break;
          const last = rows.at(-1);
          cursor = Number(last?.at) || cursor;
          cursorId = typeof last?.id === 'string' ? last.id : cursorId;
        }
        if (!records.length) continue;
        const last = records.at(-1);
        batches.push({ localId: device.localId, name: text(device.name, 80), platform: text(device.platform, 32), records, since: Number(last?.at) || 0, after: typeof last?.id === 'string' ? last.id : '' });
      }
      return { signedIn: true, batches };
    }
  };
}
