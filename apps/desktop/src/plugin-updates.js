// Plugin updates from a GitHub repository's releases (docs/PLUGINS.md "업데이트"). A plugin names where it comes from in
// plugin.json (`source: { github: 'owner/repo', asset: 'name.zip' }`); MoonerADE checks that repository's releases, takes
// the newest release that carries the asset, and checks every file it takes against the release's SHA256SUMS and/or the
// digest GitHub reports for the asset. Only GitHub releases: a plain download link is not a source.
//
// Credentials, in this order: the GitHub account connected in MoonerADE (a token sealed in plugins.bin, from a personal
// access token or a device-flow sign-in), then the selected gh account / git credential helper when gh is absent, then
// none (public repositories). A token is only ever sent to the GitHub API, never to the signed storage link an asset
// redirects to, never logged, never shown and never handed to a plugin.
//
// Kept free of Electron: `fetchImpl` and `run` are injectable for tests.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_WEB = 'https://github.com';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'MoonerADE-plugin-updates';
export const MAX_ASSET = 32 * 1024 * 1024;
export const UPDATE_MODES = ['auto', 'notify', 'manual'];
export const DEFAULT_UPDATE_MODE = 'notify';
export const FIRST_CHECK_MS = 60_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;
// Signed in to the Hub: its plugin list (one small request) is read this often, like MoonerADE's own update check, and a plugin whose
// listed version is newer than the installed one is checked and (in automatic mode) installed right then.
export const HUB_CHECK_EVERY_MS = 10 * 60_000;
// A GitHub App or OAuth App (device flow enabled) that MoonerADE signs in with. Without one, a personal access token
// connects the account instead. ADE_GITHUB_CLIENT_ID overrides it (a client id is public, not a secret).
export const GITHUB_CLIENT_ID = '';
export const githubClientId = (env = process.env) => (/^[\w.-]{8,64}$/.test(env.ADE_GITHUB_CLIENT_ID ?? '') ? env.ADE_GITHUB_CLIENT_ID : GITHUB_CLIENT_ID) || null;

const fail = (message, code = 'UPDATE_FAILED') => Object.assign(new Error(message), { code });

// ---- versions --------------------------------------------------------------------------------------------------------
// "0.3.0", "v0.3.0", "plugin-v0.3.0", "plugin/0.3.0" -> { parts: [0, 3, 0], pre: '' }; anything else -> null.
export function parseVersion(text) {
  const match = /(?:^|[\s/v-])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(String(text ?? '').trim());
  return match ? { parts: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? '' } : null;
}
export const versionText = text => { const value = parseVersion(text); return value ? `${value.parts.join('.')}${value.pre ? `-${value.pre}` : ''}` : null; };
// Semver order: numbers first, then a pre-release sorts before the release itself. Unparsable sorts lowest.
export function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) return left ? 1 : right ? -1 : 0;
  for (let index = 0; index < 3; index++) if (left.parts[index] !== right.parts[index]) return left.parts[index] > right.parts[index] ? 1 : -1;
  if (left.pre === right.pre) return 0;
  if (!left.pre || !right.pre) return left.pre ? -1 : 1;
  const x = left.pre.split('.'), y = right.pre.split('.');
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    if (x[index] === undefined || y[index] === undefined) return x[index] === undefined ? -1 : 1;
    if (x[index] === y[index]) continue;
    const nx = /^\d+$/.test(x[index]), ny = /^\d+$/.test(y[index]);
    if (nx && ny) return Number(x[index]) > Number(y[index]) ? 1 : -1;
    if (nx !== ny) return nx ? -1 : 1;
    return x[index] > y[index] ? 1 : -1;
  }
  return 0;
}
export const isNewer = (latest, current) => Boolean(parseVersion(latest)) && compareVersions(latest, current) > 0;

