import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI update notices show both versions and the two actions', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: [fileURLToPath(new URL('../apps/web', import.meta.url))] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-cli-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'notice.cjs');
  await build({
    stdin: {
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { CliUpdateNotice } from './ClaudeUpdateNotice';
        export const claude = renderToStaticMarkup(<CliUpdateNotice agent="claude" />);
        export const codex = renderToStaticMarkup(<CliUpdateNotice agent="codex" />);
      `,
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('../apps/web/src/', import.meta.url)),
    },
    bundle: true,
    jsx: 'automatic',
    platform: 'node',
    format: 'cjs',
    outfile,
    plugins: [{
      name: 'stub-cli-update',
      setup(b) {
        b.onResolve({ filter: /^\.\/claude-update$/ }, args => ({ path: args.path, namespace: 'stub-cli-update' }));
        b.onLoad({ filter: /.*/, namespace: 'stub-cli-update' }, () => ({
          contents: `export function useCliUpdate() { return { status: { installed: true, current: '2.0.0', latest: '2.1.9', outdated: true }, run: { phase: 'idle' }, update() {}, dismiss() {}, snoozed: () => false, snooze() {} }; }`,
          loader: 'js',
        }));
      },
    }],
  });
  const { claude, codex } = require(outfile);
  for (const [name, html] of [['Claude Code', claude], ['Codex', codex]]) {
    assert.ok(html.includes(`${name} 업데이트 가능 (v2.0.0 -&gt; v2.1.9)`));
    assert.match(html, /<button[^>]*>업데이트<\/button><button[^>]*>나중에<\/button>/);
    assert.doesNotMatch(html, /다음 대화부터 적용됩니다/);
  }
});
