import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHubClient, validEntry } from '../apps/desktop/src/hub-client.js';
import { createPluginManager, createPluginStore } from '../apps/desktop/src/plugin-core.js';
import { MAX_PLUGIN_NOTES, readChangelog, validNote, validNotes } from '../apps/desktop/src/release-notes.js';
import { startFakeHub } from '../scripts/verify/hub-fake.mjs';

// A plugin's own patch notes (docs/PLUGINS.md "패치노트"): the changelog.json in its package, read from disk when installed and sent
// by the Hub for the market. Every text is data: cut to plain text of a known kind, sorted newest first, never a reason to refuse a plugin.
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ade-plugin-notes-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const item = (kind, title, text = '내용') => ({ kind, title, text });
const note = (version, date = '2026-11-30', items = [item('개선', '제목')]) => ({ version, date, items });

test('validNotes keeps well-formed versions, newest first, once each, at most the cap', () => {
  const list = validNotes([note('0.9.0'), note('0.10.0'), note('0.10.0', '2026-01-01'), note('bad'), 'x', { version: '1.0.0', date: '2026-1-1', items: [item('개선', 'a')] }, note('0.2.0', '2026-11-01', [])], 10);
  assert.deepEqual(list.map(entry => entry.version), ['0.10.0', '0.9.0']);
  assert.equal(list[0].date, '2026-11-30', 'the first copy of a version wins');
  assert.deepEqual(validNotes('nope', 5), []);
  assert.equal(validNotes(Array.from({ length: 50 }, (_, i) => note(`0.${i}.0`)), MAX_PLUGIN_NOTES).length, MAX_PLUGIN_NOTES);
  assert.equal(validNote({ version: '1.0.0', date: '2026-01-01', items: 'x' }), null);
});

test('a note item is plain text of a known kind with the length caps', () => {
  const [entry] = validNotes([note('1.0.0', '2026-01-01', [
    item('신규 기능', 'a'.repeat(200), 'b\u0000\n'.repeat(400)), item('없는 종류', 'x'), item('개선', ''), { kind: '변경', title: 'x', text: 'y', icon: '../evil' }, { kind: '최적화', title: 'x', text: 'y', icon: 'bolt' }
  ])], 5);
  assert.equal(entry.items.length, 3);
  assert.equal(entry.items[0].title.length, 80);
  assert.equal(entry.items[0].text.length, 600);
  assert.ok(!/[\u0000-\u001f]/.test(entry.items[0].text));
  assert.deepEqual(entry.items.slice(1).map(entry => entry.icon), [undefined, 'bolt']);
});

test('a note item may name a topic as plain text; a blank or non-text topic is dropped', () => {
  const [entry] = validNotes([note('1.0.0', '2026-01-01', [
    { kind: '신규 기능', title: 'a', text: 'b', topic: ' 오케스트레이션\u0000 ' }, { kind: '개선', title: 'c', text: 'd', topic: '' }, { kind: '개선', title: 'e', text: 'f', topic: { x: 1 } }, { kind: '개선', title: 'g', text: 'h', topic: 't'.repeat(200) }
  ])], 5);
  assert.deepEqual(entry.items.map(entry => entry.topic), ['오케스트레이션', undefined, undefined, 't'.repeat(80)]);
});

test('readChangelog reads changelog.json in a plugin folder and survives a missing, huge, linked or broken file', t => {
  const dir = temp(t);
  assert.deepEqual(readChangelog(dir), [], 'no file');
  fs.writeFileSync(path.join(dir, 'changelog.json'), JSON.stringify([note('0.1.0', '2026-11-01'), note('0.2.0', '2026-11-02')]));
  assert.deepEqual(readChangelog(dir).map(entry => entry.version), ['0.2.0', '0.1.0']);
  fs.writeFileSync(path.join(dir, 'changelog.json'), '{ not json');
  assert.deepEqual(readChangelog(dir), []);
  fs.writeFileSync(path.join(dir, 'changelog.json'), JSON.stringify([note('0.1.0')]) + ' '.repeat(300 * 1024));
  assert.deepEqual(readChangelog(dir), [], 'too large');
  fs.rmSync(path.join(dir, 'changelog.json'));
  fs.mkdirSync(path.join(dir, 'changelog.json'));
  assert.deepEqual(readChangelog(dir), [], 'a folder is not a file');
});

