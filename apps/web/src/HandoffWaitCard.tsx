import type { ReactNode } from 'react';
import { CodeBlock } from './Markdown';
import { usePlayedEntrance } from './QuestionCard';
import { handoffArgs, handoffRunLine, type ToolResultValue } from './chat-model';

// The agent left a script on the server that needs sudo and now waits for the user to run it (the mooner server's handoff_wait). The user missed this
// as a grey tool row more than once, so it is a card like the agent's question: the agent colour, a header, and the line to run as a code block with a copy button.
// It stays until the wait ends with a real answer; a wait that timed out (an error result) is still a script nobody has run, so the card stays and says so.
// A finished wait (ok, failed at a step, stopped) and a call with no usable name fall back to the ordinary tool row (`fallback`), which shows the result.
export function HandoffWaitCard({ input, result, running, fallback }: { input: Record<string, unknown>; result?: ToolResultValue; running: boolean; fallback: ReactNode }) {
  const played = usePlayedEntrance(), line = handoffRunLine(handoffArgs(input).name);
  if (!line || (result && !result.isError)) return <>{fallback}</>;
  const waiting = !result && running, note = result?.content.replace(/\s+/g, ' ').trim().slice(0, 160);
  return <div className="chat-question chat-handoff" {...played} role="group" aria-label="서버에서 실행할 명령">
    <header><span className="icon material-symbols-outlined" style={{ fontSize: 16 }} aria-hidden="true">terminal</span><strong>서버에서 실행해 주세요</strong>
      <span>{waiting ? '끝나면 바로 이어서 진행해요' : '아직 실행 전이에요'}</span></header>
    <div className="chat-handoff-body">
      <p>서버 터미널에서 아래 명령을 실행하세요. sudo가 필요해서 직접 할 수 없어요.</p>
      <CodeBlock code={line} lang="bash" syntax="shell" />
    </div>
    <div className="chat-handoff-status" data-waiting={waiting || undefined}>
      {waiting ? <><i className="chat-spin" />실행을 기다리는 중</> : <span>{result ? '기다리는 시간이 지났어요. 실행했다면 "끝났어"라고 알려 주세요.' : '기다림이 끝났어요. 실행했다면 "끝났어"라고 알려 주세요.'}{note && <small title={result?.content}>{note}</small>}</span>}
    </div>
  </div>;
}
