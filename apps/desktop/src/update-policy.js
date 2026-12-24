// Decisions of the auto-updater that do not need Electron, kept apart so they can be tested: how often to look, which
// versions the user already turned down, and how a busy report is worded. A downloaded update installs on the next quit;
// nothing here waits for the app to look idle.

// Background checks: shortly after start and then every 10 minutes. A check without a new release reads github.com's release redirect
// (or the atom feed for betas), not api.github.com (60 unauthenticated requests per hour and IP), and writes nothing to disk.
export const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;

// Versions are 1.2.3 (stable) or 1.2.3-beta1 (a prerelease, offered only to users who turned beta updates on).
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;
export const isPrerelease = version => version.includes('-');

// Digits compare as numbers inside a tag (beta2 < beta10); any other text compares as text.
function compareTags(a, b) {
  const x = a.match(/\d+|\D+/g) ?? [], y = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const order = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i]) ? Number(x[i]) - Number(y[i]) : x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0;
    if (order) return Math.sign(order);
  }
  return 0;
}

// Negative, 0 or positive like a sort comparator. A prerelease is older than the stable release it leads up to: 1.2.3-beta2 < 1.2.3.
export function compareVersions(a, b) {
  const [coreA, tagA] = a.split(/-(.*)/s), [coreB, tagB] = b.split(/-(.*)/s);
  const x = coreA.split('.').map(Number), y = coreB.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  if (tagA === undefined || tagB === undefined) return tagA === tagB ? 0 : tagA === undefined ? 1 : -1;
  return compareTags(tagA, tagB);
}
export const isNewer = (a, b) => compareVersions(a, b) > 0;

