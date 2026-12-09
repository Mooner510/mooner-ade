import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openChatSession } from '../apps/local-server/src/chat.js';

const until = async (predicate, message = 'chat did not settle', attempts = 500) => { for (let i = 0; i < attempts; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } assert.fail(message); };
const fake = fileURLToPath(new URL('./fixtures/fake-claude-control.mjs', import.meta.url));

// The fake CLI behind a wrapper that appends the arguments of every start to a file.
async function open(t, agent = 'claude') {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-chat-chrome-'));
  const log = path.join(directory, 'starts.jsonl'), wrapper = path.join(directory, 'wrapper.mjs');
  await writeFile(wrapper, `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nawait import(${JSON.stringify(pathToFileURL(fake).href)});\n`);
  const session = await openChatSession({ directory, id: 'chrome', cwd: directory, agent, executable: process.execPath, executableArgs: [wrapper], env: {}, defaults: {} });
  t.after(async () => { await session.close(); await rm(directory, { recursive: true, force: true }); });
  const starts = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { session, starts, directory };
}

test('Chrome is off by default, and turning it on adds --chrome to the next start of that chat', { timeout: 20_000 }, async t => {
  const { session, starts, directory } = await open(t);
  assert.equal(session.state().chrome, false);
  await session.send('hi'); await until(() => session.state().status === 'idle');
  assert.ok(!(await starts()).at(-1).includes('--chrome'));
  await session.setChrome(true);
  assert.equal(session.state().chrome, true);
  await session.send('again'); await until(() => session.state().status === 'idle');
  const started = await starts();
  assert.ok(started.at(-1).includes('--chrome'), 'the replaced child starts with --chrome');
  assert.equal(JSON.parse(await readFile(path.join(directory, 'chat/chrome/meta.json'), 'utf8')).chrome, true);
  await session.setChrome(false);
  assert.equal(session.state().chrome, false);
  await session.send('third'); await until(() => session.state().status === 'idle');
  assert.ok(!(await starts()).at(-1).includes('--chrome'));
  await assert.rejects(session.setChrome('yes'), { code: 'INVALID_INPUT' });
});

test('Chrome is for Claude chats only', async t => {
  const { session } = await open(t, 'codex');
  await assert.rejects(session.setChrome(true), { code: 'CHAT_UNSUPPORTED' });
  assert.equal(session.state().chrome, false);
});
