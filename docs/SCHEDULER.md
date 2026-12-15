# 스케줄러

스케줄러가 저장하고 실행하는 것은 **워크플로** 하나뿐입니다. 사람이 맡은 일은 **이슈 DB**에 모입니다. 버튼, 스케줄, 이슈 이벤트, AI 에이전트가 워크플로를 실행합니다. 워크플로의 노드는 이슈 DB의 이슈를 읽고 쓰며, 이슈에 초안을 붙여 사람이 확인하고 보내게 합니다.

## 용어

| 용어 | 뜻 |
| --- | --- |
| 워크플로 | 저장되고 실행되는 유일한 것. 노드와 연결선으로 된 절차, 실행 규칙(쿨다운, 동시 실행, 제한 시간), 스케줄, 이슈 이벤트 시작 |
| 노드 | 워크플로의 한 칸. 실제 일을 하는 노드(AI 지시, 셸 실행, ADE 조작)를 개념상 "커맨드"라 부르지만, 따로 저장하거나 실행하지 않습니다 |
| 실행(run) | 워크플로를 한 번 실행한 기록. 노드마다 상태, 출력, 답, 대화 위치가 남습니다 |
| 계기(trigger) | 실행을 시작한 쪽: `button`, `schedule`, `agent`, `remote`, `plugin`, `event`(이슈 이벤트), `resume`(재시작 뒤 이어 실행) |
| 이슈 DB | 용도별로 만드는 이슈 데이터베이스. 상태 목록, 추가 필드, 보기, 연결 워크플로를 DB마다 정합니다 |
| 보기 | 이슈 DB를 보는 방법. 방식(목록/보드), 필터, 검색, 정렬, 그룹을 기억하는 이름 붙은 탭 |
| 초안 | 이슈에 딸린 보낼 글(메일, Teams, Jira 댓글, Jira 이슈, 그 밖). 사람이 고치고 확인한 뒤 보냅니다 |

## 구조

- **상태와 실행은 로컬 서버에 있습니다**(`apps/local-server/src/scheduler/`).
  - `model.js`: 워크플로와 노드 검사, 기본값.
  - `graph.js`: 그래프 실행(시작과 실패 이벤트, 분기, 반복, 합류, 완료).
  - `executor.js`: 실행 관리(쿨다운, 동시 실행, 묻기 대기, 켜 둔 프로세스, 태그 세션, 재시작 뒤 이어 실행).
  - `issues.js`: 이슈 DB와 이슈 노드, 이슈 이벤트 시작.
  - `drafts.js`: 초안 파일과 판, 바깥 실행, Outlook 반영.
  - `store.js`: 저장과 보관, 예전 형식 백업.
  - `routes.js`: `sched/*` 요청.
- **내장 플러그인 `scheduler`**(`apps/desktop/builtin-plugins/scheduler/`)는 채팅의 AI 에이전트에게 도구를 주는 전송 계층이고 상태가 없습니다.
- 바뀔 때마다 서버는 창과 `mooner-remote`에 `sched/changed`를 보냅니다. 워크플로 쪽은 `{ workflowId, run?, procs?, scheduleId? }`, 이슈 쪽은 `{ db, issueId? }`입니다.

## 저장

`<데이터 폴더>/scheduler/` 아래에 둡니다. 파일은 0600이고, 쓰기는 임시 파일에 쓴 뒤 이름을 바꿉니다. 같은 파일의 쓰기는 차례로 합니다.

- `workflows.json`: 워크플로 목록.
- `runs/<workflowId>.jsonl`: 실행 기록. 출력은 `runs/<workflowId>/<runId>.log`, 노드별 출력은 `<runId>.<nodeId>.log`.
- `state.json`: `state.*` 값, 이어 쓰는 세션(`sessions[workflowId][tag]`).
- `schedules.json`: 스케줄(`workflowId`를 가리킴).
- `placements.json`: 빠른 실행 버튼을 놓은 자리.
- `db/<dbId>/db.json`: 이슈 DB 서식. `db/<dbId>/issues.json`: 이슈. `db/<dbId>/drafts/<issueId>/`: 초안 파일.

