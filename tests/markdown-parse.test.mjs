import test from 'node:test';
import assert from 'node:assert/strict';
import { holdBack, INLINE, parse, stableSplit, tableSpans } from '../apps/web/src/markdown-parse.ts';
import { fileHref, fileRef } from '../apps/web/src/file-ref.ts';
import { COMPARE_LANG, MEDIA_LANG, markdownMedia, parseChatCompare, parseChatMedia } from '../apps/web/src/chat-media.ts';
import { swatchColor } from '../apps/web/src/color-chip.ts';

test('a single newline inside a paragraph is kept as a line break', () => {
  assert.deepEqual(parse('첫 줄\n둘째 줄\n\n새 문단'), [{ t: 'p', text: '첫 줄\n둘째 줄' }, { t: 'p', text: '새 문단' }]);
  assert.deepEqual(parse('> a\n> b'), [{ t: 'quote', text: 'a\nb' }]);
});

test('streaming text is cut at the last blank line outside a code fence', () => {
  assert.deepEqual(stableSplit('one\n\ntwo'), ['one', 'two']);
  assert.deepEqual(stableSplit('no break yet'), ['', 'no break yet']);
  assert.deepEqual(stableSplit('intro\n\n```js\na\n\nb'), ['intro', '```js\na\n\nb'], 'a blank line inside an open fence is not a cut');
  const [head, tail] = stableSplit('p1\n\n- a\n- b\n\nlast line');
  assert.deepEqual([...parse(head), ...parse(tail)], parse('p1\n\n- a\n- b\n\nlast line'), 'head + tail parse like the whole');
});

test('a line that could still change shape waits until it ends', () => {
  assert.equal(holdBack('done line\n1'), 'done line', 'a bare "1" may become a list item');
  assert.equal(holdBack('done line\n1. item in progress'), 'done line\n1. item in progress', 'a list item already is one');
  assert.equal(holdBack('text\n#'), 'text');
  assert.equal(holdBack('text\n# Title so'), 'text\n# Title so');
  assert.equal(holdBack('text\n```py'), 'text', 'a fence line waits for its language');
  assert.equal(holdBack('| a | b |\n'), '', 'a table head waits for its |---| row');
  assert.equal(holdBack('| a | b |\n|---|---|\n| 1 | 2'), '| a | b |\n|---|---|', 'a half row waits, the table stays');
  assert.equal(holdBack('plain words'), 'plain words');
});

const spans = text => [...text.matchAll(INLINE)].map(match => match[0]);

test('color chips preserve explicit labels and wait for both closing brackets', () => {
  const chip = '[[c: Color(1f,0,0) ]]';
  const [match] = 'plain #123 and 0xFF, then '.concat(chip).matchAll(INLINE);
  assert.equal(match[9], ' Color(1f,0,0) ');
  assert.deepEqual(spans('#123 0xFF [[color:red]]'), []);
  assert.deepEqual(spans('[[c:red]] [[c:invalid]]'), ['[[c:red]]', '[[c:invalid]]']);
  for (let i = 2; i < chip.length; i++) assert.equal(holdBack('a ' + chip.slice(0, i)), 'a ');
  assert.equal(holdBack('a ' + chip), 'a ' + chip);
  const literal = '\x60' + chip + '\x60';
  assert.equal([...literal.matchAll(INLINE)][0][1], literal);
  const code = '\x60\x60\x60txt\n[[c:#ff';
  assert.equal(holdBack(code), code);
  assert.equal(parse(code)[0].code, '[[c:#ff');
  assert.equal(holdBack('example \x60[[c:#ff'), 'example \x60[[c:#ff');
});

test('native color literals convert without mixing alpha-first and alpha-last formats', () => {
  const fixtures = [
    [' Color(1f, 0, 0) ', 'rgb(255 0 0 / 1)'],
    ['new Color(.5F,0,1e0f,.25)', 'rgb(127.5 0 255 / 0.25)'],
    ['new Color32(252, 8, 99, 255)', 'rgb(252 8 99 / 1)'],
    ['0x80336699', '#33669980'],
    ['Color(0x80336699)', '#33669980'],
  ];
  for (const [input, color] of fixtures) assert.equal(swatchColor(input), color, input);
  for (const invalid of ['Color(1,,0)', 'Color(2,0,0)', 'Color32(255,0,0)', 'Color(1,0,0,Infinity)', '0xFF', '빨강']) {
    assert.equal(swatchColor(invalid), undefined, invalid);
  }
});

