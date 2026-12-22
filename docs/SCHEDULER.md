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
- `runs/<workflowId>/<runId>.files/`: 실행이 끝날 때 그 실행의 산출물 파일을 복사해 둔 곳(`snapshotArtifacts`). 실행이 이름 붙인 경로가 그대로 그 파일일 때만(링크로 바뀌었거나 폴더 밖이면 복사하지 않음) 파일 하나 8MB, 합계 40MB까지 복사하고(폴더는 복사하지 않음), 사본은 소유자만 읽을 수 있습니다. 기록의 `artifacts[].copy`가 이 안의 이름, `size`와 `mtime`이 복사 당시 원본의 값입니다. 다음 실행이 같은 경로를 덮어쓰거나 지우면, 지난 실행의 산출물 미리보기, 열기, 화면으로 열기는 이 사본을 쓰고(`copyOf`) "실행 당시 사본, 원본은 바뀜"이라고 알립니다. 원본이 그대로면 원본을 보여 줍니다(웹 페이지가 옆 파일을 쓸 수 있도록). 실행의 산출물에만 쓰며(요청에 `db`가 있는 이슈의 파일에는 쓰지 않음) 실행 ID가 저장소의 모양이 아니면 쓰지 않습니다. 실행 기록이 한도를 넘어 지워질 때 함께 지워집니다.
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
| | `shell` 셸 실행 | 셸(비우면 터미널의 셸, 이름을 지정하면 그 셸만 씁니다. 이 컴퓨터에 없으면 실패하고, Windows의 `bash`와 `sh`는 Git Bash), 여러 줄 스크립트, 폴더, 환경 변수, 제한 시간, 터미널에서 실행. "켜 두기"는 시작만 하고 다음으로 갑니다 | `out` |
| | `ade` ADE 조작 | MCP 서버의 도구 하나를 부릅니다 | `out` |
| 제어 | `branch` 분기 | 경우마다 조건(`conditions.js`) | 경우 id, `else` |
| | `loop` 반복 | 목록 각각, n번, 조건이 참인 동안(최대 1000회). 몸통 끝을 반복 노드로 다시 이으면 다음 차례입니다 | `body`, `done` |
| | `wait` 기다림 | 시간, 시각, 조건 | `out`, 조건이면 `timeout` |
| | `ask` 묻기 | 실행을 멈추고 받은 함의 답 기다림에 뜹니다 | 선택지 id, `text`, `timeout` |
| | `notify` 알림 | OS와 폰. 방해 금지 시간(`quiet.js`)을 따릅니다 | `out` |
| | `set` 값 저장 | `vars.*`, `state.*`(실행 사이에도 남음) | `out` |
| | `join` 합류 | 모두 또는 하나 | `out` |
| | `finish` 완료 | 성공 또는 실패로 끝냅니다. 실패로 끝내도 실패 노드로 가지 않습니다 | 없음 |
| AI | `session` AI 세션 열기 | 태그, 제공자, 모델, Effort, 권한 모드, 계정, 폴더. "다음 실행에도 이어 쓰기"를 켜면 같은 태그의 대화를 다음 실행에서도 씁니다 | `out` |
| 이슈 | `issue.find` | DB, 상태, 내 차례, 끝나지 않은 것, 글, 바깥 키, 정렬, 개수. 결과(JSON 배열)는 반복의 "목록 각각"에 그대로 씁니다 | `out` |
| | `issue.save` | 대상: 이 실행의 이슈, 바깥 키로 찾기(없으면 만듦), 새 이슈. 제목, 본문, 상태, 중요도, 기한, 다음 행동, 출처, 필드 | `out` |
| | `issue.remove`, `issue.note`, `issue.ask`, `issue.draft` | 지우기, 기록 한 줄, 질문 달기, 초안 넣기 | `out` |

