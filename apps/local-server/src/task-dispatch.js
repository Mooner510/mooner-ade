// "새 작업 보내기" (docs/CHAT_MODE_FEATURES.md §3): a new chat in a project the user picked in the palette, opened and sent here so the window that
// asked can stay on what it shows. The host opens the chat the way a window does (`chat/open`: the project's last picks, its worktree default, the
// account Settings names) and the text goes as the user's own message. Nothing here calls a model.
import path from 'node:path';
import { fault } from './files.js';

export const TASK_AGENTS = ['claude', 'codex', 'grok'];
export const TASK_TEXT_MAX = 100_000;
// The first moments of the send are awaited: a refusal then (no login, no API key, the CLI missing) closes the empty chat again and the task fails,
// so the text goes back to whoever typed it. Past this the agent is starting (a worktree's setup command can hold it for minutes): a send that
// fails then leaves the chat, with the message in its thread, and `onLateError` tells the windows.
export const TASK_SEND_GRACE = 2000;

const pick = /^[\w.\[\],=:-]{1,200}$/; // a model or Effort id, never free text (chat/open checks it again for the agent)
export function taskText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > TASK_TEXT_MAX || text.includes('\0')) throw fault('INVALID_INPUT', '보낼 내용을 입력하세요.');
  return text;
}
export function taskFields(input) {
  const { root, agent, model, effort, text } = input ?? {};
  if (typeof root !== 'string' || !path.isAbsolute(root) || root.length > 4096 || root.includes('\0')) throw fault('INVALID_INPUT', '프로젝트 경로를 확인하세요.');
  if (!TASK_AGENTS.includes(agent)) throw fault('INVALID_INPUT', '잘못된 에이전트입니다.');
  if (model !== undefined && (typeof model !== 'string' || !pick.test(model))) throw fault('INVALID_INPUT', '잘못된 모델입니다.');
  if (effort !== undefined && (typeof effort !== 'string' || !pick.test(effort))) throw fault('INVALID_INPUT', '잘못된 Effort입니다.');
  return { root, agent, ...(model && { model }), ...(effort && { effort }), text: taskText(text) };
}

// open(task) -> { chat, info, discard() }: the opened chat (`send(text)`), what the windows need to show it ({ root, projectId, chatId, agent, cwd }),
// and how to close and forget it again. Returns `info` once the chat took the message (or is still starting after `grace`).
export function createTaskStarter({ open, onLateError = () => {}, grace = TASK_SEND_GRACE, wait = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()) }) {
  return async function start(task) {
    const { chat, info, discard } = await open(task);
    const sending = Promise.resolve().then(() => chat.send(task.text));
    const early = await Promise.race([sending.then(() => null, error => error ?? new Error('보내지 못했습니다.')), wait(grace).then(() => undefined)]);
    if (early) { await Promise.resolve().then(discard).catch(() => {}); throw early; }
    if (early === undefined) sending.catch(error => onLateError(info, error));
    return info;
  };
}
