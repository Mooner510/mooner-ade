// The orchestration screen's conversation stream (apps/web/src/orchestration/hud.ts): an answer the user has not seen never goes; a seen one holds 5 s,
// fades over 10 s and is gone; pointing at it holds it again; more words after it was seen make it unseen again; the user's last exchange comes from the thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function load(t) {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-orch-hud-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'hud.cjs');
  await build({ stdin: { contents: `export * from './orchestration/hud'; export { hudSaid } from './chat-last';`, loader: 'ts', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) }, bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error' });
  return require(outfile);
}

test('an unseen answer stays; a seen one holds, fades and goes', async t => {
  const { hudView, hudNext, hudSeen, hudLeft, HUD_HOLD_MS, HUD_FADE_MS } = await load(t);
  assert.equal(HUD_HOLD_MS, 5000);
  assert.equal(HUD_FADE_MS, 10000);
  const said = { key: 'u1', mine: '로그인 고쳐 줘', answer: '' };
  let item = hudNext(null, said, true);
  assert.deepEqual(hudView(item, 0), { phase: 'live', opacity: 1, until: null });
  item = hudNext(item, { ...said, answer: '맡길게요' }, true);
  assert.equal(item.done, false);
  item = hudNext(item, { ...said, answer: '맡길게요' }, false);
  assert.equal(item.done, true);
  // Done but not seen: it never starts to go, however long it waits.
  assert.equal(hudView(item, 10 ** 9).phase, 'live');
  // Seen at 1000: holds until 6000, fades until 16000, then gone.
  item = hudSeen(item, 1000);
  assert.deepEqual(hudView(item, 1000), { phase: 'hold', opacity: 1, until: 6000 });
  assert.equal(hudView(item, 5999).phase, 'hold');
  const half = hudView(item, 11000);
  assert.equal(half.phase, 'fade');
  assert.equal(half.opacity, 0.5);
  assert.equal(half.until, 16000);
  assert.deepEqual(hudView(item, 16000), { phase: 'gone', opacity: 0, until: null });
  // A later look does not push it out; pointing at it holds it, and leaving starts the hold again.
  assert.equal(hudSeen(item, 9000), item);
  assert.equal(hudView(item, 12000, true).phase, 'live');
  const left = hudLeft(item, 12000);
  assert.deepEqual(hudView(left, 12000), { phase: 'hold', opacity: 1, until: 17000 });
  // Unseen, leaving does nothing.
  const fresh = hudNext(null, { key: 'u2', mine: 'a', answer: 'b' }, false);
  assert.equal(hudLeft(fresh, 5), fresh);
  // Not finished yet: seeing it does not count.
  const running = hudNext(null, { key: 'u3', mine: 'a', answer: 'b' }, true);
  assert.equal(hudSeen(running, 5), running);
});

test('the same message keeps its state; more words or a new message start again', async t => {
  const { hudNext, hudSeen } = await load(t);
  const seen = hudSeen(hudNext(null, { key: 'u1', mine: 'm', answer: '답' }, false), 100);
  assert.equal(hudNext(seen, { key: 'u1', mine: 'm', answer: '답' }, false), seen);
  const more = hudNext(seen, { key: 'u1', mine: 'm', answer: '답 더' }, false);
  assert.equal(more.seenAt, null);
  const again = hudNext(seen, { key: 'u1', mine: 'm', answer: '답' }, true);
  assert.equal(again.done, false);
  assert.equal(again.seenAt, null);
  const next = hudNext(seen, { key: 'u2', mine: '새 말', answer: '' }, true);
  assert.deepEqual(next, { key: 'u2', mine: '새 말', answer: '', done: false, seenAt: null, heldAt: null });
  assert.equal(hudNext(seen, null, false), null);
});

test('the exchange is the user\'s last own message and the main agent\'s text after it', async t => {
  const { hudSaid } = await load(t);
  const user = (key, text) => ({ key, kind: 'user', text, images: 0 }), said = (key, text, sub = false) => ({ key, kind: 'assistant', id: key, sub, blocks: [{ type: 'text', text }] });
  const tool = key => ({ key, kind: 'assistant', id: key, sub: false, blocks: [{ type: 'tool_use', id: key, name: 'runner_start', input: {} }] });
  assert.equal(hudSaid([]), null);
  assert.deepEqual(hudSaid([said('a0', '앞'), user('u1', '  로그인 고쳐 줘\n'), tool('t1'), said('a1', '맡길게요'), said('s1', '러너 말', true), said('a2', '**두 곳**에 나눴어요')]),
    { key: 'u1', mine: '로그인 고쳐 줘', answer: '맡길게요\n\n**두 곳**에 나눴어요' });
  // A slash command or another agent's message is not the user's own words.
  assert.deepEqual(hudSaid([user('u1', '첫 말'), said('a1', '답'), user('u2', '/compact')]), { key: 'u1', mine: '첫 말', answer: '답' });
});
