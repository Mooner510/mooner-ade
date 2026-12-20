import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentExitMessage, hideIdleExitErrors, isIdleExitError } from '../apps/local-server/src/chat-exit.js';
import { chatFolder, openChatSession, seedChat } from '../apps/local-server/src/chat.js';

const OLD = agent => `${agent}가 종료되었습니다 (1). 설치와 로그인을 확인하세요.`;
const result = (seq, at) => ({ kind: 'result', seq, at });
const exit = (seq, at, message = OLD('claude')) => ({ kind: 'error', seq, at, message, recoverable: false });

test('the old idle-stop error right after a result, one idle wait later, is recognised', () => {
  assert.equal(isIdleExitError(exit(2, 600_200), result(1, 0), 'claude'), true);
  assert.equal(isIdleExitError(exit(2, 600_172), result(1, 0), 'claude'), true);
  assert.equal(isIdleExitError(exit(2, 1_800_300, OLD('cursor')), result(1, 0), 'cursor'), false, 'Cursor is retired: its old exit text is a real error');
});

test('a real error is never taken for it', () => {
  const prior = result(1, 0);
  assert.equal(isIdleExitError(exit(2, 5_000), prior, 'claude'), false, 'ended right after the turn, not by the idle wait');
  assert.equal(isIdleExitError(exit(2, 700_000), prior, 'claude'), false, 'a later gap than the idle wait');
  assert.equal(isIdleExitError(exit(2, 600_200, 'claude가 종료되었습니다 (2). 설치와 로그인을 확인하세요.'), prior, 'claude'), false, 'another exit code');
  assert.equal(isIdleExitError(exit(2, 600_200, 'claude가 종료되었습니다 (1).'), prior, 'claude'), false, 'the new wording is a real exit');
  assert.equal(isIdleExitError(exit(2, 600_200, 'claude가 종료되었습니다 (1): Not logged in'), prior, 'claude'), false, 'the CLI said something');
  assert.equal(isIdleExitError(exit(2, 600_200, OLD('codex')), prior, 'claude'), false, 'another agent');
  assert.equal(isIdleExitError(exit(2, 1_800_300, OLD('claude')), prior, 'claude'), false, 'Claude does not wait 30 minutes');
  assert.equal(isIdleExitError(exit(2, 600_200), { kind: 'user', seq: 1, at: 0 }, 'claude'), false, 'a turn was open (a message came last)');
  assert.equal(isIdleExitError(exit(2, 600_200), { kind: 'title', seq: 1, at: 0 }, 'claude'), false, 'not straight after a result');
  assert.equal(isIdleExitError(exit(2, 600_200), undefined, 'claude'), false, 'nothing before it');
  assert.equal(isIdleExitError({ ...exit(2, 600_200), at: undefined }, prior, 'claude'), false, 'no time to compare');
  assert.equal(isIdleExitError({ kind: 'note', seq: 2, at: 600_200, message: OLD('claude') }, prior, 'claude'), false, 'not an error event');
});

test('hideIdleExitErrors drops only the false ones and returns the same list when none match', () => {
  const real = exit(5, 9_000, 'claude 연결이 끊겼습니다 (1). 세션 복구를 시도하거나 다시 보내세요.');
  const list = [{ kind: 'user', seq: 1, at: 0 }, result(2, 100), exit(3, 600_300), { kind: 'user', seq: 4, at: 700_000 }, real];
  assert.deepEqual(hideIdleExitErrors(list, 'claude').map(event => event.seq), [1, 2, 4, 5]);
  const untouched = [list[0], list[1], real];
  assert.equal(hideIdleExitErrors(untouched, 'claude'), untouched);
  assert.equal(list.length, 5, 'the input is not changed');
});

test('the exit message shows the CLI stderr, or only the fact when nothing was running and it said nothing', () => {
  assert.equal(agentExitMessage({ agent: 'claude', code: 1, signal: null, stderr: '', wasTurn: false }), 'claude가 종료되었습니다 (1).');
  assert.equal(agentExitMessage({ agent: 'claude', code: 1, signal: null, stderr: ' \n\n', wasTurn: false }), 'claude가 종료되었습니다 (1).');
  assert.equal(agentExitMessage({ agent: 'claude', code: 1, signal: null, stderr: '', wasTurn: true }), 'claude가 종료되었습니다 (1). 설치와 로그인을 확인하세요.');
  assert.equal(agentExitMessage({ agent: 'codex', code: null, signal: 'SIGKILL', stderr: '', wasTurn: false }), 'codex가 종료되었습니다 (SIGKILL).');
  assert.equal(agentExitMessage({ agent: 'claude', code: 1, signal: null, stderr: 'a\nb\n\u001b[31mNot logged in\u001b[0m\nrun login\n', wasTurn: false }), 'claude가 종료되었습니다 (1): b Not logged in run login');
  const long = agentExitMessage({ agent: 'claude', code: 2, signal: null, stderr: 'x'.repeat(5000), wasTurn: true });
  assert.ok(long.length < 500 && !long.includes('설치와 로그인'));
});

test('a chat opened from a log with the old idle-stop error does not show it, and the log keeps it', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ade-idle-hide-'));
  const opened = [];
  t.after(async () => { for (const session of opened) await session.close(); await rm(directory, { recursive: true, force: true }); });
  const events = [
    { kind: 'user', text: 'hi', seq: 1, at: 1_000 },
    { kind: 'result', subtype: 'success', seq: 2, at: 2_000 },
    exit(3, 602_200),
  ];
  await seedChat({ directory, id: 'old', events, meta: { agent: 'claude', cwd: directory, addDirs: [] } });
  const session = await openChatSession({ directory, id: 'old', cwd: directory, executable: process.execPath, onEvent() {} });
  opened.push(session);
  assert.equal(session.state().error ?? null, null);
  assert.deepEqual(session.replay(0).events.map(event => event.kind), ['user', 'result']);
  const onDisk = (await readFile(path.join(chatFolder(directory, 'old'), 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(onDisk.length, 3, 'the stored log is not changed');

  await seedChat({ directory, id: 'real', events: [events[0], events[1], exit(3, 12_000)], meta: { agent: 'claude', cwd: directory, addDirs: [] } });
  const real = await openChatSession({ directory, id: 'real', cwd: directory, executable: process.execPath, onEvent() {} });
  opened.push(real);
  assert.deepEqual(real.replay(0).events.map(event => event.kind), ['user', 'result', 'error'], 'an exit not one idle wait after the result stays');
  assert.match(real.state().error, /종료되었습니다/);
});
