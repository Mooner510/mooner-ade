import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { UPDATE_CHECK_INTERVAL_MS, RETRY_AFTER_FAILURE_MS, compareVersions, createDeclined, createFailures, describeFailure, describeReasons, isNewer, isPrerelease, isPreBuild, normalizeReport, pickPreRelease, pickRelease, preBuildState, pickBranchBuild, preBuildBranch, validBranchName, branchBuildState, stalePreBuilds, pluginApiSupported, quitPrompt, staleUpdateDirs, unknownReport, VERSION_PATTERN } from '../apps/desktop/src/update-policy.js';

test('background checks run every 30 minutes', () => {
  assert.equal(UPDATE_CHECK_INTERVAL_MS, 10 * 60 * 1000);
});

test('a version the user turned down is remembered until the app restarts', () => {
  const declined = createDeclined();
  assert.equal(declined.has('0.2.9'), false);
  declined.add('0.2.9');
  assert.equal(declined.has('0.2.9'), true);
  assert.equal(declined.has('0.3.0'), false, 'a newer release is asked about again');
});

test('a report that cannot be understood counts as busy', () => {
  for (const bad of [null, undefined, 'idle', {}, { busy: 'no' }, { reasons: [] }]) {
    const report = normalizeReport(bad);
    assert.equal(report.busy, true, JSON.stringify(bad));
    assert.equal(report.reasons[0].kind, 'unknown');
  }
  assert.deepEqual(normalizeReport({ busy: false, reasons: [] }), { busy: false, reasons: [], kept: [], keepsTerminals: false, keepsChats: false });
  assert.deepEqual(normalizeReport({ busy: true, reasons: [null, 'x', { kind: 'turn' }] }), { busy: true, reasons: [{ kind: 'turn' }], kept: [], keepsTerminals: false, keepsChats: false });
  assert.equal(unknownReport('boom').reasons[0].detail, 'boom');
});

test('reasons are worded per kind and cut off after a few', () => {
  const text = describeReasons([
    { project: 'mooner-ade', terminal: 'web', agent: 'claude', kind: 'turn' },
    { project: 'mooner-ade', terminal: 'api', agent: 'claude', kind: 'background' },
    { project: 'tts', terminal: 'train', kind: 'command', detail: 'python' },
    { project: 'x', terminal: 'y', agent: 'claude', kind: 'scheduled', detail: '오후 3:20:00에 실행될 예정입니다' },
    { project: '', terminal: '', kind: 'unknown', detail: '서버가 응답하지 않습니다' },
  ]);
  assert.match(text, /^• mooner-ade \/ web: Claude가 작업 중$/m);
  assert.match(text, /^• mooner-ade \/ api: 백그라운드 작업\(shell\/monitor\)이 실행 중/m);
  assert.match(text, /^• tts \/ train: 명령 실행 중 \(python\)$/m);
  assert.match(text, /^• 상태를 확인할 수 없음 \(서버가 응답하지 않습니다\)$/m);
  const many = describeReasons(Array.from({ length: 9 }, (_, index) => ({ project: 'p', terminal: String(index), kind: 'command' })), 6);
  assert.equal(many.split('\n').length, 7);
  assert.match(many, /그 밖에 3개$/);
});

test('only old update scratch folders are swept', () => {
  const now = Date.UTC(2026, 10, 7), day = 24 * 60 * 60 * 1000;
  const entries = [
    { name: 'mooner-update-abc', mtimeMs: now - 2 * day },
    { name: 'mooner-update-fresh', mtimeMs: now - 3600_000 },
    { name: '.MoonerADE-update-xyz', mtimeMs: now - 3 * day },
    { name: 'something-else', mtimeMs: now - 30 * day },
    { name: 'mooner-updater-notes', mtimeMs: now - 30 * day },
  ];
  assert.deepEqual(staleUpdateDirs(entries, now), ['mooner-update-abc', '.MoonerADE-update-xyz']);
});

