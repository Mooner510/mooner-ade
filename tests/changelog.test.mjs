import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { notes } from '../scripts/release-notes.mjs';
import { changelogIsBeta, changelogNewer } from '../apps/web/src/changelog-state.ts';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const changelog = read('../apps/web/src/changelog.json');
const kinds = read('../apps/web/src/changelog-kinds.json');

test('changelog: newest first, short items', () => {
  const versions = changelog.map(entry => entry.version);
  for (const version of versions) assert.match(version, /^\d+\.\d+\.\d+(-beta\d+)?$/);
  assert.deepEqual(versions, [...versions].sort((a, b) => changelogNewer(a, b) ? -1 : changelogNewer(b, a) ? 1 : 0));
  for (const item of changelog.flatMap(entry => entry.items)) {
    assert.ok(item.title && item.text);
    assert.ok(kinds.includes(item.kind), `unknown kind ${item.kind}`);
  }
});

// Beta notes: the changes of that beta only, shown to a beta app of the same x.y.z (never to a stable app or an older beta). A stable release folds its betas into its own
// note and deletes them, so the file never holds a beta of a version that is already out; that is what keeps old betas unreadable (the app shows what the file holds).
test('beta notes belong to the one version being built: no beta of a released version, none once package.json is stable', () => {
  const betas = changelog.filter(entry => changelogIsBeta(entry.version));
  const base = version => version.split('-')[0];
  assert.equal(new Set(betas.map(entry => base(entry.version))).size <= 1, true, 'betas of two different versions');
  const stable = changelog.filter(entry => !changelogIsBeta(entry.version)).map(entry => entry.version);
  for (const entry of betas) {
    assert.ok(!stable.includes(base(entry.version)), `${entry.version}: ${base(entry.version)} is already released; fold this beta into its note and delete it`);
    assert.ok(!stable.some(version => changelogNewer(version, entry.version)), `${entry.version}: a newer stable note exists, so this beta is old`);
  }
  const { version } = read('../package.json');
  if (!changelogIsBeta(version)) assert.deepEqual(betas.map(entry => entry.version), [], `package.json is ${version} (stable): beta notes must be folded into it and deleted`);
  else assert.ok(notes(version, changelog) || notes(base(version), changelog), `package.json is ${version}: add it to apps/web/src/changelog.json (or fold it into ${base(version)})`);
});

