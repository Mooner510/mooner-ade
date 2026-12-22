import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../apps/desktop/builtin-plugins/agent-bus/bus.mjs';
import { groupPcs, pcRow, rowId } from '../apps/desktop/builtin-plugins/agent-bus/pcs.mjs';
import { cleanSettings, fieldsFor, parseValues } from '../apps/desktop/builtin-plugins/agent-bus/settings.mjs';
import { createBusRoutes } from '../apps/desktop/src/remote-bus-routes.js';
import { actionValues, validView } from '../apps/plugin-api/v1/host.js';

// ---- the settings page: what the bus sends has to survive the plugin page's own checks -------------------------------------
const clock = () => '12:34';
const item = (id, name, scope = 'control') => ({ id, name, scope });
const rowOf = (members, { settings = {}, connected = [], links = new Map(), health = {}, refused = {} } = {}) =>
  pcRow(groupPcs(members)[0], { settings: cleanSettings({ remotePcs: settings }), connected: new Set(connected), links, health: id => health[id] ?? null, refused: id => refused[id] ?? 0, clock });
const seen = row => [row.tag.text, row.actions.map(action => action.id)];

test('every input of the form passes the page\'s checks unchanged, and its values come back through a button press', () => {
  const fields = fieldsFor(cleanSettings({ remotePcs: { 'h:B': true } })), view = validView({ fields });
  assert.deepEqual(view.fields.map(field => [field.key, field.label, field.value, field.hint]), fields.map(field => [field.key, field.label, field.value, field.hint ?? '']), 'nothing dropped or cut');
  const values = actionValues('save', Object.fromEntries(view.fields.map(field => [field.key, field.value])));
  assert.equal(Object.keys(values).length, fields.length);
  assert.deepEqual(parseValues(values, cleanSettings({ remotePcs: { 'h:B': true } })), cleanSettings({ remotePcs: { 'h:B': true } }));
});

test('every row passes the page\'s checks unchanged in every state, with a long PC name and long ids too, and its button names it back', () => {
  const long = '가'.repeat(60), host = `h:${'a'.repeat(64)}`, device = `d:${'b'.repeat(64)}`;
  const both = [item(host, long), item(device, `ADE - ${long}`, 'peer')], up = [host, device], link = (state, reason = '') => new Map([[host, { state, reason }]]);
  const rows = [
    rowOf(both), rowOf(both, { settings: { [host]: true } }), rowOf(both, { settings: { [host]: false, [device]: false }, refused: { [host]: 5 } }), rowOf(both, { connected: [host] }), rowOf(both, { connected: up }),
    ...['connecting', 'ended'].map(state => rowOf([item(host, long, 'peer')], { links: link(state, 'x'.repeat(200)) })),
    ...['ok', 'REMOTE_OFF', 'BUS_OFF', 'TIMEOUT', 'ODD_CODE'].map(out => rowOf([item(host, long, 'peer')], { connected: up, links: link('open'), health: { [host]: { out, at: 1 } } })),
    ...['ok', 'old', 'REMOTE_OFF'].map(back => rowOf([item(host, long, 'peer')], { connected: up, links: link('open'), health: { [host]: { out: 'ok', back, at: 1 } } })),
    rowOf([item(host, long)], { settings: { [host]: true }, connected: up }), rowOf([item(device, long)], { settings: { [device]: true } })
  ];
  for (const row of rows) {
    const shown = validView({ lists: [{ id: 'pcs', title: '다른 PC', items: [row] }] }).lists[0].items;
    assert.equal(shown.length, 1, row.tag.text);
    assert.deepEqual([shown[0].id, shown[0].label, shown[0].detail, shown[0].tag, shown[0].actions.map(action => action.id)], [row.id, row.label, row.detail, row.tag, row.actions.map(action => action.id)], row.tag.text);
    for (const action of row.actions) assert.doesNotThrow(() => actionValues(action.id, {}, row.id));
    assert.doesNotMatch(row.detail + row.label + row.tag.text, /·/);
  }
});

