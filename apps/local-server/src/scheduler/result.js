// What an AI node reports back (docs/SCHEDULER.md "AI 지시"): its answer ends with an `ade-result` block that says how the work went. The block is
// cut from the answer and kept on the node: { outcome: 'done' | 'failed', title?, summary? }. A "failed" outcome fails the node (and so goes to the
// failure node). Decisions for a person are not asked here: a workflow asks with an ask node, an issue with issue.ask.
export const OUTCOMES = ['done', 'failed'];
export const RESULT_LIMITS = { title: 200, summary: 600 };
const BLOCK = /```ade-result[^\S\n]*\n([\s\S]*?)\n?```[^\S\n]*/g;
const line = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const para = (value, max) => typeof value === 'string' ? value.replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '';

// What is appended to an AI node's instruction: how to end the answer.
export function resultGuide() {
  return [
    '',
    '---',
    '(ADE 스케줄러) 답을 마칠 때 맨 끝에 아래 형식의 코드 블록을 하나 붙이세요. 실행 기록의 머리로 보이고 본문에서는 빠집니다.',
    '```ade-result',
    '{"outcome": "done", "title": "답장 초안 2건 준비", "summary": "무엇을 했고 무엇이 남았는지 두세 문장"}',
    '```',
    '- outcome: 맡은 일을 마쳤으면 "done", 하지 못했으면 "failed"(이유를 summary에). failed면 워크플로가 실패 처리로 넘어갑니다.',
    '- 만든 파일이 있으면 답 안에 한 줄에 하나씩 `ADE_ARTIFACT: <절대 경로>`를 적으세요.',
    '- 메일 발송, 메시지 전송처럼 밖으로 나가는 일은 하지 마세요. 사용자가 이슈 화면에서 확인하고 직접 실행합니다.'
  ].join('\n');
}

// The answer without its block, and the result the block gave (null when there is none or it does not read).
export function parseResult(answer) {
  const text = String(answer ?? '');
  const blocks = [...text.matchAll(BLOCK)];
  if (!blocks.length) return { text, result: null };
  const rest = text.replace(BLOCK, '').replace(/\n{3,}/g, '\n\n').trim();
  let raw;
  try { raw = JSON.parse(blocks.at(-1)[1]); } catch { return { text: rest, result: null }; }
  if (!raw || typeof raw !== 'object') return { text: rest, result: null };
  // An older block that says "attention" reads as done: a person decides through ask nodes now.
  const outcome = raw.outcome === 'failed' ? 'failed' : OUTCOMES.includes(raw.outcome) || raw.outcome === 'attention' ? 'done' : null;
  if (!outcome) return { text: rest, result: null };
  const title = line(raw.title, RESULT_LIMITS.title), summary = para(raw.summary, RESULT_LIMITS.summary);
  return { text: rest, result: { outcome, ...(title && { title }), ...(summary && { summary }) } };
}
