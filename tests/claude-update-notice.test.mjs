import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the CLI update lives in Settings: the row shows both versions and the update button, and no chat shows a notice', async t => {
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve('vite', { paths: [fileURLToPath(new URL('../apps/web', import.meta.url))] }))('esbuild');
  const directory = await mkdtemp(join(tmpdir(), 'ade-cli-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outfile = join(directory, 'notice.cjs');
  await build({
    stdin: {
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { CliUpdateRow } from './ClaudeUpdateNotice';
        export const claude = renderToStaticMarkup(<CliUpdateRow agent="claude" />);
        export const codex = renderToStaticMarkup(<CliUpdateRow agent="codex" />);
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
          contents: `export function useCliUpdate() { return { status: { installed: true, current: '2.0.0', latest: '2.1.9', outdated: true }, run: { phase: 'idle' }, update() {}, dismiss() {} }; }`,
          loader: 'js',
        }));
      },
    }],
  });
  const { claude, codex } = require(outfile);
  for (const html of [claude, codex]) {
    assert.ok(html.includes('v2.0.0 → v2.1.9 업데이트 가능'));
    assert.match(html, /<button[^>]*>업데이트<\/button>/);
    assert.doesNotMatch(html, /나중에/);
  }
  const { readFile } = await import('node:fs/promises');
  const chat = await readFile(new URL('../apps/web/src/ChatPane.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(chat, /CliUpdate/, 'no update notice in the chats');
});