처음 켤 때 예전 형식의 폴더(`commands.json`이 있는 것)는 통째로 `scheduler-v1-backup-<날짜>`로 옮기고 새로 시작합니다. 지우지 않습니다.

## 워크플로

`{ id, name, scope(전역 | 프로젝트), settings{ cooldownSec, concurrent, timeoutSec, notifyFailure }, triggers{ issue: [{ db, on: created|status|answered, status? }] }, nodes, edges, vars }`.

### 노드

| 묶음 | 노드 | 하는 일 | 나가는 길 |
| --- | --- | --- | --- |
| 이벤트 | `start` 시작 | 어떤 방법으로 시작해도 여기서 출발합니다. 하나뿐입니다 | `out` |
| | `failure` 실패하면 | 어느 노드든 오류가 나면(재시도를 다 쓴 뒤) 다른 길을 모두 멈추고 여기서 다시 시작합니다. 하나까지 둘 수 있습니다 | `out` |
| 동작 | `ai` AI 지시 | 태그로 연 세션에 보내거나, 이 노드만 쓰는 새 세션(제공자, 모델, Effort, 권한 모드, 계정, 폴더)을 엽니다 | `out` |
| | `shell` 셸 실행 | 셸, 여러 줄 스크립트, 폴더, 환경 변수, 제한 시간, 터미널에서 실행. "켜 두기"는 시작만 하고 다음으로 갑니다 | `out` |
| | `ade` ADE 조작 | MCP 서버의 도구 하나를 부릅니다 | `out` |
| 제어 | `branch` 분기 | 경우마다 조건(`conditions.js`) | 경우 id, `else` |
| | `loop` 반복 | 목록 각각, n번, 조건이 참인 동안(최대 1000회). 몸통 끝을 반복 노드로 다시 이으면 다음 차례입니다 | `body`, `done` |
| | `wait` 기다림 | 시간, 시각, 조건 | `out`, 조건이면 `timeout` |
| | `ask` 묻기 | 실행을 멈추고 홈의 답 기다림에 뜹니다 | 선택지 id, `text`, `timeout` |
| | `notify` 알림 | OS와 폰. 방해 금지 시간(`quiet.js`)을 따릅니다 | `out` |
| | `set` 값 저장 | `vars.*`, `state.*`(실행 사이에도 남음) | `out` |
| | `join` 합류 | 모두 또는 하나 | `out` |
| | `finish` 완료 | 성공 또는 실패로 끝냅니다. 실패로 끝내도 실패 노드로 가지 않습니다 | 없음 |
| AI | `session` AI 세션 열기 | 태그, 제공자, 모델, Effort, 권한 모드, 계정, 폴더. "다음 실행에도 이어 쓰기"를 켜면 같은 태그의 대화를 다음 실행에서도 씁니다 | `out` |
| 이슈 | `issue.find` | DB, 상태, 내 차례, 끝나지 않은 것, 글, 바깥 키, 정렬, 개수. 결과(JSON 배열)는 반복의 "목록 각각"에 그대로 씁니다 | `out` |
| | `issue.save` | 대상: 이 실행의 이슈, 바깥 키로 찾기(없으면 만듦), 새 이슈. 제목, 본문, 상태, 중요도, 기한, 다음 행동, 출처, 필드 | `out` |
| | `issue.remove`, `issue.note`, `issue.ask`, `issue.draft` | 지우기, 기록 한 줄, 질문 달기, 초안 넣기 | `out` |