test('one PC is one row: the two connections of a PC are joined by its name, two PCs with one name are not', () => {
  const names = list => groupPcs(list).map(group => [group.name, group.members.map(member => member.id)]);
  assert.deepEqual(names([item('h:1', 'DESKTOP-8'), item('d:2', 'ADE - DESKTOP-8', 'peer'), item('h:3', 'Mac')]), [['DESKTOP-8', ['h:1', 'd:2']], ['Mac', ['h:3']]]);
  assert.deepEqual(names([item('d:2', 'ADE - 무너의 PC!'), item('h:1', '무너의 pc')]), [['무너의 pc', ['h:1', 'd:2']]], 'a device name leaves out some signs, and case does not matter');
  assert.deepEqual(names([item('d:1', 'ADE - Mac'), item('d:2', 'ADE - Mac'), item('h:3', 'Mac')]).map(([, ids]) => ids), [['h:3'], ['d:1'], ['d:2']].sort((a, b) => ['d:1', 'd:2', 'h:3'].indexOf(a[0]) - ['d:1', 'd:2', 'h:3'].indexOf(b[0])), 'nothing says which of the two it is');
  assert.deepEqual(names([item('h:1', ''), item('h:2', '')]).length, 2);
  assert.notEqual(rowId({ members: [item('h:1', 'A')] }), rowId({ members: [item('h:1', 'A'), item('d:2', 'A')] }), 'a button stands for the connections the row showed');
});

test('a row says how the PC stands and offers what fixes it', () => {
  const control = [item('h:1', 'W')], peer = [item('h:1', 'W', 'peer')], both = [item('h:1', 'W'), item('d:2', 'ADE - W', 'peer')];
  // No message link (never made, or turned off without noticing): the row says that, on both PCs, and the one that can turn it on has the button first.
  assert.deepEqual(seen(rowOf(control)), ['꺼짐', ['pc-keep', 'pc-on', 'pc-forget']], 'a PC with control is off until turned on');
  assert.match(rowOf(control).detail, /메시지 연결이 없습니다/);
  assert.deepEqual(seen(rowOf([item('d:2', 'ADE - W')], { connected: ['d:2'] })), ['꺼짐', ['pc-on']]);
  assert.match(rowOf([item('d:2', 'ADE - W')], { connected: ['d:2'] }).detail, /메시지 연결이 없습니다.*그 PC의 "다른 PC에 접속"/);
  assert.deepEqual(seen(rowOf(control, { settings: { 'h:1': true } })), ['연결 안 됨', ['pc-keep', 'pc-off', 'pc-forget']], 'reached only over its window: the message link can be turned on here');
  assert.deepEqual(seen(rowOf(control, { settings: { 'h:1': true }, links: null })), ['연결 안 됨', ['pc-off', 'pc-forget']], 'an app that cannot turn it on is not asked to');
  assert.deepEqual(seen(rowOf(peer, { links: new Map([['h:1', { state: 'ended', reason: '키가 다릅니다.' }]]) })), ['연결 끊김', ['pc-retry', 'pc-off', 'pc-forget']]);
  assert.equal(rowOf(peer, { links: new Map([['h:1', { state: 'ended', reason: '키가 다릅니다.' }]]) }).detail, '키가 다릅니다.');
  // The two connections stand differently (the case on the reporting PC): say which one works now, never just "on".
  assert.deepEqual(seen(rowOf(both, { connected: ['h:1'] })), ['일부만 켜짐', ['pc-on', 'pc-off']]);
  assert.deepEqual(seen(rowOf(both, { connected: ['h:1', 'd:2'], health: { 'd:2': { out: 'ok', back: 'ok', at: 1 } } })), ['사용 가능', ['pc-check', 'pc-on', 'pc-off']]);
  assert.deepEqual(seen(rowOf(both, { settings: { 'h:1': false, 'd:2': false }, connected: ['d:2'] })), ['꺼짐', ['pc-on']]);
  assert.match(rowOf(peer, { connected: ['h:1'], health: { 'h:1': { out: 'REMOTE_OFF', at: 1 } } }).detail, /원격 창을 닫고 메시지 연결만/, 'also what to do when the other PC is too old to show a row');
});