test('release notes: one bullet per item, grouped by kind', () => {
  assert.equal(notes('9.9.9', changelog), null);
  assert.equal(notes('0.5.5', changelog).trim().split('\n').filter(line => line.startsWith('- ')).length, changelog.find(entry => entry.version === '0.5.5').items.length);
  const order = notes('0.5.5', changelog).trim().split('\n').map(line => kinds.indexOf(/\[(.+?)\]/.exec(line)[1]));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

// Topics: notes about one subject (a feature that was rebuilt) are grouped under a title and a lead line instead of being scattered across the kinds.
test('topics: each has a title, a lead line and at least two notes, and a note names a topic its entry has', () => {
  for (const entry of changelog) {
    const topics = entry.topics ?? [];
    assert.equal(new Set(topics.map(topic => topic.title)).size, topics.length, `${entry.version}: topic titles must be unique`);
    for (const topic of topics) {
      assert.ok(topic.title?.trim() && topic.text?.trim(), `${entry.version}: a topic needs a title and a lead line`);
      assert.ok(entry.items.filter(item => item.topic === topic.title).length >= 2, `${entry.version} "${topic.title}": a topic groups at least two notes (a single note is just a note)`);
    }
    for (const item of entry.items) if (item.topic) assert.ok(topics.some(topic => topic.title === item.topic), `${entry.version} "${item.title}": no topic called ${item.topic}`);
  }
});

test('release notes: topics come first with their lead line, the rest follow by kind', () => {
  const sample = [{ version: '1.0.0', topics: [{ title: '새 화면', text: '한 줄 소개.' }], items: [
    { kind: '버그 수정', title: '고침', text: 'a' }, { kind: '개선', title: '다듬기', topic: '새 화면', text: 'b' }, { kind: '신규 기능', title: '새로움', topic: '새 화면', text: 'c' }, { kind: '개선', title: '따로', text: 'd' }] }];
  assert.equal(notes('1.0.0', sample), '### 새 화면\n\n한 줄 소개.\n\n- **[신규 기능] 새로움**: c\n- **[개선] 다듬기**: b\n\n### 그 밖의 변경\n\n- **[개선] 따로**: d\n- **[버그 수정] 고침**: a\n');
  const plain = notes('1.0.0', [{ version: '1.0.0', items: sample[0].items }]);
  assert.doesNotMatch(plain, /###/, 'an entry without topics keeps the flat list');
});

test('changelog entries are ready to publish: a real date and KST time, an icon the app has, at least one item, and the current stable version is there', () => {
  const icons = readFileSync(new URL('../apps/web/src/Icon.tsx', import.meta.url), 'utf8');
  const glyphs = new Set([...icons.slice(icons.indexOf('const glyphs = {'), icons.indexOf('} as const;')).matchAll(/^  (\w+): '/gm)].map(match => match[1]));
  for (const entry of changelog) {
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/, `${entry.version} date`);
    assert.ok(!Number.isNaN(Date.parse(`${entry.date}T00:00:00+09:00`)), `${entry.version} date is a real day`);
    assert.match(entry.time, /^([01]\d|2[0-3]):[0-5]\d$/, `${entry.version} time (KST, the sidebar shows how long ago it was)`);
    assert.ok(entry.items.length > 0, `${entry.version} has items`);
    for (const item of [...entry.items, ...(entry.topics ?? [])]) if (item.icon) assert.ok(glyphs.has(item.icon) || ['claude', 'codex', 'cursor'].includes(item.icon), `${entry.version} "${item.title}": no icon called ${item.icon}`);
    assert.equal(new Set(entry.items.map(item => item.title)).size, entry.items.length, `${entry.version}: item titles are the list keys, so each must be unique`);
  }
  // The release commit bumps package.json to a stable version; CI then fails until its notes exist, before anyone tags it (release.mjs checks again; a beta is checked there and above).
  const { version } = read('../package.json');
  if (!version.includes('-')) assert.ok(notes(version, changelog), `package.json is ${version}: add it to apps/web/src/changelog.json`);
});

// Intro rules (changelog-state.ts): a patch version (x.y.Z, Z > 0) never has one; every minor/major from 0.6.0 on has its own, unlike any earlier one.
test('minor/major notes from 0.6.0 on carry their own intro (a colour and a line), patch notes none, and every demo they name exists', () => {
  const demos = readFileSync(new URL('../apps/web/src/ChangelogDemo.tsx', import.meta.url), 'utf8');
  const known = new Set([...demos.matchAll(/^  '?([\w-]+)'?: \{ render:/gm)].map(match => match[1]));
  assert.ok(known.size >= 20, 'the demo registry is where the test looks for demo names');
  const rich = version => version.localeCompare('0.6.0', undefined, { numeric: true }) >= 0;
  const patch = version => Number(version.split('.')[2].split('-')[0]) > 0 || changelogIsBeta(version); // a beta plays no intro either
  const intros = [];
  for (const entry of changelog) {
    if (rich(entry.version) && patch(entry.version)) {
      assert.ok(!entry.intro, `${entry.version}: a patch version or a beta plays no intro, so its entry has no intro`);
    } else if (rich(entry.version)) {
      assert.ok(Number.isInteger(entry.intro?.hue) && entry.intro.hue >= 0 && entry.intro.hue < 360, `${entry.version}: intro.hue is the version's colour (0-359), the intro and the page header use it`);
      assert.ok(entry.intro?.tagline?.trim(), `${entry.version}: intro.tagline is the line under the big version`);
      for (const other of intros) {
        assert.notEqual(entry.intro.tagline.trim(), other.intro.tagline.trim(), `${entry.version}: its intro line repeats ${other.version}'s; each minor/major gets its own intro`);
        assert.notEqual(entry.intro.hue, other.intro.hue, `${entry.version}: its intro colour repeats ${other.version}'s; each minor/major gets its own intro`);
      }
      intros.push(entry);
    } else {
      assert.ok(!entry.intro && entry.items.every(item => !item.demo), `${entry.version}: notes before 0.6.0 keep the plain page`);
    }
    for (const item of entry.items) {
      if (item.demo) assert.ok(known.has(item.demo), `${entry.version} "${item.title}": no demo called ${item.demo}`);
      if (item.image) assert.ok(existsSync(new URL(`../apps/web/public/changelog/${item.image}`, import.meta.url)), `${entry.version} "${item.title}": missing picture ${item.image}`);
    }
  }
});

test('the release notes script prints the body when run from the command line, on every OS, and fails for a version with no entry', () => {
  const script = fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url));
  const known = spawnSync(process.execPath, [script, '0.5.5'], { encoding: 'utf8' });
  assert.equal(known.status, 0);
  assert.equal(known.stdout, notes('0.5.5', changelog));
  assert.match(known.stdout, /^- \*\*\[/);
  const unknown = spawnSync(process.execPath, [script, '9.9.9'], { encoding: 'utf8' });
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /No changelog entry for 9\.9\.9/);
});

// Notes for what only a signed-in Hub account can use live on the Hub (its notes/changelog.json), never in this public file or in the GitHub release body
// (docs/RELEASING.md). The words below give such a feature away; a note that needs one belongs on the Hub. "GitHub" is not "Hub".
test('the public changelog does not describe Hub-only features', () => {
  const hubOnly = /(?<![A-Za-z])Hub|허브|폰(?!트)|원격 접속|다른 PC|마켓|페어링|MoonerADE 앱/;
  for (const entry of changelog) for (const item of [...entry.items, ...(entry.topics ?? [])]) {
    assert.doesNotMatch(`${item.title} ${item.text}`, hubOnly, `${entry.version} "${item.title}": Hub-only features are not written here; put the note in the Hub repository (notes/changelog.json)`);
  }
});

// A note that does not name every PR merged since the previous tag is the thin-note bug (beta20 shipped 10 of 41): release.mjs refuses it, this is the rule it uses.
test('release coverage: a PR is covered by an item\'s prs or the entry\'s leftOut', async () => {
  const { uncovered, mergedPrs } = await import('../scripts/release-coverage.mjs');
  const prs = [{ number: 1, title: 'a' }, { number: 2, title: 'b' }, { number: 3, title: 'c' }];
  assert.deepEqual(uncovered({ items: [{ prs: [1] }], leftOut: [3] }, prs).map(pr => pr.number), [2]);
  assert.equal(uncovered({ items: [{ prs: [1, 2] }], leftOut: [3] }, prs).length, 0);
  assert.equal(uncovered(undefined, prs).length, 3);
  const log = ['h1\tMerge pull request #7 from x/y\tFirst title\n\nmore', 'h2\tMerge branch main\t', 'h3\tMerge pull request #8 from x/z\tSecond'].join('\0');
  assert.deepEqual(mergedPrs('t', 'HEAD', () => log), [{ number: 7, title: 'First title' }, { number: 8, title: 'Second' }]);
});

// A PR only a signed-in Hub account sees is listed in "hubOnly" instead of "leftOut", and then the release needs the Hub note's reference ("hubNote"): the beta27 release shipped without its Hub note because "leftOut" asked for nothing.
test('release coverage: a Hub-only PR counts as covered only together with a hubNote', async () => {
  const { uncovered, hubNoteProblem, check } = await import('../scripts/release-coverage.mjs');
  const prs = [{ number: 1, title: 'a' }, { number: 2, title: 'hub' }];
  assert.deepEqual(uncovered({ items: [{ prs: [1] }], hubOnly: [2] }, prs), []);
  assert.equal(hubNoteProblem({ version: 'v', items: [], leftOut: [2] }), null, 'an entry with no Hub-only PR needs no Hub note (beta26, beta27 stay valid)');
  assert.equal(hubNoteProblem({ version: 'v', hubOnly: [] }), null);
  assert.match(hubNoteProblem({ version: '0.7.0-beta28', hubOnly: [574, 576] }), /#574, #576 are Hub-only.*no "hubNote"/);
  assert.match(hubNoteProblem({ version: 'v', hubOnly: [2], hubNote: '   ' }), /no "hubNote"/);
  assert.equal(hubNoteProblem({ version: 'v', hubOnly: [2], hubNote: 'mooner-ade-hub#12' }), null);
  const git = (...args) => args[0] === 'tag' ? ['v1', ''].join(String.fromCharCode(10)) : args[0] === 'merge-base' ? '' : ['h', 'Merge pull request #2 from x/y', 'hub fix'].join(String.fromCharCode(9));
  assert.equal(check('v2', [{ version: 'v2', items: [], hubOnly: [2] }], git).missing.length, 0);
  assert.match(check('v2', [{ version: 'v2', items: [], hubOnly: [2] }], git).hubNote, /no "hubNote"/);
  assert.equal(check('v2', [{ version: 'v2', items: [], hubOnly: [2], hubNote: 'mooner-ade-hub#12' }], git).hubNote, null);
  for (const entry of changelog) assert.equal(hubNoteProblem(entry), null, `${entry.version} keeps passing`);
});

test('release coverage: the current entry names its PRs (beta20 range)', async () => {
  const { check } = await import('../scripts/release-coverage.mjs');
  const entry = changelog.find(item => item.version === '0.7.0-beta20');
  if (!entry) return;
  const prs = [{ number: 478, title: 'x' }, { number: 438, title: 'hub' }];
  const { uncovered } = await import('../scripts/release-coverage.mjs');
  assert.deepEqual(uncovered(entry, prs), []);
  assert.equal(typeof check, 'function');
});