- 모든 노드에 이름, 표시 이름, 메모, 재시도(횟수, 간격)가 있습니다. 실패 갈래 손잡이는 없습니다. 오류는 실패 노드로 가고, 결과로 나누려면 분기를 씁니다.
- 변수는 `${nodes.<이름>.output|answer|exit|status}`, `${vars.*}`, `${state.*}`, `${issue.*}`, `${loop.item|index}`, `${failure.node|type|error|output|at}`, `${trigger}`, `${now}`입니다. 필터(`json:`, `line:`, `date:` 등)는 `template.js`에 있습니다.
- AI 답의 끝에 `ade-result` 블록이 있으면 `outcome`(done/failed), `title`, `summary`를 읽습니다. failed는 노드 오류입니다(`result.js`).
- 실행의 `failure`는 `{ node, nodeId, type, error, output, at }`입니다. 실행 상세는 `nodeId`로 원인 노드를 펼칩니다.
- 같은 세션에 두 길이 동시에 보내면 차례로 보냅니다. 같은 실행에서 같은 태그를 두 번 열면 오류입니다.
- 서버가 재시작하면 24시간 안의 실행을 멈춘 노드부터 이어 갑니다(계기 `resume`). 묻기 대기도 복원합니다.
- Bypass: AI 에이전트는 Bypass 권한 모드의 AI 노드나 세션 노드를 저장할 수 없습니다. 그런 노드가 있는 워크플로를 고치거나 지울 수도 없습니다.

### 스케줄과 실행 규칙

- 스케줄(`schedule.js`, `cron.js`, `engine.js`)은 cron, 간격, 한 번, 시간대, 기간, 횟수 제한을 둡니다. 실행 규칙은 워크플로 설정에만 둡니다.
- 쿨다운 중이거나 동시 실행을 막았는데 이미 돌고 있으면, 스케줄과 이벤트 실행은 `skipped`로 남고 버튼 실행은 거절됩니다.
- 켜 둔 셸 프로세스는 워크플로 화면의 "켜 둔 프로세스" 탭에서 보고 끕니다(`sched/procs`, `sched/proc/stop`).

### 이슈 이벤트 시작

- `triggers.issue`에 DB와 계기를 고릅니다. 계기는 이슈 생성, 상태 변경(특정 상태로), 질문 답변입니다.
- 워크플로가 만든 변경은 같은 워크플로를 다시 깨우지 않습니다. 한 이슈에 같은 워크플로는 한 번에 하나만 돕니다.
- DB 설정의 "연결 워크플로"는 이슈 상세의 버튼이 되고, 그 이슈를 입력(`${issue.*}`)으로 실행합니다.
- 이슈를 입력으로 돈 실행이 실패하면 이슈에 `failed`가 붙습니다(빨간 "실행 실패"). 상태는 그대로입니다.

## 이슈 DB