// ---- two whole PCs: W connects to M with a window, a message link, or both ----------------------------------------------------
// W's side is the app's own remote-bus-routes.js over fake links. M's side is what its remote plugin does with the sessions (mooner-ade-plugins
// remote/lib/plugin.js): `new` picks the message link and names the scope by it; `old` (before 0.22) asked the first session and named the last.
const chat = id => ({ id, projectId: 'p1', project: 'proj', agent: 'claude', title: id, status: 'idle' });
const me = id => ({ chatId: id, projectId: 'p1', agent: 'claude' });
const off = code => Object.assign(new Error(code), { code });
function twoPcs({ plugin = 'new', app = 'new', kept = true, mac = {}, win = {}, checkKnown = true } = {}) {
  const sessions = []; // what W has open on M, in the order they came up
  const world = { clock: 1_000_000, delivered: { M: [], W: [] }, asked: [] };
  const pairing = { hostId: 'M', name: 'Mac', scope: 'control', ...(kept && { bus: true }) };
  const windowOf = () => sessions.find(session => session.kind === 'window'), linkOf = () => sessions.find(session => session.kind === 'link');
  const make = (name, settings, remote) => createBus({ settings: { remotePcs: settings }, now: () => world.clock, autoPump: false, askMs: 200, checkMs: 400, remote,
    api: async (action, input) => { if (action === 'chat/peers') return [chat(`${name}-1`)]; world.delivered[name].push(input.text); return {}; } });
  const strip = input => checkKnown ? input : Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'check'));
  // W -> M: an `api` call on the session. M's plugin names the device from its sessions.
  const deviceScope = () => { const chosen = plugin === 'old' ? sessions.at(-1) : linkOf() ?? sessions.at(-1); return plugin === 'new' && kept ? 'peer' : chosen?.kind === 'link' ? 'peer' : 'control'; };
  const intoMac = (action, input) => world.M.incoming({ id: 'd:W', name: 'ADE - WIN', scope: deviceScope() }, action.slice(4), strip(input));
  const openLink = kind => ({ kind, open: true, hello: { scope: kind === 'link' ? 'peer' : 'control', features: ['bus'] }, call: (action, input) => intoMac(action, input) });
  const windows = { get: id => id === 'M' && windowOf() ? { link: windowOf() } : undefined, [Symbol.iterator]: function* () { if (windowOf()) yield ['M', { link: windowOf() }]; } };
  const peerLinks = { open: () => linkOf() ? [{ id: 'M', name: 'Mac', scope: 'peer' }] : [], call: (id, action, input) => linkOf().call(`bus/${action}`, input) };
  const routes = createBusRoutes({ remote: { pairedHost: () => pairing }, peerLinks, windows });
  // M -> W: a `peer` frame on the session M's plugin picks; W's app says who it is from.
  const intoWin = async (action, input) => {
    const session = plugin === 'old' ? sessions[0] : linkOf() ?? sessions.at(-1);
    if (!session) throw off('NOT_CONNECTED');
    world.asked.push(session.kind);
    const from = session.kind === 'link' ? { id: 'h:M', name: 'Mac', scope: 'peer' } : app === 'old' ? { id: 'h:M', name: 'Mac', scope: 'control' } : routes.windowPeer('M', session);
    return world.W.incoming(from, action, input);
  };
  world.W = make('W', win, { list: async () => routes.links().map(link => ({ ...link, id: `h:${link.id}` })), call: (id, action, input) => routes.call(id.slice(2), action, input) });
  world.M = make('M', mac, { list: async () => sessions.length ? [{ id: 'd:W', name: 'ADE - WIN', scope: deviceScope() }] : [], known: () => [{ id: 'd:W', name: 'ADE - WIN', scope: 'peer' }, { id: 'h:W', name: 'WIN', scope: 'control' }], call: (id, action, input) => intoWin(action, input) });
  world.up = kind => { sessions.push(openLink(kind)); };
  world.down = kind => { const at = sessions.findIndex(session => session.kind === kind); if (at >= 0) sessions.splice(at, 1)[0].open = false; };
  const send = (from, to) => world[from].send(me(`${from}-1`), { to: `${to}-1`, message: `from ${from} at ${world.clock}` }).then(({ results }) => results[0].status, error => error.message);
  world.bothWays = async () => { world.clock += 120_000; return [await send('M', 'W'), await send('W', 'M')]; };
  return world;
}
const OK = ['delivered', 'delivered'];

