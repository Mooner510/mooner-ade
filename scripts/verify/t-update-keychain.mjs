// macOS: the self-update of a certificate-signed build with the Keychain helper in the loop, isolated. t-update.mjs signs its copies ad hoc,
// which never reaches the helper; this one signs them with the release certificate, so the restarted app reads its key the way an installed
// one does (helper copy in the profile, the login keychain's "mooner-ade Safe Storage" item: read only, nothing is added or changed).
//   ADE_SIGN_IDENTITY="MoonerADE Code Signing" pnpm package
//   VERIFY_OUT=<session.mjs new update-keychain --folder-only …> ADE_SIGN_IDENTITY="MoonerADE Code Signing" \
//     node scripts/verify/t-update-keychain.mjs [--slow-first-read] [--before <git ref>]
// A copy renamed 0.0.1 updates itself to a copy renamed 9.9.9 from a fake release (as t-update.mjs). The isolated profile is seeded with a
// Hub sign-in sealed with the real key, so each start opens the sealed data at once (the moment the key is read after an update).
// --slow-first-read: the 9.9.9 copy's first key read takes 15 s and gets no answer, as the helper did on 2026-12-04 right after an update.
// --before <ref>: the 9.9.9 copy carries the Keychain code of <ref> (its secure-storage, main, plugins, remote-store, updater and guard), to
// show what the change fixes. Only the copies get test hooks (a log of each key read, the approval offer recorded and answered "나중에"
// instead of shown). After the restart, the update's storage check (what a remote update runs first) is run on the 9.9.9 copy as well.
// Checks: the update restarts as 9.9.9; no macOS Keychain prompt (SecurityAgent); whether the approval offer was made; the saved plugins
// come back; the storage check's answer. Works in VERIFY_OUT/update-keychain-*; `session.mjs down <세션>` removes it.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join, resolve } from 'node:path';
import { ROOT, S, sleep } from './lib.mjs';

if (process.platform !== 'darwin') { console.error('macOS 전용입니다.'); process.exit(2); }
const args = process.argv.slice(2), slow = args.includes('--slow-first-read');
const before = args.includes('--before') ? args[args.indexOf('--before') + 1] : null;
const identity = process.env.ADE_SIGN_IDENTITY;
if (!identity || identity === '-') { console.error('ADE_SIGN_IDENTITY에 서명 인증서 이름을 지정하세요.'); process.exit(2); }
const dist = join(ROOT, 'apps/desktop/dist/MoonerADE.app'), entitlements = join(ROOT, 'apps/desktop/native/desktop-entitlements.plist');
if (!existsSync(join(dist, 'Contents/Resources/runtime/keychain-helper'))) { console.error('먼저 ADE_SIGN_IDENTITY를 지정해 pnpm package를 실행하세요.'); process.exit(2); }

