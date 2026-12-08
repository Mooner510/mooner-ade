// What a chat's agent is told at its start about the scheduler Commands of its project (docs/SCHEDULER.md "에이전트가 스스로 등록하는 경우").
// Told only "look in sched_list", a real agent (Haiku, 2026-12-07) ran a saved check by shell three times instead: it has to see that one is there.
// Nothing is added for a project without one, so a chat pays for this only where it can save more than it costs.
import path from 'node:path';

export const HINT_LIMIT = 8;
const inside = (folder, root) => { const rel = path.relative(root, folder); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
const oneLine = text => String(text ?? '').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#')).join('; ');
const clip = (text, max) => text.length > max ? `${text.slice(0, max)}…` : text;

// `folders`: the chat's own folder (and the project's, for a chat in a worktree). A Command counts when its project is one of them or holds one.
export function schedulerHint(commands, folders) {
  const roots = folders.filter(Boolean).map(folder => path.resolve(folder));
  const mine = commands.filter(command => (command.kind === 'shell' || command.kind === 'service') && command.scope?.type === 'project' && command.scope.root
    && roots.some(folder => inside(folder, path.resolve(command.scope.root))));
  if (!mine.length) return '';
  const lines = mine.slice(0, HINT_LIMIT).map(command => {
    const spec = command.kind === 'service' ? command.service : command.shell;
    const what = spec?.source === 'file' ? [spec.file, ...(spec.args ?? [])].join(' ') : oneLine(spec?.script);
    return `- ${command.name} (id ${command.id}${command.kind === 'service' ? ', service' : ''}): ${clip(what, 100)}`;
  });
  return ['# Saved scheduler Commands for this project',
    'Do not run one of these by shell: call sched_run { id, wait: <seconds> } instead. It answers at the end with a digest of the output, which saves your context (a Bash call of the same line is refused once and pointed here).',
    ...lines, ...(mine.length > HINT_LIMIT ? [`(${mine.length - HINT_LIMIT} more in sched_list)`] : [])].join('\n');
}
