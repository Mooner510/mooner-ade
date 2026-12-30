// Every line the chat uses to point at a feature, in one place: the one-time pointer cards (HINTS), and the
// message box's placeholder (composerPlaceholder). A new feature gets its line here, not a new card in ChatPane.
// Texts name keys as {id}: a chat key id from chat-model `chatKeyDefs` (shown with the user's own binding) or a fixed combo like {shift+tab} or {escape}.
// Least intrusive first: a placeholder or a menu line costs the user nothing, and a pointer card (HINTS) only right
// after the user did by mouse what a key does. All of them stop when 설정 › 팁 is off. Pure (no React), so node tests load it.

export type GuideText = string;

/** One-time pointer cards next to the control they explain (Hint.tsx). `id` is also the hintsSeen entry; the card shows once the pane asks for it (ChatPane `hintCandidates`). */
export const HINTS: Record<string, { title: string; text: GuideText; wide?: boolean }> = {
  keymodel: { title: '모델은 단축키로도 바꿀 수 있어요', text: '입력창에서 {modelNext}, {modelPrev}로 다음/이전 모델로 넘어가요.' },
  keyeffort: { title: 'Effort도 단축키로 바꿀 수 있어요', text: '입력창에서 {effortUp}로 올리고 {effortDown}로 내려요.' },
  keymode: { title: '권한 모드도 단축키로 바꿀 수 있어요', text: '입력창에서 {shift+tab}을 누를 때마다 다음 모드로 넘어가요.' },
  keystash: { title: '쓰던 입력은 보관해 둘 수 있어요', text: '지우는 대신 {stash}로 보관하고, 다른 요청을 보낸 뒤 {stash}로 다시 꺼내요.', wide: true },
  keyturn: { title: '맨 아래로는 키로 돌아올 수 있어요', text: '입력창에서도 {threadBottom}로 맨 아래로 돌아와요.', wide: true },
  modeedit: { title: '권한 모드 목록을 고를 수 있어요', text: '설정 > AI 도구 > Claude, Codex의 모드 간소화로 자동, 계획, Bypass만 남기거나 모든 모드를 다시 볼 수 있어요. 계획 승인 버튼도 같이 줄어요.' },
  planauto: { title: '계획을 자동으로 승인할 수 있어요', text: '계획 모드에서는 권한 모드 옆에 자동 계획 버튼이 생겨요. 켜 두면 계획이 끝나는 순간 확인 없이 승인하고 자동 모드로 시작해요. 계획서는 대화에서 언제든 펼쳐 볼 수 있어요.' },
  planhandoff: { title: '계획서를 다른 모델로 넘겨 비용을 아껴요', text: '계획 모드에서 계획서 전달 버튼으로 구현할 모델을 고르면, 승인했을 때 그 모델이 새 채팅에서 계획서와 조사 요약만 받아 바로 시작해요. 다른 Provider도 고를 수 있어요.' },
  tocli: { title: '언제든 CLI로 전환할 수 있어요', text: '이 버튼을 누르면 지금 대화를 터미널(CLI)에서 그대로 이어가요. 익숙한 CLI 화면이 필요할 때 써 보세요.' },
  stats: { title: '이번 세션의 통계를 볼 수 있어요', text: '토큰, 비용, 도구 사용과 컨텍스트가 어떻게 늘었는지 이 버튼에서 한눈에 확인해요.' },
};

/** A text split into words and keys, for rendering the keys as <kbd>. `key` resolves an id or combo to how it is shown. */
export function guideParts(text: GuideText, key: (name: string) => string): ({ text: string } | { key: string })[] {
  return text.split(/(\{[\w+]+\})/).filter(Boolean).map(part => /^\{[\w+]+\}$/.test(part) ? { key: key(part.slice(1, -1)) } : { text: part });
}
/** The same as plain text (placeholders, titles). */
export const guideLine = (text: GuideText, key: (name: string) => string) => guideParts(text, key).map(part => 'key' in part ? part.key : part.text).join('');

/** The message box's placeholder for where the chat is: a steady line while it answers (what Enter, Tab and Esc do now), the stash when one is kept, and when idle
 *  one feature line that changes with each finished turn (never the same line twice in a row, never while typing). Tips off: only the plain defaults. */
export type PlaceholderInput = { oneLine: boolean; busy: boolean; stash: boolean; foldIn: boolean; agent: string; modSend: boolean; tips: boolean; turns: number; noKeyboard?: boolean; orchestrator?: boolean; runnerName?: string; topic?: string };
// Name the recipient even when the runner and orchestrator composers are both visible.
export const orchIdleLine = (input: Pick<PlaceholderInput, 'oneLine' | 'topic'>) => input.topic && !input.oneLine
  ? `「${input.topic}」에 대해 오케스트레이터에게 메시지 보내기`
  : '오케스트레이터에게 메시지 보내기';
