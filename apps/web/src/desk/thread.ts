// The desk's conversation as it is read. Pure (tests/desk-view.test.mjs).
import type { DeskChat, DeskRequest, DeskState, DeskTarget } from './store';

// What was said and what came of it stand together: a request, the corrections that went into the same turn, and the one answer to them. A block stands where it
// last moved: an answer brings its request down with it, so the newest is always at the end and never apart from what it answers.
export type DeskBlock = { key: string; at: number; requests: DeskRequest[]; answer?: DeskRequest };
export function blocksOf(requests: readonly DeskRequest[]): DeskBlock[] {
  const byId = new Map(requests.map(item => [item.id, item])), working = new Map<string, DeskRequest>(), groups = new Map<string, DeskRequest[]>();
  // `soon`: on its way into that same turn.
  const inTurn = (item: DeskRequest) => !!item.to?.chatId && (item.state === 'working' || (item.state === 'waiting' && !!item.soon));
  for (const item of requests) if (inTurn(item)) working.set(item.to!.chatId!, item);
  for (const item of requests) {
    const lead = item.with && byId.has(item.with) ? item.with : inTurn(item) ? working.get(item.to!.chatId!)!.id : item.id;
    groups.set(lead, [...groups.get(lead) ?? [], item]);
  }
  return [...groups].map(([lead, list]) => {
    const last = byId.get(lead)!, answer = last.result && last.endedAt ? last : undefined; list.sort((a, b) => a.at - b.at);
    return { key: list[0].id, at: answer ? answer.endedAt! : list.at(-1)!.at, requests: list, ...(answer && { answer }) };
  }).sort((a, b) => Number(yours(a)) - Number(yours(b)) || a.at - b.at);
}
// What only the user can move on stays at the end: later answers must not push it out of sight.
const yours = (block: DeskBlock) => block.requests.some(item => item.state === 'choose' || (item.state === 'waiting' && !!item.hold));

// Work comes back as a report, a card of its own: it changed or made files, or its words are laid out as one. A plain answer to a question stays plain.
export const hasPictures = (text: string) => /^[ \t]*(?:`{3,}[ \t]*ade-(?:media|compare)\b|!\[[^\]]*\]\([^)]+\)[ \t]*$)/m.test(text);
// A fence with nothing in it, left by an AI that had nothing to put there.
export const noEmpty = (text: string) => text.replace(/^(`{3,})[\w-]*[ \t]*\n(?:[ \t]*\n)*\1[ \t]*(?:\n|$)/gm, '');
export const isReport = (answer: DeskRequest) => !!answer.note?.changes?.count || !!answer.files?.length || hasPictures(answer.result ?? '') || /^#{1,3} \S/m.test(answer.result ?? '');
// The block above is the same chat's: its name is not said again.
export const sameChat = (above: DeskBlock | undefined, block: DeskBlock) => { const chat = (item?: DeskBlock) => item && (item.answer ?? item.requests.at(-1))?.to?.chatId; return !!chat(block) && chat(above) === chat(block); };
// With one project its name says nothing.
export const severalProjects = (state: DeskState) => state.projects.length > 1;
export const projectName = (state: DeskState, root: string) => state.projects.find(item => item.root === root)?.name ?? root.split(/[\\/]/).filter(Boolean).at(-1) ?? root;
export const chatTitle = (state: DeskState, to: DeskTarget) => state.chats.find(item => item.chatId === to.chatId)?.title || to.title || '채팅';
// A new chat is named after its first request until it gets a title of its own: the same words are not said twice.
const flat = (value: string) => value.replace(/\s+/g, ' ').replace(/…$/, '').trim();
export const same = (text: string, title: string) => !!flat(title) && flat(text).startsWith(flat(title));
// Where a request went, as one line.
export const placeOf = (state: DeskState, to: DeskTarget, request?: DeskRequest) => to.chatId && !(request?.how === 'new' && same(request.text, chatTitle(state, to))) ? { project: projectName(state, to.root), title: chatTitle(state, to) } : { project: projectName(state, to.root), title: '새 채팅' };