- 모든 노드에 이름, 표시 이름, 메모, 재시도(횟수, 간격)가 있습니다. 실패 갈래 손잡이는 없습니다. 오류는 실패 노드로 가고, 결과로 나누려면 분기를 씁니다.
- 변수는 `${nodes.<이름>.output|answer|exit|status}`, `${vars.*}`, `${state.*}`, `${issue.*}`, `${input.*}`, `${loop.item|index}`, `${failure.node|type|error|output|at}`, `${trigger}`, `${now}`입니다. 필터(`json:`, `line:`, `date:` 등)는 `template.js`에 있습니다.
- AI 답의 끝에 `ade-result` 블록이 있으면 `outcome`(done/failed), `title`, `summary`를 읽습니다. failed는 노드 오류입니다(`result.js`).
- 실행의 `failure`는 `{ node, nodeId, type, error, output, at }`입니다. 실행 상세는 `nodeId`로 원인 노드를 펼칩니다.
- 같은 세션에 두 길이 동시에 보내면 차례로 보냅니다. 같은 실행에서 같은 태그를 두 번 열면 오류입니다.
- 서버가 재시작하면 24시간 안의 실행을 멈춘 노드부터 이어 갑니다(계기 `resume`). 묻기 대기도 복원합니다.
- Bypass: AI 에이전트는 Bypass 권한 모드의 AI 노드나 세션 노드를 저장할 수 없습니다. 그런 노드가 있는 워크플로를 고치거나 지울 수도 없습니다.

- **실행 입력**: `sched/run`의 `input`(JSON 객체, 32KB까지)은 노드에서 `${input.<키>.<키>}`로, 통째로는 `${input}`(JSON)으로 읽습니다. 셸 노드는 `ADE_INPUT`(JSON)을 받습니다. 입력이 있는 실행에서 없는 키는 빈 값입니다. 실행 기록(`run.input`)에 남아 재시작 뒤 이어 가는 실행도 같은 입력을 씁니다.

### 스케줄과 실행 규칙

- 스케줄(`schedule.js`, `cron.js`, `engine.js`)은 cron, 간격, 한 번, 시간대, 기간, 횟수 제한을 둡니다. 실행 규칙은 워크플로 설정에만 둡니다.
- 쿨다운 중이거나 동시 실행을 막았는데 이미 돌고 있으면, 스케줄과 이벤트 실행은 `skipped`로 남고 버튼 실행은 거절됩니다.
- 켜 둔 셸 프로세스는 워크플로 화면의 "켜 둔 프로세스" 탭에서 보고 끕니다(`sched/procs`, `sched/proc/stop`).

### 이슈 이벤트 시작

- `triggers.issue`에 DB와 계기를 고릅니다. 계기는 이슈 생성, 상태 변경(특정 상태로), 질문 답변입니다.
- 워크플로가 만든 변경은 같은 워크플로를 다시 깨우지 않습니다. 한 이슈에 같은 워크플로는 한 번에 하나만 돕니다.
- DB 설정의 "연결 워크플로"는 이슈 상세의 버튼이 되고, 그 이슈를 입력(`${issue.*}`)으로 실행합니다.
- 이슈를 입력으로 돈 실행이 실패하면 이슈에 `failed`가 붙습니다(빨간 "실행 실패"). 상태는 그대로입니다.
- 이벤트로는 같은 이슈에 같은 워크플로를 `settings.issueCooldownMin`분(기본 30, 0이면 끔) 안에 다시 시작하지 않고 `skipped`로 남깁니다. 상태가 오갈 때마다 돌지 않게 하려는 것입니다. 버튼과 `sched_run`은 막지 않습니다. 설정 화면의 "같은 이슈 다시 실행 간격"입니다.

## 이슈 DB

