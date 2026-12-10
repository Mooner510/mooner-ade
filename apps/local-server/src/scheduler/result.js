// What an AI chat run reports back (docs/SCHEDULER.md "실행 결과"): its answer ends with an `ade-result` block that says how the work went, and,
// when the person must decide something, the question and the choices. The block is cut from the answer the window renders and kept on the run:
//   result  { outcome: 'done' | 'failed' | 'attention', title?, summary?, ask?, options?: [option], actions?: [action] }
//   option  { label, reply?, recommended?, dismiss? }   a choice the person presses: `reply` goes on in the same chat (sched/decide); `dismiss` closes
//                                                       the question without running anything
//   action  { label, commandId }   run a Command that exists (named by its name or id in the block)
//           { label, shell }       a script run once (not saved as a Command)
//           { label, prompt }      a prompt sent once to a new AI chat (not saved as a Command)
// "확인 필요" always comes with something to decide: an `attention` block with no question, no option and no action reads as `done`.
// Nothing an option or an action names runs until a person presses it.

export const OUTCOMES = ['done', 'failed', 'attention'];
export const RESULT_LIMITS = { actions: 5, options: 4, label: 40, title: 200, summary: 400, ask: 160, reply: 4000, shell: 20_000, prompt: 20_000 };
const BLOCK = /```ade-result[^\S\n]*\n([\s\S]*?)\n?```[^\S\n]*/g;
const line = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const body = (value, max) => typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0') ? value : '';
const para = (value, max) => typeof value === 'string' ? value.replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '';

// Whether a run waits for the person to decide (the inbox, the red marks): it ended well, asked something, and nobody answered yet.
// A run of the first form (actions only) is answered once an action was pressed.
export const asks = run => run?.status === 'done' && run.result?.outcome === 'attention' && Boolean(run.result.ask || run.result.options?.length || run.result.actions?.length);
export const waitsDecision = run => asks(run) && !run.decided && !Object.keys(run.acted ?? {}).length;

// What is appended to the prompt of a chat run: how to write the answer and the block. `commands` are the Commands the agent may name in an action.
export function resultGuide(commands = []) {
  const names = commands.slice(0, 30).map(item => `- ${item.name}`).join('\n');
  return [
    '',
    '---',
    '(ADE 스케줄러) 답은 사용자가 한 장으로 읽는 보고서입니다. 첫 줄에 결론, 이어서 한 일, 만든 초안이나 산출물, 사용자가 확인할 것(최대 3개) 순으로 짧게 쓰세요. 긴 표와 세부 내용은 파일로 만들어 붙이세요.',
    '맡은 일 중 밖으로 내보내지 않는 준비(초안 작성, 파일 만들기, 조회)는 묻지 말고 끝까지 해 두세요. 메일 발송, 메시지 전송, 일감 변경처럼 밖으로 나가는 일은 하지 말고 아래 선택지로 사용자에게 물으세요.',
    '답을 마칠 때 맨 끝에 아래 형식의 코드 블록을 하나 붙이세요. 사용자에게는 보고서 머리와 선택 버튼으로 보이고 본문에서는 빠집니다.',
    '```ade-result',
    '{"outcome": "attention", "title": "OPS-123 답장 초안 준비됨", "summary": "업로드 확인 요청에 답장 초안을 써 두었습니다. 받는 사람과 본문은 아래 초안 그대로입니다.", "ask": "이 초안으로 회신할까요?", "options": [{"label": "이대로 회신", "reply": "초안 그대로 회신해 주세요.", "recommended": true}, {"label": "보류", "dismiss": true}]}',
    '```',
    '- outcome: 맡은 일을 마쳤고 사용자가 정할 것이 없으면 "done", 하지 못했으면 "failed", 사용자가 골라야 다음으로 갈 수 있으면 "attention". 지난번과 달라진 것이 없거나 알리기만 하면 되는 일은 "done"입니다.',
    '- title: 결과 한 줄. "확인 필요 3건"처럼 내용 없는 말 대신 무엇이 됐는지 쓰세요(예: "답장 초안 2건 준비", "신규 없음", "메일 조회 실패").',
    '- summary: 사용자가 보고서 맨 위에서 읽을 두세 문장. 무엇을 해 두었고 무엇을 정해야 하는지.',
    `- ask (attention이면 꼭): 사용자에게 묻는 질문 한 줄(예: "이 초안으로 회신할까요?"). 질문이 없으면 확인 필요로 보이지 않습니다.`,
    `- options (attention일 때, 최대 ${RESULT_LIMITS.options}개, 추천을 맨 앞에): 사용자가 누를 선택지. label은 버튼 글자, reply는 사용자가 고르면 이 대화로 이어서 보낼 말이고 당신은 그 말대로 이어서 일합니다. 이 대화에서 실제로 할 수 있는 일만 넣으세요. "보류"처럼 아무것도 하지 않는 선택지는 {"label", "dismiss": true}입니다. 사용자는 선택지 대신 직접 쓴 요청을 보낼 수도 있습니다.`,
    `- actions(선택, 최대 ${RESULT_LIMITS.actions}개): 다른 Command를 돌리는 버튼 {"label", "command": 이름}, 한 번만 실행할 셸 스크립트 {"label", "shell"}, 새 AI 채팅에 맡길 일 {"label", "prompt"}. 사용자가 누르기 전에는 아무것도 실행되지 않습니다.`,
    '- 만든 파일(초안, zip, 이미지, 문서 등)이 있으면 답 안에 한 줄에 하나씩 `ADE_ARTIFACT: <절대 경로>`를 적으세요. 첫 파일이 보고서에 펼쳐져 보입니다. 사용자의 홈 폴더나 작업 폴더 안의 파일만 붙고, 이름이 .으로 시작하는 폴더 안은 붙지 않습니다.',
    ...(names ? ['- 지금 있는 Command:', names] : [])
  ].join('\n');
}