test('with terminals kept through the restart, only what does not survive counts as busy', () => {
  const turn = { project: 'a', terminal: 'b', kind: 'turn', agent: 'claude', keeps: true }, plugin = { project: '', terminal: 'p', kind: 'plugin' };
  assert.deepEqual(normalizeReport({ busy: true, keepsTerminals: true, reasons: [turn] }), { busy: false, reasons: [], kept: [turn], keepsTerminals: true, keepsChats: false });
  assert.deepEqual(normalizeReport({ busy: true, keepsTerminals: true, reasons: [turn, plugin] }), { busy: true, reasons: [plugin], kept: [turn], keepsTerminals: true, keepsChats: false });
  // A `keeps` mark means nothing unless the server says its terminals are kept.
  assert.equal(normalizeReport({ busy: true, reasons: [turn] }).busy, true);
  assert.equal(normalizeReport({ busy: true, keepsTerminals: 'yes', reasons: [turn] }).busy, true);
  assert.equal(unknownReport('x').keepsTerminals, false);
  // A chat turn in the pty-host is kept like a terminal; keepsChats only counts with the terminals' host.
  assert.deepEqual(normalizeReport({ busy: true, keepsTerminals: true, keepsChats: true, reasons: [{ ...turn, agent: 'claude' }] }), { busy: false, reasons: [], kept: [{ ...turn, agent: 'claude' }], keepsTerminals: true, keepsChats: true });
  assert.equal(normalizeReport({ busy: true, keepsChats: true, reasons: [] }).keepsChats, false);
});

test('versions order numerically, and a prerelease is older than its stable release', () => {
  assert.ok(isNewer('0.10.0', '0.9.9'));
  assert.ok(isNewer('0.4.1', '0.4.0'));
  assert.ok(isNewer('0.4.1-beta2', '0.4.1-beta1'));
  assert.ok(isNewer('0.4.1-beta10', '0.4.1-beta9'), 'beta10 follows beta9, not beta1');
  assert.ok(isNewer('0.4.1', '0.4.1-beta9'), 'the stable release follows its betas');
  assert.ok(isNewer('0.4.1-beta1', '0.4.0'), 'a beta of the next version is newer than the current stable');
  assert.equal(isNewer('0.4.1-beta1', '0.4.1'), false);
  assert.equal(compareVersions('0.4.1-beta1', '0.4.1-beta1'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.ok(isPrerelease('0.4.1-beta1') && !isPrerelease('0.4.1'));
  for (const bad of ['0.4', 'v0.4.1', '0.4.1-', '0.4.1-beta_1', 'latest']) assert.equal(VERSION_PATTERN.test(bad), false, bad);
  for (const good of ['0.4.1', '0.4.1-beta1', '0.4.1-rc.2']) assert.equal(VERSION_PATTERN.test(good), true, good);
});

test('the release to offer: betas only on the beta channel, never drafts, and only with this platform zip', () => {
  const asset = 'MoonerADE-darwin-arm64.zip', files = [{ name: asset }];
  const release = (tag, extra = {}) => ({ tag_name: tag, assets: files, ...extra });
  const list = [release('v0.4.1-beta2', { prerelease: true }), release('v0.4.1-beta1', { prerelease: true }), release('v0.4.0'), release('v0.3.3')];
  assert.equal(pickRelease(list, { beta: false, asset }).version, '0.4.0');
  assert.equal(pickRelease(list, { beta: true, asset }).version, '0.4.1-beta2');
  assert.equal(pickRelease([release('v0.4.1'), ...list], { beta: true, asset }).version, '0.4.1', 'the stable release wins over its betas');
  assert.equal(pickRelease([release('v0.5.0', { draft: true }), release('v0.4.0')], { beta: true, asset }).version, '0.4.0');
  assert.equal(pickRelease([{ tag_name: 'v0.5.0', assets: [{ name: 'other.zip' }] }, release('v0.4.0')], { beta: true, asset }).version, '0.4.0');
  assert.equal(pickRelease([release('nightly'), release('v1.0')], { beta: true, asset }), null);
  assert.equal(pickRelease([{ tag_name: 'v0.4.0' }], { beta: false, asset }), null, 'a release without assets is skipped');
});

test('a failed update is explained in words a user can act on, an unknown failure keeps its own message', () => {
  const coded = (message, code, cause) => Object.assign(new Error(message), { code, ...cause && { cause: Object.assign(new Error('inner'), cause) } });
  assert.match(describeFailure(coded('ENOSPC: no space left on device, write', 'ENOSPC')), /^디스크 공간이 부족합니다/);
  assert.match(describeFailure(new Error('write failed: no space left on device')), /^디스크 공간이 부족합니다/);
  assert.match(describeFailure(coded('EACCES: permission denied', 'EACCES')), /^파일을 쓸 권한이 없습니다/);
  // fetch hides the real reason in `cause`; an interrupted body is just "terminated".
  for (const error of [coded('fetch failed', undefined, { code: 'ECONNREFUSED' }), coded('terminated', undefined, { code: 'UND_ERR_SOCKET' }), new Error('terminated'), new Error('fetch failed'), Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })]) {
    assert.match(describeFailure(error), /^네트워크 연결이 끊겼거나/, error.message);
  }
  for (const own of ['다운로드 실패 (HTTP 404)', '받은 업데이트 파일의 해시가 릴리스와 다릅니다.', '업데이트 파일 구성이 올바르지 않습니다.', 'C:/x 폴더에 쓸 수 없어 업데이트를 설치할 수 없습니다. (EPERM)']) assert.equal(describeFailure(new Error(own)), own);
  assert.equal(describeFailure('plain'), 'plain');
});