- **종류**(`kind`, 만들 때 정하고 바뀌지 않음): `issue`(기본)는 아래의 상태, 중요도, 기한, 질문, 초안, AI 결과를 모두 갖습니다. `collection`(표)은 DB가 정한 필드와 제목·키·본문만 있는 레코드 모음입니다. 상태·중요도·기한·출처·질문·지시·이동 확인·AI 결과·초안·Jira 허락을 넣으면 `DB_KIND`로 거절합니다. 제목은 비워도 됩니다. 보기의 상태·중요도 묶음과 필터는 저장할 때 빠집니다. 플러그인 페이지나 워크플로가 흐름에 맞는 데이터를 자유롭게 쌓는 곳입니다. 서식 `table`이 빈 표입니다.
- 필드 종류: 글, 숫자, 날짜, 선택, 여러 선택, 링크, 참/거짓(`bool`), JSON(`json`, 20KB까지. 글로 받으면 JSON으로 읽히는 경우 JSON으로 저장).
- 서식(`db.json`): `{ id, kind, name, icon, description, statuses[{ id, name, color, mine, done }], askStatus?, sentStatus?, fields[{ id, name, type, options? }], views[{ id, name, kind, filter, search, sort, group }], workflows[{ id, label }], folders? }`. `folders`는 이슈의 작업 폴더 규칙입니다(한 줄에 하나, 마지막 부분에 `*`와 `${key}`, 예: `~/작업/*-${key}`).
- 새 DB의 서식은 "빈 DB"와 "내 일감"입니다. "내 일감"은 8단계입니다: 아직 모름, 곧 하게 됨, 해야 하는 일, 진행 중, 확인 중, 조치 필요, 확인 필요, 완료. 내 차례는 해야 하는 일, 조치 필요, 확인 필요입니다. 질문이 열리면 확인 필요(`askStatus`)로, 초안을 실행하면 확인 중(`sentStatus`)으로 옮깁니다.
- 이슈: `{ id, key?, title, body, status, priority, due?, next?, sources[], fields{}, drafts[], artifacts[], result?, history[], moves[], ask?, allowAi, failed?, createdBy }`.
- **AI 결과**(`result`, `sched_issue_result`): `{ at, by, runId?, summary, todo[], done[], actions[], blanks[] }`. 이슈 상세의 추천 다음 동작에 표시됩니다. `summary`는 결론 한 문장, `todo`는 사람이 할 일, `done`은 AI가 한 일입니다. `actions`는 상황별 버튼입니다: `open {url}`(Outlook 초안, Figma, Jira), `draft {draft}`(그 초안 탭), `ask {text}`(같은 대화에 이어 보냄), `status {to}`, `run {workflow, note?}`. 새 결과는 앞 결과를 바꾸고, 기록에는 "AI 결과" 한 줄만 남습니다. 같은 대화의 후속 요청으로 초안이나 상태가 바뀌면 AI가 다시 남깁니다.
- **빈칸**(`blanks[{ id, question, options?, suggest?, why? }]`): 사람만 정할 수 있는 것만 둡니다. 초안 본문의 `{{빈칸:id}}` 자리에 들어가고, 답 하나가 그 이슈의 모든 초안을 한 번에 채웁니다(`sched/draft/fill`, AI를 다시 부르지 않음). 제안값이 있으면 "제안대로 모두 채우기"로 끝나고, 문장째 바꿔야 하면 "AI가 이 답으로 고치기"로 같은 대화에 보냅니다. AI가 스스로 찾을 수 있는 것은 빈칸 대신 찾아 채우게 지시합니다(`RESULT_GUIDE`). `[확인 필요: ...]` 같은 옛 표시는 "채울 곳"으로 셉니다.
- **파일**(`artifacts[]`): 복사하지 않고 있는 자리를 잇습니다. 그 이슈로 돈 실행의 산출물과 DB `folders` 규칙에 맞는 폴더는 이슈를 열 때 이어집니다(`linkKnown`). 사람은 파일이나 폴더를 끌어 놓고(`sched/issue/attach`, 데스크톱만), AI는 `sched_issue_attach`로 잇습니다. 이슈 글에 나온 로컬 경로 가운데 실제로 있는 것은 "글에 나온 경로"로 보이고 눌러서 잇습니다. 폴더는 펼쳐 안의 파일을 미리 보고 Finder에서 엽니다(`sched/artifact/reveal`). 홈 밖과 숨김 폴더는 기존 산출물 규칙대로 막습니다.
- **일반 채팅의 산출물**: 턴이 끝난 답(코드 블록 밖)의 `ADE_ARTIFACT: <경로>` 줄 가운데 실제 파일을 가리키는 줄은 본문에서 빠지고, 답 아래 "산출물" 목록이 됩니다(`sched/artifact/chat`, 창과 사용자의 원격 기기만). 경로는 창이 보낸 값이 아니라 채팅 기록에서 읽고, 상대 경로는 그 채팅의 작업 폴더에서 찾습니다. 파일이 없거나 허용되지 않는 줄은 글자 그대로 남습니다. 이슈에는 붙지 않습니다(`sched_issue_attach`).
- **사람이 옮긴 상태**는 `moves[]`에 남습니다. 그 DB를 쓰는 워크플로의 AI 노드 지시 끝에 서버가 확인 안 한 이동 목록과 할 일을 붙입니다(`promptExtra`). AI는 이동이 타당하면 확인(`sched_issue_ack`)하고, 아니면 다시 조사하고, 그래도 모르면 묻습니다(`sched_issue_ask`). 확인 안 한 이동이 있는 이슈의 상태는 AI가 바꿀 수 없습니다.
- **대화에서 사용자가 확인한 상태**는 `sched_issue_save`의 `issue`에 `status`와 `statusConfirmation: { reason, chatId, confirmedAt? }`를 함께 넘겨 기록합니다. 기존 이슈가 이미 그 상태여도 기록할 수 있습니다. 확인 사유와 출처는 상태 이력에 남고, `sched_issue_get`의 `userConfirmations`에서 현재 보호 여부를 확인합니다. `sched_home`은 현재 보호된 최근 이슈를 최대 30건 반환합니다.
- 보호된 상태를 AI가 바꾸려면 새 근거를 확인한 뒤 `sched_issue_ask`에 `statusChange: { to, evidence }`를 넘깁니다. 질문은 카드와 받은 함에 뜨고, 사용자가 **상태 변경**을 고르면 그때 상태가 바뀝니다.
- **AI에게 지시**(`sched/issue/tell`, 사람만): 이슈 상세의 "AI에게 지시" 입력에 쓰면 `tells[]`에 남고 기록에 `tell`로 보입니다. 그 이슈를 입력으로 도는 AI 노드의 지시 끝에 "아직 처리 안 함"으로 붙고(`promptExtra`), 그 이슈의 실행이 잘 끝나면 그때까지의 지시는 처리한 것으로 지웁니다(`runEnded`). 입력창의 "지시하고 실행"은 지시를 남긴 뒤 연결 워크플로를 바로 실행합니다.
- 같은 사람이 "AI가 Jira에 직접 등록하고 댓글 달기"를 껐다 켜면 기록을 쌓지 않습니다. 직전 기록이 같은 스위치의 변경이면 그 기록을 지우고 끝냅니다.
- 질문(`ask`)은 선택지와 직접 입력을 둡니다. 답은 사람만 하고, 기록에 남고, `answered` 이벤트를 깨웁니다.
- 보기의 필터는 상태, 내 차례, 끝나지 않은 것, 중요도, 기한(지남/오늘/이번 주/없음), 출처, 필드 값입니다. 검색은 제목, 본문, 키를 찾습니다. 정렬과 그룹은 아무 필드로나 합니다.

