import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
const resolveDir = fileURLToPath(new URL('../apps/web/src', import.meta.url));

test('shortcut overrides, defaults, punctuation and modifier conflicts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ade-keys-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'keys.cjs');
  await build({ stdin: { contents: `export * from './shortcuts'; export { chatKey, chatKeyDefs, validCombo } from './chat-model';`, resolveDir }, bundle: true, platform: 'node', format: 'cjs', outfile });
  const { appKey, appKeyDefs, chatKey, chatKeyDefs, defaultKeys, normalizeCombo, matches, combosOverlap, showAppKey, validCombo, appKeyInTerminal, appKeyInTerminalByDefault, tabCloseBypassKey } = require(outfile);
  const key = (code, modifiers = {}) => ({ code, key: code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });
  assert.equal(new Set(appKeyDefs.map(def => def.id)).size, appKeyDefs.length);
  // The defaults differ by platform (the third argument): ⌘T / ⌘W / ⌘D / ⌘1…9 / ⌘⇧]/[ on a Mac, the Ctrl+Shift family elsewhere.
  assert.equal(appKey({}, 'newTab', false), 'mod+shift+t');
  assert.equal(appKey({}, 'newTab', true), 'meta+t');
  assert.equal(appKey({ newTab: 'alt+k' }, 'newTab', true), 'alt+k');
  assert.deepEqual(['splitRight', 'splitDown'].map(id => appKey({}, id, false)), ['ctrl+shift+d', 'ctrl+shift+e']);
  assert.deepEqual(['splitRight', 'splitDown'].map(id => appKey({}, id, true)), ['meta+d', 'meta+shift+d']);
  assert.deepEqual(['closeTab', 'toggleProjects', 'nextTab', 'prevTab', 'nextTab2'].map(id => appKey({}, id, true)), ['meta+w', 'meta+b', 'meta+shift+]', 'meta+shift+[', '']);
  assert.deepEqual(['closeTab', 'toggleProjects', 'nextTab', 'prevTab', 'nextTab2'].map(id => appKey({}, id, false)), ['mod+shift+w', 'mod+alt+b', '', '', 'ctrl+pagedown']);
  for (const [keys, bypass] of [['ctrl+w', 'ctrl+shift+w'], ['meta+w', 'meta+shift+w'], ['mod+shift+w', 'mod+alt+shift+w'], ['ctrl+f4', 'ctrl+shift+f4'], ['ctrl+alt+shift+w', undefined], ['', undefined]]) {
    assert.equal(tabCloseBypassKey([{ id: 'closeTab', keys }]), bypass);
  }
  assert.equal(tabCloseBypassKey([{ id: 'closeTab', keys: 'meta+w' }, { id: 'closePane', keys: 'mod+shift+w' }]), undefined);
  assert.equal(appKey({}, 'project9', false), 'mod+alt+9');
  assert.equal(appKey({}, 'project9', true), 'meta+9');
  // Keys given up: nothing is bound by default on either platform (the palette still runs them).
  for (const id of ['launcher', 'sendEof', 'closePane', 'feedback', 'feedbackCapture', 'pane1', 'pane9']) for (const mac of [false, true]) assert.equal(appKey({}, id, mac), '', `${id} mac=${mac}`);
  // Ctrl+D is the shell's EOF and Monaco's "add next match": no app key takes it, on either platform.
  for (const mac of [false, true]) assert.ok(!appKeyDefs.some(def => matches(defaultKeys(def, mac), key('KeyD', { ctrlKey: true }))), `plain Ctrl+D mac=${mac}`);
  assert.equal(showAppKey({}, 'launcher'), '', 'a command with no default shows no key');
  assert.ok(matches(appKey({ newTab: 'alt+k' }, 'newTab'), key('KeyK', { altKey: true })));
  assert.ok(!matches(appKey({ newTab: 'alt+k' }, 'newTab'), key('KeyT', { metaKey: true, shiftKey: true })));
  assert.ok(matches('mod+shift+t', key('KeyT', { metaKey: true, shiftKey: true })));
  assert.ok(matches('mod+shift+t', key('KeyT', { ctrlKey: true, shiftKey: true })));
  assert.ok(!matches('meta+shift+t', key('KeyT', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches('ctrl+meta+k', key('KeyK', { ctrlKey: true, metaKey: true })));
  assert.ok(matches('alt+[', key('BracketLeft', { altKey: true, key: '“' })));
  assert.ok(matches('ctrl+,', key('Comma', { ctrlKey: true })));
  assert.ok(matches('f1', key('F1')));
  assert.ok(!validCombo('shift+comma') && !validCombo('shift+bracketleft') && !validCombo('shift+space'));
  assert.ok(validCombo('shift+arrowup') && validCombo('alt+comma'));
  assert.equal(normalizeCombo('shift+ctrl+bracketright'), 'ctrl+shift+]');
  assert.ok(combosOverlap('mod+shift+t', 'meta+shift+t'));
  assert.ok(combosOverlap('mod+shift+t', 'ctrl+shift+t'));
  assert.ok(combosOverlap('ctrl+shift+[', 'shift+ctrl+bracketleft'));
  assert.ok(!combosOverlap('meta+t', 'ctrl+t'));
  assert.doesNotMatch(showAppKey({ nextTab: 'ctrl+bracketright' }, 'nextTab'), /Bracketright/);
  // Feedback inbox keys, and no two default bindings collide; ids must pass the server's appKeys id check.
  assert.ok(matches(appKey({ feedback: 'mod+alt+f' }, 'feedback'), key('KeyF', { ctrlKey: true, altKey: true })));
  assert.ok(!matches(appKey({ feedback: 'mod+alt+f' }, 'feedback'), key('KeyF', { ctrlKey: true, altKey: true, shiftKey: true })));
  assert.equal(chatKey({}, 'modelNext'), 'ctrl+alt+arrowright');
  assert.equal(chatKey({}, 'modelPrev'), 'ctrl+alt+arrowleft');
  assert.equal(chatKey({}, 'effortUp'), 'ctrl+alt+arrowup');
  assert.equal(chatKey({}, 'effortDown'), 'ctrl+alt+arrowdown');
  assert.equal(chatKey({ modelNext: 'meta+k' }, 'modelNext'), 'meta+k');
  for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
    for (const modifiers of [{ shiftKey: true }, { altKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }]) {
      assert.ok(![...appKeyDefs, ...chatKeyDefs].some(def => matches(def.keys, key(code, modifiers)) || matches(def.mac ?? '', key(code, modifiers))), `text selection: ${code}`);
    }
  }
  // Splits are Ctrl+Shift+D / E (⌘D / ⇧⌘D on a Mac), so ^D reaches the shell; ⌘ and Ctrl+Shift keys win over the shell in a terminal, plain Ctrl keys do not.
  assert.ok(matches(appKey({}, 'splitRight', false), key('KeyD', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches(appKey({}, 'splitRight', true), key('KeyD', { metaKey: true })) && matches(appKey({}, 'splitDown', true), key('KeyD', { metaKey: true, shiftKey: true })));
  const ctrlD = { metaKey: false, ctrlKey: true, altKey: false, shiftKey: false };
  assert.ok(appKeyInTerminal({}, 'splitRight', { ...ctrlD, shiftKey: true }), 'split default works inside a terminal');
  assert.ok(appKeyInTerminal({}, 'splitRight', { ...ctrlD, ctrlKey: false, metaKey: true }), '⌘D works inside a terminal');
  assert.ok(!appKeyInTerminal({}, 'splitRight', ctrlD), 'plain ^D reaches the shell');
  assert.ok(appKeyInTerminal({}, 'nextTab2', ctrlD), 'Ctrl+PageDown still switches tabs in a terminal');
  assert.ok(!appKeyInTerminal({ termKeys: { splitRight: false } }, 'splitRight', { ...ctrlD, shiftKey: true }), 'a termKeys choice saved earlier is still honoured');
  assert.ok(!appKeyInTerminal({ appKeys: { newTab: 'ctrl+k' }, termKeys: { newTab: false } }, 'newTab', { ...ctrlD }));
  assert.ok(appKeyInTerminal({ appKeys: { newTab: 'ctrl+k' } }, 'newTab', ctrlD), 'a key the user rebound keeps working in a terminal');
  assert.ok(!appKeyInTerminal({}, 'newTab', ctrlD), 'other plain Ctrl keys stay with the shell');
  assert.ok(appKeyInTerminal({}, 'newTab', { ...ctrlD, shiftKey: true }));
  assert.ok(!appKeyInTerminal({ termKeys: { tab1: false } }, 'tab1', { ...ctrlD, ctrlKey: false, altKey: true }), 'even an Alt key can be left to the shell');
  assert.ok(appKeyInTerminal({ termKeys: { tab1: true } }, 'tab1', { ...ctrlD, ctrlKey: false, altKey: true }));
  assert.ok(appKeyInTerminalByDefault({}, 'splitRight') && appKeyInTerminalByDefault({}, 'newTab') && appKeyInTerminalByDefault({ appKeys: { closeTab: 'ctrl+k' } }, 'closeTab'));
  for (const code of ['ArrowUp', 'ArrowDown']) assert.ok(!appKeyDefs.some(def => matches(def.keys, key(code, { altKey: true }))));
  const definitions = [...appKeyDefs, ...chatKeyDefs];
  for (const [index, def] of definitions.entries()) {
    assert.match(def.id, /^[a-zA-Z][a-zA-Z0-9]{0,23}$/);
    // keys '' = no default (palette commands the user may bind): nothing to collide with. Checked per platform, since a Mac has its own defaults.
    for (const mac of [false, true]) for (const other of definitions.slice(index + 1)) {
      const a = defaultKeys(def, mac), b = defaultKeys(other, mac);
      if (a && b) assert.ok(!combosOverlap(a, b), `${def.id} / ${other.id} mac=${mac}`);
    }
  }
  // The command that is bound to plain Space acts only with the focus on nothing (Workspace `when`); no other default is a bare key.
  assert.equal(appKey({}, 'focusChat', false), 'space');
  for (const def of appKeyDefs) for (const mac of [false, true]) { const keys = defaultKeys(def, mac); if (keys && !/[+]/.test(keys)) assert.ok(['space', 'f1'].includes(keys), `${def.id} ${keys}`); }
});

test('keymap presets: VS Code and IntelliJ keys never collide, the own keys of the user win, and the server accepts the setting', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ade-keymaps-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'keymaps.cjs');
  await build({ stdin: { contents: `export * from './shortcuts'; export { chatKeyDefs, validCombo } from './chat-model';`, resolveDir }, bundle: true, platform: 'node', format: 'cjs', outfile });
  const { appKeyDefs, chatKeyDefs, defaultKeys, appKey, appKeysOf, keymapPreset, keymaps, combosOverlap, validCombo, matches } = require(outfile);
  const key = (code, modifiers = {}) => ({ code, key: code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });
  assert.deepEqual(keymaps.map(item => item.id), ['ade', 'vscode', 'intellij']);
  for (const keymap of ['vscode', 'intellij']) {
    const preset = keymapPreset(keymap);
    for (const id of Object.keys(preset)) assert.ok(appKeyDefs.some(def => def.id === id), `${keymap}: unknown command ${id}`);
    for (const mac of [false, true]) {
      // Every command's key on this platform and keymap: all valid, none empty by a preset, and no two overlap (nor an app key with a chat key).
      const resolved = appKeyDefs.map(def => ({ id: def.id, keys: defaultKeys(def, mac, keymap) })).filter(item => item.keys);
      for (const [index, item] of resolved.entries()) {
        assert.ok(item.keys === 'space' || item.keys === 'f1' || validCombo(item.keys.replace('mod+', 'ctrl+')), `${keymap} mac=${mac} ${item.id} ${item.keys}`);
        for (const other of resolved.slice(index + 1)) assert.ok(!combosOverlap(item.keys, other.keys), `${keymap} mac=${mac}: ${item.id} / ${other.id} share ${item.keys}`);
        for (const chat of chatKeyDefs) if (chat.keys) assert.ok(!combosOverlap(item.keys, chat.keys), `${keymap} mac=${mac}: ${item.id} / chat ${chat.id}`);
      }
      // A preset only sets keys; the keys it leaves alone are the app's.
      for (const def of appKeyDefs) if (preset[def.id]?.[mac ? 'mac' : 'keys'] === undefined) assert.equal(defaultKeys(def, mac, keymap), defaultKeys(def, mac), `${keymap} mac=${mac} ${def.id}`);
      for (const [id, value] of Object.entries(preset)) { const side = value[mac ? 'mac' : 'keys']; if (side !== undefined) assert.ok(side, `${keymap} ${id} would be empty`); }
    }
  }
  // What each IDE users expect.
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'openFile'), false, 'vscode'), 'ctrl+p');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'openFile'), true, 'vscode'), 'meta+p');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'palette'), true, 'intellij'), 'meta+shift+a');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'settings'), false, 'intellij'), 'ctrl+alt+s');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'closeTab'), false, 'intellij'), 'ctrl+f4');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'closeTab'), true, 'intellij'), 'meta+w', 'a Mac keeps ⌘W: it is the same key');
  // Projects give ⌘1…9 up to the tool windows (IntelliJ) and editor groups (VS Code).
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'project1'), true, 'intellij'), 'meta+alt+1');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'pane1'), true, 'vscode'), 'meta+1');
  assert.equal(defaultKeys(appKeyDefs.find(def => def.id === 'pane1'), false), '', 'the app has no pane number keys');
  // appKeysOf: nothing changes for the app's own keymap; a preset sits under the user's choices; one object while nothing changes.
  const own = { newTab: 'alt+k' };
  assert.equal(appKeysOf({ appKeys: own }), own);
  assert.equal(appKeysOf({ appKeys: own, keymap: 'ade' }), own);
  assert.equal(appKeysOf({}), undefined);
  const merged = appKeysOf({ appKeys: own, keymap: 'vscode' });
  assert.equal(merged.newTab, 'alt+k', 'the user\'s own key wins over the preset');
  assert.ok(['ctrl+p', 'meta+p'].includes(merged.openFile), 'the preset of this platform');
  assert.equal(appKeysOf({ appKeys: own, keymap: 'vscode' }), merged);
  assert.notEqual(appKeysOf({ appKeys: own, keymap: 'intellij' }), merged);
  assert.deepEqual(own, { newTab: 'alt+k' }, 'the stored overrides are never written to');
  assert.ok(Object.keys(appKeysOf({ keymap: 'vscode' })).length > 0 && Object.keys(own).length === 1);
  // The keys a preset sets answer to their combos.
  const split = appKeyDefs.find(def => def.id === 'splitRight');
  assert.ok(matches(defaultKeys(split, false, 'vscode'), key('Backslash', { ctrlKey: true })) && matches(defaultKeys(split, true, 'vscode'), key('Backslash', { metaKey: true })));
  assert.ok(!matches(defaultKeys(split, true, 'vscode'), key('Backslash', { ctrlKey: true })), 'a Mac preset key is ⌘ only');
  // The server accepts the three keymaps and nothing else.
  for (const keymap of ['ade', 'vscode', 'intellij']) assert.doesNotThrow(() => validateAppState({ openProjects: [], activeProjectId: '', settings: { keymap } }));
  for (const bad of ['emacs', '', 1, null]) assert.throws(() => validateAppState({ openProjects: [], activeProjectId: '', settings: { keymap: bad } }), { code: 'INVALID_INPUT' });
});