- 서식(`db.json`): `{ id, name, icon, description, statuses[{ id, name, color, mine, done }], askStatus?, sentStatus?, fields[{ id, name, type, options? }], views[{ id, name, kind, filter, search, sort, group }], workflows[{ id, label }] }`.
- 새 DB의 서식은 "빈 DB"와 "내 일감"입니다. "내 일감"은 8단계입니다: 아직 모름, 곧 하게 됨, 해야 하는 일, 진행 중, 확인 중, 조치 필요, 확인 필요, 완료. 내 차례는 해야 하는 일, 조치 필요, 확인 필요입니다. 질문이 열리면 확인 필요(`askStatus`)로, 초안을 실행하면 확인 중(`sentStatus`)으로 옮깁니다.
- 이슈: `{ id, key?, title, body, status, priority, due?, next?, sources[], fields{}, drafts[], artifacts[], history[], moves[], ask?, allowAi, failed?, createdBy }`.
- **사람이 옮긴 상태**는 `moves[]`에 남습니다. 그 DB를 쓰는 워크플로의 AI 노드 지시 끝에 서버가 확인 안 한 이동 목록과 할 일을 붙입니다(`promptExtra`). AI는 이동이 타당하면 확인(`sched_issue_ack`)하고, 아니면 다시 조사하고, 그래도 모르면 묻습니다(`sched_issue_ask`). 확인 안 한 이동이 있는 이슈의 상태는 AI가 바꿀 수 없습니다.
- **AI에게 지시**(`sched/issue/tell`, 사람만): 이슈 상세의 "AI에게 지시" 입력에 쓰면 `tells[]`에 남고 기록에 `tell`로 보입니다. 그 이슈를 입력으로 도는 AI 노드의 지시 끝에 "아직 처리 안 함"으로 붙고(`promptExtra`), 그 이슈의 실행이 잘 끝나면 그때까지의 지시는 처리한 것으로 지웁니다(`runEnded`). 입력창의 "지시하고 실행"은 지시를 남긴 뒤 연결 워크플로를 바로 실행합니다.
- 같은 사람이 "AI가 Jira에 직접 등록하고 댓글 달기"를 껐다 켜면 기록을 쌓지 않습니다. 직전 기록이 같은 스위치의 변경이면 그 기록을 지우고 끝냅니다.
- 질문(`ask`)은 선택지와 직접 입력을 둡니다. 답은 사람만 하고, 기록에 남고, `answered` 이벤트를 깨웁니다.
- 보기의 필터는 상태, 내 차례, 끝나지 않은 것, 중요도, 기한(지남/오늘/이번 주/없음), 출처, 필드 값입니다. 검색은 제목, 본문, 키를 찾습니다. 정렬과 그룹은 아무 필드로나 합니다.

## 초안과 바깥 실행

- 메타는 `{ id, channel, title, to?, subject?, target?{ server, tool, bodyArg, args }, outlook?, versions[], editedAt?, sent? }`입니다. 글은 `drafts/<issueId>/<draftId>.md`에 있고, AI가 쓴 판은 `<draftId>.v<n>.md`로 남아 바뀌지 않습니다.
- 사람이 고치면 화면이 0.4초 뒤와 떠날 때 저장합니다(`sched/draft/edit`). "원본으로"는 마지막 AI 판으로, "이전 판"은 고른 판으로 돌립니다. 사람이 고친 글이 있으면 AI의 새 판이 덮지 않고 "AI 새 초안"으로 알립니다.
- **메일**은 사람이 보냅니다. 화면에는 "Outlook에서 열기", "복사", "보냈음"만 있습니다. AI가 쓴 메일 초안은 임시 보관함에 바로 넣습니다(`onestore` `msgraph_api`). 사람이 고치면 3초 뒤 임시 보관함 초안에도 반영하고, Outlook에서 따로 고쳤으면 덮지 않고 묻습니다. 본문의 `[[파일 링크: 이름]]`은 보내기 전에 링크를 넣을 자리로 표시합니다.
- **Teams**는 "복사"와 "보내기", **Jira**는 "댓글 달기" 또는 "Jira에 등록"입니다(`CHANNEL_TOOLS`). 실행 버튼은 대상과 본문을 확인 창으로 한 번 보인 뒤 `sched/draft/exec { confirm: true }`로 실행합니다. 대상 인자는 `target.args`입니다(예: `{ "args": { "issue_key": "OPS-1" } }`).
- 초안 실행은 사람만 합니다. 예외는 하나입니다. 사람이 이슈 상세에서 "AI가 Jira에 직접 등록하고 댓글 달기"(`allowAi`)를 켠 이슈는 AI도 Jira 초안을 실행할 수 있습니다. 이 스위치는 사람만 바꿉니다.

## 화면 (`apps/web/src/scheduler/`)