## 초안과 바깥 실행

- 메타는 `{ id, channel, title, to?, subject?, target?{ server, tool, bodyArg, args }, outlook?, versions[], blanks?, checks?, filledAt?, editedAt?, sent? }`입니다. 글은 `drafts/<issueId>/<draftId>.md`에 있고, AI가 쓴 판은 `<draftId>.v<n>.md`로 남아 바뀌지 않습니다.
- 사람이 고치면 화면이 0.4초 뒤와 떠날 때 저장합니다(`sched/draft/edit`). "원본으로"는 마지막 AI 판으로, "이전 판"은 고른 판으로 돌립니다. 사람이 고친 글이 있으면 AI의 새 판이 덮지 않고 "AI 새 초안"으로 알립니다.
- **메일**은 사람이 보냅니다. 화면에는 "Outlook에서 열기", "복사", "보냈음"만 있습니다. AI가 쓴 메일 초안은 임시 보관함에 바로 넣습니다(`onestore` `msgraph_api`). 사람이 고치면 3초 뒤 임시 보관함 초안에도 반영하고, Outlook에서 따로 고쳤으면 덮지 않고 묻습니다. 본문의 `[[파일 링크: 이름]]`은 보내기 전에 링크를 넣을 자리로 표시합니다. AI가 이미 Graph로 임시 보관함에 만든 초안은 `target.messageId`로 넘기면 새로 만들지 않고 그 초안을 카드에 등록합니다. 이을 때 쓴 사람의 글자 크기와 글꼴(`font-size`, `font-family`)을 ADE 본문 div로 옮기고, 이후 고쳐도 그대로 둡니다.
- **Teams**는 "복사"와 "보내기", **Jira**는 "댓글 달기" 또는 "Jira에 등록"입니다(`CHANNEL_TOOLS`). 실행 버튼은 대상과 본문을 확인 창으로 한 번 보인 뒤 `sched/draft/exec { confirm: true }`로 실행합니다. 대상 인자는 `target.args`입니다(예: `{ "args": { "issue_key": "OPS-1" } }`).
- 초안 실행은 사람만 합니다. 예외는 하나입니다. 사람이 이슈 상세에서 "AI가 Jira에 직접 등록하고 댓글 달기"(`allowAi`)를 켠 이슈는 AI도 Jira 초안을 실행할 수 있습니다. 이 스위치는 사람만 바꿉니다.