test('a plain Ctrl+letter stays with the editor everywhere, and with any text field on macOS', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ade-keys-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'field.cjs');
  await build({ stdin: { contents: `export * from './shortcuts';`, resolveDir }, bundle: true, platform: 'node', format: 'cjs', outfile });
  const { appKey, appKeyDefs, keyBelongsToField, keyPlace, matches } = require(outfile);
  const key = (code, modifiers = {}) => ({ code, key: code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });
  const ctrlD = key('KeyD', { ctrlKey: true }), cmdD = key('KeyD', { metaKey: true });
  // Monaco's Ctrl+D (add next match) stays the editor's on Windows and macOS; the split key no longer takes it anyway (⌘D on a Mac, Ctrl+Shift+D elsewhere).
  assert.ok(!matches(appKey({}, 'splitRight', false), ctrlD) && !matches(appKey({}, 'splitRight', true), ctrlD));
  assert.ok(keyBelongsToField(ctrlD, 'editor', false) && keyBelongsToField(ctrlD, 'editor', true));
  // The Mac split key ⌘D is Monaco's "add next match" too: inside the editor it is Monaco's, everywhere else the app's.
  assert.ok(keyBelongsToField(cmdD, 'editor', true) && !keyBelongsToField(cmdD, 'editor', false));
  assert.ok(!keyBelongsToField(cmdD, 'text', true) && !keyBelongsToField(cmdD, 'other', true));
  assert.ok(!keyBelongsToField(key('KeyD', { metaKey: true, shiftKey: true }), 'editor', true), '⇧⌘D (split down) stays the app\'s in the editor');
  // A text field (the chat box): macOS leaves plain Ctrl+letter to Cocoa (delete forward).
  assert.ok(!keyBelongsToField(ctrlD, 'text', false));
  assert.ok(keyBelongsToField(ctrlD, 'text', true));
  // Outside a field the app keeps it.
  assert.ok(!keyBelongsToField(ctrlD, 'other', false) && !keyBelongsToField(ctrlD, 'other', true));
  // Only plain Ctrl+letter: Ctrl+Shift+D (split down), Ctrl+Alt+D (^D), ⌘ combos, Alt+digit, Ctrl+PageDown and Ctrl+, stay app keys even in the editor.
  for (const event of [key('KeyD', { ctrlKey: true, shiftKey: true }), key('KeyD', { ctrlKey: true, altKey: true }), key('KeyD', { ctrlKey: true, metaKey: true }),
    key('KeyP', { metaKey: true, shiftKey: true }), key('Digit1', { altKey: true }), key('PageDown', { ctrlKey: true }), key('Comma', { ctrlKey: true }), key('Digit1', { ctrlKey: true }), key('F1')]) {
    for (const mac of [false, true]) for (const place of ['editor', 'text']) assert.ok(!keyBelongsToField(event, place, mac), `${JSON.stringify(event)} ${place} mac=${mac}`);
  }
  // Without a DOM (or for a non-element target) the place is "other".
  assert.equal(keyPlace(null), 'other');
  // The ninth tab/project key goes to the last one, and the label says so.
  assert.equal(appKeyDefs.find(def => def.id === 'tab9').label, '마지막 탭으로 이동');
  assert.equal(appKeyDefs.find(def => def.id === 'project9').label, '마지막 프로젝트로 이동');
  assert.equal(appKeyDefs.find(def => def.id === 'tab8').label, '8번 탭으로 이동');
});

