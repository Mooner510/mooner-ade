// What a working chat says and does right now, for the row of its request (docs/DESK.md "화면"): the text it wrote last in this turn and the step it is on, in the
// user's words. A window asks for it while a chat works (`desk/live`); nothing is sent for it and nothing of it is stored.
import path from 'node:path';
import { isTodoTool } from '../chat-todos.js';
import { masked } from '../orchestration/live-line.js';

export const LIVE = { say: 600, doing: 90, kept: 4000 };
const flat = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const clip = (value, max) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const nameOf = file => typeof file === 'string' && file.trim() ? path.posix.basename(file.replace(/\\/g, '/')) : '';

// One tool call in plain words. A command is told by its description when that is in the user's language, never by its text (it can hold a secret).
export function doingOf(name, input) {
  const args = input && typeof input === 'object' ? input : {}, file = nameOf(args.file_path ?? args.notebook_path ?? args.path);
  switch (name) {
    case 'Read': return file ? `${file} 읽는 중` : '파일 읽는 중';
    case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return file ? `${file} 고치는 중` : '파일 고치는 중';
    case 'Patch': { const files = (Array.isArray(args.changes) ? args.changes : Array.isArray(args.locations) ? args.locations : []).map(item => nameOf(item?.path)).filter(Boolean); return files.length ? `${files[0]}${files.length > 1 ? ` 외 ${files.length - 1}개` : ''} 고치는 중` : '파일 고치는 중'; }
    case 'Glob': case 'Grep': return '코드에서 찾는 중';
    case 'WebFetch': case 'WebSearch': return '웹에서 찾는 중';
    case 'Task': case 'Agent': return '일을 나눠 맡기는 중';
    case 'Bash': case 'PowerShell': case 'Monitor': { const said = flat(args.description); return /[가-힣]/.test(said) ? clip(masked(said), LIVE.doing) : '명령 실행 중'; }
    default: return '도구 쓰는 중';
  }
}
// The end of a long text, from the start of a paragraph.
export function sayOf(text) {
  const whole = String(text ?? '').replace(/```[\s\S]*?(?:```|$)/g, '')
    // A file is called by its name; one that is still being written is left out.
    .replace(/\[\[file:([^\]\n]*)\]\]/g, (_, file) => `\`${nameOf(file.replace(/(?::\d+){1,2}$/, '').replace(/\/+$/, ''))}\``).replace(/\[\[[^\]\n]*\]?$/, '')
    .replace(/(^|[\s(`'"])(?:\/[^\s/`'")]+){3,}/g, (found, before) => `${before}${nameOf(found)}`).trim();
  if (whole.length <= LIVE.say) return masked(whole);
  const tail = whole.slice(-LIVE.say), at = tail.indexOf('\n');
  return masked(at >= 0 && at < LIVE.say / 2 ? tail.slice(at + 1).trim() : `…${tail}`);
}

export function createLive() {
  const chats = new Map(); // chat key -> { text, doing }
  const of = key => { let held = chats.get(key); if (!held) chats.set(key, held = { text: '', doing: '' }); return held; };
  return {
    take(key, event) {
      if (event.kind === 'result') { chats.delete(key); return; }
      if (event.parentToolUseId) return; // a subagent's: the chat itself is waiting for it
      if (event.kind === 'user') { if (!event.by) chats.delete(key); return; }
      if (event.kind === 'delta') {
        if (event.phase === 'start') of(key).open = true;
        else if (event.phase === 'thinking') of(key).doing = '생각하는 중';
        else if (event.phase === 'text' && typeof event.text === 'string') { const held = of(key); held.text = `${held.open ? '' : held.text}${event.text}`.slice(-LIVE.kept); held.open = false; held.doing = '답을 쓰는 중'; }
        else if (event.phase === 'tool' && typeof event.name === 'string' && !isTodoTool(event.name)) of(key).doing = doingOf(event.name, event.input);
        return;
      }
      if (event.kind !== 'message' || event.role === 'user') return;
      const blocks = Array.isArray(event.blocks) ? event.blocks : [], said = blocks.filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n').trim(), tool = blocks.findLast(block => block?.type === 'tool_use' && !isTodoTool(block.name));
      if (said) { of(key).text = said.slice(-LIVE.kept); of(key).open = false; }
      if (tool) of(key).doing = doingOf(tool.name, tool.input);
    },
    of: key => { const held = chats.get(key); return { say: held?.text ? sayOf(held.text) : '', doing: held?.doing ?? '' }; },
    clear: () => chats.clear()
  };
}
