// The model and effort an agent may pick for a chat it opens, shared by the orchestration tools (runner_start) and ADE control (ade_command new<agent>/split<agent>).
// What each agent accepts (the same rules as the chat bar and the local server's `chat/open`): effort is claude's and codex's `--effort` level, cursor has none.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const AGENTS = ['claude', 'codex', 'cursor'];
const MODEL = { claude: /^[\w.\[\]-]{1,100}$/, codex: /^[\w.\[\]-]{1,100}$/, cursor: /^[\w.\[\],=:-]{1,200}$/ };
export const MODEL_HELP = 'model: claude takes opus, sonnet, haiku or a full id (claude-opus-5-5); codex a model id (gpt-5.5); cursor a model id as cursor-agent lists it. effort: low, medium, high, xhigh or max for claude and codex; cursor has none. Omit both to use the usual defaults.';
export const OPTION_PROPERTIES = {
  model: { type: 'string', minLength: 1, maxLength: 200, description: 'Model for the new chat: claude: opus, sonnet, haiku or a full id; codex: a model id; cursor: a model id from cursor-agent. Omit for the default.' },
  effort: { type: 'string', enum: EFFORTS, description: 'Effort for the new chat (claude and codex only). Omit for the default.' }
};
// Returns { model?, effort? } to pass on, or { error } saying what is wrong.
export function chatOptions(agent, { model, effort } = {}) {
  const out = {};
  if (model !== undefined) {
    if (typeof model !== 'string' || !MODEL[agent]?.test(model)) return { error: `"model" is not a model id ${agent} accepts. ${MODEL_HELP}` };
    out.model = model;
  }
  if (effort !== undefined) {
    if (agent === 'cursor') return { error: '"effort" is not available for cursor chats.' };
    if (!EFFORTS.includes(effort)) return { error: `"effort" must be one of ${EFFORTS.join(', ')}.` };
    out.effort = effort;
  }
  return out;
}