test('double underscores only make bold at a word edge, so identifiers stay plain', () => {
  assert.deepEqual(spans('mcp__mooner__status'), [], 'a tool name is not bold');
  assert.deepEqual(spans('snake_case_name and a__b__c'), [], 'underscores inside words stay plain');
  assert.deepEqual(spans('a __bold__ word'), ['__bold__']);
  assert.deepEqual(spans('__bold__ at the start, (__bold__) in parentheses'), ['__bold__', '__bold__']);
  assert.deepEqual(spans('_it_ and **strong** and `code`'), ['_it_', '**strong**', '`code`']);
});

test('ordered list items keep the number they were written with', () => {
  const nums = text => parse(text).filter(node => node.t === 'list').flatMap(list => list.items.map(item => item.num));
  assert.deepEqual(nums('5. 내용\n내용이 있음\n\n6. 내용이 있음\n내용'), [5, 6]);
  assert.deepEqual(nums('3. a\n4. b\n\n본문\n\n6. c\n7. d\n\n본문\n\n9. e\n11. f'), [3, 4, 6, 7, 9, 11]);
  assert.deepEqual(nums('- a\n- b'), [undefined, undefined]);
});

test('a code fence is `open` only while its closing fence has not arrived', () => {
  assert.deepEqual(parse('```ade-ui\n<b>x</b>\n```'), [{ t: 'code', lang: 'ade-ui', code: '<b>x</b>' }]);
  assert.deepEqual(parse('```ade-ui\n<b>x'), [{ t: 'code', lang: 'ade-ui', code: '<b>x', open: true }]);
  assert.deepEqual(parse('```ade-ui'), [{ t: 'code', lang: 'ade-ui', code: '', open: true }]);
});

test('a code fence indented under a list item is that item\'s code block, not text glued onto its line', () => {
  const [list] = parse('- Create `a.ts` with:\n  ```ts\n  export const x = 1;\n    nested();\n  ```\n  then run it.\n- next');
  assert.deepEqual(list, { t: 'list', ordered: false, items: [
    { text: 'Create `a.ts` with:', depth: 0, num: undefined, blocks: [{ t: 'code', lang: 'ts', code: 'export const x = 1;\n  nested();' }, { t: 'p', text: 'then run it.' }] },
    { text: 'next', depth: 0, num: undefined },
  ] });
  assert.deepEqual(parse('1. a\n   ```sh\n   ls')[0].items[0].blocks, [{ t: 'code', lang: 'sh', code: 'ls', open: true }], 'still open while streaming');
  assert.deepEqual(parse('1. a\n2. b')[0].items.map(item => 'blocks' in item), [false, false], 'items without code carry no blocks');
});

test('[[file:…]] is an inline span, and its path, line and folder-ness are read from it', () => {
  assert.deepEqual(spans('see [[file:src/a.ts:4]] and [x](y) and [[1,2]] and [[file:docs/a b.md]]'), ['[[file:src/a.ts:4]]', '[x](y)', '[[file:docs/a b.md]]']);
  assert.deepEqual(fileRef('src/app.ts'), { path: 'src/app.ts', folder: false });
  assert.deepEqual(fileRef('src/app.ts:42'), { path: 'src/app.ts', line: 42, folder: false });
  assert.deepEqual(fileRef('src/app.ts:42:7'), { path: 'src/app.ts', line: 42, column: 7, folder: false });
  assert.deepEqual(fileRef('./src/components/'), { path: 'src/components', folder: true });
  assert.deepEqual(fileRef('src\\win\\a.ts'), { path: 'src/win/a.ts', folder: false });
  assert.deepEqual(fileRef('C:\\p\\a.ts:3'), { path: 'C:/p/a.ts', line: 3, folder: false }, 'a drive colon is not a line separator');
  assert.deepEqual(fileRef('C:12'), { path: 'C:12', folder: false }, 'one letter before the colon is a drive, not a file');
  assert.deepEqual(fileRef('a b/c d.md#L5'), { path: 'a b/c d.md', line: 5, folder: false });
  assert.equal(fileRef('   '), null);
  assert.equal(fileRef('a\nb'), null);
});