// The release to offer from GitHub's release list: the highest valid version that carries this platform's zip. Prereleases only count
// with `beta`; a draft never does. { release, version } or null.
export function pickRelease(releases, { beta, asset }) {
  let best = null;
  for (const release of releases) {
    if (!release || release.draft) continue;
    const version = String(release.tag_name).replace(/^v/, '');
    if (!VERSION_PATTERN.test(version) || isPreBuild(version) || (isPrerelease(version) && !beta)) continue;
    if (!(release.assets ?? []).some(item => item.name === asset)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { release: { ...release, assets: release.assets ?? [] }, version };
  }
  return best;
}

// A pre-beta build: master or a branch built by hand (.github/workflows/pre-build.yml) and published as the one release tagged `pre-<version>.pre.<run>`
// (for example pre-0.7.0-beta24.pre.57). The tag does not start with a digit, so VERSION_PATTERN refuses it and every app without this code
// (and the stable and beta channels of this one) never sees it. It sorts after the beta it was built from and before the next one:
// 0.7.0-beta24 < 0.7.0-beta24.pre.57 < 0.7.0-beta25.
export const PRE_TAG_PREFIX = 'pre-';
export const isPreBuild = version => /^\d+\.\d+\.\d+-[0-9A-Za-z]+\.pre\.\d+$/.test(version);
export function pickPreRelease(releases, { asset }) {
  let best = null;
  for (const release of releases) {
    if (!release || release.draft || typeof release.tag_name !== 'string' || !release.tag_name.startsWith(PRE_TAG_PREFIX)) continue;
    const version = release.tag_name.slice(PRE_TAG_PREFIX.length);
    if (!VERSION_PATTERN.test(version) || !isPreBuild(version)) continue;
    if (!(release.assets ?? []).some(item => item.name === asset)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { release: { ...release, assets: release.assets ?? [] }, version };
  }
  return best;
}
// What the settings button shows: `available` (a build newer than this app), `older` (the build is not newer), `none` (nothing published).
export const preBuildState = (picked, current) => !picked ? 'none' : isNewer(picked.version, current) ? 'available' : 'older';

// ---- branch builds (settings: branch field, "받기", "이 브랜치 따라가기") ----
// master's pre build keeps its `pre-` tag (the only one an app without this code reads). Any other branch of this repository is published
// as `prb-<version>.pre.<run>` with the branch name as the release title, so older apps never take it for master's build. A `pre-` release
// is always master's (manual branch runs used to share that prefix; each new master build removes them).
export const BRANCH_TAG_PREFIX = 'prb-';
// A git branch name as the release title can carry it: no spaces or shell characters, no `..`, no leading `-`, `/` or `.`.
export function validBranchName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 100 && /^[A-Za-z0-9._/-]+$/.test(name)
    && !/^[-/.]|[/.]$|\.\.|\/\/|\/\.|\.lock$/.test(name);
}
// The branch a pre build was made from, or null when the release is not one.
export function preBuildBranch(release) {
  const tag = typeof release?.tag_name === 'string' ? release.tag_name : '';
  if (tag.startsWith(PRE_TAG_PREFIX)) return 'master';
  if (tag.startsWith(BRANCH_TAG_PREFIX) && validBranchName(release.name)) return release.name;
  return null;
}
const preVersion = tag => tag.replace(/^pr[eb]-/, '');
// The newest build of `branch` that carries this platform's zip: { release, version, branch } or null.
export function pickBranchBuild(releases, { asset, branch }) {
  let best = null;
  for (const release of releases ?? []) {
    if (!release || release.draft || preBuildBranch(release) !== branch) continue;
    const version = preVersion(release.tag_name);
    if (!VERSION_PATTERN.test(version) || !isPreBuild(version)) continue;
    if (!(release.assets ?? []).some(item => item.name === asset)) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { release: { ...release, assets: release.assets ?? [] }, version, branch };
  }
  return best;
}
// Whether the newest build of a branch can be installed over the app running now. `currentBranch`: the branch the running build came from
// (null when unknown or a regular release). `available`: newer. `switch`: not newer, but this app is a pre build of another (or an unknown)
// branch, and moving to a branch is the one time a lower version is installed. `older`: nothing to take. `none`: no build of that branch.
export function branchBuildState(picked, current, currentBranch) {
  if (!picked) return 'none';
  if (isNewer(picked.version, current)) return 'available';
  if (picked.version !== current && isPreBuild(current) && currentBranch !== picked.branch) return 'switch';
  return 'older';
}

// The pre builds the workflow removes (.github/workflows/pre-build.yml, scripts/pre-builds.mjs): per branch the newest build of each platform
// stays. A run publishes each platform by itself, so the newest build can lack one whose machine never came; the apps of that platform still need
// the build before it. A branch that no longer exists and a branch build older than `maxAgeMs` go entirely (master's newest always stay). A release
// without any zip that is younger than `buildingMs` may still be uploading and is left alone. `keep`: the tag just published.
export const PRE_BUILD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export function stalePreBuilds(releases, { branches, now, keep = null, maxAgeMs = PRE_BUILD_MAX_AGE_MS, buildingMs = 2 * 60 * 60 * 1000 }) {
  const known = new Set(branches), groups = new Map(), drop = new Set();
  for (const release of releases ?? []) {
    const tag = typeof release?.tag_name === 'string' ? release.tag_name : '';
    if (!tag.startsWith(PRE_TAG_PREFIX) && !tag.startsWith(BRANCH_TAG_PREFIX)) continue;
    const branch = preBuildBranch(release), version = preVersion(tag);
    const zips = (release.assets ?? []).map(item => item.name ?? '').filter(name => name.endsWith('.zip')), complete = zips.length > 0;
    const age = now - Date.parse(release.created_at ?? release.published_at ?? 0);
    if (tag === keep) { groups.set(branch, { ...(groups.get(branch) ?? {}), kept: zips }); continue; }
    if (!complete && age < buildingMs) continue;
    if (!branch || !VERSION_PATTERN.test(version) || !isPreBuild(version) || !complete) { drop.add(tag); continue; }
    const group = groups.get(branch) ?? { builds: [] };
    (group.builds ??= []).push({ tag, version, age, zips });
    groups.set(branch, group);
  }
  for (const [branch, group] of groups) {
    const builds = (group.builds ?? []).sort((a, b) => compareVersions(b.version, a.version));
    const gone = branch !== 'master' && !known.has(branch);
    const newer = new Set(group.kept ?? []);
    for (const build of builds) {
      const needed = build.zips.some(name => !newer.has(name));
      for (const name of build.zips) newer.add(name);
      if (gone || !needed || (branch !== 'master' && build.age > maxAgeMs)) drop.add(build.tag);
    }
  }
  return [...drop];
}

// Versions the user answered "later" to. A background check does not ask about them again until the app is restarted;
// the manual check button always asks.
export function createDeclined() {
  const versions = new Set();
  return { has: version => versions.has(version), add: version => { versions.add(version); }, clear: () => versions.clear() };
}

// The server's report is trusted only in shape: anything unreadable counts as busy, never as idle.
// `keepsTerminals`: the server's terminals live in the pty-host and keep running through the restart; each reason they cause is
// marked `keeps` (and so is a chat turn whose agent runs in the pty-host too: `keepsChats`). Only the other reasons (a plugin at work, an answer that could not be read) are work a quit would cut off.
export function normalizeReport(value) {
  if (!value || typeof value !== 'object' || typeof value.busy !== 'boolean') return unknownReport('작업 상태 응답을 이해하지 못했습니다');
  const all = Array.isArray(value.reasons) ? value.reasons.filter(item => item && typeof item === 'object') : [];
  const keepsTerminals = value.keepsTerminals === true;
  const reasons = keepsTerminals ? all.filter(item => item.keeps !== true) : all;
  const kept = keepsTerminals ? all.filter(item => item.keeps === true) : [];
  // An old server says busy without reasons; that stays busy.
  return { busy: keepsTerminals ? reasons.length > 0 : value.busy, reasons, kept, keepsTerminals, keepsChats: keepsTerminals && value.keepsChats === true };
}
export const unknownReport = detail => ({ busy: true, reasons: [{ project: '', terminal: '', kind: 'unknown', detail }], kept: [], keepsTerminals: false, keepsChats: false });

const KIND = {
  turn: agent => `${AGENT[agent] ?? '에이전트'}가 작업 중`,
  background: () => '백그라운드 작업(shell/monitor)이 실행 중이라 끝나면 이어서 작업',
  waiting: () => '승인/답변을 기다리는 중',
  scheduled: () => '예약된 작업이 곧 실행될 예정',
  command: () => '명령 실행 중',
  plugin: () => '플러그인이 작업 중',
  unknown: () => '상태를 확인할 수 없음'
};
const AGENT = { claude: 'Claude', codex: 'Codex', grok: 'Grok Build' };

// "• 프로젝트 · 터미널: Claude가 작업 중 (detail)" per reason, at most `limit` lines.
export function describeReasons(reasons, limit = 6) {
  const lines = reasons.slice(0, limit).map(item => {
    const place = [item.project, item.terminal].filter(Boolean).join(' / '), what = (KIND[item.kind] ?? KIND.unknown)(item.agent);
    return `• ${place ? `${place}: ` : ''}${what}${item.detail ? ` (${String(item.detail).slice(0, 80)})` : ''}`;
  });
  if (reasons.length > limit) lines.push(`• 그 밖에 ${reasons.length - limit}개`);
  return lines.join('\n');
}

// Why an update or a check failed, in words a user can act on; anything not recognised keeps its own message (it names the HTTP status, the hash...).
// fetch wraps the real cause (ECONNREFUSED, a socket closed half way) in `cause`, so that is looked at too.
export function describeFailure(error) {
  const text = error instanceof Error ? error.message : String(error), codes = [error?.code, error?.cause?.code].filter(Boolean).join(' ');
  if (/ENOSPC/.test(codes) || /no space left|ENOSPC/i.test(text)) return '디스크 공간이 부족합니다. 공간을 확보한 뒤 다시 시도하세요.';
  if (/EACCES|EPERM|EROFS/.test(codes)) return '파일을 쓸 권한이 없습니다. 앱이 설치된 폴더와 임시 폴더에 쓸 수 있는지 확인하세요.';
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR/.test(codes) || error?.name === 'TimeoutError' || error?.name === 'AbortError' || /^(fetch failed|terminated|aborted)$/i.test(text)) return '네트워크 연결이 끊겼거나 서버에 닿지 않았습니다. 연결을 확인한 뒤 다시 시도하세요.';
  return text;
}

