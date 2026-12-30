import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { CodeBlock } from './Markdown';
import { usePlayedEntrance } from './QuestionCard';
import { handoffArgs, handoffRunLine, type HandoffWait } from './chat-model';

// The run line the chat was given for a script (chat-model.ts handoffVerifiedLine), read when a card needs it.
export const HandoffLineContext = createContext<(name: unknown) => string | null>(() => null);

// The agent left a script on the server that needs sudo and now waits for the user to run it (the mooner server's handoff_wait). The user missed this
// as a grey tool row more than once, so it is a card like the agent's question: the agent colour, a header, and the line to run as a code block with a copy button.
// Only a wait that still asks something is a card (chat-model.ts handoffWaits); a finished or expired one, and a call with no usable name, is the ordinary tool row (`fallback`).
// The agent waiting again keeps this very card (ChatPane keys its row by the script), so nothing leaves and pops up again.
export function HandoffWaitCard({ input, wait, fallback }: { input: Record<string, unknown>; wait?: HandoffWait; fallback: ReactNode }) {
  const played = usePlayedEntrance(), given = useContext(HandoffLineContext), name = handoffArgs(input).name;
  const line = useMemo(() => handoffRunLine(name) && (given(name) ?? handoffRunLine(name)), [given, name]);
  if (!line || wait?.show !== 'card') return <>{fallback}</>;
  return <div className="chat-question chat-handoff" {...played} role="group" aria-label="서버에서 실행할 명령">
    <header><span className="icon material-symbols-outlined" style={{ fontSize: 16 }} aria-hidden="true">terminal</span><strong>서버에서 실행해 주세요</strong>
      <span>끝나면 바로 이어서 진행해요</span></header>
    <div className="chat-handoff-body">
      <p>서버 터미널에서 아래 명령을 실행하세요. sudo가 필요해서 직접 할 수 없어요.</p>
      <CodeBlock code={line} lang="bash" syntax="shell" />
    </div>
    <div className="chat-handoff-status" data-waiting><i className="chat-spin" />실행을 기다리는 중</div>
  </div>;
}
