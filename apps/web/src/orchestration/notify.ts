// What a window may tell the user about the orchestration mode while they look elsewhere (docs/ORCHESTRATOR.md): something waits on them, the work
// came to rest, a runner failed or stalled. The server names the moment (`orch/changed` events, inbox.js and runners.js); the words are made here.
export type OrchEvent = { kind: 'needs' | 'done' | 'failed' | 'usage'; orchId: string; title: string; runner?: string; reason?: 'approval' | 'question' | 'action' | 'project' | 'rule' | 'outside' | 'claimed' | 'error' | 'stalled' | 'blocked' | 'task' | 'done' | 'queue' | 'limit'; detail?: string;
  // The task a 'done' is about: a click on its notice opens that result, unfolded.
  taskId?: string };
export type OrchNotice = { title: string; body: string; sound: 'attention' | 'done' };

const KINDS = ['needs', 'done', 'failed', 'usage'];
export const isOrchEvent = (value: any): value is OrchEvent => Boolean(value) && typeof value === 'object' && KINDS.includes(value.kind) && typeof value.orchId === 'string' && typeof value.title === 'string';

export function orchNotice(event: OrchEvent): OrchNotice {
  const name = event.title || '오케스트레이터', who = event.runner ? `${event.runner}: ` : '', detail = typeof event.detail === 'string' ? event.detail : '';
  if (event.kind === 'done') return { title: `${name} - 작업 완료`, body: detail || '결과를 확인하세요.', sound: 'done' };
  // A spending rule was reached (limits.js): the runners it covers were stopped.
  if (event.kind === 'usage') return { title: `${name} - 사용 제한`, body: detail || '사용 제한에 도달했습니다.', sound: 'attention' };
  if (event.kind === 'failed') {
    if (event.reason === 'queue') return { title: `${name} - 예약 실패`, body: detail || '예약한 작업을 실행하지 못했습니다.', sound: 'attention' };
    if (event.reason === 'stalled') return { title: `${name} - 러너 멈춤`, body: /^\d+$/.test(detail) ? `${who}${detail}분째 출력이 없습니다.` : detail ? `${who}${detail}` : `${who}오랫동안 출력이 없습니다.`, sound: 'attention' };
    if (event.reason === 'blocked') return { title: `${name} - 러너 막힘`, body: `${who}${detail || '진행할 수 없습니다.'}`, sound: 'attention' };
    if (event.reason === 'task') return { title: `${name} - 작업 실패`, body: detail || '작업이 실패로 끝났습니다.', sound: 'attention' };
    return { title: `${name} - ${event.runner ? '러너 실패' : '응답 실패'}`, body: `${who}${detail || '턴이 실패로 끝났습니다.'}`, sound: 'attention' };
  }
  if (event.reason === 'project') return { title: `${name} - 프로젝트 추가 요청`, body: detail ? `${detail} 프로젝트를 사용하려고 합니다.` : '프로젝트를 사용하려고 합니다.', sound: 'attention' };
  if (event.reason === 'rule') return { title: `${name} - 규칙 변경 제안`, body: detail || '규칙을 바꾸려고 합니다.', sound: 'attention' };
  if (event.reason === 'outside') return { title: `${name} - 프로젝트 밖 수정`, body: `${who}${detail ? `${detail} 폴더의 파일을 바꿨습니다.` : '프로젝트 밖의 파일을 바꿨습니다.'}`, sound: 'attention' };
  if (event.reason === 'claimed') return { title: `${name} - 선점 충돌`, body: `${who}다른 러너가 선점한 파일을 바꿨습니다.`, sound: 'attention' };
  if (event.reason === 'action') return { title: `${name} - 직접 할 일`, body: detail || '직접 해야 하는 일이 있습니다.', sound: 'attention' };
  if (event.reason === 'approval') return { title: `${name} - 확인 필요`, body: `${who}${detail ? `${detail} 실행 승인` : '실행 승인'}`, sound: 'attention' };
  return { title: `${name} - 확인 필요`, body: `${who}${detail || '답변을 기다리고 있습니다.'}`, sound: 'attention' };
}