// ---- the quit question and the wait after a failed install --------------------------------------------------------------------------------------------

const NL = String.fromCharCode(10), lines = (...parts) => parts.join(NL);
const KEEP_FOREVER = '백그라운드로 남기기: 창을 닫아도 터미널과 채팅은 계속 실행되고, 다음에 앱을 열면 그대로 이어집니다.';
const END = '종료: 터미널과 채팅을 모두 끝냅니다. 대화는 저장되어 나중에 다시 열 수 있습니다.';

test('the quit question without an update waiting is worded as it always was', () => {
  const open = '터미널 2개와 채팅 1개(응답 중 1개)';
  assert.deepEqual(quitPrompt({ open, canKeep: true, chatsStop: false, lingerForever: true }), { buttons: ['백그라운드로 남기기', '종료', '취소'], detail: lines(`${open}가 열려 있습니다.`, '', lines(KEEP_FOREVER, END)) });
  assert.equal(quitPrompt({ open, canKeep: true, chatsStop: false, lingerForever: false }).detail, lines(`${open}가 열려 있습니다.`, '', lines(`${KEEP_FOREVER} (이번에는 30분 동안만 남습니다.)`, END)));
  assert.equal(quitPrompt({ open, canKeep: true, chatsStop: true, lingerForever: true }).detail, lines(`${open}가 열려 있습니다.`, '', lines(`${KEEP_FOREVER} (이번에는 채팅 응답이 중단됩니다. 앱을 한 번 다시 시작하면 채팅도 남길 수 있습니다.)`, END)));
  assert.deepEqual(quitPrompt({ open, canKeep: false, chatsStop: false, lingerForever: false }), { buttons: ['종료', '취소'], detail: lines(`${open}가 열려 있습니다.`, '', END) });
});

