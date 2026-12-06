// What a finished plan can do on its own (Plan mode of Claude and Cursor): approve itself (자동 계획), or be handed to another model or provider with a short
// digest of what the planning learned (계획서 전달), so the model that builds it does not read the same files again. Pure, so node tests load it.
import { EFFORTS } from './chat-claude.js';

const AGENTS = ['claude', 'codex', 'cursor'];
const MODEL = /^[\w.\[\],=:-]{1,200}$/;
/** Claude's ExitPlanMode and Cursor's create_plan ('계획 승인') both end planning with a plan to approve. */
export const PLAN_TOOLS = ['ExitPlanMode', '계획 승인'];
export const isPlanRequest = event => event?.kind === 'approval' && event.phase === 'request' && PLAN_TOOLS.includes(event.tool) && typeof event.input?.plan === 'string' && event.input.plan.trim().length > 0;
/** Codex's Plan mode is a read-only sandbox with no plan to approve, so neither feature applies to it. */
export const planFlowAgent = agent => agent === 'claude' || agent === 'cursor';

/** `{ agent, model, effort? }` or null (off). Anything else is refused. */
export function validPlanHandoff(value) {
  if (value === null) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!AGENTS.includes(value.agent) || typeof value.model !== 'string' || !MODEL.test(value.model)) return false;
  return value.effort === undefined || (value.agent !== 'cursor' && EFFORTS.includes(value.effort));
}
export const cleanPlanHandoff = value => value && validPlanHandoff(value) ? { agent: value.agent, model: value.model, ...(value.effort && { effort: value.effort }) } : null;

/** The mode the new chat works in: Auto where the agent has one, else what the agent offers closest to it (Cursor's own agent mode is 'default'). */
export const handoffMode = agent => agent === 'cursor' ? 'default' : 'auto';

const clip = (text, max) => { const value = String(text ?? '').trim(); return value.length > max ? `${value.slice(0, max).trimEnd()}…` : value; };
const READERS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The context the planning gathered, cut short: what the user asked, the files it looked at, and its last remarks. Everything before a /clear is left out. */
export function planDigest(events, { requests = 6, requestChars = 800, files = 25, notes = 3, noteChars = 700 } = {}) {
  const list = Array.isArray(events) ? events : [];
  const cut = list.map(event => event.kind).lastIndexOf('divider');
  const mine = cut >= 0 ? list.slice(cut + 1) : list;
  const asked = mine.filter(event => event.kind === 'user' && typeof event.text === 'string' && event.text.trim() && event.by !== 'ade').map(event => clip(event.text, requestChars)).slice(-requests);
  const seen = new Map(), said = [];
  for (const event of mine) {
    if (event.kind !== 'message' || event.role === 'user' || event.parentToolUseId) continue;
    for (const block of event.blocks ?? []) {
      if (block.type === 'tool_use' && READERS.has(block.name)) {
        const target = block.input?.file_path ?? block.input?.notebook_path ?? block.input?.path ?? block.input?.pattern;
        if (typeof target === 'string' && target) { const edited = block.name !== 'Read' && block.name !== 'Grep' && block.name !== 'Glob' && block.name !== 'LS' && block.name !== 'NotebookRead'; seen.set(target, (seen.get(target) ?? false) || edited); }
      } else if (block.type === 'text' && block.text?.trim()) said.push(block.text);
    }
  }
  const paths = [...seen.keys()].slice(-files);
  return { requests: asked, files: paths.map(file => ({ file, edited: seen.get(file) })), notes: said.slice(-notes).map(text => clip(text, noteChars)) };
}

/** The first message of the chat that carries the plan out. */
export function handoffPrompt({ plan, digest, from }) {
  const lines = ['다른 채팅에서 세운 계획을 이어받아 구현합니다. 조사와 계획은 이미 끝났으니 같은 조사를 처음부터 다시 하지 말고, 아래 계획서와 맥락 요약을 근거로 바로 구현을 시작하세요. 계획서만으로 부족한 부분만 해당 파일을 직접 읽어 확인하세요.'];
  if (from) lines.push('', `계획을 세운 곳: ${from}`);
  if (digest?.requests?.length) lines.push('', '## 사용자 요청', ...digest.requests.map((text, index) => digest.requests.length > 1 ? `${index + 1}. ${text}` : text));
  lines.push('', '## 계획서', String(plan).trim());
  const context = [];
  if (digest?.files?.length) context.push(`- 계획 단계에서 살펴본 파일: ${digest.files.map(item => item.file).join(', ')}`);
  for (const note of digest?.notes ?? []) context.push(`- 계획 단계의 메모: ${note.replace(/\s*\n+\s*/g, ' ')}`);
  if (context.length) lines.push('', '## 맥락 요약', ...context);
  return lines.join('\n');
}

/** Said to the model that made the plan when its approval is a hand-off: it must not start the work. planVerdict (web) reads the same sentence. */
export const PLAN_HANDED_OFF = 'The user approved this plan and handed it off to another model, which carries it out in a new chat. Do not carry it out here and do not revise the plan.';
