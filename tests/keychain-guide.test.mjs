import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeychainGuide, GUIDE_HEIGHT, GUIDE_HTML, placeGuide } from '../apps/desktop/src/keychain-guide.js';

const screen = { x: 0, y: 0, width: 1440, height: 900 };
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the guide goes under the Keychain window with the arrow pointing up at it', () => {
  const dialog = { x: 500, y: 200, width: 434, height: 182 };
  const place = placeGuide(dialog, screen);
  assert.equal(place.arrow, 'up');
  assert.equal(place.y, 200 + 182);
  assert.equal(place.x + place.width / 2, dialog.x + dialog.width / 2, 'centered under the window');
  assert.equal(overlaps(place, dialog), false);
});

test('without room below, the guide goes over the window and the arrow points down', () => {
  const dialog = { x: 500, y: 650, width: 434, height: 182 };
  const place = placeGuide(dialog, screen);
  assert.equal(place.arrow, 'down');
  assert.equal(place.y, 650 - GUIDE_HEIGHT);
  assert.equal(overlaps(place, dialog), false);
});

test('the guide stays inside the display it is on, including a display above the main one', () => {
  const above = { x: -132, y: -1440, width: 2560, height: 1415 };   // an external display above the main one: negative coordinates
  const place = placeGuide({ x: -132, y: -1103, width: 434, height: 182 }, above);
  assert.ok(place.x >= above.x && place.x + place.width <= above.x + above.width);
  assert.ok(place.y >= above.y && place.y + place.height <= above.y + above.height);
  const corner = placeGuide({ x: 1300, y: 300, width: 434, height: 182 }, screen);
  assert.ok(corner.x + corner.width <= screen.width, 'clamped at the right edge');
});

test('the text names the button and warns that "허용" alone repeats', () => {
  assert.match(GUIDE_HTML, /항상 허용/);
  assert.match(GUIDE_HTML, /다시 묻지 않습니다/);
  assert.match(GUIDE_HTML, /"허용"<\/b>만 누르면/);
  assert.doesNotMatch(GUIDE_HTML, /<script/i);
});

test('the guide shows while the Keychain window is up, follows it, and goes away with it', () => {
  const calls = [];
  let dialogs = [];
  class FakeWindow {
    constructor(options) { calls.push(['new', options.focusable, options.transparent, options.webPreferences.nodeIntegration]); this.visible = false; this.destroyed = false; this.webContents = { executeJavaScript: async script => { calls.push(['js', script]); } }; }
    setIgnoreMouseEvents(value) { calls.push(['ignore', value]); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() { calls.push(['all-workspaces']); } async loadURL() {}
    setBounds(bounds) { calls.push(['bounds', bounds.y]); }
    isVisible() { return this.visible; } isDestroyed() { return this.destroyed; }
    showInactive() { this.visible = true; calls.push(['show']); } hide() { this.visible = false; calls.push(['hide']); }
    destroy() { this.destroyed = true; calls.push(['destroy']); }
  }
  let docks = 0;
  const guide = createKeychainGuide({ BrowserWindow: FakeWindow, screen: { getDisplayMatching: () => ({ workArea: screen }) }, windows: () => dialogs, interval: 1_000_000, restoreDock: () => { docks++; } });
  guide.start();
  assert.deepEqual(calls, [], 'nothing shows before the Keychain window exists');
  dialogs = [{ x: 500, y: 200, width: 434, height: 182 }];
  guide.stop(); guide.start();   // start() ticks at once
  assert.deepEqual(calls.filter(call => call[0] === 'new'), [['new', false, true, false]], 'never takes focus, no Node in the page');
  assert.ok(calls.some(call => call[0] === 'show'));
  assert.ok(calls.some(call => call[0] === 'js' && call[1].includes('"up"')));
  guide.stop();
  assert.ok(calls.some(call => call[0] === 'destroy'));
  // setVisibleOnAllWorkspaces with visibleOnFullScreen makes Electron hide the Dock and the menu bar of the whole app for good.
  assert.equal(calls.some(call => call[0] === 'all-workspaces'), false, 'the guide never touches the app\'s process type');
  assert.ok(docks >= 1, 'the Dock is restored when the guide ends');
});
