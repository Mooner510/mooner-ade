import test from 'node:test';
import assert from 'node:assert/strict';
import { formMessage, niceTicks, parseUi, visibleFields } from '../apps/web/src/ui-spec.ts';

test('known components parse, unknown or broken JSON do not', () => {
  assert.equal(parseUi('not json'), null);
  assert.equal(parseUi('["nope"]'), null);
  assert.equal(parseUi('{"t":"steps"}'), null);
  assert.equal(parseUi('[1,"x",null]'), null);
  assert.deepEqual(parseUi('["steps",["Build","done"],["Ship","weird"],"Plain"]'), [{ t: 'steps', items: [['Build', 'done', ''], ['Ship', 'todo', ''], ['Plain', 'todo', '']] }]);
  assert.equal(parseUi('[["stats"],["bad"],["steps"]]').length, 2);
  assert.deepEqual(parseUi('["steps",["Plan","active","Pick the sort keys"]]')[0].items, [['Plan', 'active', 'Pick the sort keys']]);
});

test('stats take tone and sub in either order of presence', () => {
  const [stats] = parseUi('["stats",["Up","99%","ok","30d"],["Lat","24ms"],["Q","3","7 days"]]');
  assert.deepEqual(stats.items.map(i => [i.label, i.value, i.tone, i.sub]), [['Up', '99%', 'ok', '30d'], ['Lat', '24ms', '', ''], ['Q', '3', '', '7 days']]);
});

test('charts read series as [name, ...values]', () => {
  const [chart] = parseUi('["chart","line","Users",["Jan","Feb"],["Web",3,5],["App",2,"x"]]');
  assert.deepEqual([chart.kind, chart.title, chart.x, chart.y], ['line', 'Users', ['Jan', 'Feb'], [['Web', [3, 5]], ['App', [2, 0]]]]);
  assert.equal(parseUi('["chart","radar","t",["a"]]')[0].kind, 'bar');
});

test('model output is coerced and capped, never trusted', () => {
  const [stats] = parseUi(JSON.stringify(['stats', ['x'.repeat(999), 5, '<script>'], 7, null]));
  assert.equal(stats.items[0].label.length, 200); assert.equal(stats.items[0].value, '5'); assert.equal(stats.items[0].tone, ''); assert.equal(stats.items.length, 3);
  assert.equal(parseUi(JSON.stringify(['stats', ...Array(99).fill(['a', 'b'])]))[0].items.length, 12);
});

test('form fields get sane defaults and submit as a plain message', () => {
  const [form] = parseUi('["form","Plan","Go",["slider","seats","Seats",2,1],["radio","c","Billing","monthly","yearly"],["check","ok","Ok"],["text","n","Name","Ann"],["zzz"]]');
  assert.deepEqual(form.fields.map(f => [f.k, f.type, f.value, f.max]), [['seats', 'slider', '2', 2], ['c', 'radio', 'monthly', 100], ['ok', 'check', 'false', 100], ['n', 'text', 'Ann', 100], ['__extra', 'area', '', 100]]); // every form ends with the extra-instruction box
  assert.equal(form.submit, 'Go'); assert.equal(form.fill, true);
  assert.equal(formMessage(form, { seats: '5', c: 'yearly', ok: 'true', n: 'Bo' }), 'Plan\n- Seats: 5\n- Billing: yearly\n- Ok: yes\n- Name: Bo');
  assert.equal(formMessage(form, { seats: '5', c: 'yearly', ok: 'false', n: '  ' }), 'Plan\n- Seats: 5\n- Billing: yearly\n- Ok: no'); // empty text is omitted
  assert.equal(formMessage(form, { n: 'Bo', __extra: '끝나면 알려 줘' }), 'Plan\n- Ok: no\n- Name: Bo\n- 추가 지시 사항: 끝나면 알려 줘');
  assert.equal(parseUi('["draft","t","s",["text","a","A"]]')[0].fill, true);
  assert.deepEqual(parseUi('["draft","t","s",["text","a","A"]]')[0].fields.map(f => f.k), ['a', '__extra']);
  const [clean] = parseUi('["form","다음","확인",["radio","a","방식","유지","삭제"],["text","x","추가 지시"],["area","y","추가 지시 사항"],["text","z","기타"],["text","m","기타 사항"]]');
  assert.deepEqual(clean.fields.map(f => f.label), ['방식', '추가 지시 사항'], 'the app box stays; a model catch-all does not');
});

