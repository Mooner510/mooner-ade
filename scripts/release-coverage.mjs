// Checks that the release note of a version names every pull request merged since the previous tag, so a note cannot go out thin without anyone seeing it.
// A note item lists the PRs it describes (`"prs": [478, 436]`); a PR that has no public note because only a signed-in Hub account sees it goes in the entry's `"hubOnly": [438]`
// (and then the entry needs `"hubNote"`: the Hub change that holds its Hub note, written and deployed before the release); internal tooling goes in `"leftOut": [439]`.
// Usage: node scripts/release-coverage.mjs [version]   (exit 1 and the missing PRs when some are not covered); release.mjs runs the same check before it tags.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');

// The PRs merged into `ref` after `since` (first-parent merge commits "Merge pull request #N from ..."): [{ number, title }].
export const mergedPrs = (since, ref = 'HEAD', git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })) => {
  const out = git('log', '--first-parent', '--merges', '--format=%H%x09%s%x09%b', '-z', `${since}..${ref}`);
  const list = [];
  for (const record of out.split('\0')) {
    const [, subject = '', body = ''] = record.trim().split('\t');
    const hit = /^Merge pull request #(\d+)/.exec(subject);
    if (hit) list.push({ number: Number(hit[1]), title: body.split('\n').find(Boolean) ?? subject });
  }
  return list;
};

// The PRs of `prs` that neither an item of the entry nor its leftOut names.
export const uncovered = (entry, prs) => {
  const named = new Set([...(entry?.items ?? []).flatMap(item => item.prs ?? []), ...(entry?.leftOut ?? []), ...(entry?.hubOnly ?? [])]);
  return prs.filter(pr => !named.has(pr.number));
};

// A release with Hub-only PRs must say where their Hub note is (docs/RELEASING.md): the entry's `hubNote` names the mooner-ade-hub change (a PR like "mooner-ade-hub#12") that added it and was deployed.
// The Hub serves notes to a signed-in device only, so this script cannot look them up; the written reference is the check. Returns the problem as a sentence, or null.
export const hubNoteProblem = entry => {
  const hubOnly = entry?.hubOnly ?? [];
  if (!hubOnly.length) return null;
  const note = typeof entry?.hubNote === 'string' ? entry.hubNote.trim() : '';
  if (note) return null;
  return `${entry?.version}: PR(s) ${hubOnly.map(number => `#${number}`).join(', ')} are Hub-only ("hubOnly"), but the entry has no "hubNote". Write their Hub note in mooner-ade-hub (internal/hub/notes/changelog.json), deploy the Hub, then set "hubNote" to that change (for example "mooner-ade-hub#12")`;
};

const previousTag = (version, git) => {
  const tags = git('tag', '--list', 'v*', '--sort=-creatordate').split('\n').filter(Boolean).filter(tag => tag !== `v${version}`);
  const merged = tags.find(tag => { try { git('merge-base', '--is-ancestor', tag, 'HEAD'); return true; } catch { return false; } });
  return merged ?? null; // the first release has no range to compare
};

export const check = (version, changelog, git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })) => {
  const entry = changelog.find(item => item.version === version);
  const hubNote = hubNoteProblem(entry);
  const since = previousTag(version, git);
  if (!since) return { since, missing: [], hubNote };
  return { since, missing: uncovered(entry, mergedPrs(since, 'HEAD', git)), hubNote };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2] ?? JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const { since, missing, hubNote } = check(version, JSON.parse(readFileSync(path.join(root, 'apps/web/src/changelog.json'), 'utf8')));
  if (missing.length) {
    console.error(`${version}: ${missing.length} PR(s) merged since ${since} are in no note of the entry. Write a note with "prs": [...] for each, list a Hub-only one in "hubOnly" (with a Hub note and "hubNote"), or an internal one in "leftOut":`);
    for (const pr of missing) console.error(`  #${pr.number} ${pr.title}`);
    process.exit(1);
  }
  if (hubNote) { console.error(hubNote); process.exit(1); }
  console.log(since ? `${version}: every PR since ${since} is covered by a note.` : `${version}: no earlier release tag, nothing to compare.`);
}
