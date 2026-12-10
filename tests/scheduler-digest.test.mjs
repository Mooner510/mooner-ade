import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefRun, digestOutput, outputLines } from '../apps/local-server/src/scheduler/digest.js';

const build = (count, extra = []) => [...Array.from({ length: count }, (_, i) => `compiling module ${i}`), ...extra].join('\n');

test('output lines drop colours, redrawn progress and blank lines', () => {
  assert.deepEqual(outputLines('\x1b[32mok\x1b[0m\n\n 10%\r 50%\r100%\nend  \n'), ['ok', '100%', 'end']);
});

test('a run that ended well shows only its last lines and the counts', () => {
  const out = digestOutput(build(500, ['handles error input', 'warning: unused', 'built in 3s']), { status: 'done', lines: 5 });
  assert.equal(out.lines, 503);
  assert.equal(out.problems, 1);
  assert.equal(out.warnings, 1);
  assert.equal(out.text.split('\n').length, 5);
  assert.match(out.text, /^499: compiling module 498/);
  assert.match(out.text, /503: built in 3s$/);
});

test('a failed run leads with its problem lines and their context, the same message once', () => {
  const text = build(300).split('\n');
  text.splice(100, 0, 'src/a.ts(3,1): error TS2304: Cannot find name x');
  text.splice(200, 0, 'src/a.ts(9,4): error TS2304: Cannot find name x');
  text.splice(250, 0, 'src/b.ts(1,1): error TS2322: Type string is not number');
  text.push('Found 2 errors.', 'ELIFECYCLE Command failed with exit code 2.');
  const out = digestOutput(text.join('\n'), { status: 'failed', lines: 3, context: 1 });
  assert.match(out.text, /^100: compiling module 99\n101: src\/a\.ts\(3,1\): error TS2304/);
  assert.doesNotMatch(out.text, /\(9,4\)/, 'the same message with other numbers is kept once');
  assert.match(out.text, /251: src\/b\.ts\(1,1\): error TS2322/);
  assert.match(out.text, /── 마지막 3줄 ──\n303: compiling module 299\n304: Found 2 errors\.\n305: ELIFECYCLE/);
  assert.ok(out.text.length < 1000);
});

test('"0 errors" is not a problem, and a long digest stays within its size', () => {
  assert.equal(digestOutput('0 errors\nno errors found', { status: 'failed' }).problems, 0);
  const noisy = Array.from({ length: 5000 }, (_, i) => `error ${'x'.repeat(i % 50)} ${String.fromCharCode(97 + (i % 26))}${i}`).join('\n');
  const out = digestOutput(noisy, { status: 'failed', chars: 2000 });
  assert.ok(out.text.length <= 2200, String(out.text.length));
  assert.match(out.text, /view "grep"/);
});

test('tail and grep views', () => {
  const text = build(50, ['FAIL tests/a.test.mjs', 'not ok 3 - adds']);
  assert.equal(digestOutput(text, { view: 'tail', lines: 2 }).text, '51: FAIL tests/a.test.mjs\n52: not ok 3 - adds');
  const grep = digestOutput(text, { view: 'grep', grep: 'module (10|40)$', context: 1 });
  assert.equal(grep.matches, 2);
  assert.equal(grep.text, '10: compiling module 9\n11: compiling module 10\n12: compiling module 11\n…\n40: compiling module 39\n41: compiling module 40\n42: compiling module 41');
  assert.throws(() => digestOutput(text, { view: 'grep', grep: '(' }), /grep 패턴/);
});

test('a brief run keeps how it ended and the workflow nodes', () => {
  assert.deepEqual(briefRun({ id: 'r1', status: 'failed', exitCode: 2, startedAt: 1000, endedAt: 4250, chat: { root: '/x' }, error: '', nodes: { a: { status: 'done', count: 1 }, b: { status: 'failed', count: 3 }, c: {} } }),
    { id: 'r1', status: 'failed', exitCode: 2, seconds: 3.3, nodes: { a: 'done', b: 'failed ×3' } });
  assert.deepEqual(briefRun({ id: 'r2', commandId: 'c', trigger: 'agent', status: 'running', startedAt: 1000 }, 6000), { id: 'r2', status: 'running', seconds: 5 });
});

test('neighbouring lines that differ only in numbers fold, a problem among them stays', () => {
  const text = ['start', ...Array.from({ length: 20 }, (_, i) => `[report] module ${i + 1} ok`), 'src/x.ts:1: error E1: bad', ...Array.from({ length: 20 }, (_, i) => `[report] module ${i + 21} ok`), 'check finished'].join('\n');
  const out = digestOutput(text, { status: 'failed', lines: 30 });
  assert.equal(out.text, ['14: [report] module 13 ok', '… (6줄 비슷함)', '21: [report] module 20 ok', '22: src/x.ts:1: error E1: bad', '23: [report] module 21 ok', '… (18줄 비슷함)', '42: [report] module 40 ok', '43: check finished'].join('\n'));
  assert.equal(digestOutput('a 1\na 2\na 3', { view: 'tail' }).text, '1: a 1\n2: a 2\n3: a 3', 'three lines are shown as they are');
});

test('Korean problem and warning lines count, a Korean "no errors" line does not', () => {
  const out = digestOutput(build(50, ['배포 파일을 찾을 수 없습니다: dist/app.js', '경고: 오래된 설정입니다', '오류 없음', '실패: 0건', '빌드 실패 (exit 1)']), { status: 'failed', lines: 3, context: 0 });
  assert.equal(out.problems, 2);
  assert.equal(out.warnings, 1);
  assert.match(out.text, /찾을 수 없습니다/);
  assert.match(out.text, /빌드 실패/);
});