test('with an update waiting, the quit question says what the quit does: install, start again, terminals go on', () => {
  const open = '터미널 1개', staged = quitPrompt({ open, canKeep: true, chatsStop: false, lingerForever: true, stagedVersion: '0.6.0' });
  assert.deepEqual(staged.buttons, ['백그라운드로 남기기', '업데이트하고 다시 시작', '취소'], 'the plain 종료 is gone: it would promise an end that does not happen');
  assert.ok(!staged.detail.includes('모두 끝냅니다'), 'nothing says the terminals end');
  assert.match(staged.detail, /^터미널 1개가 열려 있습니다\./);
  assert.match(staged.detail, /업데이트하고 다시 시작: 받아 둔 업데이트\(v0\.6\.0\)를 설치하고 앱을 다시 실행합니다\. 터미널과 채팅은 끝나지 않고 새 창에서 이어집니다\./);
  assert.match(staged.detail, /백그라운드로 남기기: .*받아 둔 업데이트\(v0\.6\.0\)는 설치하지 않고 다음에 종료할 때로 미룹니다\./, 'staying in the background does not install it');
  // Chats a pty-host of an older version cannot keep are cut off by the restart, and the question says so.
  assert.match(quitPrompt({ open, canKeep: true, chatsStop: true, lingerForever: true, stagedVersion: '0.6.0' }).detail, /이어집니다\. \(이번에는 채팅 응답이 중단됩니다\.\)/);
  // Where terminals cannot be kept at all, the restart ends them, and that is what the question says.
  const noHost = quitPrompt({ open, canKeep: false, chatsStop: false, lingerForever: false, stagedVersion: '0.6.0' });
  assert.deepEqual(noHost.buttons, ['업데이트하고 다시 시작', '취소']);
  assert.match(noHost.detail, /이 환경에서는 터미널과 채팅이 이어지지 않고 끝납니다\./);
  assert.ok(!noHost.detail.includes('끝나지 않고'));
});

test('a version that failed to install is held back a little longer each time, and only the settings button or a newer version brings it back', () => {
  let time = 1_000_000;
  const failures = createFailures(() => time), minutes = count => count * 60_000;
  assert.equal(failures.blocked('0.6.0'), false, 'a version that never failed is not held back');
  assert.equal(failures.record('0.6.0'), 1);
  assert.equal(failures.blocked('0.6.0'), true);
  time += minutes(9); assert.equal(failures.blocked('0.6.0'), true);
  time += minutes(2); assert.equal(failures.blocked('0.6.0'), false, 'ten minutes after the first failure it is asked about again');
  assert.equal(failures.record('0.6.0'), 2);
  time += minutes(59); assert.equal(failures.blocked('0.6.0'), true);
  time += minutes(2); assert.equal(failures.blocked('0.6.0'), false, 'an hour after the second');
  assert.equal(failures.record('0.6.0'), 3);
  time += minutes(60 * 24 * 30); assert.equal(failures.blocked('0.6.0'), true, 'after the third it stays left alone for the rest of the session');
  assert.equal(failures.blocked('0.6.1'), false, 'a newer version is another version');
  assert.equal(failures.count('0.6.0'), 3);
  failures.clear('0.6.0');
  assert.deepEqual([failures.blocked('0.6.0'), failures.count('0.6.0')], [false, 0], 'an install that worked wipes the record');
  assert.deepEqual(RETRY_AFTER_FAILURE_MS, [minutes(10), minutes(60)]);
});

test('main.js asks the quit question through quitPrompt with the update that is waiting', () => {
  const main = readFileSync(new URL('../apps/desktop/src/main.js', import.meta.url), 'utf8');
  assert.match(main, /import \{[^}]*stagedUpdateVersion[^}]*\} from '\.\/updater\.js'/);
  assert.match(main, /quitPrompt\(\{[^}]*stagedVersion: stagedUpdateVersion\(\) \}\)/, 'the staged version reaches the question');
  assert.match(main, /buttons\[response\] === QUIT_CANCEL/);
  assert.match(main, /buttons\[response\] === QUIT_KEEP/);
  assert.ok(!main.includes("'종료: 터미널과 채팅을 모두 끝냅니다."), 'the wording lives in update-policy.js only');
});

