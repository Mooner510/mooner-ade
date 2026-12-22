// The lists a plugin's panels read (API v7 `read`): only the named fields, never what a chat says, and a change is told once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadWatch, NotedMap, readChats, readProjects } from '../apps/local-server/src/plugin-read.js';
import { pluginApi } from '../apps/plugin-api/active.js';

const chat = (agent, state, role = '') => ({ agent, cwd: '/w/a', role: () => role, state: () => state, lastUserInstruction: () => '비밀 지시' });
const projects = () => new Map([
  ['p1', { id: 'p1', root: '/w/a', chats: new Map([['c1', chat('claude', { status: 'working', chatTitle: '제목', pending: [{ input: '비밀 질문' }], account: { hint: '비밀' } })], ['r1', chat('claude', { status: 'idle' }, 'runner')]]) }],
  ['home', { id: 'home', root: '/x', internal: true, chats: new Map([['o', chat('claude', { status: 'idle' })]]) }],
  ['h', { id: 'h', root: '/y', headless: true, chats: new Map([['s', chat('codex', { status: 'idle' })]]) }]
]);

test('chats: the named fields of the chats of open projects, without runners and hidden projects', () => {
  const list = readChats(projects());
  assert.deepEqual(list, [{ id: 'c1', projectId: 'p1', title: '제목', agent: 'claude', status: 'working', cwd: '/w/a' }]);
  assert.ok(!JSON.stringify(list).includes('비밀'));
});

test('projects: the recent ones, whether each is open, and an open one not in the list', () => {
  assert.deepEqual(readProjects(projects(), [{ id: 'p2', root: '/w/b', openedAt: 5, pinned: true, extra: 1 }, null]), [
    { id: 'p2', name: 'b', root: '/w/b', open: false, pinned: true, openedAt: 5 },
    { id: 'p1', name: 'a', root: '/w/a', open: true, pinned: false, openedAt: null }]);
  assert.equal(readProjects(projects(), null).length, 1);
});

test('a change is told once per wait, only when the list differs and a plugin wants it', async () => {
  const told = []; let list = [1], on = true;
  const watch = createReadWatch({ wanted: () => on, read: () => list, tell: kind => told.push(kind), wait: 10 }), rest = () => new Promise(resolve => setTimeout(resolve, 40));
  watch.touch('chats'); watch.touch('chats'); await rest();
  watch.touch('chats'); await rest();
  assert.deepEqual(told, ['chats']);
  list = [1, 2]; watch.touch('chats'); await rest();
  on = false; list = []; watch.touch('chats'); await rest();
  assert.equal(told.length, 2);
  let notes = 0; const map = new NotedMap(() => { notes += 1; });
  map.set('a', 1).set('a', 1); map.delete('b'); map.delete('a');
  assert.deepEqual([notes, map.size], [2, 0]);
});

test('v7 `read`: only known lists, only with panels', () => {
  const { host } = pluginApi.get(7), id = { id: 'desk', name: '작업판', version: '0.1.0', apiVersion: 7 }, ui = { panels: [{ id: 'a', name: 'A', entry: 'ui/a.js' }] };
  assert.deepEqual(host.validManifest({ ui, read: ['chats', 'chats', 'projects'] }, id).read, ['chats', 'projects']);
  for (const read of [[], 'chats', ['files'], [1]]) assert.throws(() => host.validManifest({ ui, read }, id), undefined, JSON.stringify(read));
  assert.throws(() => host.validManifest({ main: 'host.js', read: ['chats'] }, id));
});