// ---- plugin.json `source` --------------------------------------------------------------------------------------------
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
// The asset's file name; `{version}` stands for the version when every release names the zip after it.
const ASSET = /^(?:[\w.+-]|\{version\}){1,100}$/;
// `hub: true` says the plugin is also published on MoonerADE Hub (hub-client.js); the Hub then is where its updates come from.
// The Hub's address is the app's own setting (ADE_HUB_URL), never something a manifest names, so a manifest cannot send the
// Hub login anywhere else. `github` may stay next to it for an older MoonerADE, which ignores `hub` and keeps using GitHub.
export function validSource(value, id) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('source 항목이 올바르지 않습니다.', 'PLUGIN_INVALID');
  if (value.hub !== undefined && typeof value.hub !== 'boolean') throw fail('source.hub는 true 또는 false여야 합니다.', 'PLUGIN_INVALID');
  const hub = value.hub === true;
  if (hub && value.github === undefined && value.asset === undefined) return { hub: true };
  const repo = typeof value.github === 'string' ? value.github.trim() : '';
  if (!REPO.test(repo) || /\/\.{1,2}$/.test(repo)) throw fail(hub ? 'source.github는 "소유자/저장소" 모양이어야 합니다(Hub만 쓰려면 github와 asset을 빼세요).' : 'source.github는 "소유자/저장소" 모양이어야 합니다.', 'PLUGIN_INVALID');
  const asset = value.asset === undefined ? `${id}.zip` : value.asset;
  if (typeof asset !== 'string' || !ASSET.test(asset) || !asset.endsWith('.zip') || asset.startsWith('.')) throw fail('source.asset은 .zip 파일 이름이어야 합니다.', 'PLUGIN_INVALID');
  return { github: repo, asset, ...(hub && { hub: true }) };
}
// Where a plugin's updates come from: the Hub wins when the manifest declares it, else the GitHub repository, else nowhere.
export const sourceKind = source => source?.hub === true ? 'hub' : source?.github ? 'github' : null;
// Two sources are the same place when this is equal (what the update review compares).
export const sourceKey = source => { const kind = sourceKind(source); return kind === 'hub' ? 'hub' : kind === 'github' ? `github:${source.github}` : null; };
// How a source reads in a dialog or on the page.
export const sourceLabel = source => { const kind = sourceKind(source); return kind === 'hub' ? 'MoonerADE Hub' : kind === 'github' ? `github.com/${source.github}` : '없음'; };
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Which asset of a release is the plugin, and the version its name carries when the name has `{version}`.
export function matchAsset(template, name) {
  if (!template.includes('{version}')) return name === template ? { version: null } : null;
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- every literal part of the template is passed through escapeRegex
  const pattern = new RegExp(`^${template.split('{version}').map(escapeRegex).join('(v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)')}$`);
  const match = pattern.exec(name);
  return match ? { version: versionText(match[1]) } : null;
}

// ---- credentials -----------------------------------------------------------------------------------------------------
// Runs a command without a shell or a window; resolves { code, stdout } (stdout capped), never rejects.
export function runCommand(command, args, { input = null, env = process.env, timeoutMs = 5000 } = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(command, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); } catch { resolve({ code: -1, stdout: '' }); return; }
    let stdout = '', done = false;
    const finish = (code, missing = false) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, stdout, ...(missing && { missing }) }); };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(-1); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { if (stdout.length < 64 * 1024) stdout += chunk; });
    child.on('error', error => finish(-1, error.code === 'ENOENT'));
    child.on('close', code => finish(code ?? -1));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? undefined);
  });
}
export const plausibleToken = value => typeof value === 'string' && /^[\x21-\x7e]{20,255}$/.test(value);