test('a Hub entry carries the plugin\'s notes through the same filter; an old Hub without them is fine', () => {
  const base = { id: 'demo', version: '1.0.0', sha256: 'a'.repeat(64), name: '데모' };
  assert.equal('notes' in validEntry(base), false);
  assert.deepEqual(validEntry({ ...base, notes: [note('0.9.0'), 'x', note('1.0.0')] }).notes.map(entry => entry.version), ['1.0.0', '0.9.0']);
  assert.deepEqual(validEntry({ ...base, notes: 'x' }).notes ?? [], []);
});

const manifestOf = (id, version) => ({ id, name: `Plugin ${id}`, version, apiVersion: 1, main: 'host.js', source: { hub: true } });
const sealer = () => ({ isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${Buffer.from(text).toString('base64')}`), decryptString: buffer => Buffer.from(buffer.toString().slice(7), 'base64').toString() });
const jsonExtractor = async ({ zip, dest }) => {
  const spec = JSON.parse(fs.readFileSync(zip, 'utf8'));
  for (const [name, data] of Object.entries(spec.files)) { fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true }); fs.writeFileSync(path.join(dest, name), data); }
};
const fakeHost = () => { const child = new EventEmitter(); Object.assign(child, { connected: true, exitCode: null, send() {}, kill() { child.exitCode = 1; child.emit('exit', 1); } }); return child; };

test('the snapshot gives an installed plugin its own notes and the market the notes of the Hub\'s version', async t => {
  const root = temp(t), dir = path.join(root, 'plugins'), fake = await startFakeHub();
  t.after(() => fake.close());
  fs.mkdirSync(path.join(dir, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'demo', 'plugin.json'), JSON.stringify(manifestOf('demo', '1.0.0')));
  fs.writeFileSync(path.join(dir, 'demo', 'host.js'), '// 1.0.0');
  fs.writeFileSync(path.join(dir, 'demo', 'changelog.json'), JSON.stringify([note('0.9.0', '2026-11-01'), note('1.0.0', '2026-11-20')]));
  fs.mkdirSync(path.join(dir, 'bare'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bare', 'plugin.json'), JSON.stringify(manifestOf('bare', '1.0.0')));
  fs.writeFileSync(path.join(dir, 'bare', 'host.js'), '// 1.0.0');
  const store = createPluginStore({ file: path.join(root, 'plugins.bin'), crypto: sealer() });
  store.load();
  const hub = createHubClient({ store, baseUrl: fake.url, name: () => 'ADE · test-pc' });
  const manager = createPluginManager({
    dir, builtinDir: null, dataRoot: path.join(root, 'plugin-data'), stagingRoot: path.join(root, 'staging'), store, nodeBinary: '/node', extractZip: jsonExtractor, hub,
    log: { log() {}, warn() {}, error() {} }, notify() {}, openExternal() {}, spawnHost: () => fakeHost(), ask: async () => 1
  });
  t.after(() => manager.close());
  const start = await hub.deviceStart(); await hub.devicePoll(start);
  const snapshot = manager.rescan();
  assert.deepEqual(snapshot.plugins.find(plugin => plugin.id === 'demo').notes.map(entry => entry.version), ['1.0.0', '0.9.0']);
  assert.deepEqual(snapshot.plugins.find(plugin => plugin.id === 'bare').notes, []);
  fake.publish({ id: 'demo', version: '1.1.0', notes: [note('1.1.0', '2026-12-01'), note('1.0.0', '2026-11-20')] });
  fake.publish({ id: 'fresh', version: '0.1.0' });
  const { hub: market } = await manager.hubCatalog();
  const byId = Object.fromEntries(market.catalog.plugins.map(plugin => [plugin.id, plugin]));
  assert.deepEqual(byId.demo.notes.map(entry => entry.version), ['1.1.0', '1.0.0']);
  assert.deepEqual(byId.fresh.notes, []);
});
