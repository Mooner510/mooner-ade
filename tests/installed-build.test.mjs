import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { bundledNodePath, isInstalledBuild } from '../apps/desktop/src/installed-build.js';
import { stallGuard } from '../apps/desktop/src/stall-guard.js';

// The macOS bundle's executable is named Electron, so app.isPackaged is false there: the runtime/ folder decides whether developer-only update
// switches (ADE_UPDATE_URL, ADE_UPDATE_ANSWER) may work.
const dir = path.join('/Applications', 'MoonerADE.app', 'Contents', 'Resources', 'app', 'apps', 'desktop', 'src');

test('the bundled node sits in resources/runtime, four levels above apps/desktop/src', () => {
  assert.equal(bundledNodePath(dir, 'darwin'), path.join('/Applications', 'MoonerADE.app', 'Contents', 'Resources', 'runtime', 'node'));
  assert.ok(bundledNodePath(dir, 'win32').endsWith(path.join('runtime', 'node.exe')));
});

test('a macOS bundle (isPackaged false, runtime folder present) counts as installed', () => {
  assert.equal(isInstalledBuild({ isPackaged: false, dir, platform: 'darwin', exists: file => file === bundledNodePath(dir, 'darwin') }), true);
});

test('a source checkout (no runtime folder, not packaged) is a development build', () => {
  assert.equal(isInstalledBuild({ isPackaged: false, dir, platform: 'darwin', exists: () => false }), false);
  assert.equal(isInstalledBuild({ dir, platform: 'darwin', exists: () => false }), false);
});

test('isPackaged alone is enough, and the runtime folder is not even looked at', () => {
  assert.equal(isInstalledBuild({ isPackaged: true, dir, exists: () => { throw new Error('not needed'); } }), true);
});

test('stallGuard aborts with a TimeoutError once nothing happens, and touch() postpones it', async () => {
  const guard = stallGuard(60, 'quiet');
  await new Promise(resolve => setTimeout(resolve, 40)); guard.touch();
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(guard.signal.aborted, false, 'a touch 40 ms ago keeps a 60 ms guard alive');
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(guard.signal.aborted, true);
  assert.equal(guard.signal.reason.name, 'TimeoutError');
  assert.equal(guard.signal.reason.message, 'quiet');
  guard.stop();
});

test('stop() cancels the guard', async () => {
  const guard = stallGuard(20);
  guard.stop();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(guard.signal.aborted, false);
});

test('a fetch whose server stops sending is cut by the guard instead of hanging', async t => {
  const server = http.createServer((request, response) => { response.writeHead(200, { 'content-length': 1000 }); response.write('x'); /* then silence */ });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const guard = stallGuard(150);
  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`, { signal: guard.signal });
  guard.touch();
  await assert.rejects(async () => { for await (const chunk of response.body) guard.touch(); }, error => error.name === 'TimeoutError' || error.cause?.name === 'TimeoutError');
  assert.ok(Date.now() - started < 3000);
  guard.stop();
});
