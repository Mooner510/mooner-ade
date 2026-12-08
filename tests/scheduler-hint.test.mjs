import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HINT_LIMIT, schedulerHint } from '../apps/local-server/src/scheduler/hint.js';

const shell = (id, root, script, extra = {}) => ({ id, name: `c-${id}`, kind: 'shell', scope: { type: 'project', root }, shell: { source: 'inline', script }, ...extra });

test('only the shell and service Commands of the chat\'s project are listed, one line each', () => {
  const commands = [
    shell('a1', '/work/app', '# build it\npnpm build\npnpm test'),
    { id: 's1', name: 'dev', kind: 'service', scope: { type: 'project', root: '/work/app' }, service: { source: 'file', file: '/work/app/dev.sh', args: ['--port', '3000'] } },
    shell('b1', '/work/other', 'make'),
    shell('g1', '', 'echo global', { scope: { type: 'global' } }),
    { id: 'c1', name: 'ask', kind: 'chat', scope: { type: 'project', root: '/work/app' }, chat: { prompt: 'hi' } }
  ];
  assert.equal(schedulerHint(commands, ['/work/app/packages/web']), [
    '# Saved scheduler Commands for this project',
    'Do not run one of these by shell: call sched_run { id, wait: <seconds> } instead. It answers at the end with a digest of the output, which saves your context (a Bash call of the same line is refused once and pointed here).',
    '- c-a1 (id a1): pnpm build; pnpm test',
    '- dev (id s1, service): /work/app/dev.sh --port 3000'
  ].join('\n'));
  assert.equal(schedulerHint(commands, ['/work/application']), '', 'a folder that only starts with the same name is another project');
  assert.equal(schedulerHint([], ['/work/app']), '');
});

test('a long list is cut, and a long script is clipped', () => {
  const many = Array.from({ length: HINT_LIMIT + 3 }, (_, i) => shell(`id${i}`, '/p', `echo ${'x'.repeat(i ? 1 : 300)}`));
  const hint = schedulerHint(many, ['/p']).split('\n');
  assert.equal(hint.length, 2 + HINT_LIMIT + 1);
  assert.equal(hint.at(-1), '(3 more in sched_list)');
  assert.ok(hint[2].endsWith('…') && hint[2].length < 140);
});