// What the quit question says when the window is closed with terminals or chats still running (main.js asks it and acts on the label of the button pressed).
// With an update downloaded and waiting, the quit installs it and starts the app again, and the terminals are kept through that restart as for any update
// restart (whenever they can be kept at all): the plain "종료" would promise an end that does not happen, so it is worded as what it does then.
export const QUIT_KEEP = '백그라운드로 남기기', QUIT_END = '종료', QUIT_UPDATE = '업데이트하고 다시 시작', QUIT_CANCEL = '취소';
// `services`: scheduler services that are on (docs/SCHEDULER.md). They never outlive the app, whichever button is pressed.
export function quitPrompt({ open, services = 0, canKeep, chatsStop, lingerForever, stagedVersion = null }) {
  const off = services ? `\n\n켜져 있는 스케줄러 지속 실행 ${services}개는 어느 쪽을 골라도 꺼집니다.` : '';
  const opened = open ? `${open}가 열려 있습니다.` : '';
  const keep = `백그라운드로 남기기: 창을 닫아도 터미널과 채팅은 계속 실행되고, 다음에 앱을 열면 그대로 이어집니다.${lingerForever ? '' : ' (이번에는 30분 동안만 남습니다.)'}${chatsStop ? ' (이번에는 채팅 응답이 중단됩니다. 앱을 한 번 다시 시작하면 채팅도 남길 수 있습니다.)' : ''}`;
  if (!stagedVersion) {
    return {
      buttons: canKeep ? [QUIT_KEEP, QUIT_END, QUIT_CANCEL] : [QUIT_END, QUIT_CANCEL],
      detail: [opened, [canKeep && keep, '종료: 터미널과 채팅을 모두 끝냅니다. 대화는 저장되어 나중에 다시 열 수 있습니다.'].filter(Boolean).join('\n')].filter(Boolean).join('\n\n') + off,
    };
  }
  const update = canKeep
    ? `${QUIT_UPDATE}: 받아 둔 업데이트(v${stagedVersion})를 설치하고 앱을 다시 실행합니다. 터미널과 채팅은 끝나지 않고 새 창에서 이어집니다.${chatsStop ? ' (이번에는 채팅 응답이 중단됩니다.)' : ''}`
    : `${QUIT_UPDATE}: 받아 둔 업데이트(v${stagedVersion})를 설치하고 앱을 다시 실행합니다. 이 환경에서는 터미널과 채팅이 이어지지 않고 끝납니다. 대화는 저장되어 나중에 다시 열 수 있습니다.`;
  return {
    buttons: canKeep ? [QUIT_KEEP, QUIT_UPDATE, QUIT_CANCEL] : [QUIT_UPDATE, QUIT_CANCEL],
    detail: [opened, [canKeep && `${keep} 받아 둔 업데이트(v${stagedVersion})는 설치하지 않고 다음에 종료할 때로 미룹니다.`, update].filter(Boolean).join('\n')].filter(Boolean).join('\n\n') + off,
  };
}

