import { test } from 'node:test';
import assert from 'node:assert/strict';
import { josa } from '../apps/local-server/src/scheduler/josa.js';

// Messages name things ("스크립트", a step "build", a field "이름") and the particle must fit the last sound.
test('the particle fits the word\'s last sound, quotes and digits included', () => {
  const join = (word, pair) => word + josa(word, pair);
  assert.equal(join('스크립트', '을/를'), '스크립트를');
  assert.equal(join('이름', '을/를'), '이름을');
  assert.equal(join('작업 폴더', '은/는'), '작업 폴더는');
  assert.equal(join('제한 시간', '이/가'), '제한 시간이');
  assert.equal(join('"build"', '을/를'), '"build"를');
  assert.equal(join('3', '은/는'), '3은');
  assert.equal(join('2', '은/는'), '2는');
  assert.equal(join('서울', '으로/로'), '서울로');
  assert.equal(join('집', '으로/로'), '집으로');
  assert.equal(join('', '을/를'), '를');
});
