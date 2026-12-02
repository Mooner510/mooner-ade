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
export const noticePreview = (notice: { count: number }) => `ADE 알림 ${notice.count}건`;
export const busAgentName = (agent: string) => agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : agent === 'cursor' ? 'Cursor' : agent;
// What the sticky "요청한 내용으로 이동" bar shows for a message from another agent: who sent it and the start of what it says, not the raw `[ADE agent bus]` header the CLI received.
export const busPreview = (messages: BusMessage[]) => {
  const first = messages[0], who = `${busAgentName(first.agent)}${first.title ? ` “${first.title}”` : ''}`;
  return `${who}${messages.length > 1 ? ` 외 ${messages.length - 1}건` : ''}: ${first.text.replace(/\s+/g, ' ').trim()}`;
};
