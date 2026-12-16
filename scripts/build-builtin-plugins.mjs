// Builds the four built-in plugins (apps/desktop/builtin-plugins) as release zips for the public release-only repository
// (docs/plan/PLUGIN_DELIVERY_20261216.md, apps/desktop/src/builtin-updates.js). Writes to dist/builtin-plugins/:
//   <id>-<version>.zip     one top-level folder named by the id, plugin.json inside; the shared files the plugin imports from `../` are copied in and
//                          the imports rewritten to `./`, so every zip stands alone
//   plugin-releases.json   { plugins: [{ id, version, apiVersion, hostContract, asset, hash }] } (`hash`: of the files inside, for the "same version, other content" check)
//   SHA256SUMS             every file above
//   status.json            { changed: [ids a release is needed for] } when `--against` is given
//
// node scripts/build-builtin-plugins.mjs [--out <dir>] [--against <published plugin-releases.json>]
//   --against: the catalog of the latest published release. A built version lower than the published one, or the same version with other content (a change
//   that forgot to raise `version`), fails: no client would take it. Without it every plugin counts as changed.
// It only builds. Publishing is .github/workflows/builtin-plugins.yml.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_IDS, HOST_CONTRACT } from '../apps/desktop/src/builtin-updates.js';
import { compareVersions, parseVersion } from '../apps/desktop/src/plugin-updates.js';

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'apps/desktop/builtin-plugins');
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null; };
const out = path.resolve(option('--out') ?? path.join(root, 'dist/builtin-plugins'));
const against = option('--against');
const SHARED_IMPORT = /(['"])\.\.\/([\w.-]+\.mjs)\1/g;
// What a built-in zip carries. Tests and anything else stay out.
const SKIP = new Set(['node_modules', '.DS_Store']);

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(entry => !SKIP.has(entry.name)).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
const bsdtar = () => process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar';
function zipFolder(cwd, zip, folder) {
  // bsdtar (macOS, Windows) writes zip with -a; elsewhere use zip.
  if (process.platform === 'linux') execFileSync('zip', ['-qrX', zip, folder], { cwd, stdio: 'inherit' });
  else execFileSync(bsdtar(), ['-a', '-c', '-f', zip, folder], { cwd, stdio: 'inherit' });
}
function listZip(zip) {
  if (process.platform === 'linux') return execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter(Boolean);
  return execFileSync(bsdtar(), ['-t', '-f', zip], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
}
const sha = data => createHash('sha256').update(data).digest('hex');
// The files inside a plugin folder as one value: their paths and contents, in path order.
const treeHash = folder => sha(walk(folder).map(file => path.relative(folder, file).split(path.sep).join('/')).sort()
  .map(name => `${name}\0${sha(fs.readFileSync(path.join(folder, ...name.split('/'))))}`).join('\n'));

const published = new Map();
if (against) {
  const catalog = JSON.parse(fs.readFileSync(against, 'utf8'));
  for (const entry of catalog.plugins ?? []) published.set(entry.id, entry);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const releases = [], changed = [];
for (const id of BUILTIN_IDS) {
  const folder = path.join(source, id), raw = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf8'));
  if (raw.id !== id) throw new Error(`${id}: plugin.json의 id가 폴더 이름과 다릅니다.`);
  if (!parseVersion(raw.version)) throw new Error(`${id}: 버전 ${raw.version}이 올바르지 않습니다.`);
  if (!Number.isInteger(raw.apiVersion) || raw.apiVersion < 1) throw new Error(`${id}: apiVersion이 올바르지 않습니다.`);
  if (!Number.isInteger(raw.hostContract) || raw.hostContract < HOST_CONTRACT.min || raw.hostContract > HOST_CONTRACT.max) throw new Error(`${id}: hostContract는 ${HOST_CONTRACT.min}에서 ${HOST_CONTRACT.max} 사이의 정수여야 합니다.`);
  // The two tool files that also say a version (the MCP server's own) must agree with plugin.json.
  const tools = path.join(folder, 'tools.mjs');
  if (fs.existsSync(tools)) {
    const said = /export const VERSION = '([^']+)'/.exec(fs.readFileSync(tools, 'utf8'))?.[1];
    if (said && said !== raw.version) throw new Error(`${id}: tools.mjs의 VERSION(${said})이 plugin.json의 version(${raw.version})과 다릅니다.`);
  }
  const staging = path.join(out, id);
  fs.cpSync(folder, staging, { recursive: true, filter: file => !SKIP.has(path.basename(file)) });
  // The files the plugin imports from the folder above are copied in, and the imports point at the copy.
  // Only the files directly in the plugin folder: there `../x.mjs` is a file of the folder above. Deeper down it would be the plugin's own.
  for (const file of fs.readdirSync(staging).filter(name => name.endsWith('.mjs')).map(name => path.join(staging, name))) {
    const text = fs.readFileSync(file, 'utf8');
    const next = text.replace(SHARED_IMPORT, (_, quote, name) => {
      const from = path.join(source, name);
      if (!fs.existsSync(from)) throw new Error(`${id}: ../${name}이(가) 없습니다.`);
      fs.copyFileSync(from, path.join(staging, name));
      return `${quote}./${name}${quote}`;
    });
    if (next !== text) fs.writeFileSync(file, next);
  }
  // Whatever still points outside the folder (or at a file that is not there) would only fail when the app starts the plugin.
  const missing = walk(staging).filter(file => file.endsWith('.mjs')).flatMap(file => [...fs.readFileSync(file, 'utf8').matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)]
    .map(match => path.resolve(path.dirname(file), match[1])).filter(target => !target.startsWith(staging + path.sep) || !fs.existsSync(target)).map(target => `${path.relative(staging, file)} -> ${target}`));
  if (missing.length) throw new Error(`${id}: zip 밖이나 없는 파일을 불러오는 코드가 있습니다: ${missing.join(', ')}`);
  const hash = treeHash(staging);
  const before = published.get(id);
  if (before) {
    const order = compareVersions(raw.version, before.version);
    if (order < 0) throw new Error(`${id}: 만든 버전 ${raw.version}이 이미 낸 ${before.version}보다 낮습니다.`);
    if (order === 0 && before.hash && before.hash !== hash) throw new Error(`${id}: 버전은 ${raw.version} 그대로인데 내용이 바뀌었습니다. plugin.json의 version을 올리세요.`);
  }
  if (!before || compareVersions(raw.version, before.version) > 0) changed.push(id);
  const asset = `${id}-${raw.version}.zip`;
  zipFolder(out, asset, id);
  fs.rmSync(staging, { recursive: true, force: true });
  const names = listZip(path.join(out, asset)).map(name => name.replace(/\\/g, '/'));
  const tops = new Set(names.map(name => name.split('/')[0]));
  if (tops.size !== 1 || !tops.has(id) || !names.includes(`${id}/plugin.json`)) throw new Error(`${asset}의 구조가 올바르지 않습니다.`);
  releases.push({ id, version: raw.version, apiVersion: raw.apiVersion, hostContract: raw.hostContract, asset, hash });
  console.log(`${asset}: ${names.filter(name => !name.endsWith('/')).length} files${changed.includes(id) ? ' (new)' : ''}`);
}
fs.writeFileSync(path.join(out, 'plugin-releases.json'), `${JSON.stringify({ plugins: releases }, null, 2)}\n`);
if (against) fs.writeFileSync(path.join(out, 'status.json'), `${JSON.stringify({ changed })}\n`);
const sums = fs.readdirSync(out).filter(name => name !== 'SHA256SUMS' && name !== 'status.json').sort().map(name => `${sha(fs.readFileSync(path.join(out, name)))}  ${name}`);
fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
console.log(sums.join('\n'));
