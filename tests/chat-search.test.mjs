import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliProjectFolder } from '../apps/local-server/src/cli-sessions.js';
import { searchChats, searchSnippet } from '../apps/local-server/src/chat-search.js';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';

test('conversations are searched by what was said in them', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ade-chat-search-')), directory = join(root, 'data'), config = join(root, 'claude'), cwd = join(root, 'project');
  t.after(() => rm(root, { recursive: true, force: true }));
  const chat = async (id, events, meta = {}, at = 1000) => {
    const folder = join(directory, 'chat', id); await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'events.jsonl'), lines(events)); await writeFile(join(folder, 'meta.json'), JSON.stringify({ sessionId: `s-${id}`, title: `제목 ${id}`, ...meta }));
    await utimes(join(folder, 'meta.json'), at, at);
  };
  await chat('one', [{ kind: 'user', text: '로그인 화면의 "토큰 만료"를 고쳐줘' }, { kind: 'message', role: 'assistant', blocks: [{ type: 'thinking', text: '비밀 생각' }, { type: 'text', text: 'Refresh Token을 다시\n받게 했습니다' }] }], {}, 3000);
  await chat('two', [{ kind: 'user', text: '다른 일' }, { kind: 'tool_result', toolUseId: 'x', content: 'refresh token' }, { kind: 'message', parentToolUseId: 'p', blocks: [{ type: 'text', text: 'refresh token' }] }], {}, 2000);
  await chat('codex', [{ kind: 'user', text: 'refresh token' }], { agent: 'codex' });
  await chat('big', [{ kind: 'user', text: 'x'.repeat(5 * 1024 * 1024) }, { kind: 'user', text: '가'.repeat(2 * 1024 * 1024) + ' 끝에 있는 refresh token 이야기' }], {}, 1000);
  const folder = cliProjectFolder(config, cwd); await mkdir(folder, { recursive: true });
  const said = text => lines([{ type: 'user', message: { role: 'user', content: text }, uuid: 'u' }]);
  await writeFile(join(folder, `${A}.jsonl`), said('CLI에서 refresh token 물어봄'));
  await writeFile(join(folder, `${B}.jsonl`), said('refresh token')); await chat('linked', [{ kind: 'user', text: '없음' }], { sessionId: B }, 500);
  const search = (query, extra = {}) => searchChats({ directory, agent: 'claude', query, cwd, configDirs: [config, config], ...extra });

  const found = await search('REFRESH  token');
  assert.deepEqual(found.results.map(item => item.id ?? item.sessionId), [A, 'one', 'big'], 'newest first; tools, subagents, other agents and copies of a listed chat are left out');
  assert.equal(found.partial, false);
  assert.deepEqual([found.results[1].by, found.results[1].snippet], ['agent', 'Refresh Token을 다시 받게 했습니다']);
  assert.ok(found.results[2].snippet.startsWith('…') && found.results[2].snippet.includes('refresh token 이야기'));
  assert.deepEqual((await search('"토큰 만료"')).results.map(item => [item.id, item.by]), [['one', 'user']], 'quotes are matched as typed');
  assert.deepEqual((await search('비밀 생각')).results, []);
  assert.deepEqual((await search('refresh token', { exclude: 'one' })).results.map(item => item.id ?? item.sessionId), [A, 'big']);
  assert.deepEqual((await search('a')).results, [], 'one letter would match everything');
  assert.equal((await search('refresh token', { budgetMs: -1 })).partial, true, 'says when it ran out of time');
  assert.equal((await search('토큰 만료'.normalize('NFD'))).results.length, 1);
  await assert.rejects(search('x'.repeat(201)), error => error.code === 'INVALID_INPUT');
});

test('a snippet keeps the words around the hit on one line', () => {
  assert.equal(searchSnippet('짧은 글', '짧은'), '짧은 글');
  assert.equal(searchSnippet('a'.repeat(100) + ' 핵심\n단어 ' + 'b'.repeat(300), '핵심 단어', 3, 5), '…aa 핵심 단어 bbbb…');
  assert.equal(searchSnippet('[[file:/a/b.ts:3]]을 고쳤습니다', '고쳤'), '/a/b.ts:3을 고쳤습니다');
  assert.equal(searchSnippet('없음', '있음'), null);
});
