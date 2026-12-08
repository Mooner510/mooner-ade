import test from 'node:test';
import assert from 'node:assert/strict';
import { askedAnswers } from '../apps/web/src/chat-model.ts';

const questions = [
  { question: '제작 시스템을 넣을까요?', options: [{ label: '포함 (권장)' }, { label: '축소해서 포함' }, { label: '불포함' }] },
  { question: '지역을 넣을까요?, 정말로', multiSelect: true, options: [{ label: '포함' }, { label: '포함 (권장)' }, { label: '농장, 숲' }] }
];

test('answers are matched back to the options of each question', () => {
  const text = 'Your questions have been answered: "제작 시스템을 넣을까요?"="포함 (권장)", "지역을 넣을까요?, 정말로"="포함, 농장, 숲, 내 의견". You can now continue with these answers in mind.';
  assert.deepEqual(askedAnswers(questions, text), [{ picked: [0], other: '' }, { picked: [0, 2], other: '내 의견' }]);
});

test('wording that matches no option is the person\'s own answer', () => {
  const text = 'Your questions have been answered: "제작 시스템을 넣을까요?"="그냥 알아서", "지역을 넣을까요?, 정말로"="포함 (권장)". You can now continue.';
  assert.deepEqual(askedAnswers(questions, text), [{ picked: [], other: '그냥 알아서' }, { picked: [1], other: '' }]);
});

test('text that is not an answer sentence is left alone', () => {
  assert.equal(askedAnswers(questions, 'User declined to answer questions'), null);
  assert.equal(askedAnswers([], 'x'), null);
});

test('the older sentence form ends the answers with a bare full stop', () => {
  const text = 'User has answered your questions: "제작 시스템을 넣을까요?"="불포함", "지역을 넣을까요?, 정말로"="농장, 숲".';
  assert.deepEqual(askedAnswers(questions, text), [{ picked: [2], other: '' }, { picked: [2], other: '' }]);
});
