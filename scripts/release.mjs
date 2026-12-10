// Tags the current commit as v<version> and pushes the tag; the Release workflow then builds macOS and Windows and
// publishes them. Works from any OS since it is only git. Master only: see the guards below and in release.yml. Bump "version" in package.json and commit it first.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { check } from './release-coverage.mjs';
import { notes } from './release-notes.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const tag = `v${version}`;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

// Releases come from master only: the tag must sit on a commit that is already on origin/master.
git('fetch', 'origin', 'master', '--quiet');
assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'master', 'Releases are cut from master only: merge your branch first, then run this on master');
assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/master'), 'Local master differs from origin/master: push or pull so the tag matches what is on origin');
assert.equal(git('status', '--porcelain'), '', 'Commit or stash your changes first: the tag must match a pushed commit');
assert.equal(git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`), '', `${tag} already exists on origin; bump "version" first`);
// Every release, beta included, needs its changelog entry (the app shows it and the release notes are built from it).
assert.ok(notes(version, JSON.parse(readFileSync(path.join(root, 'apps/web/src/changelog.json'), 'utf8'))), `Add ${version} to apps/web/src/changelog.json first`);
// ...and the note must name every PR merged since the previous tag ("prs" on its items, "hubOnly" for Hub-only ones, "leftOut" for internal ones), so a thin note is caught here, not by a user.
const coverage = check(version, JSON.parse(readFileSync(path.join(root, 'apps/web/src/changelog.json'), 'utf8')));
assert.deepEqual(coverage.missing, [], `The ${version} note misses PRs merged since ${coverage.since}: ${coverage.missing.map(pr => `#${pr.number} ${pr.title}`).join('; ')}. Add notes with "prs" or list them in "leftOut" (docs/RELEASING.md)`);
// ...and a Hub-only PR ("hubOnly") needs its Hub note written and deployed first: the entry's "hubNote" names it (the Hub serves notes to a signed-in device only, so it cannot be looked up here).
assert.equal(coverage.hubNote, null, coverage.hubNote ?? '');
git('tag', tag);
execFileSync('git', ['push', 'origin', tag], { cwd: root, stdio: 'inherit' });
console.log(`Pushed ${tag}. Build progress: https://github.com/Mooner510/mooner-ade/actions/workflows/release.yml`);
