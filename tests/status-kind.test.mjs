import test from 'node:test';
import assert from 'node:assert/strict';
import { statusKind } from '../apps/web/src/scheduler/status-kind.ts';

// The DB that came with the scheduler (신규, 변경, 대기, 진행 중, 완료, 내 일 아님) had every open status "mine": one shape, four colours.
test('the statuses of one DB get shapes that tell them apart', () => {
  const brief = [{ id: 'new', name: '신규', mine: true }, { id: 'changed', name: '변경', mine: true }, { id: 'open', name: '대기', mine: true }, { id: 'in_progress', name: '진행 중', mine: true }, { id: 'done', name: '완료', done: true }, { id: 'notmine', name: '내 일 아님', done: true }];
  assert.deepEqual(brief.map(statusKind), ['new', 'changed', 'clock', 'half', 'check', 'cancel']);
  assert.equal(new Set(brief.map(statusKind)).size, brief.length);
});

test('the mine template reads by its words, the more specific word first', () => {
  const kinds = Object.fromEntries([['unknown', '아직 모름'], ['soon', '곧 하게 됨'], ['todo', '해야 하는 일'], ['doing', '진행 중'], ['waiting', '확인 중'], ['fix', '조치 필요'], ['check', '확인 필요']].map(([id, name]) => [id, statusKind({ id, name, mine: id === 'todo' || id === 'fix' || id === 'check' })]));
  assert.deepEqual(kinds, { unknown: 'dashed', soon: 'quarter', todo: 'empty', doing: 'half', waiting: 'clock', fix: 'alert', check: 'threeQuarter' });
});

test('an unknown word falls back to the flags: mine is under way, the rest is open', () => {
  assert.equal(statusKind({ id: 'x', name: '기타', mine: true }), 'half');
  assert.equal(statusKind({ id: 'y', name: '기타' }), 'empty');
  assert.equal(statusKind({ id: 'z', name: '끝', done: true }), 'check');
});