test('file chips keep dynamic route brackets inside the path', () => {
  const route = '../gamebiz-console/src/app/console/wave/(console)/campaigns/[id]/picks/page.tsx';
  const optionalRoute = 'app/[[...slug]]/page.tsx';
  const single = `[[file:${route}:42:7]]`, optional = `[[file:${optionalRoute}]]`, folder = '[[file:app/[id]/]]';
  assert.deepEqual(spans(`경로 (${single})와 ${optional}, ${folder}.`), [single, optional, folder]);
  const refs = [...`${single} ${optional} ${folder}`.matchAll(INLINE)].map(match => fileRef(match[8].slice(7, -2)));
  assert.deepEqual(refs, [
    { path: route, line: 42, column: 7, folder: false },
    { path: optionalRoute, folder: false },
    { path: 'app/[id]', folder: true }
  ]);
  for (const chip of [single, optional, '[[file:app/[id]]]']) {
    for (let i = 2; i < chip.length; i++) assert.equal(holdBack(`앞 ${chip.slice(0, i)}`), '앞 ');
    assert.equal(holdBack(`앞 ${chip}`), `앞 ${chip}`);
  }
});

test('a markdown link to a path counts as a file, a link to an address does not', () => {
  for (const href of ['https://x.com/a.ts', 'mailto:a@b.c', '#top', '//cdn.x/a.js']) assert.equal(fileHref(href), null, href);
  assert.deepEqual(fileHref('src/a.ts#L9'), { path: 'src/a.ts', line: 9, folder: false });
  assert.deepEqual(fileHref('file:///C:/p/a%20b.ts'), { path: 'C:/p/a b.ts', folder: false });
  assert.deepEqual(fileHref('C:/p/a.ts'), { path: 'C:/p/a.ts', folder: false });
});

test('a mermaid fence is parsed as a code block with lang mermaid', () => {
  assert.deepEqual(parse('```mermaid\nflowchart LR\n  A --> B\n```'), [{ t: 'code', lang: 'mermaid', code: 'flowchart LR\n  A --> B' }]);
});

test('chat media accepts a local file or direct HTTPS URL in a closed fence', () => {
  const code = '{"type":"image","src":"screenshots/홈 화면 #1.png","alt":"홈 화면"}';
  const [node] = parse(`\`\`\`${MEDIA_LANG}\n${code}\n\`\`\``);
  assert.deepEqual(node, { t: 'code', lang: MEDIA_LANG, code });
  assert.equal(parse(`\`\`\`${MEDIA_LANG}\n${code}`)[0].open, true);
  assert.deepEqual(parseChatMedia(code), { type: 'image', src: 'screenshots/홈 화면 #1.png', alt: '홈 화면', remote: false });
  assert.deepEqual(parseChatMedia('{"type":"video","src":"https://example.com/clip.mp4?version=2"}'),
    { type: 'video', src: 'https://example.com/clip.mp4?version=2', alt: undefined, remote: true });
  assert.equal(parseChatMedia('{"type":"video","src":"C:/work/clip.webm"}').remote, false);
  for (const src of ['javascript:alert(1)', 'file:///private/test.png', 'data:image/png;base64,a', 'http://example.com/photo.png', '//example.com/photo.png', 'https://name:pass@example.com/photo.png', '   ']) {
    assert.equal(parseChatMedia(JSON.stringify({ type: 'image', src })), null, src);
  }
  for (const invalid of ['null', '[]', 'broken JSON', '{"type":"audio","src":"clip.mp4"}']) assert.equal(parseChatMedia(invalid), null);
});

test('a before/after pair takes two pictures as strings or objects, and drops the whole pair when either side is not a safe picture', () => {
  const code = '{"title":"로그인 화면","before":"shots/a.png","after":{"src":"https://example.com/b.png","alt":"수정 후","label":"수정"}}';
  assert.equal(parse(`\`\`\`${COMPARE_LANG}\n${code}\n\`\`\``)[0].lang, COMPARE_LANG);
  assert.equal(parse(`\`\`\`${COMPARE_LANG}\n${code}`)[0].open, true);
  assert.deepEqual(parseChatCompare(code), {
    title: '로그인 화면',
    before: { type: 'image', src: 'shots/a.png', alt: undefined, remote: false },
    after: { type: 'image', src: 'https://example.com/b.png', alt: '수정 후', remote: true, label: '수정' }
  });
  assert.deepEqual(Object.keys(parseChatCompare('{"before":"a.png","after":"b.png"}')), ['before', 'after'], 'no title, no label: the keys are not there');
  assert.equal(parseChatCompare('{"before":{"type":"video","src":"a.mp4"},"after":"b.png"}').before.type, 'image', 'a pair is pictures; a type is ignored');
  for (const invalid of ['null', '[]', 'broken JSON', '{"before":"a.png"}', '{"after":"a.png"}', '{"before":"a.png","after":"file:///etc/passwd"}', '{"before":"javascript:alert(1)","after":"b.png"}', '{"before":"a.png","after":""}', '{"before":1,"after":"b.png"}']) {
    assert.equal(parseChatCompare(invalid), null, invalid);
  }
});

