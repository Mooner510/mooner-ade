import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_TITLES, foldTitles, resolveChatTitle } from '../apps/local-server/src/chat-title.js';
import { resolveChatTitle as resolveUi, cleanChatTitle } from '../apps/web/src/chat-model.ts';

test('chat titles prefer rename, then AI, then agent, then the first non-slash prompt', () => {
  const users = [{ kind: 'user', text: '/model opus' }, { kind: 'user', text: '첫 질문' }];
  assert.equal(resolveChatTitle({}, users), '첫 질문');
  assert.equal(resolveChatTitle({ ai: 'AI 제목' }, users), 'AI 제목');
  assert.equal(resolveChatTitle({ custom: '직접 이름', ai: 'AI 제목' }, users), '직접 이름');
  assert.equal(resolveChatTitle({ agent: 'Codex 이름', ai: 'AI 제목' }, users), 'AI 제목');
  assert.equal(resolveChatTitle({ agent: 'Cursor 이름' }, users), 'Cursor 이름');
  assert.equal(cleanChatTitle('<pasted_content> 붙여넣기 </pasted_content>'), '붙여넣기');
  assert.equal(resolveUi({ custom: 'UI' }, [{ kind: 'user', text: 'prompt' }]), 'UI');
});

test('a chat started by another agent is named after what it was asked, not the bus header', () => {
  const text = '[ADE agent bus] Message from claude chat "x"\nADE verified: permission mode default\n---\nCreate notes.txt with a hello line.';
  const batch = `${text}\n\n=====\n\n[ADE agent bus] Message from codex\n---\nsecond`;
  for (const resolve of [resolveChatTitle, resolveUi]) {
    assert.equal(resolve({}, [{ kind: 'user', text }]), 'Create notes.txt with a hello line.');
    assert.equal(resolve({}, [{ kind: 'user', text: batch }]), 'Create notes.txt with a hello line.');
  }
});

test('the first prompt that names a chat skips commands and the job notices older logs kept as user messages', () => {
  const titles = ['/model opus', '<task-notification>\n<task-id>a1</task-id>\n</task-notification>', '첫 질문', '다음 질문'].reduce((all, text) => foldTitles(all, { kind: 'user', text }), NO_TITLES);
  assert.equal(resolveChatTitle(titles), '첫 질문');
});