## 화면 (`apps/web/src/scheduler/`)

- 사이드바(`SchedulerList.tsx`): 받은 함(내 차례와 답 기다림 수), 이슈 DB 목록과 "+", 워크플로 목록(실행 중, 마지막 결과)과 "+".
- 받은 함(`SchedulerView.tsx`의 `HomePage`, 이전 이름 홈): 답 기다림(묻기 노드와 이슈 질문, 그 자리에서 답함), 내 차례, 최근 실패(24시간 안, 열어 보면 사라짐. 원인과 조치 버튼이 붙음), 버튼 보드. 내 차례는 이슈 DB 화면과 같은 부품이다(`HomeInbox.tsx`): 행, 필터와 표시 막대, 묶기, 이슈 화면(앞뒤 이슈 이동)을 `IssueDb.tsx`에서 그대로 가져다 쓰고, 데이터는 DB마다 같은 `sched/issue/find`(필터 `mine`이 기본)로 읽어 합쳐 다시 정렬한다. 보기 설정은 이 기기에만 남는다(`ade-sched-inbox`). DB가 둘 이상이면 행에 DB 이름이 붙고 목록 보기만 쓴다.
- DB 화면(`IssueDb.tsx`): 보기 탭(두 번 눌러 이름 바꾸기, 더하기, 지우기), 찾기, 보기 방식, 필터, 정렬, 그룹, 목록(묶음 접기, 완료와 아직 모름은 접혀서 시작) 또는 보드(끌어 놓으면 상태 이동)가 있습니다. 보기 방식 버튼은 같은 방식의 보기 탭이 있으면 그 탭으로 갑니다. 이슈를 열면 상세가 DB 영역 전체를 씁니다. 돌아가면 보기와 필터, 검색어, 스크롤 위치가 유지됩니다.
- 이슈 상세(`IssueDb.tsx`의 `IssueDetail`, 부품은 `IssueParts.tsx`): 위에서부터 이렇게 놓습니다.
  1. 제목 아래에서 상태, 중요도, 마감일과 사용자 필드를 수정합니다.
  2. 요청한 일과 근거를 구분합니다. 원문 URL은 열거나 복사할 수 있습니다. 메일 회신 대상 ID가 있으면 Outlook에서 원문 주소를 찾을 수 있습니다.
  3. 추천 다음 동작의 체크 상태는 해당 결과에 저장됩니다. 초안 작성과 빈칸 채우기는 AI 호출 없이 처리합니다. AI 요청과 워크플로 실행에는 별도 표시가 있습니다.
  4. 산출물을 선택하면 오른쪽에서, 폭이 좁으면 전체 화면에서 검토합니다. 데스크톱에서는 원본 파일과 연결한 폴더 안의 개별 파일을 메일이나 업로드 창으로 끌어낼 수 있습니다. 연결만으로 첨부되지는 않습니다.
  5. 메일은 Outlook 임시 보관함에 저장하고 직접 발송합니다. Jira는 티켓 키 또는 프로젝트, 유형, 제목과 본문을 확인하고 등록합니다. 확인한 초안이 바뀌면 실행을 거절합니다.
  6. 활동을 펼치면 최근 5건과 이전 기록을 볼 수 있습니다. 하단 상태 선택과 완료 처리는 `manualOnly`로 이슈 이벤트 실행을 생략합니다. 상단 상태와 목록에서 옮기면 기존 자동화가 적용됩니다.
  7. 하단에서 생성한 AI의 대화를 이어갑니다. 생성 노드 기록이 없으면 최근 처리한 대화를 사용하고, 대화가 없으면 다음 실행에 지시를 남길 수 있습니다. Claude 스케줄러 대화는 다시 열어도 Idle Compact가 켜지며 1시간 캐시, 컨텍스트 기준과 실행 중 보호 조건이 적용됩니다.