test('a file chip still being typed is held back until its brackets close', () => {
  for (const [text, shown] of [['a [[fi', 'a '], ['a [[file:src/a', 'a '], ['a [[file:x]', 'a '], ['a [[file:x]]', 'a [[file:x]]'], ['a [[', 'a '], ['a [[1,2', 'a [[1,2']]) assert.equal(holdBack(text), shown, text);
});

test('table cells merge downward: a blank first-column cell or ^^ continues the cell above, other blanks stay blank', () => {
  const rows = [['Hub', 'a', ''], ['', 'b', '위치'], ['', 'c', ''], ['플러그인', 'd', ''], ['', 'e', '^^'], ['', 'f', '^^']];
  assert.deepEqual(tableSpans(rows, 3), [[3, 1, 1], [0, 1, 1], [0, 1, 1], [3, 1, 3], [0, 1, 0], [0, 1, 0]], 'first column spans; a blank in column 3 is not a merge; ^^ merges in any column');
  assert.deepEqual(tableSpans([['', 'x'], ['a', 'y'], ['', 'z']], 2), [[1, 1], [2, 1], [0, 1]], 'nothing above the first row: it stays an (empty) cell of its own');
  assert.deepEqual(tableSpans([['a', '^^'], ['b', 'x']], 2), [[1, 1], [1, 1]], '^^ with nothing above it is plain text, not a merge');
  assert.deepEqual(tableSpans([['a'], ['']], 3), [[2, 1, 1], [0, 1, 1]], 'a short row (still streaming) is padded, not crashed');
  assert.deepEqual(tableSpans([], 2), []);
  const [table] = parse(['| 대상 | 할 일 |', '|---|---|', '| Hub | a |', '| | b |'].join('\n'));
  assert.deepEqual(table.rows, [['Hub', 'a'], ['', 'b']], 'the parser keeps the blank cell; merging happens at render');
});

test('a Markdown image alone on its line becomes a media node, anything else stays text', () => {
  assert.deepEqual(parse('before\n![화면](/tmp/shot.png)\nafter'), [{ t: 'p', text: 'before' }, { t: 'img', alt: '화면', src: '/tmp/shot.png' }, { t: 'p', text: 'after' }]);
  assert.deepEqual(parse('![](file:///tmp/a%20b.png "제목")'), [{ t: 'img', alt: '', src: '/tmp/a b.png' }]);
  assert.equal(parse('문장 ![x](a.png) 중간')[0].t, 'p', 'an inline image is not lifted out of its sentence');
  assert.deepEqual(markdownMedia('clips/a.MP4', '영상'), { type: 'video', src: 'clips/a.MP4', alt: '영상', remote: false });
  assert.deepEqual(markdownMedia('https://example.com/a.png', 'a')?.remote, true);
  assert.equal(markdownMedia('data:image/png;base64,AAAA', 'x'), null);
  assert.equal(markdownMedia('javascript:alert(1)', 'x'), null);
});

test('GitHub task items lose their [ ] / [x] and say which they were', () => {
  const [list] = parse('- [ ] 1. 출처 확인\n- [x] 2. 문서 작성\n- [X] 대문자도\n- [ ]없음\n- [] 비었음\n- 보통 항목');
  assert.deepEqual(list.items.map(item => [item.text, item.task]), [['1. 출처 확인', 'open'], ['2. 문서 작성', 'done'], ['대문자도', 'done'], ['[ ]없음', undefined], ['[] 비었음', undefined], ['보통 항목', undefined]]);
  assert.equal(parse('1. [ ] 번호 있는 할 일')[0].items[0].task, 'open');
});

