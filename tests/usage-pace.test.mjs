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

test('paceLevel: 여유 up to 10% or 4 points under the line, then 주의, 경고, 위험 by how far usage is ahead', async () => {
  const { paceLevel } = await load();
  const label = (percent, elapsed) => paceLevel(percent, elapsed).label;
  assert.equal(label(10, 0), '여유');
  assert.equal(label(40, 56), '여유');
  assert.equal(label(46, 50), '여유'); // exactly 4 under
  assert.equal(label(47, 50), '주의');
  assert.equal(label(58, 50), '주의'); // exactly 8 over
  assert.equal(label(59, 50), '경고');
  assert.equal(label(65, 50), '경고'); // exactly 15 over
  assert.equal(label(66, 50), '위험');
  assert.equal(label(100, 99), '주의');
});

test('elapsedPercent: where "now" sits in a window, and nothing for windows of unknown length', async () => {
  const { elapsedPercent } = await load();
  const now = Date.parse('2026-12-17T10:00:00Z'), hour = 3600_000;
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: now + 2.5 * hour }, now), 50);
  assert.equal(Math.round(elapsedPercent({ key: 'weekly', label: '주간', percent: 1, resetsAt: now + 84 * hour }, now)), 50);
  assert.equal(elapsedPercent({ key: 'auto', label: 'Cursor', percent: 1, resetsAt: now + hour }, now), null);
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: null }, now), null);
  assert.equal(elapsedPercent({ key: 'session', label: '5시간', percent: 1, resetsAt: now - hour }, now), null);
  const monthly = elapsedPercent({ key: 'monthly', label: '월간', percent: 1, resetsAt: Date.parse('2026-12-17T10:00:00Z') + 15.5 * 24 * hour }, now);
  assert.ok(monthly > 40 && monthly < 60);
});