- 워크플로 화면: 그래프(마지막 실행 겹침), 기록과 실행 상세(노드 시간순, 노드 출력, AI 노드는 답을 Markdown으로 보이고 "대화 보기"로 그 자리에서 대화 전체를 읽기 전용으로 봅니다), 설정(실행 규칙, 스케줄, 이슈 이벤트, 버튼 위치, 이어 쓰는 세션, 저장한 값, 지우기), 켜 둔 프로세스가 있습니다.
- **대화 읽기**: 스케줄러에서 ADE 모드로 넘어가거나 프로젝트 탭으로 채팅을 열지 않습니다. 탭을 닫으면 그 안에서 일하던 AI가 멈추기 때문입니다. "대화 보기"는 오케스트레이션의 러너 서랍과 같은 채팅 pane(`embed="reader"`, 입력창 없음)을 노드 아래에 펼칩니다(`scheduler/ChatReader.tsx`). 서버는 `sched/chat/view`로 그 실행 노드가 가진 채팅의 프로젝트를 창 없이 열어 주고, `sched/chat/rest`로 읽기를 마칩니다. 읽으려고 직접 연 채팅만 닫고, 실행이 열어 둔 채팅이나 일하는 중(`working`, `attention`)인 채팅은 두어서 읽기를 닫아도 AI가 멈추지 않습니다. 끝난 실행의 대화는 디스크의 기록에서 열립니다.
- 편집기(`WorkflowEditor.tsx`): React Flow 모달입니다. 팔레트 묶음은 이벤트, 동작, 제어, AI, 이슈이고, 검사기는 노드 종류별 폼입니다. 닿지 않는 노드는 한 번 경고하고, 다시 저장하면 저장합니다.
- 연결선(`wire-router.ts`, `workflow-layout.ts`): 워크플로는 위에서 아래로 흐릅니다. 선은 노드 아래쪽에서 나와 다음 노드 위쪽으로 들어가는 직각선이고(분기의 출구는 노드 아래 가장자리에 왼쪽에서 오른쪽으로 놓입니다), 자기 양 끝이 아닌 노드를 가로지르거나 다른 선과 같은 구간을 달리지 않게 한 번에 계산합니다(되돌아가는 선은 노드 옆으로 돌아가며, 노드를 끌면 따라갑니다). 배치(`arrangeDown`)는 시작에서 얼마나 먼지로 줄을 지어 위에서 아래로 놓되, 긴 사슬은 화면 비율에 맞춰 여러 가닥(레인)으로 접어 나란히 놓습니다. 가닥 수는 그 화면에서 그래프가 가장 크게 보이는 것을 고르고(넓은 화면은 여러 가닥, 좁고 긴 화면은 한 가닥), 접어서 얻는 이득이 1할이 안 되면 접지 않습니다. 읽기 전용 그래프는 열 때와 창 크기가 바뀔 때마다 이렇게 놓고 다시 맞춥니다. 편집기는 저장된 좌표가 아래로 흐르지 않거나(옛 가로 배치) 노드가 서로 겹쳐 있으면 열 때 한 번 정리하고(저장 전까지는 그대로 둘 수 있음), `정리` 버튼으로 언제든 다시 정리합니다. 새 노드는 이웃 노드의 실제 크기에 맞춰 아래쪽 빈자리에 놓습니다. 화면 확인은 `scripts/verify/t-wf-edges.mjs`, 계산은 `tests/wf-wires.test.mjs`.
- 빠른 실행(`QuickRun.tsx`, 서버 `placements.js`): 상단, 상태 줄, 사이드바, 채팅 입력부, pane 머리, 버튼 보드, 떠 있는 위젯에 워크플로 실행 버튼을 놓습니다.

