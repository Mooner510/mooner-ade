// A message another agent sent through the agent bus (the built-in plugin) arrives in a chat as a user message with a fixed header
// (see formatMessage in apps/desktop/builtin-plugins/agent-bus/bus.mjs). The chat draws it as a card from the other agent instead of the raw header.
export type BusMessage = { agent: string; title: string; id: string; text: string };

const HEAD = /^\[ADE agent bus(?: #[\w-]+)?\] Message from (?:"([^"\n]*)" \((\w+)\)|(\w+) chat), chat id ([^\s,]+?)(?: \(session [^\s)]+\))?(?:, reply depth \d+\/\d+)?\.\n/;
// Older chats may still carry a `reply depth n/m` header; it is read and ignored.
// Messages that waited for a busy chat are delivered together, one turn, separated by a line of `=====`.
export function parseBusMessages(text: string): BusMessage[] | null {
  if (!/^\[ADE agent bus(?: #[\w-]+)?\] /.test(text)) return null;
  const messages: BusMessage[] = [];
  for (const part of text.split('\n\n=====\n\n')) {
    const head = HEAD.exec(part);
    if (!head) return null;
    const body = part.indexOf('\n---\n', head[0].length);
    if (body < 0) return null;
    messages.push({ title: head[1] ?? '', agent: head[2] ?? head[3], id: head[4], text: part.slice(body + 5) });
  }
  return messages;
}
// A notice ADE itself wrote to a chat of the orchestration mode (orchestration/wake.js `noticeHead`): what a runner did, a question the user closed.
// It is written for the agent, so the chat folds it into a card like a bus message instead of showing it as something the user said.
const NOTICE = /^\[ADE orchestration(?: #[\w-]+)?\] [^\n]*\n/;
export function parseAdeNotice(text: string): { count: number; text: string } | null {
  const head = NOTICE.exec(text);
  if (!head) return null;
  const body = text.slice(head[0].length);
  return { count: Math.max(1, body.split('\n').filter(line => line.startsWith('- ')).length), text: body };
}
// What a notice says, one line per thing that happened (orchestration/wake.js and the lines runners.js, claims.js, limits.js, queue.js write):
// who it is about and what happened, in the user's words. A line that is not understood is left out; a notice with none understood is null.
export type NoticeTone = 'done' | 'ask' | 'fail' | 'warn' | 'info';
export type NoticeLine = { who?: string; what: string; tone: NoticeTone };
const RUNNER = /^runner [0-9a-f]{4,} "([^"]*)"/i;
const quoted = (text: string) => /"([^"]*)"/.exec(text)?.[1];
export function noticeLine(line: string): NoticeLine | null {
  const runner = RUNNER.exec(line), who = runner?.[1] || undefined, rest = runner ? line.slice(runner[0].length) : line;
  if (runner) {
    const report = /\breported (done|blocked|failed)\b/.exec(rest);
    // A runner keeps the name of its first task; a report names the task it was about (runners.js), and that is what the user knows it by.
    const task = /\b(?:ADE closed its task|Its task) "([^"]*)"/.exec(rest)?.[1] || who;
    if (report) return report[1] === 'done' ? { who: task, what: '완료', tone: 'done' } : report[1] === 'blocked' ? { who: task, what: '막힘', tone: 'fail' } : { who: task, what: '실패', tone: 'fail' };
    if (/ It asked the user /.test(rest)) return { who, what: '질문 대기', tone: 'ask' };
    const stopped = /\bstopped \((\w+)/.exec(rest);
    if (stopped) return { who, what: stopped[1] === 'error' ? '에러로 멈춤' : /limit|usage|rate/i.test(rest) ? '한도 도달' : '중단', tone: 'fail' };
    if (/\bended its turn\b/.test(rest)) return { who, what: '응답 마침', tone: 'info' };
    const quiet = /working without any output for (\d+) minutes/.exec(rest);
    if (quiet) return { who, what: `${quiet[1]}분째 출력 없음`, tone: 'warn' };
    if (/which is outside your projects/.test(rest)) return { who, what: '범위 밖 파일 변경', tone: 'warn' };
    if (/holds a claim on/.test(rest)) return { who, what: '선점된 파일 변경', tone: 'warn' };
    if (/^ \((working now|idle)/.test(rest)) return { who, what: '넘겨받음', tone: 'info' };
    return null;
  }
  if (/^The user took the chat "/.test(line)) return { who: quoted(line), what: '사용자가 가져감', tone: 'info' };
  if (/^a spending rule was reached/.test(line)) return { what: '사용 한도 도달', tone: 'fail' };
  if (/^the spending rule "[^"]*".* no longer holds/.test(line)) return { what: '사용 한도 풀림', tone: 'info' };
  if (/^the queued job "[^"]*" ran now/.test(line)) return { who: quoted(line), what: '예약 실행', tone: 'info' };
  if (/^the queued job "[^"]*".* could not run/.test(line)) return { who: quoted(line), what: '예약 실패', tone: 'fail' };
  if (/^the user cancelled the queued job "/.test(line)) return { who: quoted(line), what: '예약 취소', tone: 'info' };
  if (/^The user closed your question "/.test(line)) return { what: '질문을 답 없이 닫음', tone: 'info' };
  return null;
}
export function noticeLines(text: string): NoticeLine[] | null {
  const lines = text.split('\n').filter(line => line.startsWith('- ')).map(line => noticeLine(line.slice(2).trim())).filter((line): line is NoticeLine => Boolean(line));
  return lines.length ? lines : null;
}
const NAME_MAX = 28;
export const noticeLabel = (line: NoticeLine) => line.who ? `「${line.who.length > NAME_MAX ? `${line.who.slice(0, NAME_MAX - 1)}…` : line.who}」 ${line.what}` : line.what;
// One line for a notice where only one fits (the sticky "요청한 내용으로 이동" bar): the first thing it says, and how many more.
export const noticePreview = (notice: { count: number; text?: string }) => {
  const lines = notice.text ? noticeLines(notice.text) : null;
  return lines ? `${noticeLabel(lines[0])}${lines.length > 1 ? ` 외 ${lines.length - 1}건` : ''}` : `ADE 알림 ${notice.count}건`;
};
export const busAgentName = (agent: string) => agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : agent === 'cursor' ? 'Cursor (지원 종료)' : agent === 'grok' ? 'Grok Build' : agent;
// What the sticky "요청한 내용으로 이동" bar shows for a message from another agent: who sent it and the start of what it says, not the raw `[ADE agent bus]` header the CLI received.
export const busPreview = (messages: BusMessage[]) => {
  const first = messages[0], who = `${busAgentName(first.agent)}${first.title ? ` “${first.title}”` : ''}`;
  return `${who}${messages.length > 1 ? ` 외 ${messages.length - 1}건` : ''}: ${first.text.replace(/\s+/g, ' ').trim()}`;
};