test('a form with no real choice is not drawn', () => {
  const [one] = parseUi('["form","t","",["radio","a","방법","게시"],["text","n","Name"]]');
  assert.deepEqual(one.fields.map(f => f.k), ['n', '__extra'], 'a one-option radio is dropped');
  assert.deepEqual(parseUi('["form","다음 진행","",["radio","a","방법",""]]'), [], 'only the app box left: valid but nothing to draw');
  assert.equal(parseUi('["form","t","",["select","a","A","x","","y"]]')[0].fields[0].options.length, 2, 'empty options are dropped');
});

test('radio options wrapped in one array are read as the options', () => {
  const [form] = parseUi('["form","다음 진행","",["radio","next","방법",["A (권장)","B","C"]]]');
  assert.deepEqual(form.fields[0].options, ['A (권장)', 'B', 'C']); assert.equal(form.fields[0].value, 'A (권장)');
});

test('a long form option or label is kept whole, not cut at 60/80 characters', () => {
  const long = '지금 제 변경을 PR로 먼저 올리고, redeem channel은 channel 작업 머지 후 작은 후속 PR로 올린다';
  const [form] = parseUi(JSON.stringify(['form', 't', 's', ['radio', 'a', long, long, '다른 선택']]));
  assert.equal(form.fields[0].label, long); assert.deepEqual(form.fields[0].options, [long, '다른 선택']);
});

test('an "if" group shows its fields by an earlier answer; hidden values are kept but not sent', () => {
  // z waits on a key that does not exist and bad has a garbled condition: both are always shown rather than hidden for good
  const [form] = parseUi(JSON.stringify(['form', 'P', '', ['radio', 'how', 'How', 'now', 'wait'], ['if', 'how=wait', ['text', 'who', 'Who', 'Ann'], ['check', 'ping', 'Ping'], ['if', 'ping', ['text', 'msg', 'Msg']]], ['if', 'nope=1', ['text', 'z', 'Z']], ['if', '!!', ['text', 'bad', 'Bad']]]));
  const keys = v => visibleFields(form.fields, v).map(f => f.k);
  assert.deepEqual(keys({ how: 'now' }), ['how', 'z', 'bad', '__extra']);
  assert.deepEqual(keys({ how: 'wait' }), ['how', 'who', 'ping', 'z', 'bad', '__extra']);
  assert.deepEqual(keys({ how: 'wait', ping: 'true' }), ['how', 'who', 'ping', 'msg', 'z', 'bad', '__extra']);
  assert.deepEqual(keys({ how: 'now', ping: 'true' }), ['how', 'z', 'bad', '__extra']); // msg goes with ping, since a condition on a hidden field is false
  assert.equal(formMessage(form, { how: 'wait', who: 'Bo', ping: 'true', msg: 'hi' }), 'P\n- How: wait\n- Who: Bo\n- Ping: yes\n- Msg: hi');
  assert.equal(formMessage(form, { how: 'now', who: 'Bo', ping: 'true', msg: 'hi' }), 'P\n- How: now'); // hidden answers stay in the values, out of the message
});

test('chart gridlines fall on round steps that cover every value', () => {
  assert.deepEqual(niceTicks(0, 7), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(0, 100), [0, 50, 100]);
  assert.deepEqual(niceTicks(0, 1), [0, 0.5, 1]);
  assert.deepEqual(niceTicks(-3, 9), [-5, 0, 5, 10], 'negative values get their own steps below zero');
  assert.deepEqual(niceTicks(0, 0), [0]);
});

test('brackets an agent got wrong are mended instead of showing the raw JSON', () => {
  // 2026-12-07: wrapped in an outer array and one `]` short at the end.
  const short = '[["form","미확인","",["radio","base","기준","A (Recommended)","B"],["check","handoff","대기도 표시",true]]';
  assert.deepEqual(parseUi(short)?.[0].fields.map(f => f.k), ['base', 'handoff', parseUi(short)[0].fields.at(-1).k]);
  // 2026-12-05: the form closed after its first field; the rest went back into it.
  const early = '["form","t","",["radio","a","A","x","y"]],["radio","b","B","x","y"]]';
  assert.deepEqual(parseUi(early)?.[0].fields.slice(0, 2).map(f => f.k), ['a', 'b']);
  const outside = '[["form","t","",["radio","a","A","x","y"]],["radio","b","B","x","y"]]';
  assert.deepEqual(parseUi(outside)?.map(spec => spec.t), ['form']);
  assert.deepEqual(parseUi(outside)[0].fields.slice(0, 2).map(f => f.k), ['a', 'b']);
  // One too many at the end, and brackets inside strings are left alone.
  assert.equal(parseUi('["steps",["a ]] [","done"]]]')?.[0].items[0][0], 'a ]] [');
  assert.equal(parseUi('["steps",["unclosed'), null);
});