// Environment tokens override gh's saved accounts; account selection must use the saved credentials instead.
const ghEnv = env => Object.fromEntries(Object.entries(env).filter(([key]) => !['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].includes(key)));
export async function machineAccounts({ run = runCommand, env = process.env } = {}) {
  const result = await run('gh', ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'], { env: ghEnv(env), timeoutMs: 15_000 });
  if (result.missing) return { ghAvailable: false, accounts: [] };
  if (result.code !== 0) throw fail('gh 계정 목록을 확인하지 못했습니다. gh auth login 상태와 gh 버전을 확인하세요.', 'GH_AUTH_FAILED');
  try {
    const hosts = JSON.parse(result.stdout).hosts;
    if (!hosts || typeof hosts !== 'object') throw new Error();
    const accounts = (hosts['github.com'] ?? []).filter(account => /^[A-Za-z0-9-]{1,39}$/.test(account.login)).map(account => ({ login: account.login, active: account.active === true, valid: account.state === 'success' }));
    return { ghAvailable: true, accounts };
  } catch { throw fail('gh 계정 목록을 읽지 못했습니다. gh를 업데이트하고 다시 시도하세요.', 'GH_AUTH_FAILED'); }
}

// Never switches gh's global active account or falls back to a different account on authentication failure.
export async function machineToken({ run = runCommand, env = process.env, account = null } = {}) {
  const installed = await run('gh', ['--version'], { env: ghEnv(env), timeoutMs: 5000 });
  if (!installed.missing) {
    if (installed.code !== 0) throw fail('gh를 실행하지 못했습니다.', 'GH_AUTH_FAILED');
    if (!account) return null;
    if (typeof account !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(account)) throw fail('GitHub 계정이 올바르지 않습니다.', 'GH_AUTH_FAILED');
    const gh = await run('gh', ['auth', 'token', '--hostname', 'github.com', '--user', account], { env: ghEnv(env), timeoutMs: 5000 });
    const token = gh.code === 0 ? gh.stdout.trim() : '';
    if (!plausibleToken(token)) throw fail(`선택한 gh 계정 ${account}의 인증을 가져오지 못했습니다. GitHub 연결에서 계정을 다시 선택하세요.`, 'GH_AUTH_FAILED');
    return { token, via: 'gh' };
  }
  const quiet = { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' };
  const git = await run('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', env: quiet, timeoutMs: 10_000 });
  if (git.code === 0) {
    const password = git.stdout.split(/\r?\n/).find(line => line.startsWith('password='))?.slice('password='.length).trim();
    if (plausibleToken(password)) return { token: password, via: 'git' };
  }
  return null;
}

// One lookup at a time, and its answer kept for ttlMs: `gh auth token` is a process, and every release check and download asks for the credential.
// The answer (a token, or null) is kept per `key` (the selected gh account); a failure is not kept, so the next call asks again. `reset()` drops
// everything, which a 401 does: a token that was revoked must not be sent again for ten minutes.
export function createCredentialCache(load, { ttlMs = 10 * 60_000, now = Date.now } = {}) {
  const kept = new Map(), running = new Map();
  let generation = 0;
  const get = (key = '') => {
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.value);
    if (running.has(key)) return running.get(key);
    const mine = generation;
    const lookup = (async () => load(key))().then(value => { if (mine === generation) kept.set(key, { value, at: now() }); return value; }).finally(() => { if (running.get(key) === lookup) running.delete(key); });
    running.set(key, lookup);
    return lookup;
  };
  get.reset = () => { generation++; kept.clear(); running.clear(); };
  return get;
}

// ---- releases --------------------------------------------------------------------------------------------------------
export function parseSums(text) {
  const sums = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([a-f0-9]{64}) [ *]?(\S.*)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1]);
  }
  return sums;
}
export const sha256 = data => createHash('sha256').update(data).digest('hex');
const digestOf = asset => (/^sha256:([a-f0-9]{64})$/.exec(String(asset?.digest ?? '')) ?? [])[1] ?? null;
const VIA_LABEL = { ade: 'MoonerADE에 연결한 GitHub 계정', gh: '이 PC의 gh 로그인', git: '이 PC의 git 로그인', hub: 'MoonerADE Hub 로그인' };
export const credentialLabel = via => VIA_LABEL[via] ?? '로그인 없이';

// A response body, refused as soon as it is (or turns out to be) larger than `max`.
export async function readBody(response, name, max = MAX_ASSET) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > max) throw fail(`${name}이(가) 너무 큽니다.`, 'TOO_LARGE');
  const parts = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > max) throw fail(`${name}이(가) 너무 큽니다.`, 'TOO_LARGE');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