// `asking`: its chat has a question or an approval open.
export function statusOf(request: DeskRequest, asking = false): { tone: 'work' | 'wait' | 'done' | 'warn' | 'fail' | 'off'; text: string } {
  const note = request.note;
  switch (request.state) {
    case 'routing': return { tone: 'work', text: request.to ? '보내는 중' : '맡길 채팅을 찾는 중' };
    case 'choose': return { tone: 'warn', text: '어느 채팅에 맡길까요?' };
    case 'waiting': return request.soon ? { tone: 'work', text: '채팅이 준비되면 바로 전달' } : request.hold ? { tone: 'warn', text: request.v1 ? 'V1에서 옮김, 시작 전' : '앞일이 멈춰서 대기 중' } : { tone: 'wait', text: request.to?.fresh ? '차례가 되면 시작' : '하던 일이 끝나면 시작' };
    case 'working': return asking ? { tone: 'warn', text: '답을 기다림' } : { tone: 'work', text: '일하는 중' };
    case 'failed': return request.limit?.on && request.limit.at ? { tone: 'warn', text: `${request.reason ?? ''} ${new Date(request.limit.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}에 이어서 합니다.`.trim() } : { tone: 'fail', text: request.reason || '보내지 못했습니다' };
    case 'stopped': return { tone: 'off', text: request.reason || '중단함' };
    default:
      if (note?.state === 'conflict') return { tone: 'warn', text: note.telling ? '다른 작업과 겹친 부분을 정리하는 중' : '다른 작업과 겹쳐 합치지 못함' };
      if (note?.state === 'dirty') return { tone: 'warn', text: note.telling ? '변경을 저장하는 중' : '저장하지 않은 변경이 있어 합치지 못함' };
      if (note?.state === 'failed') return { tone: 'warn', text: '결과를 합치지 못함' };
      return { tone: 'done', text: '완료' };
  }
}

// The chats beside the conversation: what waits for the user first, then what works, then the rest. What stands in line is in the conversation itself.
export function boardOf(state: DeskState): DeskChat[] {
  const rank = (chat: DeskChat) => chat.asking ? 0 : chat.working ? 1 : 2;
  return state.chats.map((chat, index) => ({ chat, index })).sort((a, b) => rank(a.chat) - rank(b.chat) || a.index - b.index).map(item => item.chat);
}

// The places a request can be given to: `c:<chat>` or `p:<project>` for a new chat there.
export const targetInput = (value: string) => value.startsWith('c:') ? { chatId: value.slice(2) } : value.startsWith('p:') ? { root: value.slice(2) } : undefined;
export function targetOptions(state: DeskState, first?: string, root?: string) {
  const chats = [...state.chats].sort((a, b) => Number(b.chatId === first) - Number(a.chatId === first));
  const projects = [...state.projects].sort((a, b) => Number(b.root === root) - Number(a.root === root));
  return [...chats.map(chat => ({ value: `c:${chat.chatId}`, label: chat.title, hint: chat.project, icon: chat.agent as string })), ...projects.map((project, index) => ({ value: `p:${project.root}`, label: '새 채팅', hint: project.name, icon: 'add', divider: index === 0 && chats.length > 0 }))];
}

// What V1 still has open (`desk/v1`), and what the user reads before the switch brings it over.
export type V1Left = { items: { title: string; root: string; working: boolean; kind: 'task' | 'job' }[]; rules: number; questions: number };
const LISTED = 6;
export function switchText({ items, rules, questions }: V1Left) {
  const place = (root: string) => root ? ` (${root.split(/[\\/]/).filter(Boolean).at(-1) ?? root})` : '';
  const rows = items.slice(0, LISTED).map(item => `- ${item.title}${place(item.root)}: ${item.working ? '하던 일을 계속합니다' : '시작할지 직접 정합니다'}`);
  return [items.length ? `V1에서 하던 작업 ${items.length}개를 옮깁니다.\n${rows.join('\n')}${items.length > LISTED ? `\n- 그 밖에 ${items.length - LISTED}개` : ''}` : '옮길 작업은 없습니다.',
    rules > 0 && `지속 규칙 ${rules}개는 새 채팅에 늘 알립니다.`, questions > 0 && `오케스트레이터가 물어본 질문 ${questions}개는 옮기지 않습니다.`,
    'V1의 대화와 보고서는 그대로 남아 있고, V1로 돌아가면 다시 볼 수 있습니다.'].filter(Boolean).join('\n\n');
}