export const IDLE_LINES: GuideText[] = [
  '!명령으로 셸 실행, /btw 곁가지 질문, ↑ 이전 메시지',
  '{find} 대화 안 찾기, {threadBottom} 맨 아래로',
  '{copyAnswer} 마지막 답변 복사, {stash} 입력 임시 보관',
  '{mod+shift+l} 편집기·터미널에서 고른 내용 보내기, {mod+slash} 단축키 한눈에 보기',
];
export function composerPlaceholder(input: PlaceholderInput, key: (name: string) => string): string {
  const send = input.modSend ? 'Cmd/Ctrl+Enter' : 'Enter';
  if (input.runnerName && !input.busy && !input.stash) return `${input.runnerName}에게 메시지 보내기`;
  if (input.orchestrator && !input.busy && !input.stash) return orchIdleLine(input);
  // While the orchestrator works its one turn: say where a new message goes (into this turn now, or after it), in the user's words.
  if (input.orchestrator && input.busy && !input.stash) {
    const cuts = input.agent === 'cursor' || input.agent === 'grok';
    if (input.foldIn) return input.noKeyboard ? '일하는 중, 보내면 지금 턴에 반영돼요' : input.oneLine ? `일하는 중, ${send}: 지금 반영, Tab: 끝난 뒤` : `${send}: 지금 턴에 반영, Tab: 턴이 끝나면 보냄, Esc: 중단`;
    if (!cuts) return '턴이 끝나면 순서대로 보내요';
  }
  // A phone has no keyboard shortcuts: no key names, no feature lines that are all keys.
  if (input.noKeyboard) return input.stash ? '보관된 입력이 있습니다' : input.busy ? (input.foldIn ? '응답 중, 입력해 끼워 넣기' : (input.agent === 'cursor' || input.agent === 'grok') ? '응답을 끊고 바로 보내기' : '응답이 끝나면 순서대로 보냅니다') : '작업을 설명하거나 질문하세요, !명령으로 셸 실행';
  if (input.oneLine && input.busy && !input.stash) return input.foldIn ? '응답 중, 입력해 끼워 넣기' : (input.agent === 'cursor' || input.agent === 'grok') ? '응답을 끊고 바로 보내기' : '응답이 끝나면 순서대로 보냅니다';
  if (input.stash) return `보관된 입력이 있습니다 (${key('stash')}로 복원)`;
  if (input.busy) return input.foldIn ? `${send}: 지금 끼워 넣기, Tab: 끝난 뒤 보내기, Esc: 중단` : (input.agent === 'cursor' || input.agent === 'grok') ? 'Enter: 응답을 끊고 바로 보내기, Tab: 끝난 뒤 보내기, Esc: 중단' : '응답이 끝난 뒤 순서대로 전송합니다';
  if (!input.tips || input.turns === 0) return '작업을 설명하거나 질문하세요, !명령으로 셸 실행';
  return guideLine(IDLE_LINES[(input.turns - 1) % IDLE_LINES.length], key);
}

/** The cold-cache question before a send can also turn on the compact that prevents it next time (/idlecompact on), when it is off for this chat and tips are on. */
export const idleCompactOffer = ({ agent, tips, idleCompactOn }: { agent: string; tips: boolean; idleCompactOn: boolean | undefined }) => agent === 'claude' && tips && idleCompactOn !== true;

/** What waits in the send queue, above the composer. The orchestrator's wording says when it goes out (after its turn), not "Follow-up". */
export function sendQueueLabel(queue: { now?: boolean }[], orchestrator = false): string {
  const now = queue.reduce((count, item) => count + (item.now ? 1 : 0), 0), later = queue.length - now;
  if (orchestrator) {
    if (now && later) return `응답을 끊고 보낼 메시지 ${now}건, 턴이 끝나면 보낼 메시지 ${later}건`;
    if (now) return now > 1 ? `응답을 끊고 보낼 메시지 ${now}건` : '응답을 끊고 바로 보냅니다';
    return `턴이 끝나면 보냄 (대기 ${later}건)`;
  }
  if (now && later) return `응답을 끊고 보낼 메시지 ${now}개, 그 뒤 Follow-up ${later}개`;
  if (now) return now > 1 ? `응답을 끊고 보낼 메시지 ${now}개` : '응답을 끊고 바로 보냅니다';
  return `Follow-up ${later}개, 현재 응답이 끝나면 순서대로 전송`;
}

/** The small line over a steering message that the running turn has not taken in yet. */
// A message sent while a limit rule is reached: it waits as a steering message and goes out by itself when the rule clears.
// '백그라운드 작업': its account is used up and the tasks still run on it; the next account takes the message once they end (chat.js takeRoom).
export const heldSteerLabel = (rule: string): string => rule === 'compact' ? '스티어링, 압축이 끝나면 자동 전송, ↑ 수정' : rule === '백그라운드 작업' ? '스티어링, 백그라운드 작업이 끝나면 다른 계정으로 자동 전송, ↑ 수정' : `스티어링, 제한(${rule})이 풀리면 자동 전송, ↑ 수정`;
// No ↑ or Esc on a phone: the x beside the bubble cancels.
export const touchSteerLabel = (held?: string, orchestrator = false): string => held ? heldSteerLabel(held).replace(', ↑ 수정', '') : orchestrator ? '지금 턴에 반영 대기 중' : '스티어링, 반영 대기 중';
export function steerLabel(canCancel: boolean, orchestrator = false): string {
  if (orchestrator) return canCancel ? '지금 턴에 반영 대기 중, ↑ 수정, Esc 바로 보내기' : '지금 턴에 반영 대기 중';
  return canCancel ? '스티어링, ↑ 수정, Esc 바로 보내기' : '스티어링, 반영 대기 중';
}