- 사이드바(`SchedulerList.tsx`): 홈(내 차례와 답 기다림 수), 이슈 DB 목록과 "+", 워크플로 목록(실행 중, 마지막 결과)과 "+".
- 홈(`SchedulerView.tsx`): 답 기다림(묻기 노드와 이슈 질문, 그 자리에서 답함), 내 차례(모든 DB), 최근 실패(24시간 안, 열어 보면 사라짐), 버튼 보드.
- DB 화면(`IssueDb.tsx`): 보기 탭(두 번 눌러 이름 바꾸기, 더하기, 지우기), 찾기, 보기 방식, 필터, 정렬, 그룹, 목록(묶음 접기, 완료와 아직 모름은 접혀서 시작) 또는 보드(끌어 놓으면 상태 이동)가 있습니다. 보기 방식 버튼은 같은 방식의 보기 탭이 있으면 그 탭으로 갑니다. 이슈 상세는 오른쪽 창에 열리고, 좁으면 전체 화면입니다.
- 이슈 상세: 제목, 상태, 중요도, 기한, 실행 실패 표시, 질문 답하기, 다음 행동, 출처, 연결 워크플로 버튼, 본문, 필드, 초안 탭과 편집기, AI Jira 스위치, 산출물, 기록, 기록 남기기가 있습니다.
- 워크플로 화면: 그래프(마지막 실행 겹침), 기록과 실행 상세(노드 시간순, 노드 출력, AI 노드는 답을 Markdown으로 보이고 "대화 보기"로 그 자리에서 대화 전체를 읽기 전용으로 봅니다), 설정(실행 규칙, 스케줄, 이슈 이벤트, 버튼 위치, 이어 쓰는 세션, 저장한 값, 지우기), 켜 둔 프로세스가 있습니다.
- **대화 읽기**: 스케줄러에서 ADE 모드로 넘어가거나 프로젝트 탭으로 채팅을 열지 않습니다. 탭을 닫으면 그 안에서 일하던 AI가 멈추기 때문입니다. "대화 보기"는 오케스트레이션의 러너 서랍과 같은 채팅 pane(`embed="reader"`, 입력창 없음)을 노드 아래에 펼칩니다(`scheduler/ChatReader.tsx`). 서버는 `sched/chat/view`로 그 실행 노드가 가진 채팅의 프로젝트를 창 없이 열어 주고, `sched/chat/rest`로 읽기를 마칩니다. 읽으려고 직접 연 채팅만 닫고, 실행이 열어 둔 채팅이나 일하는 중(`working`, `attention`)인 채팅은 두어서 읽기를 닫아도 AI가 멈추지 않습니다. 끝난 실행의 대화는 디스크의 기록에서 열립니다.
- 편집기(`WorkflowEditor.tsx`): React Flow 모달입니다. 팔레트 묶음은 이벤트, 동작, 제어, AI, 이슈이고, 검사기는 노드 종류별 폼입니다. 닿지 않는 노드는 한 번 경고하고, 다시 저장하면 저장합니다.
- 빠른 실행(`QuickRun.tsx`, 서버 `placements.js`): 상단, 상태 줄, 사이드바, 채팅 입력부, pane 머리, 버튼 보드, 떠 있는 위젯에 워크플로 실행 버튼을 놓습니다.

## 요청 (`sched/*`)

