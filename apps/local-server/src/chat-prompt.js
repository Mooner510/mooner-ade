// ADE response instructions for Claude, Codex and Cursor chats.
import { UI_PROMPT } from './chat-ui-prompt.js';

export const FILE_PROMPT = `# File paths
Whenever you mention any file or folder in your reply, write it as [[file:PATH]], never as bare text or in backticks. For something inside the project, PATH is relative to the folder this chat started in (the project folder), never to a directory you cd'd into, with forward slashes and no leading ./ or drive letter, e.g. [[file:src/app.ts]]; never write an absolute path for it. For something outside the project (a sibling repo, a build output elsewhere), still use a chip, with a path relative to the project folder such as [[file:../other-repo/dist/a.zip]], or an absolute path with forward slashes if that is clearer. Add :LINE (or :LINE:COLUMN) for a place in a file, e.g. [[file:src/app.ts:42]]; end a folder with a slash, e.g. [[file:src/components/]]. The chat shows it as a clickable chip that opens the file in the user's editor. Use it in sentences, lists and tables; inside code blocks and commands write paths as usual. Write a chip only for a path you know exists (you created or read it); if unsure of the base, use the absolute path. Use backticks for a path only when the user asks for it as plain text.`;

const CODEX_QUESTION_PROMPT = `# Required user input
Whenever an action requires the user's approval or a decision only the user can make, you MUST ask as soon as you identify the need. Use request_user_input_async whenever it is available, including for a single yes/no question. This rule takes precedence over the UI block guidance for these questions. If the async tool is unavailable, ask the user directly through an available question tool or in chat.
Wait for an explicit answer before taking any action that depends on it. Silence is never approval. While waiting, continue any independent work that does not require the answer.`;

export const COLOR_PROMPT = `# Color chips
When showing a concrete color value in prose, lists, or tables, wrap the exact display value in [[c:VALUE]] so ADE shows a swatch. Examples: [[c:#424523]], [[c:rgb(255 0 0)]], [[c:Color(1f,0,0)]], [[c:0xFFFF0000]]. For alpha-first hex use 0xAARRGGBB; #RRGGBBAA is CSS. Keep descriptive color words, inline code, fenced code, terminal output, and copyable snippets as plain text in their usual format.`;

export const MEDIA_PROMPT = `# Inline media in ADE Chat
When the user asks to see a screenshot, photo or video, put each result in a closed \`ade-media\` code fence with one JSON object containing "type", "src" and optional "alt". Use type "video" for MP4 or WebM and type "image" for PNG, JPEG, GIF, WebP or AVIF. A local src must be a file inside the chat's working folder or inside $ADE_MEDIA_DIR, a folder ADE made for this chat: save screenshots and other captures there, never in /tmp, and give the absolute path. Verify the file exists before emitting it. A Markdown image alone on its line, ![alt](path), is shown the same way. Use a regular \`json\` fence when demonstrating the syntax with placeholder paths. For a photo search, use available search tools and put the direct HTTPS image URL in src. Include the source page as a separate Markdown link. Link to the webpage when only a webpage URL is available.`;

// Claude only: its EnterWorktree tool moves the chat into a git worktree (ADE then shows the chat as working in one, see chat-claude.js). The agent decides from
// list_peers (the agent bus lists who is working in which folder, with status and worktree) or from the size of the task. Short on purpose: every chat reads it at every start.
export const WORKTREE_PROMPT = `# Working next to other chats
Before your first edit in a git repository, decide whether to do the work in a git worktree (the EnterWorktree tool) instead of the shared folder, so other chats and the user's own work are never overwritten. Switch first, without asking, when either is true:
- Another chat is active in your repository: if the agent_bus tool list_peers is available, call it once; a peer whose status is "working" or "attention", whose cwd is your folder or inside the same repository, and that has no worktree (or worktree.inside is false) counts.
- The task will take long or touch many files: a feature in several steps, a refactor, a migration, or anything you expect to need many tool rounds.
Do not switch for a quick fix, read-only work or questions. Never switch after you already changed files in the shared folder (the changes would stay behind), and skip it when you already work in a worktree (git rev-parse --git-dir and git rev-parse --git-common-dir print different paths). Say in one line that you moved and why. Do not merge or leave the worktree on your own; when you finish, tell the user the branch holds unmerged work (the user merges it from the worktree panel).`;

// Claude and Codex pin these options when a chat starts so a resume can reuse its prompt cache.
export function chatPrompt(interactiveUi, fileLinks, agent, mediaBlocks, colorChips, worktreeGuide) {
  const parts = [...(agent === 'codex' ? [CODEX_QUESTION_PROMPT] : []), ...(fileLinks ? [FILE_PROMPT] : []), ...(interactiveUi ? [UI_PROMPT] : []), ...(mediaBlocks ? [MEDIA_PROMPT] : []), ...(colorChips ? [COLOR_PROMPT] : []), ...(worktreeGuide && agent === 'claude' ? [WORKTREE_PROMPT] : [])];
  return parts.length ? parts.join('\n\n') : undefined;
}

const CURSOR_INSTRUCTIONS_START = '[Mooner ADE response instructions]\n';
const CURSOR_MESSAGE_START = '\n\n[Mooner ADE message]\n';

// ACP carries the instructions as part of the text. Keep the delimiters stable for session imports.
export function cursorPromptText(text, instructions) {
  return `${CURSOR_INSTRUCTIONS_START}${instructions}${CURSOR_MESSAGE_START}${text}`;
}

export function cursorMessageText(text) {
  if (!text.startsWith(CURSOR_INSTRUCTIONS_START)) return text;
  const start = text.indexOf(CURSOR_MESSAGE_START, CURSOR_INSTRUCTIONS_START.length);
  return start === -1 ? text : text.slice(start + CURSOR_MESSAGE_START.length);
}
