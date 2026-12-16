// Side-panel width (apps/web/src/panel-resize.ts): a drag stays inside the panel's limits and leaves
// the rest of the row its reserve. A missing saved value stays missing, so the CSS default remains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function load(t) {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: ['apps/web'] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-panel-resize-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5 }));
  const outfile = join(directory, 'panel-resize.cjs');
  await build({
    stdin: { contents: `export { clampPanelWidth, readPanelWidth, writePanelWidth } from './panel-resize';`, loader: 'ts', resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)) },
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error',
  });
  return require(outfile);
}

test('a panel stays between its limits and leaves the rest of the row', async t => {
  const { clampPanelWidth } = await load(t);
  assert.equal(clampPanelWidth(200, 360, 1100), 360);
  assert.equal(clampPanelWidth(2000, 360, 1100), 1100);
  assert.equal(clampPanelWidth(800, 360, 1100), 800);
  assert.equal(clampPanelWidth(Number.NaN, 360, 1100), 360);
  // Unknown row: only the panel's own limits apply.
  assert.equal(clampPanelWidth(900, 360, 1100, 0, 72), 900);
  // A 1000px row that must keep 72px leaves at most 928, still under the hard max.
  assert.equal(clampPanelWidth(2000, 360, 1100, 1000, 72), 928);
  // A short row cannot go under the panel's minimum.
  assert.equal(clampPanelWidth(500, 360, 1100, 400, 72), 360);
  assert.equal(clampPanelWidth(150.6, 112, 280), 151);
});

test('a saved width is kept, and clearing it returns to the CSS default', async t => {
  const { readPanelWidth, writePanelWidth } = await load(t);
  const saved = new Map();
  const store = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value); },
    removeItem: key => { saved.delete(key); },
  };
  assert.equal(readPanelWidth('ade.orch.panelDrawer', 360, 1100, store), null);
  writePanelWidth('ade.orch.panelDrawer', 720, store);
  assert.equal(readPanelWidth('ade.orch.panelDrawer', 360, 1100, store), 720);
  // Out of range is pulled back in when read, so an old value cannot open a panel past its limits.
  saved.set('ade.orch.panelDrawer', '4000');
  assert.equal(readPanelWidth('ade.orch.panelDrawer', 360, 1100, store), 1100);
  saved.set('ade.orch.panelDrawer', 'nope');
  assert.equal(readPanelWidth('ade.orch.panelDrawer', 360, 1100, store), null);
  writePanelWidth('ade.orch.panelDrawer', null, store);
  assert.equal(saved.has('ade.orch.panelDrawer'), false);
});