// Versions whose install failed in this session (a download that broke, a hash that does not match, a folder that cannot be written). A background check
// does not offer such a version again at once: after the first failure it waits 10 minutes, after the second an hour, and after the third it leaves the
// version alone until the app restarts, so a release that cannot be installed does not ask and fail every ten minutes. The settings button always tries
// again, and a newer version is another version.
export const RETRY_AFTER_FAILURE_MS = [10 * 60 * 1000, 60 * 60 * 1000];
export function createFailures(now = Date.now) {
  const seen = new Map();
  return {
    record(version) {
      const count = (seen.get(version)?.count ?? 0) + 1, wait = RETRY_AFTER_FAILURE_MS[count - 1];
      seen.set(version, { count, until: wait === undefined ? Infinity : now() + wait });
      return count;
    },
    blocked: version => (seen.get(version)?.until ?? 0) > now(),
    count: version => seen.get(version)?.count ?? 0,
    clear(version) { seen.delete(version); },
  };
}

// Old per-update scratch folders (a download or extraction the app never got to clean up) are removed once they are this old.
export const STALE_UPDATE_MS = 24 * 60 * 60 * 1000;
export const staleUpdateDirs = (entries, now, maxAge = STALE_UPDATE_MS) =>
  entries.filter(entry => /^(?:mooner-update-|\.MoonerADE-update-)/.test(entry.name) && now - entry.mtimeMs > maxAge).map(entry => entry.name);

// Whether a release's plugin API list (its apps/plugin-api/versions.json, read from the downloaded and verified bundle) still runs a plugin of
// `apiVersion`. A list that is missing or cannot be read (a build from before the list existed) counts as no: a remote update that would leave
// the remote-access plugin unable to start cannot be undone from afar.
export function pluginApiSupported(versions, apiVersion) {
  if (!Number.isInteger(apiVersion) || !versions || !Array.isArray(versions.supported)) return false;
  if (Array.isArray(versions.removed) && versions.removed.includes(apiVersion)) return false;
  return versions.supported.some(entry => entry?.version === apiVersion && ['supported', 'deprecated'].includes(entry.status));
}
