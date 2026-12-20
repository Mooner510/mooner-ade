// Ctrl/Cmd+Enter in a question card or an AI form (apps/web/src/send-key.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSendKey } from '../apps/web/src/send-key.ts';

const key = (over = {}) => ({ key: 'Enter', code: 'Enter', ctrlKey: false, metaKey: false, ...over });

test('Ctrl+Enter and Cmd+Enter send; Enter and Shift+Enter alone do not (they make a new line)', () => {
  assert.equal(isSendKey(key({ ctrlKey: true })), true);
  assert.equal(isSendKey(key({ metaKey: true })), true);
  assert.equal(isSendKey(key()), false);
  assert.equal(isSendKey(key({ shiftKey: true })), false);
  assert.equal(isSendKey(key({ key: 'a', code: 'KeyA', ctrlKey: true })), false);
});

test('the key still counts while a syllable is being composed (the browser reports it as "Process" on some platforms)', () => {
  assert.equal(isSendKey(key({ key: 'Process', code: 'Enter', ctrlKey: true })), true);
  assert.equal(isSendKey(key({ key: 'Process', code: 'NumpadEnter', metaKey: true })), true);
  assert.equal(isSendKey(key({ key: 'Process', code: 'KeyA', ctrlKey: true })), false);
  assert.equal(isSendKey(key({ key: 'Process', code: 'Enter' })), false, 'without Ctrl or Cmd it is the IME confirming the text');
});
