// Side chats ("사이드 채팅", CHAT_MODE_FEATURES.md): a conversation beside a chat that knows everything said there so far and goes on by itself,
// turn after turn. It is a stored chat of its own (chat.js) whose first start forks the main chat's session, so the main conversation never reads what is said
// here and goes on working meanwhile. It only reads: side-guard.js refuses every tool call that could change something.
//   meta.side   (the side chat)  { session, at, resumeAt?, reads? }: the session it forks until it has one of its own, and when; `reads`: files outside the folder are read without asking
//   meta.sides  (the main chat)  [{ id, title, agent? }]: its side chats, in the order they were opened; the helpers the chat gave work to stand there too, with `helper` (account-roles.js)
// It starts with the main chat's own model, tools, instructions and settings on purpose: the request then begins with the same words, so the model's cache of the
// main conversation answers it. Another tool list would have the whole conversation read again at full price.
import { fault } from './files.js';

export const SIDE_LIMIT = 8;
const AGENTS = ['claude', 'codex'];

export const SIDE_RULE = [
  '[사이드 채팅] 이 대화는 지금까지의 본 대화를 복제해 옆 창에서 연 곁다리 대화입니다. 여기서 받는 질문에만 답하세요.',
  '- 본 대화는 따로 계속됩니다. 위에서 하던 작업을 여기서 이어 가지 마세요. 마지막 도구가 중단되었다는 표시는 복제하면서 생긴 것이고, 본 대화에서는 그 작업이 진행 중일 수 있습니다.',
  '- 여기서는 읽기만 할 수 있습니다. 파일 수정, 상태를 바꾸는 명령, MCP 도구, 서브에이전트는 막힙니다. 답에 필요하면 파일을 읽고 검색하세요. 고칠 것이 있으면 무엇을 어떻게 고칠지 말로 알려 주세요.',
  '- 질문과 같은 언어로 답하세요.'
].join('\n');
/** What the agent gets ahead of the first question. A slash command goes to the CLI as it is. */
export const sideLead = text => /^\s*\//.test(text) ? '' : `${SIDE_RULE}\n\n질문:\n`;

const text = value => typeof value === 'string' && value !== '';
export const cleanSide = side => side && text(side.session) ? { session: side.session, at: Number(side.at) || 0, ...(text(side.resumeAt) && { resumeAt: side.resumeAt }), ...(side.reads === true && { reads: true }) } : undefined;
const KEPT = 40; // more than both kinds may have together: a list that grew past it is damaged
export const cleanSides = sides => (Array.isArray(sides) ? sides : []).filter(item => /^[\w-]{1,128}$/.test(item?.id ?? '')).map(({ id, title, agent, helper, owed }) => ({ id, title: typeof title === 'string' ? title : '',
  ...(AGENTS.includes(agent) && { agent }), ...(text(helper?.role) && text(helper.name) && { helper: { role: helper.role, name: helper.name }, ...(Number.isFinite(owed) && { owed }) }) })).slice(0, KEPT);

/** A side chat's name in its tab: the question itself, without the words it quotes. */
export const sideTitle = message => String(message ?? '').split('\n').filter(line => !/^\s*>/.test(line)).join(' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/** The meta a side chat of this chat starts from (chat.js seedChat). `meta` and `state` are the main chat's. */
export function sideMeta({ agent, cwd, meta, state }) {
  if (!AGENTS.includes(agent) || meta.role || meta.side || meta.helper) throw fault('CHAT_UNSUPPORTED', '이 채팅에서는 사이드 채팅을 열 수 없습니다.', 409);
  const session = state.sessionId ?? meta.sessionId;
  if (!session) throw fault('INVALID_INPUT', '첫 답을 받은 뒤에 사이드 채팅을 열 수 있습니다.', 409);
  return {
    agent, cwd, worktreePath: meta.worktreePath, configDir: meta.configDir, auth: meta.auth, account: meta.account, addDirs: meta.addDirs,
    model: meta.model ?? state.model ?? undefined, effort: meta.effort ?? state.effort ?? undefined,
    // The mode that asks for everything that is not known to only read: what is asked is refused (chat.js), and Codex works in its read-only sandbox besides.
    permissionMode: 'default', ...(agent === 'codex' && { sandbox: 'read-only' }),
    interactiveUi: meta.interactiveUi, fileLinks: meta.fileLinks, mediaBlocks: meta.mediaBlocks, colorChips: meta.colorChips, worktreeGuide: meta.worktreeGuide, leanContext: meta.leanContext,
    artifact: meta.artifact, compactWindow: meta.compactWindow, busTag: meta.busTag, tagIn: meta.tagIn, packPrompt: meta.packPrompt,
    rotation: meta.rotation,
    idleCompact: false, // compacting before the cache runs out is for a conversation that goes on for hours
    side: cleanSide({ session, at: Date.now(), resumeAt: meta.resumeAt, reads: meta.permissionMode === 'bypassPermissions' })
  };
}
