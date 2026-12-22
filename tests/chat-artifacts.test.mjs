import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chatArtifacts } from '../apps/local-server/src/scheduler/artifacts.js';
import { createSchedRoutes } from '../apps/local-server/src/scheduler/routes.js';
import { dropMarks } from '../apps/web/src/chat-artifact-marks.ts';

const say = text => ({ kind: 'message', blocks: [{ type: 'text', text }] });
function folder(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'chat-art-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'a.md'), '# 결과');
  writeFileSync(path.join(root, 'b.txt'), 'b');
  mkdirSync(path.join(root, '.secret'));
  writeFileSync(path.join(root, '.secret', 'key'), 'x');
  return root;
}

test('a chat answer\'s ADE_ARTIFACT lines name files; missing, hidden and fenced ones do not count', async t => {
  const root = folder(t);
  const answer = await chatArtifacts([
    say(`끝났습니다.\n\nADE_ARTIFACT: a.md\nADE_ARTIFACT: ./a.md\nADE_ARTIFACT: none.zip\nADE_ARTIFACT: .secret/key\n\`\`\`\nADE_ARTIFACT: b.txt\n\`\`\``),
    { kind: 'message', blocks: [{ type: 'thinking', thinking: 'ADE_ARTIFACT: b.txt' }] }
  ], { home: root, cwd: root });
  assert.deepEqual(answer.artifacts.map(file => file.name), ['a.md']);
  assert.deepEqual(answer.found, ['a.md', './a.md']);
});

test('only the lines that became files leave the text, and never those in a code block', () => {
  const text = '끝\n\nADE_ARTIFACT: a.md\nADE_ARTIFACT: none.zip\n```\nADE_ARTIFACT: a.md\n```';
  assert.equal(dropMarks(text, new Set(['a.md'])), '끝\n\nADE_ARTIFACT: none.zip\n```\nADE_ARTIFACT: a.md\n```');
  assert.equal(dropMarks('답\n\nADE_ARTIFACT: a.md\n', new Set(['a.md'])), '답');
  assert.equal(dropMarks(text, new Set()), text);
});

test('the window previews a chat\'s file by its path; an agent or a plugin does not', async t => {
  const root = folder(t);
  const route = createSchedRoutes({ store: {}, executor: {}, host: { chatArtifacts: () => chatArtifacts([say('ADE_ARTIFACT: a.md\nADE_ARTIFACT: b.txt')], { home: root, cwd: root }) } });
  const source = { projectId: 'p', chat: 'c', messages: ['m'], paths: [path.join(root, 'a.md'), path.join(root, 'b.txt')] };
  assert.equal((await route('sched/artifact/chat', source)).artifacts.length, 2);
  assert.equal((await route('sched/artifact', { ...source, index: 1 })).text, 'b');
  await assert.rejects(route('sched/artifact', { ...source, index: 2 }), { code: 'NOT_FOUND' });
  for (const who of ['scheduler', 'some-plugin']) await assert.rejects(route('sched/artifact/chat', source, who), { code: 'NOT_FOUND' });
});
