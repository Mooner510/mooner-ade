import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loginStartSupported, setupLoginStart } from '../apps/desktop/src/login-start.js';

function rig({ installed = true, platform = 'win32', saved } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'login-start-'));
  if (saved !== undefined) fs.writeFileSync(path.join(userData, 'login-start.json'), saved);
  const calls = [], handlers = {}, changes = [];
  const app = { setLoginItemSettings: settings => calls.push(settings) };
  const ipcMain = { handle: (name, fn) => { handlers[name] = fn; } };
  const api = setupLoginStart({ app, ipcMain, userData, installed, platform, trusted: event => event.ok === true, onChange: () => changes.push(api?.wanted()) });
  return { api, calls, handlers, changes, userData, done: () => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5 }) };
}

test('default is on: registers this executable at login', t => {
  const r = rig(); t.after(r.done);
  assert.deepEqual(r.calls, [{ openAtLogin: true, path: process.execPath }]);
  assert.equal(r.api.enabled(), true);
});

test('turning it off unregisters and is remembered; a broken file counts as on', t => {
  const r = rig(); t.after(r.done);
  assert.equal(r.handlers['ade:login-start:set']({ ok: true }, false), false);
  assert.deepEqual(r.calls.at(-1), { openAtLogin: false });
  assert.deepEqual(r.changes, [false], 'whoever follows the setting is told after it was saved');
  const again = rig({ saved: '{"enabled":false}' }); t.after(again.done);
  assert.deepEqual(again.calls, [{ openAtLogin: false }]);
  const broken = rig({ saved: 'nope' }); t.after(broken.done);
  assert.equal(broken.api.enabled(), true);
});

test('dev checkout and Linux register nothing and hide the setting', t => {
  const dev = rig({ installed: false }); t.after(dev.done);
  const linux = rig({ platform: 'linux' }); t.after(linux.done);
  for (const r of [dev, linux]) {
    assert.deepEqual(r.calls, []);
    assert.equal(r.handlers['ade:login-start:get']({ ok: true }), null);
    assert.equal(r.handlers['ade:login-start:set']({ ok: true }, true), null);
    assert.deepEqual(r.calls, []);
    assert.equal(r.api.wanted(), true, 'the choice itself is still known');
  }
  assert.equal(loginStartSupported('linux'), false);
});

test('requests from outside the app window are refused', t => {
  const r = rig(); t.after(r.done);
  assert.throws(() => r.handlers['ade:login-start:get']({}));
  assert.throws(() => r.handlers['ade:login-start:set']({}, false));
});