test('app shortcut overrides survive persistence validation; malformed values are rejected', () => {
  const state = appKeys => ({ openProjects: [], activeProjectId: '', settings: { appKeys, chatKeys: { stash: 'ctrl+k' } } });
  const overrides = { newTab: 'meta+alt+k', project9: 'ctrl+9', nextTab: 'alt+bracketright' };
  assert.deepEqual(validateAppState(state(overrides)).settings.appKeys, overrides);
  assert.deepEqual(validateAppState(state({})).settings.appKeys, {});
  assert.deepEqual(validateAppState({ openProjects: [], activeProjectId: '', settings: { termKeys: { splitRight: false, tab1: true } } }).settings.termKeys, { splitRight: false, tab1: true });
  for (const bad of [{ splitRight: 'no' }, [], null, { 'bad id': true }]) assert.throws(() => validateAppState({ openProjects: [], activeProjectId: '', settings: { termKeys: bad } }), { code: 'INVALID_INPUT' });
  for (const bad of [null, [], 'ctrl+k', { newTab: 1 }, { newTab: 'ctrl+k\n' }, { 'bad id': 'ctrl+k' }, Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`tab${i}`, 'alt+k']))]) {
    assert.throws(() => validateAppState(state(bad)), { code: 'INVALID_INPUT' });
  }
});

