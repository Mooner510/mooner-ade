import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

// The pace helpers of apps/web/src/Usage.tsx are pure: cut them out of the source and bundle only them.
const load = async () => {
  const require = createRequire(import.meta.url);
  const { transform } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const source = await readFile(new URL('../apps/web/src/Usage.tsx', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('const HOUR ='), source.indexOf('// One bar per limit window'));
  const { code: js } = await transform(code,{ loader: 'ts', format: 'cjs' });
  const module = { exports: {} };
  new Function('module', 'exports', js)(module, module.exports);
  return module.exports;
};

test('paceLevel: 여유 under 33% or under the time line, then by the share of what the line left that is used too', async () => {
  const { paceLevel } = await load();
  const label = (percent, elapsed) => paceLevel(percent, elapsed).label;
  assert.equal(label(32, 0), '여유');
  assert.equal(label(33, 0), '주의');
  assert.equal(label(49, 50), '여유'); // under the line
  assert.equal(label(50, 50), '주의'); // on the line
  // 33-65% used: 40% of what was left splits 주의 and 경고.
  assert.equal(label(54, 25), '주의');
  assert.equal(label(55, 25), '경고'); // exactly 40%
  assert.equal(label(65, 0), '경고'); // no 위험 in this band
  // From 66% used: 33% and 66%.
  assert.equal(label(66, 50), '주의');
  assert.equal(label(67, 50), '경고');
  assert.equal(label(82, 50), '경고');
  assert.equal(label(83, 50), '위험'); // exactly 66%
  assert.equal(label(66, 0), '위험');
  assert.equal(label(95, 96), '여유');
  assert.equal(label(97, 99), '여유');
});

test('paceLevel: 98% or more is the skull badge whatever the time, and no other badge without a time line', async () => {
  const { paceLevel } = await load();
  for (const elapsed of [0, 50, 99.5, null]) assert.equal(paceLevel(98, elapsed).id, 'skull');
  assert.equal(paceLevel(100, 99).id, 'skull');
  assert.equal(paceLevel(97, null), null);
});

test('elapsedPercent: where "now" sits in a window, and nothing for windows of unknown length', async () => {
  const { elapsedPercent } = await load();
  const now = Date.parse('2026-12-17T10:00:00Z'), hour = 3600_000;
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: now + 2.5 * hour }, now), 50);
  assert.equal(Math.round(elapsedPercent({ key: 'weekly', label: '주간', percent: 1, resetsAt: now + 84 * hour }, now)), 50);
  assert.equal(elapsedPercent({ key: 'auto', label: '자동', percent: 1, resetsAt: now + hour }, now), null);
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: null }, now), null);
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: now - hour }, now), null);
  const monthly = elapsedPercent({ key: 'monthly', label: '월간', percent: 1, resetsAt: Date.parse('2026-12-17T10:00:00Z') + 15.5 * 24 * hour }, now);
  assert.ok(monthly > 40 && monthly < 60);
});