test('messages pass both ways whatever is open and in whatever order it came up, without anyone touching a switch', async () => {
  for (const order of [['link'], ['window'], ['link', 'window'], ['window', 'link']]) {
    const world = twoPcs();
    for (const kind of order) world.up(kind);
    assert.deepEqual(await world.bothWays(), OK, order.join(' then '));
    const pcs = (await world.M.peers(me('M-1'))).pcs;
    assert.deepEqual(pcs.map(pc => [pc.pc, pc.state, pc.enabled]), [['WIN', 'connected', true]], 'one PC, though it is known by two connections');
  }
});

test('a window that opens and closes, and a link that drops and comes back, change nothing', async () => {
  const world = twoPcs();
  const steps = [['up', 'window'], ['up', 'link'], ['down', 'window'], ['up', 'window'], ['down', 'link'], ['up', 'link'], ['down', 'window']];
  for (const [step, kind] of steps) { world[step](kind); assert.deepEqual(await world.bothWays(), OK, `after ${kind} ${step}`); }
  world.down('link');
  assert.equal((await world.M.peers(me('M-1'))).pcs[0].state, 'not_connected');
  assert.match((await world.bothWays())[0], /WIN \(not_connected\)/, 'the answer names the PC that could not be looked at');
});

test('either side updated alone is enough for the reported case (a window opened before the message link)', async () => {
  const reported = twoPcs({ plugin: 'old', app: 'old' });
  reported.up('window'); reported.up('link');
  const [toWin, toMac] = await reported.bothWays();
  assert.match(toWin, /No chat matches "W-1".*WIN \(off_on_other_pc\)/, 'as reported: M cannot reach W');
  assert.equal(toMac, 'delivered', 'and W reaches M');
  for (const versions of [{ plugin: 'new', app: 'old' }, { plugin: 'old', app: 'new' }]) {
    const world = twoPcs(versions);
    world.up('window'); world.up('link');
    assert.deepEqual(await world.bothWays(), OK, JSON.stringify(versions));
  }
});

test('a window without a message link still needs the switch on both PCs, and an "off" holds for every connection', async () => {
  const alone = twoPcs({ kept: false });
  alone.up('window');
  assert.match((await alone.bothWays())[0], /WIN \(off\)/);
  const on = twoPcs({ kept: false, mac: { 'd:W': true }, win: { 'h:M': true } });
  on.up('window');
  assert.deepEqual(await on.bothWays(), OK);
  const no = twoPcs({ win: { 'h:M': false } });
  no.up('window'); no.up('link');
  assert.match((await no.bothWays())[0], /WIN \(off_on_other_pc\)/);
});

test('연결 확인 goes there and back, and says when the way back fails or cannot be checked', async () => {
  const ids = ['d:W', 'h:W'], world = twoPcs();
  assert.deepEqual(await world.M.checkPc(ids), { state: 'not_connected' });
  world.up('window'); world.up('link');
  assert.deepEqual(await world.M.checkPc(ids), { state: 'ok', id: 'd:W', out: 'ok', back: 'ok' });
  assert.deepEqual(world.M.health('d:W'), { out: 'ok', back: 'ok', at: world.clock });
  assert.deepEqual(await world.W.checkPc(['h:M']), { state: 'ok', id: 'h:M', out: 'ok', back: 'ok' });
  const older = twoPcs({ checkKnown: false });
  older.up('link');
  assert.equal((await older.W.checkPc(['h:M'])).back, 'old');
  const refused = twoPcs({ win: { 'h:M': false } });
  refused.up('link');
  assert.deepEqual(await refused.M.checkPc(ids), { state: 'failed', id: 'd:W', out: 'REMOTE_OFF' });
  assert.ok(refused.W.refusedAt('h:M') > 0, 'W remembers that it refused, for its own row');
});

// ---- one PC's bus against connections that fail in different ways --------------------------------------------------------------
const busWith = (remote, settings = { remotePcs: { 'h:B': true, 'd:B2': true } }, clockRef = { now: 1_000_000 }) => createBus({ settings, now: () => clockRef.now, autoPump: false, askMs: 50, remote, api: async action => action === 'chat/peers' ? [chat('here'), chat('other')] : {} });
const twoWays = [item('h:B', 'PC'), item('d:B2', 'ADE - PC', 'peer')];

