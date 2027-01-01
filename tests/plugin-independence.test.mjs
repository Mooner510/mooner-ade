// The app knows no plugin that is installed from outside: what such a plugin may do is what its plugin.json declares and the user approved (docs/PLUGINS.md).
// A name of one in the app's source means a feature of the plugin has moved into the app. Declare it in the plugin API instead.
// The plugins that ship inside the app (apps/desktop/builtin-plugins) are part of it and may be named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const NAMES = [
  ['a plugin id', /['"`](?:mooner-remote|server-shell|admin-shell|cli-gate|orch-stage|plugin-maker|map-factory|feedback-manager|dischrome|mooner-assistant|ade-assistant)['"`]|\bmooner-remote\b/],
  ['the MCP server of another plugin', /\b(?:cli_gate|map_factory|plugin_maker)\b/],
  ['a tool of the server shell plugin', /\bhandoff_(?:wait|write|read|list|remove)\b/],
  ['the MCP server of the server shell plugin', /\bmooner_server\b/],
  ['what a plugin\'s tool answers', /실행이 시작되지 않았습니다|실행 출력의 끝/]
];
// The notes of past releases tell what was, by name. legacy-grants.js is the one exception, for the versions from before API v8 that are still installed.
const SKIP = new Set(['apps/web/src/changelog.json', 'apps/desktop/src/legacy-grants.js']);
const SOURCE = /\.(?:m?[jt]sx?|cjs|json|css|html)$/;
function* sources(folder) {
  for (const item of readdirSync(path.join(root, folder), { withFileTypes: true })) {
    const file = `${folder}/${item.name}`;
    if (item.isDirectory()) { if (!/^(?:node_modules|dist|build|out|vendor)$/.test(item.name)) yield* sources(file); }
    else if (item.isFile() && SOURCE.test(item.name) && !SKIP.has(file)) yield file;
  }
}

test('no plugin from outside is named in the app', () => {
  const found = []; let count = 0;
  for (const file of sources('apps')) {
    count += 1;
    readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, at) => { for (const [what, name] of NAMES) if (name.test(line)) found.push(`${file}:${at + 1} ${what}: ${line.trim().slice(0, 120)}`); });
  }
  assert.ok(count > 200, `only ${count} files were read`);
  assert.deepEqual(found, []);
});
