// Removes the pre builds nobody should be offered any more (.github/workflows/pre-build.yml runs it after each build and once a day):
// per branch only the newest build of each platform stays, a deleted branch's builds and branch builds older than 14 days go (master's newest
// always stay). The rule itself is apps/desktop/src/update-policy.js stalePreBuilds; this only reads GitHub and deletes.
//   node scripts/pre-builds.mjs [--keep <tag>] [--dry-run]
// Needs `gh` with a token that may write releases (GH_TOKEN). Runs from the workflow's own checkout of master, never a built branch.
import { execFileSync } from 'node:child_process';
import { stalePreBuilds } from '../apps/desktop/src/update-policy.js';

const args = process.argv.slice(2);
const keep = args.includes('--keep') ? args[args.indexOf('--keep') + 1] : null;
const dry = args.includes('--dry-run');
const repo = process.env.GITHUB_REPOSITORY || 'Mooner510/mooner-ade';
const gh = (...rest) => execFileSync('gh', rest, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const pages = text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));

const releases = pages(gh('api', '--paginate', `repos/${repo}/releases?per_page=100`, '--jq', '.[] | {tag_name, name, draft, created_at, published_at, assets: [.assets[] | select(.state == "uploaded") | {name}]}'));
const branches = gh('api', '--paginate', `repos/${repo}/branches?per_page=100`, '--jq', '.[].name').trim().split('\n').filter(Boolean);
const stale = stalePreBuilds(releases, { branches, now: Date.now(), keep });
for (const tag of stale) {
  console.log(`${dry ? 'would delete' : 'delete'} ${tag}`);
  if (!dry) gh('release', 'delete', tag, '--repo', repo, '--yes', '--cleanup-tag');
}
if (!stale.length) console.log('nothing to remove');