test('a remote update needs the new release to still run the remote plugin’s API version', () => {
  const versions = JSON.parse(readFileSync(new URL('../apps/plugin-api/versions.json', import.meta.url), 'utf8'));
  assert.equal(pluginApiSupported(versions, 1), true, 'the shipped list runs v1');
  assert.equal(pluginApiSupported({ supported: [{ version: 1, status: 'deprecated' }], removed: [] }, 1), true);
  assert.equal(pluginApiSupported({ supported: [{ version: 2, status: 'supported' }], removed: [1] }, 1), false, 'removed');
  assert.equal(pluginApiSupported({ supported: [{ version: 2, status: 'supported' }], removed: [] }, 1), false, 'not listed');
  assert.equal(pluginApiSupported({ supported: [{ version: 1, status: 'gone' }] }, 1), false, 'unknown status');
  for (const bad of [null, undefined, {}, { supported: 'v1' }, 'x']) assert.equal(pluginApiSupported(bad, 1), false, JSON.stringify(bad));
  assert.equal(pluginApiSupported(versions, undefined), false, 'a plugin without a version is not assumed to fit');
});

test('pre-beta build: the pre- tag is refused by the old version pattern and by both channels, and sorts between two betas', () => {
  const asset = 'MoonerADE-win32-x64.zip', files = [{ name: asset }];
  const release = tag => ({ tag_name: tag, assets: files });
  // An app without this code reads tags through VERSION_PATTERN after stripping one leading v: the pre- tag never passes.
  const seenByOldApp = tag => VERSION_PATTERN.test(String(tag).replace(/^v/, ''));
  assert.equal(seenByOldApp('pre-0.7.0-beta24.pre.57'), false);
  const list = [release('pre-0.7.0-beta24.pre.57'), release('v0.7.0-beta24'), release('v0.7.0-beta23')];
  assert.equal(pickRelease(list, { beta: true, asset }).version, '0.7.0-beta24', 'the beta channel does not take a pre build');
  assert.equal(pickRelease(list, { beta: false, asset }), null);
  assert.equal(pickRelease([release('v0.7.0-beta24.pre.9')], { beta: true, asset }), null, 'a pre version under a v tag is not a release either');
  assert.ok(compareVersions('0.7.0-beta24', '0.7.0-beta24.pre.57') < 0);
  assert.ok(compareVersions('0.7.0-beta24.pre.57', '0.7.0-beta25') < 0, 'the next beta moves on from a pre build');
  assert.ok(compareVersions('0.7.0-beta24.pre.9', '0.7.0-beta24.pre.10') < 0, 'a newer run of the same version is newer');
  assert.ok(isPreBuild('0.7.0-beta24.pre.57') && !isPreBuild('0.7.0-beta24') && !isPreBuild('0.7.0'));
});

test('pre-beta build: the newest pre- release with this platform zip, never a draft or a plain tag', () => {
  const asset = 'MoonerADE-win32-x64.zip', files = [{ name: asset }];
  const release = (tag, extra = {}) => ({ tag_name: tag, assets: files, ...extra });
  assert.equal(pickPreRelease([release('v0.7.0-beta24'), release('pre-0.7.0-beta24.pre.9'), release('pre-0.7.0-beta24.pre.10')], { asset }).version, '0.7.0-beta24.pre.10');
  assert.equal(pickPreRelease([release('pre-0.7.0-beta24.pre.10', { draft: true })], { asset }), null);
  assert.equal(pickPreRelease([release('pre-0.7.0-beta24.pre.10', { assets: [{ name: 'MoonerADE-darwin-arm64.zip' }] })], { asset }), null, 'a build without this platform zip (still uploading) is not offered');
  assert.equal(pickPreRelease([release('pre-0.7.0-beta24'), release('pre-latest'), release('v0.7.0-beta24')], { asset }), null);
});

test('pre-beta build: the button is enabled only for a build newer than the running app', () => {
  const pick = version => ({ version });
  assert.equal(preBuildState(null, '0.7.0-beta24'), 'none');
  assert.equal(preBuildState(pick('0.7.0-beta24.pre.58'), '0.7.0-beta24'), 'available');
  assert.equal(preBuildState(pick('0.7.0-beta24.pre.58'), '0.7.0-beta24.pre.58'), 'older', 'the same build again');
  assert.equal(preBuildState(pick('0.7.0-beta24.pre.58'), '0.7.0-beta25'), 'older', 'a later beta than the pre build');
});

