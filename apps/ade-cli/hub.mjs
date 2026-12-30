import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, openSync, closeSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { keyPair } from '../desktop/src/vendor/noise.js';

const DEFAULT_HUB = 'https://ade-hub.mooner510.kr';
export const HOST_PREFIX = 'ADE CLI - ';
export const ID = /^[\w-]{1,64}$/;
const TIMEOUT = 12_000;

export function hubOrigin(raw = process.env.ADE_HUB_URL || DEFAULT_HUB) {
  const url = new URL(raw);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Hub must be an HTTPS origin (HTTP is supported on loopback for development).');
  }
  return url.origin;
}

export function hubRequest(origin, path, { token, method = 'GET', body, signal } = {}) {
  const timeout = AbortSignal.timeout(TIMEOUT);
  return fetch(origin + path, {
    method, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      Accept: 'application/json', 'User-Agent': 'MoonerADE-CLI',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: body && JSON.stringify(body)
  }).catch(() => { throw new Error('Could not reach the Hub.'); });
}

async function json(res) {
  if (!res.ok) {
    await res.body?.cancel();
    throw Object.assign(new Error(`Hub request failed (HTTP ${res.status}).`), { status: res.status });
  }
  return res.status === 204 ? null : res.json();
}

export function stateDirectory() {
  if (process.env.ADE_CLI_STATE_DIR) return process.env.ADE_CLI_STATE_DIR;
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || homedir(), 'MoonerADE CLI');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'MoonerADE CLI');
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'mooner-ade-cli');
}

const nameFor = (role, requested) => {
  const label = String(requested ?? hostname()).normalize('NFKC').replace(/[^\p{Script=Latin}\p{Script=Hangul}\p{N} ._-]/gu, '').trim();
  return (role === 'host' ? HOST_PREFIX : 'ADE CLI client - ') + ([...label].slice(0, 42).join('') || 'PC');
};

function tokens(body) {
  if (typeof body?.accessToken !== 'string' || !body.accessToken ||
      typeof body.refreshToken !== 'string' || !body.refreshToken ||
      !Number.isFinite(body.accessExpiresIn) || body.accessExpiresIn <= 0) {
    throw new Error('The Hub returned an invalid login.');
  }
  return { access: body.accessToken, refresh: body.refreshToken, expires: Date.now() + body.accessExpiresIn * 1000 };
}

export function openStateDatabase(dir, name) {
  const file = join(dir, name + '.sqlite');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && (statSync(dir).mode & 0o077)) {
    throw new Error('The ADE CLI state directory must be private (mode 0700).');
  }
  closeSync(openSync(file, 'a', 0o600));
  if (process.platform !== 'win32') chmodSync(file, 0o600);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA secure_delete = ON; PRAGMA busy_timeout = 1000');
  return db;
}