// credential() resolves { token, via } or null (then requests go without Authorization: public repositories only).
// `api` and `web` are replaceable for tests (a fake GitHub on this machine).
export function createGithub({ api = GITHUB_API, web = GITHUB_WEB, credential = async () => null, fetchImpl = globalThis.fetch, timeoutMs = 30_000, downloadTimeoutMs = 5 * 60_000 } = {}) {
  const base = String(api).replace(/\/+$/, ''), webBase = String(web).replace(/\/+$/, '');
  const local = url => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(new URL(url).origin);
  const headers = auth => ({ ...(auth && { Authorization: `Bearer ${auth}` }), 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': USER_AGENT });
  async function request(url, init, what) {
    try { return await fetchImpl(url, init); }
    catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw fail(`GitHub가 제때 응답하지 않아 ${what}하지 못했습니다.`, 'TIMEOUT');
      throw fail(`GitHub에 연결할 수 없어 ${what}하지 못했습니다. 인터넷 연결을 확인하세요.`, 'NETWORK');
    }
  }
  function statusError(response, what, via, repo) {
    // A token GitHub refused is not served from the credential cache again.
    if (response.status === 401) credential.reset?.();
    if (response.status === 401) return fail(`${credentialLabel(via)}이 만료되었거나 올바르지 않아 ${what}하지 못했습니다. 설정 → 플러그인 → GitHub 연결을 확인하세요.`, 'UNAUTHORIZED');
    if (response.status === 403 || response.status === 429) {
      const limited = response.headers.get('x-ratelimit-remaining') === '0';
      return fail(limited ? `GitHub 요청 한도를 넘었습니다. ${via ? '잠시 뒤' : 'GitHub 계정을 연결하거나 잠시 뒤'} 다시 시도하세요.` : `GitHub가 요청을 거절했습니다(권한 없음). ${what}하지 못했습니다.`, 'FORBIDDEN');
    }
    if (response.status === 404) return via
      ? fail(`${repo ?? '저장소'}를 찾지 못했습니다. ${credentialLabel(via)}에 이 저장소를 볼 권한이 있는지 확인하세요.`, 'NOT_FOUND')
      : fail(`${repo ?? '저장소'}를 찾지 못했습니다. 비공개 저장소라면 설정 → 플러그인 → GitHub 연결에서 계정을 연결하세요.`, 'NOT_FOUND');
    return fail(`GitHub에서 ${what}하지 못했습니다 (HTTP ${response.status}).`, 'HTTP');
  }
  // The releases list, asked with If-None-Match when it was read before with the same credential: a 304 costs GitHub no rate limit and no body, and
  // the answer worked out from that list last time is reused (`entry.results`) instead of being worked out again, SHA256SUMS downloads included.
  // Kept in memory only, a few repositories at most.
  const lists = new Map();
  async function releaseList(url, auth, via, repo) {
    const key = `${url}\0${sha256(auth ?? '')}`, entry = lists.get(key);
    const what = '업데이트를 확인';
    const response = await request(url, { headers: { ...headers(auth), Accept: 'application/vnd.github+json', ...(entry?.etag && { 'If-None-Match': entry.etag }) }, signal: AbortSignal.timeout(timeoutMs) }, what);
    if (response.status === 304 && entry) { await response.body?.cancel().catch(() => {}); return { releases: entry.releases, entry, same: true }; }
    if (!response.ok) throw statusError(response, what, via, repo);
    let releases;
    try { releases = JSON.parse((await readBody(response, 'GitHub 응답', 4 * 1024 * 1024)).toString('utf8')); }
    catch (error) { if (error.code) throw error; throw fail('GitHub의 응답이 올바르지 않습니다.', 'HTTP'); }
    const etag = response.headers.get('etag');
    lists.delete(key);
    if (!etag || !Array.isArray(releases)) return { releases, entry: null, same: false };
    const fresh = { etag: etag.slice(0, 200), releases, results: new Map() };
    lists.set(key, fresh);
    if (lists.size > 16) lists.delete(lists.keys().next().value);
    return { releases, entry: fresh, same: false };
  }
  // The asset through the API, then its storage address WITHOUT the Authorization header (a signed link elsewhere).
  async function fetchAsset(repo, asset, auth, via, max = MAX_ASSET) {
    const what = '파일을 받지';
    let url = `${base}/repos/${repo}/releases/assets/${asset.id}`;
    let response = await request(url, { headers: { ...headers(auth), Accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(downloadTimeoutMs) }, what);
    for (let hops = 0; response.status >= 300 && response.status < 400; hops++) {
      const location = response.headers.get('location');
      if (!location || hops >= 3) throw fail('GitHub가 파일 위치를 알려 주지 않았습니다.', 'HTTP');
      const next = new URL(location, url);
      if (next.protocol !== 'https:' && !(local(base) && next.origin === new URL(base).origin)) throw fail('GitHub가 안전하지 않은 주소로 보냈습니다.', 'HTTP');
      await response.body?.cancel().catch(() => {});
      url = next.href;
      response = await request(url, { headers: { Accept: 'application/octet-stream', 'User-Agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(downloadTimeoutMs) }, what);
    }
    if (!response.ok) throw statusError(response, what, via, repo);
    return readBody(response, asset.name, max);
  }
  const cleanAsset = item => ({ id: item.id, name: item.name, size: Number(item.size) || 0, digest: item.digest ?? null });

  // The answer for one plugin out of a releases list (see `latest`). Releases come newest first, and the first one that holds a package this MoonerADE
  // can install ends the scan: the older ones are neither listed nor have their SHA256SUMS downloaded.
  async function scan(source, id, { apiVersions, inspect }, releases, { repo, auth, via }) {
    const candidates = [];
    let unavailable = false;
    const settled = () => Boolean(apiVersions) && candidates.some(entry => entry.apiVersion !== undefined ? apiVersions.includes(entry.apiVersion) : !inspect && apiVersions.includes(1));
    for (const release of releases) {
      if (settled()) break;
      if (!release || release.draft || release.prerelease) continue;
      const assets = (Array.isArray(release.assets) ? release.assets : []).filter(item => item && Number.isSafeInteger(item.id) && typeof item.name === 'string').map(cleanAsset);
      const legacy = assets.map(asset => ({ asset, match: matchAsset(source.asset, asset.name) })).find(entry => entry.match);
      const catalogAsset = apiVersions && assets.find(item => item.name === 'plugin-releases.json');
      if (!legacy && !catalogAsset) continue;
      const tag = String(release.tag_name ?? '').slice(0, 100);
      const sumsAsset = assets.find(item => item.name === 'SHA256SUMS');
      let sums = new Map();
      if (sumsAsset) {
        const data = await fetchAsset(repo, sumsAsset, auth, via, 1024 * 1024);
        if (digestOf(sumsAsset) && digestOf(sumsAsset) !== sha256(data)) throw fail(`${repo}의 SHA256SUMS가 손상되었습니다.`, 'CHECKSUM');
        sums = parseSums(data.toString('utf8'));
      }
      const checksum = asset => {
        const expected = sums.get(asset.name) ?? null, digest = digestOf(asset);
        if (!expected && !digest) throw fail(`${asset.name}의 체크섬이 없습니다.`, 'NO_CHECKSUM');
        if (expected && digest && expected !== digest) throw fail(`${asset.name}의 SHA256SUMS와 GitHub의 체크섬이 다릅니다.`, 'CHECKSUM');
        return expected ?? digest;
      };
      const verifiedJson = async asset => {
        const expected = checksum(asset), data = await fetchAsset(repo, asset, auth, via, 256 * 1024);
        if (expected !== sha256(data)) throw fail(`${repo}의 ${asset.name}이 체크섬과 맞지 않습니다.`, 'CHECKSUM');
        try { return JSON.parse(data.toString('utf8')); } catch { throw fail(`${repo}의 ${asset.name}이 올바르지 않습니다.`, 'HTTP'); }
      };
      const candidate = (asset, version, apiVersion) => {
        const sidecar = assets.find(item => item.name === asset.name + '.sig');
        return { repo, tag, version, asset, sha256: checksum(asset), via, ...(sidecar && { sidecar }), ...(apiVersion !== undefined && { apiVersion }) };
      };
      if (catalogAsset) {
        const catalog = await verifiedJson(catalogAsset);
        if (!Array.isArray(catalog?.plugins) || catalog.plugins.length > 500) throw fail('plugin-releases.json이 올바르지 않습니다.', 'HTTP');
        const seen = new Set();
        for (const entry of catalog.plugins) {
          if (entry?.id !== id) continue;
          const version = versionText(entry.version), apiVersion = entry.apiVersion;
          const asset = assets.find(item => item.name === entry.asset && /\.zip$/i.test(item.name));
          const key = JSON.stringify([apiVersion, version]);
          if (!version || !asset || !Number.isSafeInteger(apiVersion) || apiVersion < 1 || seen.has(key)) throw fail(`${id}의 배포 정보가 올바르지 않습니다.`, 'HTTP');
          seen.add(key);
          if (apiVersions.includes(apiVersion)) candidates.push(candidate(asset, version, apiVersion));
          else unavailable = true;
        }
        if (seen.size) continue;
      }
      if (!legacy) continue;
      const { asset, match } = legacy;
      const versionsAsset = assets.find(item => item.name === 'versions.json');
      const versions = versionsAsset ? await verifiedJson(versionsAsset) : null;
      const version = (typeof versions?.[id] === 'string' ? versionText(versions[id]) : null) ?? match.version ?? versionText(tag);
      if (!version) throw fail(`${repo}의 릴리스 ${tag || '(태그 없음)'}에서 플러그인 버전을 알 수 없습니다.`, 'NO_VERSION');
      const entry = candidate(asset, version);
      if (!apiVersions) return entry;
      candidates.push(entry);
    }
    candidates.sort((a, b) => compareVersions(b.version, a.version));
    for (const entry of candidates) {
      if (entry.apiVersion !== undefined) return entry;
      if (!inspect) {
        if (apiVersions?.includes(1)) return entry;
        unavailable = true;
        continue;
      }
      const data = await fetchAsset(repo, entry.asset, auth, via), actual = sha256(data);
      if (actual !== entry.sha256) throw fail(`${entry.asset.name}의 체크섬이 올바르지 않습니다.`, 'CHECKSUM');
      const identity = await inspect(data);
      if (identity.id !== id || versionText(identity.version) !== entry.version) throw fail('다운로드한 플러그인이 릴리스 정보와 다릅니다.', 'PLUGIN_ZIP');
      if (apiVersions.includes(identity.apiVersion)) return { ...entry, apiVersion: identity.apiVersion };
      unavailable = true;
    }
    if (unavailable) throw fail('지원하는 플러그인 API 버전의 릴리스가 없습니다.', 'PLUGIN_API_UNSUPPORTED');
    throw fail(`${repo} 릴리스에 ${source.asset} 파일이 없습니다.`, 'MISSING');
  }

  return {
    // The newest release (not a draft or pre-release) of source.github that carries the plugin's asset:
    // { repo, tag, version, asset, sha256, sums: {name: sha256}, via }. `version` comes from the release's versions.json
    // (plugin id -> version, for a repository that releases several plugins together), else the asset name's {version},
    // else the tag. Throws when no release has it, or when it has no checksum to check the download against.
    async latest(source, id, { apiVersions, inspect } = {}) {
      const found = await credential(), auth = found?.token ?? null, via = found?.via ?? null, repo = source.github;
      const listed = await releaseList(`${base}/repos/${repo}/releases?per_page=30`, auth, via, repo);
      if (!Array.isArray(listed.releases)) throw fail('GitHub의 응답이 올바르지 않습니다.', 'HTTP');
      // The releases list did not change since the answer for this plugin was worked out: it is still the answer.
      const resultKey = JSON.stringify([id, source.asset, apiVersions ?? null, Boolean(inspect)]);
      const known = listed.same ? listed.entry.results.get(resultKey) : null;
      if (known) return { ...known };
      const result = await scan(source, id, { apiVersions, inspect }, listed.releases, { repo, auth, via });
      listed.entry?.results.set(resultKey, result);
      return { ...result };
    },
    async download(found) {
      const credentialNow = await credential();
      const data = await fetchAsset(found.repo, found.asset, credentialNow?.token ?? null, credentialNow?.via ?? null);
      const actual = sha256(data);
      if (actual !== found.sha256 || (digestOf(found.asset) && digestOf(found.asset) !== actual)) throw fail(`받은 ${found.asset.name}이(가) 릴리스의 체크섬과 맞지 않습니다. 설치하지 않았습니다.`, 'CHECKSUM');
      let signature;
      if (found.sidecar) {
        try { signature = (await fetchAsset(found.repo, found.sidecar, credentialNow?.token ?? null, credentialNow?.via ?? null, 4096)).toString('utf8'); }
        catch { signature = ''; }
      }
      return { data, sha256: actual, ...(signature !== undefined && { signature }) };
    },
    // The account a token belongs to: { login }.
    async whoami(token) {
      if (!plausibleToken(token)) throw fail('토큰 모양이 올바르지 않습니다.', 'INVALID_TOKEN');
      const response = await request(`${base}/user`, { headers: { ...headers(token), Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(timeoutMs) }, '계정을 확인');
      if (response.status === 401) throw fail('GitHub가 이 토큰을 받지 않았습니다. 만료되었거나 잘못 붙여 넣었는지 확인하세요.', 'UNAUTHORIZED');
      if (!response.ok) throw statusError(response, '계정을 확인', 'ade');
      let body;
      try { body = JSON.parse((await readBody(response, 'GitHub 응답', 1024 * 1024)).toString('utf8')); } catch { throw fail('GitHub의 응답이 올바르지 않습니다.', 'HTTP'); }
      const login = typeof body?.login === 'string' && /^[A-Za-z0-9-]{1,39}(\[bot\])?$/.test(body.login) ? body.login : null;
      if (!login) throw fail('GitHub 계정 이름을 받지 못했습니다.', 'HTTP');
      return { login };
    },
    // Device flow (GitHub App or OAuth App with device flow enabled): { deviceCode, userCode, verifyUrl, interval, expiresAt }.
    async deviceStart(clientId) {
      const response = await request(`${webBase}/login/device/code`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }, body: JSON.stringify({ client_id: clientId, scope: 'repo' }), signal: AbortSignal.timeout(timeoutMs) }, '로그인을 시작');
      if (!response.ok) throw fail(`GitHub 로그인을 시작하지 못했습니다 (HTTP ${response.status}).`, 'HTTP');
      const body = await response.json().catch(() => null);
      const verifyUrl = typeof body?.verification_uri === 'string' && /^https:\/\/github\.com\//.test(body.verification_uri) ? body.verification_uri : null;
      if (typeof body?.device_code !== 'string' || typeof body?.user_code !== 'string' || !verifyUrl) throw fail('GitHub 로그인 응답이 올바르지 않습니다.', 'HTTP');
      return { deviceCode: body.device_code, userCode: body.user_code.slice(0, 20), verifyUrl, interval: Math.max(5, Number(body.interval) || 5), expiresAt: Date.now() + Math.min(900, Number(body.expires_in) || 900) * 1000 };
    },
    // One poll: { token } once the user approved, { wait: seconds } while pending; throws when denied or expired.
    async devicePoll(clientId, deviceCode) {
      const response = await request(`${webBase}/login/oauth/access_token`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }, body: JSON.stringify({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }), signal: AbortSignal.timeout(timeoutMs) }, '로그인을 확인');
      const body = await response.json().catch(() => null);
      if (plausibleToken(body?.access_token)) return { token: body.access_token };
      if (body?.error === 'authorization_pending') return { wait: 0 };
      if (body?.error === 'slow_down') return { wait: 5 };
      if (body?.error === 'access_denied') throw fail('GitHub 로그인을 거절했습니다.', 'DENIED');
      if (body?.error === 'expired_token') throw fail('로그인 시간이 지났습니다. 다시 시도하세요.', 'EXPIRED');
      throw fail(`GitHub 로그인을 마치지 못했습니다${body?.error ? ` (${String(body.error).slice(0, 40)})` : ''}.`, 'HTTP');
    }
  };
}