test('pre-beta build: running pre.N, a higher run number is available whichever branch built it, and nothing lower or equal is', () => {
  const pick = version => ({ version });
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.49'), '0.7.0-beta27.pre.47'), 'available');
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.100'), '0.7.0-beta27.pre.99'), 'available', 'numbers compare as numbers');
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.47'), '0.7.0-beta27.pre.49'), 'older');
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.49'), '0.7.0-beta27.pre.49'), 'older');
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.49'), '0.7.0-beta27'), 'available', 'on a regular beta');
  assert.equal(preBuildState(pick('0.7.0-beta27.pre.49'), '0.7.0'), 'older', 'on the stable release');
});

test('branch build: master keeps pre-, any other branch is prb- with the branch as the title, and the old pick never sees prb-', () => {
  const asset = 'MoonerADE-win32-x64.zip', files = [{ name: asset }];
  const release = (tag, name, extra = {}) => ({ tag_name: tag, name, assets: files, ...extra });
  const list = [release('pre-0.7.0-beta29.pre.78', 'master'), release('prb-0.7.0-beta29.pre.80', 'feat/x'), release('prb-0.7.0-beta29.pre.79', 'feat/x'), release('prb-0.7.0-beta29.pre.81', 'fix/y'), release('v0.7.0-beta29', 'v0.7.0-beta29')];
  assert.equal(pickBranchBuild(list, { asset, branch: 'master' }).version, '0.7.0-beta29.pre.78');
  assert.deepEqual(pickBranchBuild(list, { asset, branch: 'feat/x' }).version, '0.7.0-beta29.pre.80');
  assert.equal(pickBranchBuild(list, { asset, branch: 'feat/x' }).branch, 'feat/x');
  assert.equal(pickBranchBuild(list, { asset, branch: 'nope' }), null);
  assert.equal(pickPreRelease(list, { asset }).version, '0.7.0-beta29.pre.78', 'an app without branch builds still gets only master');
  assert.equal(preBuildBranch(release('pre-0.7.0-beta24.pre.9', 'pre-0.7.0-beta24.pre.9')), 'master', 'an older pre- release (title = tag) is master');
  assert.equal(preBuildBranch(release('prb-0.7.0-beta29.pre.9', 'bad name;rm')), null);
  assert.equal(pickBranchBuild([release('prb-0.7.0-beta29.pre.80', 'feat/x', { assets: [{ name: 'MoonerADE-darwin-arm64.zip' }] })], { asset, branch: 'feat/x' }), null, 'no zip for this platform');
});

test('branch build: branch names', () => {
  for (const name of ['master', 'feat/branch-pre-builds', 'fix/a.b_c-1']) assert.ok(validBranchName(name), name);
  for (const name of ['', '-x', '/x', 'x/', 'a..b', 'a b', 'a;b', '.hidden', 'x.lock', 'a//b', 'a/.b', 'x'.repeat(101), 'refs/heads/$(x)']) assert.ok(!validBranchName(name), name);
});

test('branch build: a lower version only when moving from a pre build of another branch', () => {
  const pick = (version, branch) => ({ version, branch });
  assert.equal(branchBuildState(null, '0.7.0-beta29', null), 'none');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.80', 'master'), '0.7.0-beta29.pre.78', 'master'), 'available');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.78', 'master'), '0.7.0-beta29.pre.80', 'feat/x'), 'switch', 'back from a branch to master');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.78', 'master'), '0.7.0-beta29.pre.80', null), 'switch', 'a pre build of unknown branch');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.78', 'master'), '0.7.0-beta29.pre.80', 'master'), 'older', 'never down within the branch');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.78', 'master'), '0.7.0-beta29.pre.78', null), 'older', 'the same build');
  assert.equal(branchBuildState(pick('0.7.0-beta29.pre.78', 'master'), '0.7.0-beta30', null), 'older', 'never down from a regular release');
});

