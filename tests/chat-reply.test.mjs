import test from 'node:test';
import assert from 'node:assert/strict';
import { excerptOf, flatQuote, splitReply, withReply } from '../apps/web/src/chat-reply.ts';

test('a reply goes out as a quote before the words, and comes apart again', () => {
  assert.equal(withReply('첫 줄\n\n둘째 줄\n', '이건 빼줘'), '> 첫 줄\n>\n> 둘째 줄\n\n이건 빼줘');
  assert.deepEqual(splitReply(withReply('첫 줄\n\n둘째 줄', '이건 빼줘\n\n그리고')), { quote: '첫 줄\n\n둘째 줄', words: '이건 빼줘\n\n그리고' });
  assert.equal(flatQuote('첫 줄\n\n둘째 줄'), '첫 줄 둘째 줄');
});

test('words that only look like a quote stay as they were typed', () => {
  for (const text of ['그냥 말', '> 인용만', '> 인용\n바로 붙은 말', '>붙은 말\n\n뒤', '말\n\n> 뒤의 인용\n\n끝', '']) assert.deepEqual(splitReply(text), { quote: '', words: text }, text);
});

test('an answer is called by its first words, not by its marks, pictures or code', () => {
  assert.equal(excerptOf('**제목을 키웠습니다.** `h1`이 [style.css](a/b.css)에 있습니다.\n\n더'), '제목을 키웠습니다. h1이 style.css에 있습니다.');
  assert.equal(excerptOf('```ade-media\n{"type":"image"}\n```\n\n![그림](a.png)\n\n## 바뀐 점\n- 하나'), '바뀐 점');
  assert.equal(excerptOf('- 첫 항목\n- 둘째'), '첫 항목');
  assert.equal(excerptOf('```js\nconst a = 1;'), '');
  assert.equal(excerptOf('가'.repeat(300)).length, 160);
});
