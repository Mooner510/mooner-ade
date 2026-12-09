import test from 'node:test';
import assert from 'node:assert/strict';
import { go, goResult, goTab, needOf, publishFacts, screenOf } from '../apps/web/src/orchestration/topic-nav.ts';

const topic = (id, more = {}) => ({ id, title: id, asks: 0, problems: 0, fresh: [], ...more });

test('내 차례: 질문(받은 카드와 묻는 줄 중 많은 쪽) + 문제 + 새 결과 + 멈춘 비용 규칙', () => {
  const topics = [topic('a', { asks: 1, fresh: [{}] }), topic('b', { problems: 2 }), topic('c')];
  // A result not checked yet is the user's to look at: it counts, as it did before PR #520 took it out.
  assert.equal(needOf(topics, 0, 0), 1 + 2 + 1);
  assert.equal(needOf(topics, 3, 0), 3 + 2 + 1);
  assert.equal(needOf(topics, 0, 1), 1 + 2 + 1 + 1);
  assert.equal(needOf([], 0, 0), 0);
});

test('화면은 오케스트레이터마다 따로: 처음은 전체 보기, 대주제는 탭 없이 열고 탭만 바꿀 수 있다', () => {
  assert.deepEqual(screenOf('o1'), { kind: 'all' });
  go('o1', { kind: 'topic', id: 't1' });
  assert.deepEqual(screenOf('o1'), { kind: 'topic', id: 't1' });
  assert.deepEqual(screenOf('o2'), { kind: 'all' });
  goTab('o1', 'tk');
  assert.deepEqual(screenOf('o1'), { kind: 'topic', id: 't1', tab: 'tk' });
  go('o1', { kind: 'eff' });
  goTab('o1', 'ov');
  assert.deepEqual(screenOf('o1'), { kind: 'eff' }, '대주제가 아닌 화면에서는 탭을 바꾸지 않는다');
  go('o1', { kind: 'proj' });
  assert.deepEqual(screenOf('o1'), { kind: 'proj' });
});


test('끝난 일의 알림을 누르면 그 대주제의 내 차례에서 그 결과가 펼쳐져 열리고, 이미 확인한 것은 결과물에서 열린다', () => {
  const done = { id: 'task-1' }, checked = { id: 'task-2' };
  const ui = topic('ui', { fresh: [done], subs: [{ key: 'task-1', task: done }, { key: 'task-2', task: checked }] });
  publishFacts('o-res', { topics: [ui], need: 1, effWarn: 0, eff: false });
  goResult('o-res', 'task-1');
  assert.deepEqual(screenOf('o-res'), { kind: 'topic', id: 'ui', tab: 'turn', focus: 'r:task-1' });
  goResult('o-res', 'task-2');
  assert.deepEqual(screenOf('o-res'), { kind: 'topic', id: 'ui', tab: 'rs', focus: 'res:task-2' });
  goResult('o-res', 'gone');
  assert.deepEqual(screenOf('o-res'), { kind: 'all' });
});