| 묶음 | 요청 |
| --- | --- |
| 목록 | `sched/list`(워크플로, 요약, 스케줄, 버튼, DB 요약, 켜 둔 프로세스), `sched/home` |
| 워크플로 | `sched/workflow/get|upsert|patch|delete|reorder` |
| 실행 | `sched/run { id, issue?, wait?, view? }`, `sched/wait`, `sched/stop`, `sched/runs`, `sched/run-log { id, runId, node?, view? }`(`view: 'run'`은 출력 없이 실행만), `sched/run/seen`, `sched/ask/answer { id, runId, node, option|text }` |
| 값과 세션 | `sched/state`, `sched/state/clear`, `sched/sessions`, `sched/session/reset` |
| 대화 읽기 | `sched/chat/view`, `sched/chat/rest` (`{ id, runId, node }`. 사람만, 에이전트·플러그인은 쓸 수 없음) |
| 프로세스 | `sched/procs`, `sched/proc/stop`, `sched/proc-log` |
| 스케줄 | `sched/schedules`, `sched/schedule/upsert|delete`, `sched/cron/preview` |
| 버튼 | `sched/placements`, `sched/placement/upsert|delete|reorder` |
| 도구 | `sched/tools`(ADE 조작 노드의 도구 목록) |
| 산출물 | `sched/artifact`, `sched/artifact/serve|keep|stop` |
| 이슈 DB | `sched/db/templates|list|get|create|update|delete`, `sched/db/view/upsert|delete|reorder` |
| 이슈 | `sched/issue/find|get|save|move|remove|note|ask|answer|ack|allow-ai|clear-failed` |
| 초안 | `sched/draft/get|save|edit|revert|exec|sent|remove|outlook` |

사람만 쓰는 요청: `sched/issue/move`, `sched/issue/answer`, `sched/issue/allow-ai`, `sched/issue/tell`, `sched/issue/clear-failed`, `sched/draft/edit|revert|sent|outlook`, `sched/run/seen`, `sched/ask/answer`. AI만 쓰는 요청: `sched/issue/ack`. `sched/draft/exec`는 `allowAi`가 켜진 Jira 초안이 아니면 사람만 씁니다.

에이전트에게는 `view`(`digest`, `tail`, `grep`)로 출력 일부와 요약(`digest.js`)을 줍니다.

## AI 에이전트 도구 (MCP `scheduler`)

`tools.mjs`가 도구와 요청을 짝짓습니다. 워크플로(`sched_list`, `sched_workflow_*`, `sched_run`, `sched_wait`, `sched_stop`, `sched_runs`, `sched_run_log`, `sched_state*`, `sched_sessions`, `sched_session_reset`, `sched_procs`, `sched_proc_stop`, `sched_schedule_*`, `sched_cron_preview`, `sched_placement_*`, `sched_tools`), 홈(`sched_home`), 이슈 DB(`sched_db_*`, `sched_db_view_*`), 이슈(`sched_issue_*`), 초안(`sched_draft_get|exec|remove`)이 있습니다.

허용 목록은 `chat-worktree-routes.js`의 `BUILTIN.scheduler`(TOOLS에서 만듦)입니다. `tests/scheduler-tools.test.mjs`가 둘이 맞는지 봅니다.

## 플러그인 API

- v4 플러그인은 워크플로를 읽고 실행합니다(`sched/list|run|stop|runs|instances|run-log`). 이 계약은 처음 낸 이름을 유지합니다. "Command"는 워크플로이고 `commandId`는 그 id입니다(`apps/plugin-api/v4/workspace.js`). 자세한 것은 [PLUGINS.md](PLUGINS.md#스케줄러-api-v4).
- 원격(`mooner-remote`)은 v1 목록으로 읽기 요청을 받고, 나머지 `sched/*`는 조작 권한으로 받습니다.

## 테스트

- 단위: `tests/scheduler-*.test.mjs`(graph, engine, server, db, drafts, tools, digest, artifacts, cron, quiet, placements, site, josa).
- 화면: `scripts/verify/t-sched-v2.mjs`. 홈, 목록과 보드(끌어 놓기), 이슈 상세와 초안(입력 저장, 새로고침 뒤 유지, 원본으로, Jira 확인 창), 워크플로 그래프, 실행 상세, 설정, 편집기, 폰 폭을 봅니다. 만든 것은 끝에 지웁니다.

```bash
VERIFY_OUT=<세션> node scripts/verify/t-sched-v2.mjs
```

- 바깥 실행(Jira, Teams, Outlook)은 테스트에서 실제로 쓰지 않습니다. 단위 테스트는 가짜 MCP를 쓰고, 화면 검사는 확인 창에서 취소합니다.