## 요청 (`sched/*`)

| 묶음 | 요청 |
| --- | --- |
| 목록 | `sched/list`(워크플로, 요약, 스케줄, 버튼, DB 요약, 켜 둔 프로세스), `sched/home` |
| 워크플로 | `sched/workflow/get|upsert|patch|delete|reorder` |
| 실행 | `sched/run { id, issue?, input?, wait?, view? }`, `sched/wait`, `sched/stop`, `sched/runs`, `sched/run-log { id, runId, node?, view? }`(`view: 'run'`은 출력 없이 실행만), `sched/run/seen`, `sched/ask/answer { id, runId, node, option|text }` |
| 값과 세션 | `sched/state`, `sched/state/clear`, `sched/sessions`, `sched/session/reset` |
| 대화 읽기 | `sched/chat/view`, `sched/chat/rest` (`{ id, runId, node }`. 사람만, 에이전트·플러그인은 쓸 수 없음) |
| 프로세스 | `sched/procs`, `sched/proc/stop`, `sched/proc-log` |
| 스케줄 | `sched/schedules`, `sched/schedule/upsert|delete`, `sched/cron/preview` |
| 버튼 | `sched/placements`, `sched/placement/upsert|delete|reorder` |
| 도구 | `sched/tools`(ADE 조작 노드의 도구 목록) |
| 산출물 | `sched/artifact`, `sched/artifact/chat|serve|keep|stop|reveal` |
| 이슈 DB | `sched/db/templates|list|get|create|update|delete`, `sched/db/view/upsert|delete|reorder` |
| 이슈 | `sched/issue/find|get|save|move|remove|note|ask|answer|ack|allow-ai|clear-failed|tell|result|attach|detach` |
| 초안 | `sched/draft/get|save|edit|revert|exec|sent|remove|outlook|fill` |

사람만 쓰는 요청: `sched/issue/move`, `sched/issue/answer`, `sched/issue/allow-ai`, `sched/issue/tell`, `sched/issue/clear-failed`, `sched/issue/detach`, `sched/draft/edit|revert|sent|outlook|fill`, `sched/artifact/reveal`, `sched/run/seen`, `sched/ask/answer`. AI만 쓰는 요청: `sched/issue/ack`. `sched/draft/exec`는 `allowAi`가 켜진 Jira 초안이 아니면 사람만 씁니다.

에이전트에게는 `view`(`digest`, `tail`, `grep`)로 출력 일부와 요약(`digest.js`)을 줍니다.

## AI 에이전트 도구 (MCP `scheduler`)

`tools.mjs`가 도구와 요청을 짝짓습니다. 워크플로(`sched_list`, `sched_workflow_*`, `sched_run`, `sched_wait`, `sched_stop`, `sched_runs`, `sched_run_log`, `sched_state*`, `sched_sessions`, `sched_session_reset`, `sched_procs`, `sched_proc_stop`, `sched_schedule_*`, `sched_cron_preview`, `sched_placement_*`, `sched_tools`), 홈(`sched_home`), 이슈 DB(`sched_db_*`, `sched_db_view_*`), 이슈(`sched_issue_*`. 결과는 `sched_issue_result`, 파일 잇기는 `sched_issue_attach`), 초안(`sched_draft_get|exec|remove`)이 있습니다.

