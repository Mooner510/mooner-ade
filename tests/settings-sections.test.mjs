import test from 'node:test';
import assert from 'node:assert/strict';
import { PHONE_HIDDEN, sections, visibleSections } from '../apps/web/src/settings-sections.ts';

test('the phone app lists only the sections it can use; every other window lists all of them', () => {
  assert.deepEqual(visibleSections(false), sections);
  const phone = visibleSections(true).map(item => item.id);
  assert.deepEqual(phone, ['appearance', 'ai', 'chat', 'plugins', 'feedback', 'about']);
  for (const id of PHONE_HIDDEN) assert.ok(sections.some(item => item.id === id) && !phone.includes(id), id);
});
