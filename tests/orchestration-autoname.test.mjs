// An orchestrator on its default name is named after the first message; any other name is left alone (docs/ORCHESTRATOR.md, "이름 자동 설정").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOrchStore } from '../apps/local-server/src/orchestration/store.js';
import { createAutoName, shortName } from '../apps/local-server/src/orchestration/autoname.js';

test('shortName cuts to about 20 characters on a word and skips commands', () => {
  assert.equal(shortName('로그인 화면 고치기'), '로그인 화면 고치기');
  assert.equal(shortName('  # fix the login screen layout and the button colors  '), 'fix the login…');
  assert.equal(shortName('/clear'), '');
  assert.equal(shortName(''), '');
});

test('only a default name is replaced, once', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'autoname-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = createOrchStore({ root }); let changed = 0;
  const auto = createAutoName({ store, host: { changed: () => { changed++; } } });
  const plain = await store.create({}), mine = await store.create({ title: '내가 지은 이름' });
  await auto.touch(plain.id, { chatTitle: '' }); assert.equal((await store.get(plain.id)).title, plain.title, 'no message yet');
  await auto.touch(plain.id, { chatTitle: '결제 모듈에 환불 기능을 추가하고 테스트도 작성해 줘' });
  const named = (await store.get(plain.id)).title; assert.ok(named.length <= 21 && !/^오케스트레이터/.test(named));
  await auto.touch(plain.id, { chatTitle: '다른 이야기' }); assert.equal((await store.get(plain.id)).title, named, 'an automatic name is not replaced again');
  await auto.touch(mine.id, { chatTitle: '아무 말' }); assert.equal((await store.get(mine.id)).title, '내가 지은 이름');
  assert.equal(changed, 1);
});
