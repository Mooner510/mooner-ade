// What an AI chat run reports back (docs/SCHEDULER.md "실행 결과"): its answer ends with an `ade-result` block that says how the work went, and,
// when the person must look at something, what they may do about it. The block is cut from the answer the window renders and kept on the run:
//   result  { outcome: 'done' | 'failed' | 'attention', title?, actions?: [action] }
//   action  { label, commandId }   run a Command that exists (named by its name or id in the block)
//           { label, shell }       a script run once (not saved as a Command)
//           { label, prompt }      a prompt sent once to a new AI chat (not saved as a Command)
// Nothing an action names runs until a person presses it (sched/act).

export const OUTCOMES = ['done', 'failed', 'attention'];
export const RESULT_LIMITS = { actions: 5, label: 40, title: 200, shell: 20_000, prompt: 20_000 };
const BLOCK = /```ade-result[^\S\n]*\n([\s\S]*?)\n?```[^\S\n]*/g;
const line = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const body = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0') ? value : '';

// What is appended to the prompt of a chat run: how to write the block. `commands` are the Commands the agent may name in an action.
export function resultGuide(commands = []) {
  const names = commands.slice(0, 30).map(item => `- ${item.name}`).join('\n');
  return [
    '',
    '---',
    '(ADE 스케줄러) 답을 마칠 때 맨 끝에 아래 형식의 코드 블록을 하나 붙이세요. 사용자에게는 결과 카드로 보이고 본문에서는 빠집니다.',
    '```ade-result',
    '{"outcome": "attention", "title": "한 줄 결과", "actions": [{"label": "버튼 글자", "command": "Command 이름"}]}',
    '```',
    '- outcome: 맡은 일을 마쳤고 사용자가 할 일이 없으면 "done", 하지 못했으면 "failed", 사용자가 확인하거나 결정할 것이 있으면 "attention".',
    '- title: 결과 한 줄(예: "확인 필요 3건", "신규 없음", "메일 조회 실패").',
    `- actions(선택, attention일 때만, 최대 ${RESULT_LIMITS.actions}개): 사용자가 버튼으로 고를 조치. 있는 Command는 {"label", "command": 이름}, 한 번만 실행할 셸 스크립트는 {"label", "shell": 스크립트}, AI에게 맡길 일은 {"label", "prompt": 새 AI 채팅에 보낼 프롬프트}. 사용자가 누르기 전에는 아무것도 실행되지 않습니다. 조치가 필요 없으면 actions를 빼세요.`,
    '- 만든 파일(zip, 이미지, 문서 등)이 있으면 답 안에 한 줄에 하나씩 `ADE_ARTIFACT: <절대 경로>`를 적으세요. 스케줄러가 그 파일을 실행 기록에 붙여 미리 보여 줍니다. 사용자의 홈 폴더나 작업 폴더 안의 파일만 붙고, 이름이 .으로 시작하는 폴더 안은 붙지 않습니다.',
    ...(names ? ['- 지금 있는 Command:', names] : [])
  ].join('\n');
}

// The answer without its block, and the result the block gave (null when there is none or it does not read).
// `commands`: the Commands a `command` action may name; an action naming none of them is dropped.
export function parseResult(answer, commands = []) {
  const text = String(answer ?? '');
  const blocks = [...text.matchAll(BLOCK)];
  if (!blocks.length) return { text, result: null };
  const rest = text.replace(BLOCK, '').replace(/\n{3,}/g, '\n\n').trim();
  let raw;
  try { raw = JSON.parse(blocks.at(-1)[1]); } catch { return { text: rest, result: null }; }
  if (!raw || typeof raw !== 'object' || !OUTCOMES.includes(raw.outcome)) return { text: rest, result: null };
  const byName = new Map(commands.flatMap(item => [[item.id, item.id], [item.name, item.id]]));
  const actions = raw.outcome !== 'attention' || !Array.isArray(raw.actions) ? [] : raw.actions.flatMap(item => {
    const label = line(item?.label, RESULT_LIMITS.label);
    if (!label) return [];
    if (typeof item.command === 'string') { const commandId = byName.get(item.command.trim()); return commandId ? [{ label, commandId }] : []; }
    const shell = body(item.shell, RESULT_LIMITS.shell);
    if (shell) return [{ label, shell }];
    const prompt = body(item.prompt, RESULT_LIMITS.prompt);
    return prompt ? [{ label, prompt }] : [];
  }).slice(0, RESULT_LIMITS.actions);
  const title = line(raw.title, RESULT_LIMITS.title);
  return { text: rest, result: { outcome: raw.outcome, ...(title && { title }), ...(actions.length && { actions }) } };
}
