// Where a Command sits among the others (docs/SCHEDULER.md "하위 Command"), and which Commands it may run.
// Sub-commands are stored on their parent (`children`), not in the top-level list. Depth 0 is that list.
// A Command may run: every depth-0 Command, every Command at its own depth, every Command inside its own subtree, and its parent one step up.
import { josa } from './josa.js';
import { fault } from '../files.js';

// One entry per Command: the Command, its parent Command or null, and its depth (0 is the top list).
export function flatten(commands, parent = null, depth = 0, out = []) {
  for (const command of commands) {
    out.push({ command, parent, depth });
    if (command.children?.length) flatten(command.children, command, depth + 1, out);
  }
  return out;
}

// `caller` may run `target`. Both are entries from `flatten`. A missing Command is not callable.
export function canCall(flat, callerId, targetId) {
  const caller = flat.find(item => item.command.id === callerId);
  const target = flat.find(item => item.command.id === targetId);
  if (!caller || !target) return false;
  if (target.depth === 0 || target.depth === caller.depth) return true;
  for (let parent = target.parent; parent; parent = flat.find(item => item.command.id === parent.id)?.parent ?? null) {
    if (parent.id === caller.command.id) return true;
  }
  return caller.parent?.id === target.command.id;
}

// Every Command a workflow names: a step it runs, and a service a condition watches.
export function commandRefs(command) {
  if (command.kind !== 'workflow' || !command.workflow) return [];
  const ids = [];
  const walk = condition => {
    for (const item of condition?.items ?? []) {
      if (item.items) walk(item);
      else if (item.commandId) ids.push(item.commandId);
    }
  };
  for (const node of command.workflow.nodes) {
    if (node.type === 'command' && node.commandId) ids.push(node.commandId);
    walk(node.condition);
    for (const branch of node.branches ?? []) walk(branch.condition);
  }
  return [...new Set(ids)];
}

// Saving `command` into a tree whose flat index is `flat` (the command already replaced in it).
export function callError(flat, command) {
  if (command.kind !== 'workflow') return null;
  for (const id of commandRefs(command)) {
    const target = flat.find(item => item.command.id === id);
    const step = command.workflow.nodes.find(node => node.type === 'command' && node.commandId === id);
    if (!target) {
      const where = step?.name ?? id;
      return fault('INVALID_INPUT', step ? `단계 "${where}"${josa(where, '이/가')} 실행할 Command가 없습니다.` : '조건이 없는 Command를 봅니다.');
    }
    if (!canCall(flat, command.id, id)) {
      const name = target.command.name;
      return fault('INVALID_INPUT', `"${name}"${josa(name, '은/는')} 여기서 호출할 수 없습니다. 같은 단계의 Command, 자신의 하위 Command, 바로 위 Command, 맨 위 Command만 호출할 수 있습니다.`);
    }
  }
  return null;
}