test('tables: a single dash per column, an escaped pipe in a cell, and a table under a list item all render as tables', () => {
  assert.deepEqual(parse('| a | b |\n|-|-|\n| 1 | 2 |'), [{ t: 'table', head: ['a', 'b'], rows: [['1', '2']] }]);
  assert.deepEqual(parse('| a | b |\n| - | :-: |\n| 1 | 2 |')[0].t, 'table');
  assert.deepEqual(parse('| a | `x\\|y` |\n|--|--|\n| 1 | 2 |'), [{ t: 'table', head: ['a', '`x|y`'], rows: [['1', '2']] }]);
  assert.deepEqual(parse('- item\n  | a | b |\n  |---|---|\n  | 1 | 2 |')[0].items[0].blocks, [{ t: 'table', head: ['a', 'b'], rows: [['1', '2']] }]);
  assert.deepEqual(parse('a | b\n-').map(n => n.t), ['p'], 'a lone dash without a pipe is not a separator row');
});

test('a document (doc) reads what a README writes: front matter, setext headings, HTML, indented code, reference links, loose lists, deep lists, quoted blocks', () => {
  const kinds = (text) => parse(text, true).map(n => n.t);
  assert.deepEqual(parse('---\ntitle: x\n---\n# A', true).slice(0, 2), [{ t: 'code', lang: 'yaml', code: 'title: x' }, { t: 'h', level: 1, text: 'A' }]);
  assert.deepEqual(parse('Title\n=====\n\nSub\n---', true), [{ t: 'h', level: 1, text: 'Title' }, { t: 'h', level: 2, text: 'Sub' }]);
  assert.deepEqual(kinds('text\n---'), ['h'], 'in a document a dash line under text is a heading');
  assert.deepEqual(parse('text\n---').map(n => n.t), ['p', 'hr'], 'in a chat reply it is a rule');
  assert.deepEqual(parse('<h1 align="center">Logo</h1>\n<p align="center"><img src="https://x.io/a.png" alt="A"></p>\n<!-- gone -->\n<details>\n<summary>More</summary>', true), [
    { t: 'h', level: 1, text: 'Logo' }, { t: 'img', alt: 'A', src: 'https://x.io/a.png' }, { t: 'p', text: '**More**' }]);
  assert.deepEqual(parse('para\n\n    code line\n\nnext', true).map(n => n.t), ['p', 'code', 'p']);
  assert.equal(parse('See [docs][d].\n\n[d]: https://example.com "T"', true)[0].text, 'See [docs](https://example.com).');
  const loose = parse('- one\n\n  under one\n\n- two\n    - deep\n        - deeper', true);
  assert.deepEqual(loose.map(n => n.t), ['list']);
  assert.deepEqual(loose[0].items.map(i => i.depth), [0, 0, 1, 2]);
  assert.deepEqual(loose[0].items[0].blocks, [{ t: 'p', text: 'under one' }]);
  assert.deepEqual(parse('- a\n1. b').map(n => n.t), ['list', 'list'], 'a numbered item after a bullet list is another list');
  assert.deepEqual(parse('> - a\n> - b\n>\n> | x | y |\n> |---|---|\n> | 1 | 2 |')[0].text, '- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |');
});

test('inline spans of a document: strikethrough, escapes, bold italic, nested emphasis, autolinks, titles, double-backtick code', async () => {
  const { INLINE, DOC_INLINE } = await import('../apps/web/src/markdown-parse.ts');
  const spans = (re, text) => [...text.matchAll(re)].map(m => m[0]);
  assert.deepEqual(spans(INLINE, '~~gone~~ and ***both*** and **a *b* c**'), ['~~gone~~', '***both***', '**a *b* c**']);
  assert.deepEqual(spans(INLINE, '[a](https://x.io "Title") ``a`b``'), ['[a](https://x.io "Title")', '``a`b``']);
  assert.deepEqual(spans(DOC_INLINE, '\\*not\\* <https://x.io> <kbd>Ctrl</kbd> ![b](https://x.io/b.svg)'), ['\\*', '\\*', '<https://x.io>', '<kbd>Ctrl</kbd>', '![b](https://x.io/b.svg)']);
  assert.deepEqual(spans(INLINE, '\\*x*'), ['*x*'], 'a chat reply keeps its old reading of a backslash');
});
