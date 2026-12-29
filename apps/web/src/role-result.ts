// What comes back from work this chat handed to an account with a role (여러 계정, server account-roles.js `outcome`): the helper's answer, the files it made for this chat
// ("받은 파일:"), and whose it is. As the answer of role_work while the agent waited, else as a message ADE sends the agent.
import { markdownMedia, type ChatMediaSpec } from './chat-media.ts';

const FILES = '\n받은 파일:\n', MEDIA = /\.(?:png|jpe?g|gif|webp|avif|mp4|webm)$/i, MAX_MEDIA = 6;
const LATE = /^맡긴 일의 결과가 왔습니다\.\n\n([\s\S]*?)\n*\[역할: ([^\n]+) · 도우미 ID: ([\w-]+)\]\s*$/;
export type RoleResult = { role: string; helper: string; text: string; media: ChatMediaSpec[] };

// The pictures and videos of a result. The list is ADE's own and comes after the answer, so the last one counts.
export function roleMedia(text: string): ChatMediaSpec[] {
  const at = `\n${text}`.lastIndexOf(FILES);
  if (at < 0) return [];
  const lines = `\n${text}`.slice(at + FILES.length).split('\n'), end = lines.findIndex(line => !line.trim());
  return lines.slice(0, end < 0 ? undefined : end).filter(line => MEDIA.test(line)).slice(0, MAX_MEDIA).flatMap(line => markdownMedia(line, '') ?? []);
}

// Such a message, or null. It is written for the agent: the chat shows it as what came back, not as something the user said.
export function parseRoleResult(text: string): RoleResult | null {
  const found = LATE.exec(text);
  return found && { role: found[2], helper: found[3], text: found[1], media: roleMedia(found[1]) };
}
// The first message of the chat that does such work: the rules for the agent, then the task. The user reads the task.
export const roleBrief = (text: string): string | null => /^\[역할 작업\] [\s\S]*?\n\n맡은 일:\n([\s\S]+)$/.exec(text)?.[1].trim() || null;
export const roleResultPreview = (result: RoleResult) => `${result.role}의 결과: ${result.text.replace(/\s+/g, ' ').trim()}`;
