import test from 'node:test';
import assert from 'node:assert/strict';
import { PHONE_HIDDEN, REMOTE_HIDDEN, sections, visibleSections } from '../apps/web/src/settings-sections.ts';

test('the phone app lists only the sections it can use; every other window lists all of them', () => {
  assert.deepEqual(visibleSections(false), sections);
  const phone = visibleSections(true).map(item => item.id);
  assert.deepEqual(phone, ['appearance', 'ai', 'chat', 'plugins', 'feedback', 'about']);
  for (const id of PHONE_HIDDEN) assert.ok(sections.some(item => item.id === id) && !phone.includes(id), id);
  // The orchestration settings are not offered to a window that reaches the PC from elsewhere, a phone or another PC, by default…
  assert.deepEqual(REMOTE_HIDDEN, ['orchestration']);
  assert.deepEqual(visibleSections(false, true).map(item => item.id), sections.map(item => item.id).filter(id => id !== 'orchestration'));
  // …unless that device may save them on the PC (a remote plugin that knows the mode, a device paired with control).
  assert.deepEqual(visibleSections(false, true, true), sections);
  assert.ok(visibleSections(true, true, true).some(item => item.id === 'orchestration'));
});

test('with the PC\'s Orchestrator V1 off its section is listed nowhere, on the PC or elsewhere', () => {
  const ids = list => list.map(item => item.id);
  assert.deepEqual(ids(visibleSections(false, false, false, false)), ids(sections).filter(id => id !== 'orchestration'));
  assert.ok(!ids(visibleSections(true, true, true, false)).includes('orchestration'));
  assert.ok(ids(visibleSections(false, false, false, true)).includes('orchestration'));
});
