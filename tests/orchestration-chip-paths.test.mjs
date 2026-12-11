import test from 'node:test';
import assert from 'node:assert/strict';
import { chipPaths } from '../apps/web/src/orchestration/chip-paths.ts';

const f = path => `[[file:${path}]]`;
const raw = String.raw;

test('a path in backticks becomes a file chip: relative, absolute, Windows', () => {
  assert.equal(chipPaths('열기: `designs/lobby-board.html`'), `열기: ${f('designs/lobby-board.html')}`);
  assert.equal(chipPaths('`src/app.ts:42`'), f('src/app.ts:42'));
  assert.equal(chipPaths('`/home/a/designs/x.html`'), f('/home/a/designs/x.html'));
  assert.equal(chipPaths(raw`${'`'}C:\Users\a\designs\x.html${'`'}`), f(raw`C:\Users\a\designs\x.html`));
  assert.equal(chipPaths('`C:/Users/a/x.html`'), f('C:/Users/a/x.html'));
  assert.equal(chipPaths('`pnpm test`'), '`pnpm test`', 'a command stays code');
  assert.equal(chipPaths('`word`'), '`word`');
});

test('a bare path in a sentence becomes a chip, a word that only looks like one does not', () => {
  assert.equal(chipPaths('결과는 designs/lobby-board.html 에 있어요'), `결과는 ${f('designs/lobby-board.html')} 에 있어요`);
  assert.equal(chipPaths('designs/lobby-board.html을 열면'), `${f('designs/lobby-board.html')}을 열면`);
  assert.equal(chipPaths('파일 lobby-board.html 확인'), `파일 ${f('lobby-board.html')} 확인`);
  assert.equal(chipPaths(raw`(C:\work\a\index.html)`), `(${f(raw`C:\work\a\index.html`)})`);
  assert.equal(chipPaths('see ./out/a.png.'), `see ${f('./out/a.png')}.`);
  assert.equal(chipPaths('src/app.ts:42 에서'), `${f('src/app.ts:42')} 에서`);
  for (const text of ['Node.js 와 Next.js', 'e.g. this', 'v1.2.3 버전', 'example.com 에서', '3.5 배', 'foo.bar']) assert.equal(chipPaths(text), text, text);
});

test('code fences, links, pictures, addresses and chips are left alone', () => {
  for (const text of [
    '```sh\npnpm test\n```',
    '```\ndesigns/a.html --flag\n```',
    '[열기](designs/a.html)',
    '![shot](shots/a.png)',
    'https://example.com/a/b.html 을 보세요',
    'http://localhost:3000/designs/a.html',
    '[[file:designs/a.html]]',
    '`designs/a.html --flag`'
  ]) assert.equal(chipPaths(text), text, text);
});

test('a fence holding only paths becomes a list of chips', () => {
  assert.equal(chipPaths('```\ndesigns/lobby-board.html\n```'), f('designs/lobby-board.html'));
  assert.equal(chipPaths('열기:\n```text\nsrc/a.ts:3\ndocs/b.md\n```'), `열기:\n${f('src/a.ts:3')}\n\n${f('docs/b.md')}`);
});