- 에이전트의 `sched_list`는 워크플로마다 노드와 연결선을 빼고 개수(`nodeCount`, `edgeCount`)만 줍니다(`routes.js` `listedWorkflow`). 실제 PC에서 응답의 95%가 노드였습니다(26KB → 4.4KB). 노드는 `sched_workflow_get`으로 읽습니다. 창과 플러그인은 그대로 받습니다.
- 스케줄러가 AI 노드용으로 연 채팅은 이슈 도구(`executor.js` `SESSION_PRELOAD`)를 세션과 함께 싣습니다. 채팅의 MCP 파일에 `X-Ade-Preload` 헤더로 들어가고, 내장 서버(`mcp-shared.mjs`)가 그 도구에 `_meta`의 `anthropic/alwaysLoad`를 붙입니다. 그렇지 않으면 실행마다 도구 검색(ToolSearch)으로 모델 왕복이 한 번 더 들었습니다(실제 채팅 중앙 3.3초).

허용 목록은 `chat-worktree-routes.js`의 `BUILTIN.scheduler`(TOOLS에서 만듦)입니다. `tests/scheduler-tools.test.mjs`가 둘이 맞는지 봅니다.

## 플러그인 API

- v4 플러그인은 워크플로를 읽고 실행합니다(`sched/list|run|stop|runs|instances|run-log`). 이 계약은 처음 낸 이름을 유지합니다. "Command"는 워크플로이고 `commandId`는 그 id입니다(`apps/plugin-api/v4/workspace.js`). 자세한 것은 [PLUGINS.md](PLUGINS.md#스케줄러-api-v4).
- 원격(`mooner-remote`)은 v1 목록으로 읽기 요청을 받고, 나머지 `sched/*`는 조작 권한으로 받습니다.
- v6 플러그인은 `plugin.json`의 `scheduler { dbs, workflows }`에 적은 DB와 워크플로만 읽고 쓰고 실행합니다(`routes.js` `checkGrant`). 사이드바 **화면** 아래에 자기 페이지(`ui.page`)를 더할 수 있고, 페이지에서 한 이동, 답, 초안 수정은 사람의 조작으로 남습니다(`by: plugin:<id>`). 초안 보내기는 ADE의 확인 창을 거칩니다. 자세한 것은 [PLUGINS.md](PLUGINS.md#플러그인-페이지와-스케줄러-데이터-uipage-scheduler-api-v6).

## 테스트

- 단위: `tests/scheduler-*.test.mjs`(graph, engine, server, db, drafts, tools, digest, artifacts, cron, quiet, placements, site, josa, issue-detail, chat-reader).
- 화면: `scripts/verify/t-sched-issue-detail.mjs`는 이슈 상세(지금 카드와 버튼, 추가 지시, 빈칸 채우기, 파일 잇기와 폴더, 전체 너비 보기와 목록 복귀, 대화 이어 쓰기, 폰 폭)를 봅니다. `scripts/verify/t-wf-edges.mjs`는 겹친 노드와 되돌아가는 선이 있는 워크플로가 정리되고 선이 노드를 가로지르지 않는지(편집기, 좁은 캔버스, 읽기 전용)를 봅니다. `scripts/verify/t-sched-v2.mjs`. 홈, 목록과 보드(끌어 놓기), 이슈 상세와 초안(입력 저장, 새로고침 뒤 유지, 원본으로, Jira 확인 창), 워크플로 그래프, 실행 상세, 설정, 편집기, 폰 폭을 봅니다. 만든 것은 끝에 지웁니다.

```bash
VERIFY_OUT=<세션> node scripts/verify/t-sched-v2.mjs
```

- 바깥 실행(Jira, Teams, Outlook)은 테스트에서 실제로 쓰지 않습니다. 단위 테스트는 가짜 MCP를 쓰고, 화면 검사는 확인 창에서 취소합니다.