test('branch build: the workflow keeps the newest complete build per branch and drops gone branches and old branch builds', () => {
  const day = 24 * 60 * 60 * 1000, now = Date.parse('2026-12-30T00:00:00Z');
  const zip = [{ name: 'MoonerADE-win32-x64.zip' }];
  const release = (tag, name, daysAgo, assets = zip) => ({ tag_name: tag, name, created_at: new Date(now - daysAgo * day).toISOString(), assets });
  const list = [
    release('pre-0.7.0-beta29.pre.78', 'master', 20), release('pre-0.7.0-beta29.pre.75', 'master', 21),
    release('prb-0.7.0-beta29.pre.90', 'feat/x', 1), release('prb-0.7.0-beta29.pre.88', 'feat/x', 2),
    release('prb-0.7.0-beta29.pre.70', 'feat/old', 15), release('prb-0.7.0-beta29.pre.85', 'feat/gone', 1),
    release('prb-0.7.0-beta29.pre.91', 'feat/x', 0.01, []), release('prb-0.7.0-beta29.pre.60', 'feat/x', 3, []),
    release('v0.7.0-beta29', 'v0.7.0-beta29', 19),
  ];
  const branches = ['master', 'feat/x', 'feat/old'];
  assert.deepEqual(stalePreBuilds(list, { branches, now }).sort(), ['pre-0.7.0-beta29.pre.75', 'prb-0.7.0-beta29.pre.60', 'prb-0.7.0-beta29.pre.70', 'prb-0.7.0-beta29.pre.85', 'prb-0.7.0-beta29.pre.88'].sort());
  // Just published: it is kept and every other build of its branch goes.
  assert.deepEqual(stalePreBuilds([...list, release('prb-0.7.0-beta29.pre.92', 'feat/x', 0)], { branches, now, keep: 'prb-0.7.0-beta29.pre.92' }).filter(tag => tag.includes('pre.9') || tag.includes('pre.88')).sort(), ['prb-0.7.0-beta29.pre.88', 'prb-0.7.0-beta29.pre.90']);
});

test('branch build: a run that got only one platform leaves the other platform its newest build', () => {
  const now = Date.parse('2026-12-30T00:00:00Z'), win = 'MoonerADE-win32-x64.zip', mac = 'MoonerADE-darwin-arm64.zip', branches = ['master'];
  const tag = run => `pre-0.7.0-beta44.pre.${run}`;
  const release = (run, ...names) => ({ tag_name: tag(run), name: 'master', created_at: new Date(now - 60_000).toISOString(), assets: names.map(name => ({ name })) });
  const list = [release(250, win, mac), release(251, win, mac), release(252, win), release(253, win)];
  const stale = stalePreBuilds(list, { branches, now, keep: tag(253) });
  assert.deepEqual([...stale].sort(), [tag(250), tag(252)], 'the last build with a macOS zip stays beside the newest one');
  assert.deepEqual(stalePreBuilds(list, { branches, now }).sort(), [tag(250), tag(252)], 'the daily sweep decides the same');
  const left = list.filter(item => !stale.includes(item.tag_name));
  assert.equal(pickBranchBuild(left, { asset: win, branch: 'master' }).version, '0.7.0-beta44.pre.253');
  assert.equal(pickBranchBuild(left, { asset: mac, branch: 'master' }).version, '0.7.0-beta44.pre.251');
  assert.deepEqual(stalePreBuilds([...left, release(254, win, mac)], { branches, now, keep: tag(254) }).sort(), [tag(251), tag(253)], 'a build with both platforms replaces both');
  assert.deepEqual(stalePreBuilds([...left, release(254, mac)], { branches, now, keep: tag(254) }), [tag(251)], 'and the other way round: only macOS came');
});