// What is sent to the same chat when the person decides (sched/decide): the option they pressed, or what they wrote.
export function decisionPrompt({ option, text }, commands = []) {
  const said = option
    ? `(ADE 스케줄러) 사용자가 보고서에서 "${option.label}"을(를) 골랐습니다.${option.reply ? `\n\n${option.reply}` : ''}`
    : `(ADE 스케줄러) 사용자가 보고서를 읽고 이렇게 요청했습니다.\n\n${text}`;
  return `${said}\n\n사용자가 직접 고른 일이니 그대로 이어서 하고, 끝나면 다시 보고서와 결과 블록으로 답하세요.\n${resultGuide(commands)}`;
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
  const asking = raw.outcome === 'attention';
  const actions = !asking || !Array.isArray(raw.actions) ? [] : raw.actions.flatMap(item => {
    const label = line(item?.label, RESULT_LIMITS.label);
    if (!label) return [];
    if (typeof item.command === 'string') { const commandId = byName.get(item.command.trim()); return commandId ? [{ label, commandId }] : []; }
    const shell = body(item.shell, RESULT_LIMITS.shell);
    if (shell) return [{ label, shell }];
    const prompt = body(item.prompt, RESULT_LIMITS.prompt);
    return prompt ? [{ label, prompt }] : [];
  }).slice(0, RESULT_LIMITS.actions);
  const seen = new Set();
  const options = !asking || !Array.isArray(raw.options) ? [] : raw.options.flatMap(item => {
    const label = line(item?.label, RESULT_LIMITS.label);
    if (!label || seen.has(label)) return [];
    seen.add(label);
    const dismiss = item.dismiss === true, reply = dismiss ? '' : para(item.reply, RESULT_LIMITS.reply);
    return [{ label, ...(reply && { reply }), ...(item.recommended === true && { recommended: true }), ...(dismiss && { dismiss: true }) }];
  }).slice(0, RESULT_LIMITS.options);
  // The recommended one leads, and only one is.
  const lead = options.findIndex(item => item.recommended);
  if (lead > 0) options.unshift(...options.splice(lead, 1));
  for (const item of options.slice(1)) delete item.recommended;
  const title = line(raw.title, RESULT_LIMITS.title), summary = para(raw.summary, RESULT_LIMITS.summary), ask = asking ? line(raw.ask, RESULT_LIMITS.ask) : '';
  // Nothing to decide is not a question: it reads as done.
  const outcome = asking && !ask && !options.length && !actions.length ? 'done' : raw.outcome;
  return { text: rest, result: { outcome, ...(title && { title }), ...(summary && { summary }), ...(ask && { ask }), ...(options.length && { options }), ...(actions.length && { actions }) } };
}

// A script Command's own result rules (Command `result.rules`, model.js resultRules): the first rule whose output pattern and exit codes both hold
// decides how the run ends, so a script can say "check this" with a question as an AI chat does. Only a run that ended done or failed is judged.
export function judgeRun(rules, text, exitCode) {
  for (const rule of rules ?? []) {
    if (rule.exit?.length && !rule.exit.includes(exitCode)) continue;
    if (rule.match) { let pattern; try { pattern = new RegExp(rule.match, 'im'); } catch { continue; } if (!pattern.test(text)) continue; }
    const result = { outcome: rule.outcome, ...(rule.title && { title: rule.title }), ...(rule.ask && { ask: rule.ask }), ...(rule.actions?.length && { actions: rule.actions }), rule: rule.id };
    return { status: rule.outcome === 'failed' ? 'failed' : 'done', result };
  }
  return null;
}