function sqliteStore(role, origin, directory) {
  const db = openStateDatabase(directory, role);
  db.exec('CREATE TABLE IF NOT EXISTS login (origin TEXT PRIMARY KEY, session TEXT NOT NULL)');
  const query = db.prepare('SELECT session FROM login WHERE origin = ?');
  const write = db.prepare('INSERT OR REPLACE INTO login (origin, session) VALUES (?, ?)');
  const remove = db.prepare('DELETE FROM login WHERE origin = ?');
  return {
    read: () => JSON.parse(query.get(origin)?.session ?? 'null'),
    save: value => write.run(origin, JSON.stringify(value)),
    clear: () => remove.run(origin),
    close: () => db.close(),
    async transaction(work) {
      const end = Date.now() + TIMEOUT * 2;
      for (;;) {
        try { db.exec('BEGIN IMMEDIATE'); break; }
        catch (error) {
          if (error.errcode !== 5 || Date.now() >= end) throw error;
          await delay(100);
        }
      }
      try {
        const value = await work();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

export function createHubSession(role, origin = hubOrigin(), {
  directory = stateDirectory(),
  store = sqliteStore(role, origin, directory),
  loginMessage = `Sign in to the Hub with ${role === 'host' ? 'ade login --host' : 'ade login'}.`
} = {}) {
  const { read, save, clear, close, transaction } = store;
  // Serialize refresh and logout even when several commands use one session.
  let active;
  async function locked(work) {
    const previous = active;
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    active = wait;
    await previous;
    try {
      return await (transaction ? transaction(work) : work());
    } finally {
      if (active === wait) active = undefined;
      release();
    }
  }

  const signedOut = () => Object.assign(new Error(loginMessage), { status: 401 });
  const get = () => {
    const session = read();
    if (!session) throw signedOut();
    return session;
  };
  async function access(rejectedToken) {
    const session = get();
    if (session.expires - Date.now() > 60_000 && session.access !== rejectedToken) return session.access;
    const renewed = await locked(async () => {
      const current = get();
      if (current.expires - Date.now() > 60_000 && current.access !== rejectedToken) return current;
      const response = await hubRequest(origin, '/v1/token/refresh', { method: 'POST', body: { refreshToken: current.refresh } });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        clear();
        return null;
      }
      const next = { ...current, ...tokens(await json(response)) };
      save(next);
      return next;
    });
    if (!renewed) throw signedOut();
    return renewed.access;
  }

  return {
    origin, get, access, close,
    async request(path, method = 'GET') {
      const token = await access();
      let response = await hubRequest(origin, path, { token, method });
      if (response.status === 401) {
        await response.body?.cancel();
        response = await hubRequest(origin, path, { token: await access(token), method });
      }
      return json(response);
    },
    async login(requestedName, show, signal) {
      const existing = read();
      if (existing) {
        await access();
        return get();
      }
      const key = keyPair(), name = nameFor(role, requestedName);
      const start = await json(await hubRequest(origin, '/v1/enroll/start', {
        method: 'POST', signal, body: {
          kind: role === 'host' ? 'host' : 'desktop', name, platform: process.platform, key: key.publicKey.toString('base64')
        }
      }));
      const verify = new URL(start.verifyUrl);
      if (verify.origin !== origin || verify.pathname !== '/enroll' || verify.username || verify.password ||
          !/^[A-Z0-9-]{8,12}$/.test(start.userCode) || typeof start.enrollId !== 'string' || !ID.test(start.enrollId) ||
          typeof start.pollToken !== 'string' ||
          !Number.isFinite(start.interval) || !Number.isFinite(start.expiresIn)) {
        throw new Error('The Hub returned an invalid enrollment.');
      }
      show(verify.href, start.userCode);
      const end = Date.now() + Math.min(900, start.expiresIn) * 1000;
      const interval = Math.max(1, start.interval) * 1000;
      while (Date.now() < end) {
        await delay(interval, undefined, { signal });
        const response = await hubRequest(origin, '/v1/enroll/poll', {
          method: 'POST', signal, body: { enrollId: start.enrollId, pollToken: start.pollToken }
        });
        if (response.status === 429) {
          await response.body?.cancel();
          await delay(5000, undefined, { signal });
          continue;
        }
        const body = await json(response);
        if (body.status === 'pending') continue;
        if (body.status !== 'approved' || typeof body.device?.id !== 'string' || !ID.test(body.device.id) ||
            typeof body.account?.name !== 'string') {
          throw new Error('The Hub returned an invalid device registration.');
        }
        const session = { ...tokens(body), id: body.device.id, name, account: body.account.name, key: key.privateKey.toString('base64') };
        return locked(async () => {
          const concurrent = read();
          if (concurrent) {
            await json(await hubRequest(origin, '/v1/me', { method: 'DELETE', token: session.access }));
            return concurrent;
          }
          if (signal?.aborted) {
            await json(await hubRequest(origin, '/v1/me', { method: 'DELETE', token: session.access }));
            signal.throwIfAborted();
          }
          save(session);
          return session;
        });
      }
      throw new Error('Hub enrollment expired. Sign in again.');
    },
    async logout() {
      try { await access(); } catch (error) { if (error.status !== 401) throw error; }
      await locked(async () => {
        const session = read();
        if (!session) return;
        const res = await hubRequest(origin, '/v1/me', { token: session.access, method: 'DELETE' });
        if (res.status !== 401) await json(res);
        else await res.body?.cancel();
        clear();
      });
    }
  };
}
