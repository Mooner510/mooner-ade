// The slash menu of a new Claude chat: its first `/` lists the skills from the command files at once (`quick`), without waiting for the CLI's init (seconds).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

const PROBE_MS = 3000;
// A `claude` whose `-p /cost` prints its init event only after PROBE_MS, as a CLI with many plugins and MCP servers does.
const SLOW_CLAUDE = `#!/usr/bin/env node
setTimeout(() => console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'm', slash_commands: ['compact', 'context', 'quick-skill'] })), ${PROBE_MS});
setTimeout(() => process.exit(0), 20000);
`;

test('quick lists the command files without waiting for the CLI init; the plain ask then brings the CLI list', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ade-commands-quick-')));
  const data = join(root, 'data'), home = join(root, 'home'), repo = join(root, 'repo'), bin = join(root, 'bin');
  for (const dir of [data, home, repo, bin, join(home, '.claude/skills/quick-skill')]) await mkdir(dir, { recursive: true });
  await writeFile(join(home, '.claude/skills/quick-skill/SKILL.md'), '---\nname: quick-skill\ndescription: A skill from a file\n---\nbody\n');
  await writeFile(join(bin, 'claude'), SLOW_CLAUDE); await chmod(join(bin, 'claude'), 0o755);
  const child = spawn(process.execPath, ['apps/local-server/src/index.js'], { env: { ...process.env, HOME: home, USERPROFILE: home, PATH: `${bin}${delimiter}${process.env.PATH}`, ADE_PORT: '0', ADE_DATA_DIR: data, ADE_PTY_ENDPOINT: '', ADE_PTY_TOKEN: '', ADE_HUB_URL: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const line = await new Promise((resolve, reject) => { child.stdout.once('data', chunk => resolve(String(chunk))); child.once('exit', () => reject(new Error('server exited'))); });
  const [, origin, token] = /(http:\/\/127\.0\.0\.1:\d+)\/#token=(\w+)/.exec(line);
  const auth = await fetch(`${origin}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ token }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const api = async (action, body = {}) => {
    const response = await fetch(`${origin}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, action);
    return response.json();
  };
  const project = await api('project/open', { path: repo });
  const ask = extra => api('chat/commands', { projectId: project.id, agent: 'claude', ...extra });

  const full = ask({}).then(list => ({ list, at: Date.now() }));
  let settled = false; void full.then(() => { settled = true; });
  const quick = await ask({ quick: true });
  assert.equal(settled, false, 'quick answered before the CLI init did');
  assert.deepEqual(quick.map(item => item.name), ['quick-skill']);
  assert.equal(quick[0].description, 'A skill from a file');

  const { list } = await full;
  assert.deepEqual(list.map(item => item.name), ['compact', 'context', 'quick-skill']);
});
