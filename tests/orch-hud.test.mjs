// The orchestration screen's conversation stream (apps/web/src/orchestration/hud.ts): an answer the user has not seen never goes; a seen one holds 5 s,
// fades over 3 s and is gone; pointing at it holds it again; more words after it was seen make it unseen again; the user's last exchange comes from the thread.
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
  assert.equal(HUD_HOLD_MS, 9000);
  assert.equal(HUD_FADE_MS, 4500);
  const said = { key: 'u1', mine: '로그인 고쳐 줘', answer: '' };
  let item = hudNext(null, said, true);
  assert.deepEqual(hudView(item, 0), { phase: 'live', opacity: 1, until: null });
  item = hudNext(item, { ...said, answer: '맡길게요' }, true);
  assert.equal(item.done, false);
  item = hudNext(item, { ...said, answer: '맡길게요' }, false);
  assert.equal(item.done, true);
  // Done but not seen: it never starts to go, however long it waits.
  assert.equal(hudView(item, 10 ** 9).phase, 'live');
  // Seen at 1000: holds until 10000, fades until 14500, then gone.
  item = hudSeen(item, 1000);
  assert.deepEqual(hudView(item, 1000), { phase: 'hold', opacity: 1, until: 10000 });
  assert.equal(hudView(item, 9999).phase, 'hold');
  const half = hudView(item, 12250);
  assert.equal(half.phase, 'fade');
  assert.equal(half.opacity, 0.5);
  assert.equal(half.until, 14500);
  assert.deepEqual(hudView(item, 14500), { phase: 'gone', opacity: 0, until: null });
  // A later look does not push it out; pointing at it holds it, and leaving starts the hold again.
  assert.equal(hudSeen(item, 12250), item);
  assert.equal(hudView(item, 8000, true).phase, 'live');
  const left = hudLeft(item, 8000);
  assert.deepEqual(hudView(left, 8000), { phase: 'hold', opacity: 1, until: 17000 });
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
  // A message another orchestrator sent over the agent bus is an exchange of its own (the user reads this stream, not the conversation).
  const bus = ['[ADE agent bus] Message from "아카이브" (claude), chat id 3d71abd4.', 'Another AI agent sent this.', '---', '표준 방법이 나오면 다시 알리겠습니다.'].join('\n');
  assert.deepEqual(hudSaid([user('u1', '첫 말'), said('a1', '답'), user('u2', bus), said('a2', '아카이브 쪽 답을 받아 두었어요')]),
    { key: 'u2', mine: '「아카이브」의 메시지: 표준 방법이 나오면 다시 알리겠습니다.', answer: '아카이브 쪽 답을 받아 두었어요' });
});

test('a click outside a finished answer puts it away at once, seen or not; a running answer stays; more words bring it back', async t => {
  const { hudNext, hudView, hudDismiss, HUD_DISMISS_MS } = await load(t);
  const running = hudNext(null, { key: 'u1', mine: '고쳐 줘', answer: '보는 중' }, true);
  assert.equal(hudDismiss(running, 1000), running, 'not finished yet: it stays');
  const done = hudNext(running, { key: 'u1', mine: '고쳐 줘', answer: '맡겼어요' }, false);
  assert.equal(hudView(done, 1000).phase, 'live', 'unseen: it waits');
  const away = hudDismiss(done, 1000);
  assert.equal(away.seenAt, 1000);
  assert.equal(hudView(away, 1000 + HUD_DISMISS_MS / 2, true).phase, 'fade', 'a pointer on it does not keep it');
  assert.equal(hudView(away, 1000 + HUD_DISMISS_MS).phase, 'gone');
  assert.equal(hudDismiss(away, 5000), away, 'once is enough');
  const more = hudNext(away, { key: 'u1', mine: '고쳐 줘', answer: '맡겼어요. 하나 더' }, false);
  assert.equal(more.dismissedAt, null);
  assert.equal(hudView(more, 9000).phase, 'live');
});

test('the conversation column width stays between its limits and leaves the board room', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-orch-talk-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'talk.cjs');
  await build({ entryPoints: [fileURLToPath(new URL('../apps/web/src/orchestration/talk-width.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error' });
  const { clampTalkWidth, TALK_MIN, TALK_MAX, BOARD_MIN } = require(outfile);
  assert.equal(clampTalkWidth(100, 1400), TALK_MIN);
  assert.equal(clampTalkWidth(5000, 3000), TALK_MAX);
  assert.equal(clampTalkWidth(900, 1000), 1000 - BOARD_MIN);
  assert.equal(clampTalkWidth(500, 0), 500);
  assert.equal(clampTalkWidth(NaN, 1400), 440);
});