test('a PC connected both ways lists each chat once, and one connection that hangs or refuses does not hide the other', async () => {
  const far = [chat('far')];
  for (const [bad, answer] of [['refuses', async () => { throw off('REMOTE_OFF'); }], ['hangs', () => new Promise(() => {})], ['lost', async () => { throw off('NOT_CONNECTED'); }]]) {
    const bus = busWith({ list: async () => twoWays, call: (id, action) => id === 'd:B2' ? answer() : Promise.resolve(action === 'peers' ? far : { status: 'sent' }) });
    const { peers, pcs } = await bus.peers(me('here'));
    assert.deepEqual(peers.filter(peer => peer.pc).map(peer => peer.id), ['far'], bad);
    assert.deepEqual(pcs.map(pc => [pc.id, pc.state]), [['h:B', 'connected']], bad);
    assert.equal((await bus.send(me('here'), { to: 'far', message: 'hi' })).results[0].status, 'delivered', bad);
  }
  const good = busWith({ list: async () => twoWays, call: async () => far });
  assert.equal((await good.peers(me('here'))).peers.filter(peer => peer.id === 'far').length, 1);
});

test('a message moves to the other connection only when it surely never went out', async () => {
  const tried = [], remote = failure => ({ list: async () => twoWays, call: async (id, action) => { if (action === 'peers') return [chat('far')]; tried.push(id); if (id === 'd:B2') throw off(failure); return { status: 'sent' }; } });
  assert.equal((await busWith(remote('NOT_CONNECTED')).send(me('here'), { to: 'far', message: 'a' })).results[0].status, 'delivered');
  assert.deepEqual(tried.splice(0), ['d:B2', 'h:B']);
  for (const unsure of ['REMOTE_DISCONNECTED', 'TIMEOUT', 'REMOTE_TIMEOUT']) {
    assert.equal((await busWith(remote(unsure)).send(me('here'), { to: 'far', message: 'a' })).results[0].status, 'failed', unsure);
    assert.deepEqual(tried.splice(0), ['d:B2'], `${unsure}: it may have arrived`);
  }
});

test('a chat of this PC is messaged without waiting for another PC that does not answer', async () => {
  let asked = 0;
  const bus = busWith({ list: async () => { asked += 1; return twoWays; }, call: () => new Promise(() => {}) });
  assert.equal((await bus.send(me('here'), { to: 'other', message: 'hi' })).results[0].status, 'delivered');
  assert.equal((await bus.send(me('here'), { to: 'all', message: 'hi' })).results[0].status, 'delivered');
  assert.equal(asked, 0);
  await assert.rejects(bus.send(me('here'), { to: 'nowhere', message: 'hi' }), { code: 'NOT_FOUND', message: /PC \(lookup_failed\)/ });
});

test('a message waiting for a busy chat outlives a short drop of the connection, and stops when the PC is turned off here', async () => {
  const clockRef = { now: 1_000_000 }, state = { answer: async () => ({ status: 'busy' }) };
  const bus = busWith({ list: async () => twoWays, call: (id, action) => action === 'peers' ? Promise.resolve([chat('far')]) : state.answer() }, undefined, clockRef);
  assert.equal((await bus.send(me('here'), { to: 'far', message: 'hi' })).results[0].status, 'queued');
  state.answer = async () => { throw off('NOT_CONNECTED'); };
  clockRef.now += 5000; await bus.pump();
  assert.equal(bus.snapshot().stats.queued, 1, 'kept while the link is down');
  state.answer = async () => ({ status: 'sent' });
  clockRef.now += 31_000; await bus.pump();
  assert.deepEqual([bus.snapshot().stats.queued, bus.snapshot().stats.delivered], [0, 1]);
  state.answer = async () => ({ status: 'busy' });
  await bus.send(me('here'), { to: 'far', message: 'again' });
  bus.setSettings({ remotePcs: { 'h:B': false, 'd:B2': false } });
  state.answer = async () => { throw new Error('must not be asked'); };
  clockRef.now += 5000; await bus.pump();
  assert.deepEqual([bus.snapshot().stats.queued, bus.snapshot().history.at(-1).reason], [0, 'closed']);
});