// Uses the same isolated Chrome endpoint as the sidebar UI tests.
test('shortcut editor changes, cancels, rejects duplicates and resets individual/all bindings', { skip: !process.env.ADE_TEST_CDP }, async t => {
  const bundle = await build({ stdin: { contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { SettingsModal } from './Settings';
    import { defaultSettings } from './Editor';
    function App() {
      const [settings, setSettings] = useState(defaultSettings), [version, setVersion] = useState(0);
      window.saved = settings;
      window.reopen = () => setVersion(value => value + 1);
      return <SettingsModal key={version} initialSection="keys" settings={settings} onChange={setSettings} onClose={() => {}} />;
    }
    createRoot(document.getElementById('root')).render(<App />);
  `, loader: 'tsx', resolveDir }, bundle: true, write: false, jsx: 'automatic', external: ['monaco-editor', 'monaco-editor/*'], format: 'iife' });
  const css = await readFile(new URL('../apps/web/src/style.css', import.meta.url), 'utf8');
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/app.js' ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    res.end(req.url === '/app.js' ? bundle.outputFiles[0].text : `<style>${css}</style><div id="root"></div><script src="/app.js"></script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = process.env.ADE_TEST_CDP;
  const page = await (await fetch(`${endpoint}/json/new?about:blank`, { method: 'PUT' })).json();
  t.after(() => fetch(`${endpoint}/json/close/${page.id}`));
  const socket = new WebSocket(page.webSocketDebuggerUrl), pending = new Map();
  let sequence = 0;
  await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data), request = pending.get(message.id);
    if (request) { pending.delete(message.id); message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result); }
  });
  t.after(() => socket.close());
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails)); return result.result.value;
  };
  const settle = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const click = async label => { await evaluate(`document.querySelector('[aria-label="${label}"]').click()`); await settle(); };
  const press = async (key, code, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers }); await settle(); };
  // click() doesn't focus a button, so explicitly focus the editor before sending native key events.
  const edit = async label => { await evaluate(`document.querySelector('[aria-label="${label} 단축키 변경"]').focus()`); await click(`${label} 단축키 변경`); };
  const resetDisabled = () => evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('단축키 초기화')).disabled`);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}` });
  for (let i = 0; i < 100; i++) { if (await evaluate('!!document.querySelector(".kbd-edit")')) break; await new Promise(resolve => setTimeout(resolve, 30)); }
  assert.equal(await resetDisabled(), true);
  await edit('새 탭'); await press('k', 'KeyK', 1);
  assert.equal(await evaluate('saved.appKeys.newTab'), 'alt+k');
  assert.equal(await resetDisabled(), false);
  await edit('탭 닫기 (분할이면 포커스된 pane만)'); await press('k', 'KeyK', 1);
  assert.match(await evaluate('document.querySelector("[role=alert]").textContent'), /이미 쓰는/);
  assert.equal(await evaluate('saved.appKeys.closeTab'), undefined);
  await press('Escape', 'Escape');
  await edit('다음 탭'); await press('Escape', 'Escape');
  assert.equal(await evaluate('saved.appKeys.nextTab'), undefined);
  await edit('입력 임시 보관 / 복원'); await press('l', 'KeyL', 2);
  assert.equal(await evaluate('saved.chatKeys.stash'), 'ctrl+l');
  await evaluate('reopen()'); await settle();
  assert.equal(await evaluate('saved.appKeys.newTab'), 'alt+k');
  await click('새 탭 단축키 되돌리기');
  assert.deepEqual(await evaluate('saved.appKeys'), {});
  assert.equal(await resetDisabled(), false); // the chat override still exists
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('단축키 초기화')).click()`); await settle();
  assert.deepEqual(await evaluate('[saved.appKeys,saved.chatKeys]'), [{}, {}]);
  assert.equal(await resetDisabled(), true);
  // Entering the displayed default must not leave a redundant override or enable Reset.
  await edit('새 탭'); await press('T', 'KeyT', 4 | 8); // macOS Cmd+Shift+T
  assert.deepEqual(await evaluate('saved.appKeys'), {});
  assert.equal(await resetDisabled(), true);
});