const tag = `${before ? 'before' : 'fixed'}${slow ? '-slow' : ''}`;
const temp = realpathSync(mkdtempSync(join(S, `update-keychain-${tag}-`)));
const dirs = Object.fromEntries(['install', 'next', 'release', 'user', 'data', 'home', 'tools', 'check'].map(name => [name, join(temp, name)]));
for (const dir of Object.values(dirs)) mkdirSync(dir);
writeFileSync(join(dirs.data, 'app-state.json'), JSON.stringify({ version: 1, openProjects: [], activeProjectId: '', settings: { onboarded: true, tourVersion: 2, tips: false } }));
const keychainLog = join(temp, 'keychain.log');
const run = (file, list, options = {}) => execFileSync(file, list, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
const results = [], record = (name, pass, detail = '') => { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };
const sign = target => run('/usr/bin/codesign', ['--force', '--options', 'runtime', '--entitlements', entitlements, '--sign', identity, target]);
function replace(file, from, to, optional = false) {
  const code = readFileSync(file, 'utf8');
  if (!code.includes(from)) { if (optional) return; throw new Error(`${file}에서 테스트 연결 위치를 찾지 못했습니다: ${from.slice(0, 60)}`); }
  writeFileSync(file, code.replace(from, to));
}

// ---- the two builds ----------------------------------------------------------------------------------------------
function copyAs(dest, version, patch) {
  const bundle = join(dest, 'MoonerADE.app');
  run('/usr/bin/ditto', [dist, bundle]);
  const app = join(bundle, 'Contents/Resources/app'), pkg = join(app, 'package.json');
  writeFileSync(pkg, JSON.stringify({ ...JSON.parse(readFileSync(pkg, 'utf8')), version }));
  patch(bundle, app);
  sign(bundle);
  return bundle;
}
const installed = copyAs(dirs.install, '0.0.1', (bundle, app) =>
  replace(join(app, 'apps/desktop/src/updater.js'), 'const developmentOptions = !isInstalledBuild({ isPackaged: app.isPackaged, dir: import.meta.dirname, exists: fs.existsSync });', 'const developmentOptions = true;'));
const next = copyAs(dirs.next, '9.9.9', (bundle, app) => {
  const src = join(app, 'apps/desktop/src');
  if (before) {
    for (const name of ['secure-storage.js', 'main.js', 'plugins.js', 'remote-store.js', 'updater.js'])
      writeFileSync(join(src, name), run('git', ['show', `${before}:apps/desktop/src/${name}`], { cwd: ROOT }));
    writeFileSync(join(dirs.tools, 'keychain-interaction.c'), run('git', ['show', `${before}:apps/desktop/native/keychain-interaction.c`], { cwd: ROOT }));
    copyFileSync(join(ROOT, 'apps/desktop/native/keychain-signature.h'), join(dirs.tools, 'keychain-signature.h'));
    run('/usr/bin/clang', ['-arch', process.arch === 'x64' ? 'x86_64' : process.arch, '-bundle', '-undefined', 'dynamic_lookup', '-Wno-deprecated-declarations',
      '-I', resolve(process.execPath, '../../include/node'), join(dirs.tools, 'keychain-interaction.c'), '-framework', 'Security', '-framework', 'CoreFoundation',
      '-framework', 'CoreGraphics', '-o', join(bundle, 'Contents/Resources/runtime/keychain-interaction.node')]);
  }
  // The guard of the code under test threw this for a helper that did not answer: a coded error now, a plain one before the change.
  const timeout = before ? "new Error('Keychain key unavailable')" : "Object.assign(new Error('Keychain key unavailable'), { code: 'KEYCHAIN_TIMEOUT' })";
  replace(join(src, 'secure-storage.js'), 'export const CHECK_PLUGIN_STORAGE', `// ---- t-update-keychain.mjs: test hooks in this copy only ----
const testLog = line => { if (process.env.ADE_TEST_KEYCHAIN_LOG) fs.appendFileSync(process.env.ADE_TEST_KEYCHAIN_LOG, \`\${Date.now()} \${process.argv.includes('--ade-check-plugin-storage') ? 'check' : 'app'} \${line}\\n\`); };
globalThis.__adeTestLog = testLog;
let testSlow = process.env.ADE_TEST_KEYCHAIN_SLOW === '1';
globalThis.__adeTestRead = (read, operation) => {
  if (testSlow && operation === 'read') {
    testSlow = false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
    testLog('read no-answer(injected)');
    throw ${timeout};
  }
  try { const key = read(); testLog(\`\${operation} ok\`); return key; }
  catch (error) { testLog(\`\${operation} fail \${error.code ?? '-'}\`); throw error; }
};
export const CHECK_PLUGIN_STORAGE`);
  replace(join(src, 'secure-storage.js'), 'return guard.readKey(file, operation);', 'return globalThis.__adeTestRead(() => guard.readKey(file, operation), operation);');
  replace(join(src, 'main.js'), 'offer: async () => (await say({', "offer: async () => { globalThis.__adeTestLog?.('approval-offer'); return false; }, shown: async () => (await say({");
  replace(join(src, 'main.js'), '() => plugins?.retryStorage?.() });', "() => { globalThis.__adeTestLog?.('recovered'); plugins?.retryStorage?.(); } });", Boolean(before));
  replace(join(src, 'plugins.js'), 'try { if (store.retryUnavailable()) { manager.rescan();', "try { if (store.retryUnavailable()) { globalThis.__adeTestLog?.('plugins-back'); manager.rescan();");
});
const asset = `MoonerADE-darwin-${process.arch}`;
run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', next, join(dirs.release, `${asset}.zip`)]);
run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', join(next, 'Contents/Resources/app'), join(dirs.release, `${asset}-app.zip`)]);
const { shell } = JSON.parse(readFileSync(join(next, 'Contents/Resources/runtime/runtime.json'), 'utf8'));
writeFileSync(join(dirs.release, `${asset}.json`), JSON.stringify({ version: '9.9.9', shell }));

// ---- the seeded profile: a Hub sign-in sealed with the real key ----------------------------------------------------
// A copy of this Node signed like the app reads the key through the bundle's guard and helper and seals the profile; the key never leaves it.
const node = join(dirs.tools, 'node');
copyFileSync(process.execPath, node);
run('/usr/bin/codesign', ['--force', '--options', 'runtime', '--identifier', 'com.mooner.ade', '--entitlements', entitlements, '--sign', identity, node]);
writeFileSync(join(dirs.tools, 'seed.cjs'), `const crypto = require('node:crypto'), fs = require('node:fs');
const [guardFile, helper, out, plain] = process.argv.slice(2);
const password = require(guardFile).readKey(helper, 'read');
const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
password.fill(0);
const token = 'keychain-update-test-'.padEnd(40, 'x');
const hub = { account: 'keychain-test', at: 0, deviceId: 'keychain-test', access: token, refresh: token, accessExpiresAt: Date.now() + 3_600_000 };
const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
fs.writeFileSync(out, Buffer.concat([Buffer.from('v10'), cipher.update(JSON.stringify({ version: 1, hub }), 'utf8'), cipher.final()]), { mode: 0o600 });
fs.writeFileSync(plain, JSON.stringify({ version: 1, hub: { account: hub.account, at: 0 } }), { mode: 0o600 });
`);
const runtime = join(dist, 'Contents/Resources/runtime');
try { run(node, [join(dirs.tools, 'seed.cjs'), join(runtime, 'keychain-interaction.node'), join(runtime, 'keychain-helper'), join(dirs.user, 'plugins.bin'), join(dirs.user, 'plugins.json')]); }
catch (error) { console.error(`격리 프로필을 준비하지 못했습니다(키체인을 읽지 못함): ${error.stderr ?? error.message}`); process.exit(1); }

// ---- the fake GitHub (and a Hub that knows nothing) ----------------------------------------------------------------
const served = [];
const server = http.createServer((req, res) => {
  served.push(req.url);
  if (req.url === '/repos/Mooner510/mooner-ade/releases/latest') {
    const port = server.address().port;
    const assets = readdirSync(dirs.release).map(name => {
      const file = join(dirs.release, name);
      return { name, size: statSync(file).size, digest: `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`, browser_download_url: `http://127.0.0.1:${port}/assets/${name}` };
    });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ tag_name: 'v9.9.9', draft: false, assets })); return;
  }
  const name = decodeURIComponent(req.url.replace(/^\/assets\//, '')), file = join(dirs.release, name);
  if (!req.url.startsWith('/assets/') || name.includes('/') || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-length': statSync(file).size }); createReadStream(file).pipe(res);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- watchers -------------------------------------------------------------------------------------------------------
const agents = () => { try { return execFileSync('pgrep', ['-x', 'SecurityAgent'], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { return []; } };
const agentsBefore = new Set(agents());
let securityAgent = false;
const watchKeychain = setInterval(() => { if (agents().some(pid => !agentsBefore.has(pid))) securityAgent = true; }, 300);
const ours = () => execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').map(line => line.trim().match(/^(\d+) (.*)$/))
  .filter(match => match && match[2].includes(temp)).map(match => ({ pid: Number(match[1]), command: match[2] }));
const mainProcess = () => ours().find(item => item.command.startsWith(join(installed, 'Contents/MacOS/Electron')) && !item.command.includes('--ade-'));
const lines = () => { try { return readFileSync(keychainLog, 'utf8').trim().split('\n').filter(Boolean).map(line => { const [at, who, ...rest] = line.split(' '); return { at: Number(at), who, text: rest.join(' ') }; }); } catch { return []; } };

// ---- run 0.0.1 and let it update ------------------------------------------------------------------------------------
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ADE_') && !name.startsWith('ELECTRON_'))),
  HOME: dirs.home, ADE_USER_DATA_DIR: dirs.user, ADE_DATA_DIR: dirs.data, ADE_UPDATE_URL: origin, ADE_HUB_URL: `${origin}/hub`,
  ADE_UPDATE_ANSWER: '지금 업데이트|중단하고 업데이트|확인', ADE_TEST_KEYCHAIN_LOG: keychainLog, ADE_TEST_KEYCHAIN_SLOW: slow ? '1' : '' };
const started = Date.now();
const child = spawn(join(installed, 'Contents/MacOS/Electron'), [], { env, stdio: 'ignore' });
let exit = null;
child.once('exit', (code, signal) => { exit = { code, signal }; });
while (!exit && Date.now() - started < 240_000) await sleep(250);
record('0.0.1이 업데이트를 받아 종료', exit?.code === 0 && served.includes(`/assets/${asset}.zip`), JSON.stringify(exit));
if (!exit) { try { child.kill('SIGKILL'); } catch { /* gone */ } }

let restarted = null, restartedAt = 0;
for (let i = 0; i < 300 && !restarted; i++) { await sleep(200); restarted = mainProcess(); }
restartedAt = Date.now();
const version = (() => { try { return JSON.parse(readFileSync(join(installed, 'Contents/Resources/app/package.json'), 'utf8')).version; } catch { return null; } })();
record('9.9.9로 교체되어 다시 실행', version === '9.9.9' && Boolean(restarted), `${version ?? '읽기 실패'}, ${restarted ? `pid ${restarted.pid}` : '프로세스 없음'}`);

// Long enough for the 30 s plugin retry of the code before the change, and for the follow-up checks of the change. A start without the
// injected delay reads the key at once and has nothing to bring back.
// 120 s is also what a remote update waits for the restarted app before it puts the previous one back (update-mac.js).
const waitUntil = restartedAt + 120_000;
const settled = () => { const app = lines().filter(line => line.who === 'app'); const ok = app.findIndex(line => line.text === 'read ok');
  return ok === 0 || app.some(line => line.text === 'plugins-back'); };
while (Date.now() < waitUntil && !settled()) await sleep(500);
await sleep(3000);
const after = lines().filter(line => line.who === 'app' && line.at >= restartedAt - 20_000);
const timeline = after.map(line => `${((line.at - after[0].at) / 1000).toFixed(1)}s ${line.text}`).join(', ');
// The first read right after the update can get no answer by itself (macOS still checking the new bundle: seen in the first run of this
// script, as on 2026-12-04), or because --slow-first-read made it so. Either way it is the case this change is about.
const offered = after.some(line => line.text === 'approval-offer');
const firstOk = after.find(line => line.text === 'read ok'), back = after.find(line => line.text === 'plugins-back');
const noAnswer = after.find(line => /^read (no-answer|fail)/.test(line.text) && (!firstOk || line.at < firstOk.at));
record('재시작 직후 첫 키 읽기', true, noAnswer ? `응답 없음(${noAnswer.text.includes('injected') ? '주입' : '자연 발생'})` : '바로 읽음');
if (before) record(noAnswer ? '수정 전: 응답 없음을 허용 필요로 보고 안내를 띄움(문제 재현)' : '수정 전: 첫 읽기가 바로 성공해 재현되지 않음', noAnswer ? offered : true, timeline || '기록 없음');
else record('허용 안내를 띄우지 않음', !offered, timeline || '기록 없음');
if (noAnswer) {
  record(before ? '저장된 플러그인 복구(수정 전: 30초 재시도에 의존)' : '스스로 다시 읽어 저장된 플러그인 복구', Boolean(firstOk && back),
    firstOk ? `응답 없음 뒤 ${((firstOk.at - noAnswer.at) / 1000).toFixed(1)}초에 키를 읽음, ${back ? `${((back.at - noAnswer.at) / 1000).toFixed(1)}초에 플러그인 복구` : '플러그인 복구 기록 없음'}` : '키를 다시 읽지 못함');
} else record('키를 읽음', Boolean(firstOk), timeline);

// ---- the storage check a remote update runs before it swaps the app ----------------------------------------------------
const checkStarted = Date.now();
let checkExit = 0;
try { run(join(installed, 'Contents/MacOS/Electron'), ['--ade-check-plugin-storage', join(dirs.user, 'plugins.bin')], { env: { ...env, ADE_USER_DATA_DIR: dirs.check }, timeout: 90_000 }); }
catch (error) { checkExit = error.status ?? -1; }
const checkLines = lines().filter(line => line.who === 'check' && line.at >= checkStarted).map(line => line.text).join(', ');
const checkSeconds = ((Date.now() - checkStarted) / 1000).toFixed(1);
if (before && slow) record('수정 전: 원격 업데이트 사전 점검이 거절(문제 재현)', checkExit !== 0, `exit ${checkExit}, ${checkSeconds}초, ${checkLines}`);
else record('원격 업데이트 사전 점검 통과', checkExit === 0, `exit ${checkExit}, ${checkSeconds}초, ${checkLines}`);

clearInterval(watchKeychain);
record('macOS Keychain 창(SecurityAgent) 없음', !securityAgent);

// ---- stop what this run started -------------------------------------------------------------------------------------
for (const item of ours().filter(item => item.command.startsWith(join(installed, 'Contents/MacOS/Electron')))) { try { process.kill(item.pid, 'SIGTERM'); } catch { /* gone */ } }
for (let i = 0; i < 50 && mainProcess(); i++) await sleep(200);
await sleep(1000);
for (const item of ours()) { try { process.kill(item.pid, 'SIGKILL'); console.log(`정리: ${item.pid} ${item.command.slice(0, 80)}`); } catch { /* gone */ } }
server.close();
writeFileSync(join(S, `results-update-keychain-${tag}.json`), JSON.stringify({ tag, temp, exit, results, log: lines() }, null, 2));
console.log(`\n${results.filter(item => item.pass).length}/${results.length} 통과 · 기록 ${keychainLog}`);
process.exit(results.every(item => item.pass) ? 0 : 1);
