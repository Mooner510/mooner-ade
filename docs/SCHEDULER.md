# 스케줄러

사용자가 정의한 **Command**를 버튼, 스케줄, AI 에이전트가 실행하고 그 결과를 기록합니다. 이 문서는 지금까지 들어간 부분(서버 코어, 스케줄, 화면, 빠른 실행, AI 에이전트용 도구)을 설명하고, 이후 단계(워크플로, 인라인 플러그인)가 들어올 때 함께 늘어납니다.

## 용어

| 용어 | 뜻 |
| --- | --- |
| Command | 실행할 일 하나. 종류는 셸 1회(`shell`), 지속 실행(`service`), ADE 기능(`ade`), AI 채팅(`chat`) |
| 실행(run) | Command를 한 번 실행한 기록. 상태, 계기, 시각, 종료 코드, 출력이 남습니다 |
| 인스턴스 | 켜져 있는 지속 실행 하나. 중복 실행을 허용하면 여러 개가 켜질 수 있습니다 |
| 계기(trigger) | 실행을 시작한 쪽: `button`(사람), `schedule`, `agent`, `remote`, `plugin`, `workflow` |

## 구조

- **상태와 실행은 로컬 서버에 있습니다**(`apps/local-server/src/scheduler/`).
  - `model.js`: Command 검사와 기본값.
  - `store.js`: 저장과 보관.
  - `executor.js`: 실행.
  - `routes.js`: `sched/*` 요청.
- **내장 플러그인 `scheduler`**(`apps/desktop/builtin-plugins/scheduler/`)는 채팅의 AI 에이전트에게 도구를 주는 전송 계층이고 상태가 없습니다. 오케스트레이터 플러그인과 같은 구조입니다(HTTP MCP, 터미널용 stdio MCP와 루프백 소켓).
- 변경이 있을 때마다 서버는 창과 `mooner-remote`에 `sched/changed`(`{ commandId, run?, notice? }`)를 보냅니다.

## 저장

`<데이터 폴더>/scheduler/` 아래에 둡니다. 파일은 0600, 쓰기는 임시 파일 후 이름 바꾸기, 같은 파일의 쓰기는 차례로 합니다.

- `commands.json`: Command 목록.
- `placements.json`: 빠른 실행 버튼을 놓은 자리(아래 "빠른 실행").
- `state.json`: 같은 채팅을 이어 쓰는 AI 채팅 Command의 채팅 위치.
- `runs/<commandId>.jsonl`: 실행 기록. 덧붙이기만 하고, 읽을 때 id로 합칩니다.
- `runs/<commandId>/<runId>.log`: 실행 출력.

보관 한도는 Command마다 최근 200회, 출력은 실행당 1MB입니다. 한도를 넘는 출력은 앞쪽 절반과 끝쪽 절반을 남기고 가운데를 생략했다는 줄을 넣습니다. 자를 때 글자를 쪼개지 않습니다. 오래된 실행은 그 출력 파일과 함께 지웁니다.

## Command 종류

모든 종류에 이름, 범위(전역 또는 프로젝트 `root`), 설명, 결과 알림(성공·실패 각각, 기본은 실패만)이 있습니다. 지속 실행을 뺀 종류에는 1회성 규칙(`once`)이 있습니다.

- `concurrent`: 실행 중일 때 또 실행할 수 있는지.
- `cooldownSec`: 쿨다운. 실행 시작 시각부터 셉니다.

규칙에 막히면 사람·AI 에이전트·원격·플러그인이 시작한 실행은 `SCHED_BLOCKED`(409)로 거절됩니다. 스케줄과 워크플로가 시작한 실행은 이유와 함께 `skipped`로 기록됩니다.

### 셸 1회 (`shell`)

- 인라인 스크립트 또는 파일 경로와 인자.
- 파일은 확장자로 인터프리터를 고릅니다(`executor.js` `fileInvocation`):
  - `.ps1`: 고른 셸이 PowerShell이면 그 셸, 아니면 `pwsh`(Windows는 `powershell.exe`). `-NoProfile -ExecutionPolicy Bypass -File`로 실행합니다.
  - `.bat`, `.cmd`: `cmd /d /s /c`.
  - `.sh`, `.bash`: bash. `.zsh`: zsh.
  - 그 밖의 파일은 직접 실행합니다.
- 셸, 작업 폴더, 환경 변수, 제한 시간(기본 600초)을 정합니다.
- 기본 출력은 읽기 전용 로그입니다. "터미널에서 실행"을 고르면 프로젝트 창에 터미널 탭으로 열리고(`sched/terminal` 이벤트), 실행 기록에는 PID와 터미널 id가 남습니다.

### 지속 실행 (`service`)

ssh 포트 포워딩처럼 켜 두는 명령입니다. 셸 1회와 같은 실행 항목에 다음이 더해집니다.

- 중복 실행 허용(`multi`).
- 자동 재시작(`restart`: 켜기, 간격, 최대 횟수). 재시작할 때 출력에 `[ADE] … 다시 시작합니다(n/max).` 줄을 남깁니다.
- 켜기와 끄기 각각의 확인 창 문구(`confirm`, `confirmText`)와 알림 문구(`notify`, `notifyText`).

동작 방식:

- 프로세스는 pty-host에 `meta: { kind: 'sched', commandId, runId }`로 띄웁니다. 개발 중 서버가 다시 시작해도 계속 돌고, 새 서버가 `runId`로 다시 붙입니다(`recover`).
- **앱을 종료하면 항상 끕니다.** "백그라운드로 남기기"를 골라도 끕니다. 종료 확인 창에 켜진 지속 실행 개수와 함께 꺼진다는 줄이 나옵니다(`update-policy.js` `quitPrompt`의 `services`).
- 앱 종료와 개발 중 다시 불러오기는 main이 서버에 보내는 `quit` 값으로 구분합니다.

### ADE 기능 (`ade`)

단계 목록이며, 분기는 없습니다. 각 단계에는 다음을 정합니다.

- 서버(`ade_control`, `agent_bus`, 플러그인 MCP 이름), 도구, JSON 인자.
- 단계 뒤 대기.
- 실패 시 멈춤 또는 계속.

서버는 내장 플러그인의 MCP HTTP 엔드포인트에 `tools/call`을 직접 보냅니다. 핸들러를 다시 만들지 않기 위해서입니다.

- 호출자는 채팅 대신 `sched-<runId>`라는 **스케줄러 호출자**이고, 서버가 서명한 키를 헤더에 담습니다.
- 내장 플러그인은 `sched/caller`(ade-control과 agent-bus에만 열림)로 이 호출자가 지금 실행 중인지 확인합니다. 실행이 끝나면 그 호출자 id는 더 쓸 수 없습니다.
- agent-bus에서 스케줄러 호출자는 `list_peers`와 `send_message`만 쓸 수 있습니다.

### AI 채팅 (`chat`)

고정 프롬프트를 AI 채팅에 보냅니다. 정하는 항목:

- Provider, Model, Effort, 계정.
- 폴더. 전역 Command는 반드시 정해야 합니다.
- 워크트리 사용 여부.
- 채팅 대상: 매번 새 채팅, 또는 같은 채팅 이어 쓰기.
- 응답 대기 한도(`waitMin`, 기본 30분)와 전체 제한 시간.

**모드**는 드롭다운 하나로 고르며, 각 에이전트에서 이렇게 바뀝니다.

| 모드 | Claude | Codex | Cursor |
| --- | --- | --- | --- |
| 계획 | `plan` | `plan` | `plan` |
| 질문 | — | — | `ask` |
| 자동 | `auto` | `auto` | `default` |
| Bypass | `bypassPermissions` | `bypassPermissions` | `default` + 모두 실행 |

샌드박스는 두지 않습니다. Codex는 `danger-full-access`, Cursor는 `disabled`로 둡니다.

실행 순서:

1. 프로젝트를 창 없이 엽니다(`openProject(root, { headless: true })`).
2. 채팅을 엽니다.
3. **연 다음에** 계정, 모델, 모드, 샌드박스, 워크트리를 `chat.set`으로 맞춥니다. 프로젝트의 마지막 선택이 기본값을 덮기 때문입니다.
4. 프롬프트를 `by: 'ade'`로 보냅니다.
5. 첫 턴의 `result`로 끝납니다. 마지막 답은 출력에 남습니다.

턴 중 승인이나 질문이 뜨면 OS 알림을 한 번 보내고 `waitMin`까지 기다립니다. 그 뒤에는 턴을 멈추고 `timeout`으로 기록합니다. 새 채팅은 끝나면 닫고 기록은 남깁니다. 이어 쓰는 채팅이 아직 작업 중이면 `CHAT_BUSY`로 시작하지 않습니다.

**Bypass는 사람만 정합니다.**

- AI 에이전트(내장 플러그인 `scheduler`의 요청)는 Bypass를 저장할 수 없습니다.
- 이미 Bypass인 Command는 AI 에이전트가 고치거나 지울 수 없습니다(`FORBIDDEN`). 사람이 정한 Bypass에 AI가 다른 프롬프트를 넣는 경로를 막기 위해서입니다.

## 스케줄

스케줄은 Command가 스스로 실행될 때를 정합니다(`scheduler/schedule.js`, `cron.js`, `limits.js`, `engine.js`). Command 하나에 스케줄을 여러 개 둘 수 있습니다.

- **Cron 식**: 표준 다섯 칸(분 시 일 월 요일)을 씁니다.
  - `*`, 목록 `1,15`, 범위 `9-18`, 간격 `*/15`을 쓸 수 있습니다.
  - 이름(`JAN`, `MON`)을 쓸 수 있고, 일요일은 0과 7 모두 됩니다.
  - 별칭은 `@yearly`, `@monthly`, `@weekly`, `@daily`, `@hourly`입니다.
  - 일과 요일을 둘 다 정하면 둘 중 하나만 맞아도 실행합니다(모든 cron과 같습니다).
  - 편집기에는 다음 실행 5회와 한국어 설명("평일 9시~18시 15분마다")이 나옵니다(`sched/cron/preview`).
- **시간대**: IANA 이름을 씁니다. 비우면 이 컴퓨터의 시간대를 따릅니다. 일광 절약 시간에 없는 시각은 건너뛰고, 두 번 오는 시각은 처음 한 번만 실행합니다.
- **기간**: 시작 일시와 종료 일시입니다. 종료 일시가 지나면 스케줄이 끝납니다.
- **놓친 실행**: 앱이 꺼져 있었거나 잠자기 중이라 놓친 시각을 어떻게 할지 정합니다. 90초 안의 시각은 제때 실행한 것으로 봅니다.
  - `skip`: 실행하지 않고, 몇 회를 놓쳤는지 건너뜀 기록 하나로 남깁니다.
  - `once`: 한 번만 실행합니다.
  - `all`: 놓친 만큼 차례로 실행합니다(최대 100회). Command의 연속 실행과 쿨다운 규칙이 허락할 때마다 하나씩 실행합니다.
- **지속 실행 스케줄**: 동작이 켜기(`on`)나 끄기(`off`, 모든 인스턴스)입니다. 겹침은 Command의 중복 실행 설정을 따릅니다.
- **겹침과 쿨다운**: Command의 1회성 규칙을 따릅니다. 막히면 이유와 함께 건너뜀으로 기록합니다.

### 횟수 제한

총 횟수와 기간 제한 여러 개를 함께 둘 수 있습니다.

- 기간 제한마다 구간 방식을 고릅니다.
  - 달력 구간: 이번 분, 시간, 날(자정), 주(월요일 0시), 달(1일)을 스케줄의 시간대로 셉니다.
  - 이동 구간: 최근 n분, n시간, n일, n주, n개월(30일)을 셉니다.
- 스케줄이 실행한 것만 셉니다. 버튼이나 AI 에이전트가 실행한 것은 세지 않습니다.
- 어느 결과를 차감할지 스케줄마다 고릅니다. 기본은 성공, 실패, 시간 초과이고 중지, 건너뜀, 끊김도 고를 수 있습니다.
- 실행 중인 것은 미리 셉니다. 겹쳐 실행되는 것들이 함께 한도를 넘지 않게 하기 위해서입니다.
- 총 횟수에 닿으면 스케줄이 끝나고 알림이 갑니다.
- 기간 제한에 닿으면 다음 구간까지 건너뜁니다. 건너뜀 기록은 구간마다 한 번만 남깁니다.
- 스케줄을 다시 저장하면 그때부터 다시 셉니다(그 전 시각은 놓친 것으로 보지 않습니다). 끝난 스케줄도 다시 시작합니다. `resetCount`를 주면 실행 횟수도 지웁니다.

### 엔진

- 타이머 하나를 다음 실행 시각에 맞춥니다. 시계가 바뀌거나 잠자기에서 깨어나도 1분 안에 알아채도록, 길어도 1분 뒤에는 깨어납니다.
- 서버가 시작하면 이전 서버가 남긴 실행을 먼저 이어받은 뒤 스케줄을 시작합니다. 켜져 있던 지속 실행을 두 번 켜지 않기 위해서입니다.
- 스케줄의 상태(마지막으로 처리한 시각, 차감한 횟수, 최근 실행, 끝난 이유, 대기 중인 놓친 실행)는 `state.json`에 둡니다.
- AI 에이전트는 Bypass AI 채팅 Command의 스케줄을 만들거나 고치거나 지울 수 없습니다.

## 화면 (`apps/web/src/scheduler/`)

사이드바 위 모드 전환의 세 번째 화면입니다(ADE, 오케스트레이션, 스케줄러). 세 화면이 모두 있으면 앞에 있는 화면만 이름을 쓰고 나머지는 아이콘으로 둡니다(마우스를 올리면 이름).

- **사이드바**(`SchedulerList.tsx`): "모든 Command"와 Command 목록. 줄마다 종류 아이콘, 실행 중 표시, 마지막 결과가 있습니다. 머리의 "+"로 새 Command를 만듭니다.
- **모든 Command**(`SchedulerView.tsx`): Command마다 카드 하나. 카드의 실행 버튼이나 On/Off 스위치로 바로 실행합니다.
- **Command 하나**: 머리에 실행 버튼(쿨다운이 남으면 남은 초, 실행 중이면 멈추기) 또는 지속 실행의 스위치, 편집과 삭제. 그 아래 지금 실행 중인 인스턴스(시작 시각, 계기, PID, 마지막 출력 줄, 하나씩 끄기), 스케줄(설명, 다음 시각, 차감한 횟수, 끝난 이유), 기록과 로그가 있습니다. 실행 중인 로그는 1초마다 다시 읽습니다. AI 채팅 실행은 "대화 열기"로 그 채팅을 엽니다. 터미널에서 실행하는 Command는 `sched/terminal`로 작업공간에 터미널 탭을 엽니다.
- **Command 편집기**(`CommandEditor.tsx`): 종류를 먼저 고르고, 종류별 항목(스크립트나 파일, 지속 실행의 확인 창과 알림 문구, ADE 단계의 도구와 JSON 인자, AI 채팅의 Provider와 모델과 계정과 모드)과 1회성 규칙, 알림을 정합니다.
- **스케줄 편집기**(`ScheduleEditor.tsx`): 자주 쓰는 식 버튼, Cron 식과 그 한국어 설명과 다음 5회(`sched/cron/preview`), 시간대, 시작과 종료 일시, 놓친 실행 처리, 총 횟수와 기간 제한, 차감할 결과.
- **확인 창**: 지속 실행을 켜고 끄기 전의 문구는 `RunControl.tsx`의 `askConfirm`이 띄웁니다. 실행 버튼(`RunControl`)은 다음 단계의 빠른 실행 자리에서도 그대로 씁니다.
- **원격 창과 폰**: 기기 권한에 `sched/list`가 있을 때만 이 화면이 보이고, 바꾸는 요청이 허용되지 않은 기기에는 실행과 편집 컨트롤이 없습니다.

## 빠른 실행 (`QuickRun.tsx`, 서버 `placements.js`)

Command 페이지의 "버튼 위치"에서 버튼을 놓을 자리를 고릅니다. 자리는 서버의 `placements.json`에 있어서 모든 창과 기기에서 같습니다.

| 자리 | 모양 |
| --- | --- |
| 상단 바 | 검색창 오른쪽, 패널 버튼 묶음 앞의 버튼 묶음 |
| 상태 바 | 오른쪽 끝 묶음의 맨 앞 |
| 사이드바 | ADE 화면 사이드바 아래쪽(접으면 아이콘만) |
| 채팅 입력부 | 채팅 입력창 아래 줄, 모델 선택 앞 |
| pane 머리 | 채팅과 터미널 pane 머리의 버튼 앞(아이콘만) |
| 버튼 보드 | 스케줄러 화면 맨 위의 타일. 크기는 메뉴에서 1x1~4x3, 앞뒤로 옮기기 |
| 떠 있는 위젯 | 모든 화면 위. 머리를 끌어 옮기고, 모서리로 크기를 바꾸고, 접으면 머리와 버튼만 남음. 한 Command를 여러 개 띄울 수 있음 |

- 버튼을 누르면 1회성 Command는 실행합니다. 쿨다운이 남으면 남은 초를 보여 주고, 연속 실행을 막은 Command가 실행 중이면 멈춥니다. 지속 실행은 켜고 끄며, 확인 문구가 있으면 먼저 묻습니다.
- 마지막 실행이 실패했으면 아이콘에 빨간 점이 붙습니다.
- 버튼을 오른쪽 클릭하면 "스케줄러에서 열기"와 "(자리)에서 빼기"가 나옵니다.
- 프로젝트 Command의 버튼은 그 프로젝트가 열려 있을 때만 보입니다. 바와 pane의 버튼은 그 프로젝트의 것입니다.
- 명령 팔레트(`>`)에 "Command 실행: 이름", "Command 켜기: 이름" 항목이 있습니다.
- 폰에서는 바, 사이드바, pane, 위젯의 버튼을 숨기고 스케줄러 화면의 버튼 보드로만 실행합니다.

## 실행 상태

| 상태 | 뜻 |
| --- | --- |
| `running` | 실행 중 |
| `done` | 성공 |
| `failed` | 실패(0이 아닌 종료 코드, 도구 오류, 턴 오류) |
| `timeout` | 제한 시간 또는 응답 대기 한도를 넘음 |
| `stopped` | 사람이나 AI 에이전트가 멈춤 |
| `skipped` | 규칙(쿨다운, 연속 실행)에 막혀 실행하지 않음 |
| `interrupted` | 앱이나 서버가 다시 시작되어 끊김 |

알림은 Command의 `notify`에 따라 OS 알림(main의 Electron `Notification`)으로 보냅니다. 같은 내용이 `sched/changed`의 `notice`로 원격 기기에도 갑니다.

## 요청 (`sched/*`)

| 요청 | 입력 | 결과 |
| --- | --- | --- |
| `sched/list` | — | `{ commands, summary }` (실행 중 개수, 마지막 실행, 쿨다운 끝) |
| `sched/get` | `id` | Command |
| `sched/command/upsert` | `command` | `{ command }` |
| `sched/command/delete` | `id` | 실행 중인 것을 멈춘 뒤 지움 |
| `sched/reorder` | `ids` | 순서 바꾸기 |
| `sched/run` | `id`, `note?` | 시작한 실행 |
| `sched/stop` | `id`, `runId?` | 실행 중인 것, 또는 그 하나를 멈춤 |
| `sched/instances` | `id` | 지금 실행 중인 것(시작 시각, PID, 마지막 출력 줄) |
| `sched/runs` | `id`, `limit?` | 최근 실행(최신 순) |
| `sched/run-log` | `id`, `runId` | 실행 하나와 출력 |
| `sched/schedules` | `commandId?` | `{ schedules, status }`. status는 스케줄마다 다음 시각, 차감한 횟수, 끝난 이유, 대기 중인 수 |
| `sched/schedule/upsert` | `schedule`, `resetCount?` | `{ schedule, status }` |
| `sched/schedule/delete` | `id` | 스케줄을 지움 |
| `sched/cron/preview` | `cron`, `zone?`, `count?`, `after?` | `{ ok, text, next, zone }` 또는 `{ ok: false, error }` |
| `sched/placements` | — | `{ placements }` |
| `sched/placement/upsert` | `placement` | `{ placement }`. 새로 놓기(`kind`, `ref`, `where`) 또는 옮기기와 크기(`id`, `x`, `y`, `w`, `h`, `folded`) |
| `sched/placement/delete` | `id` | 자리에서 빼기 |
| `sched/placement/reorder` | `where`, `ids` | 한 자리 안의 순서 |

`sched/list`에는 `schedules`, `scheduleStatus`, `placements`, 이 컴퓨터의 시간대(`zone`)도 들어 있습니다.

설치한 플러그인에는 아직 열려 있지 않습니다. 플러그인 API v4에서 목록, 실행, 멈춤, 기록 읽기를 엽니다.

## AI 에이전트 도구 (MCP `scheduler`)

도구는 `sched_list`, `sched_command_upsert`, `sched_command_delete`, `sched_schedule_upsert`, `sched_schedule_delete`, `sched_cron_preview`, `sched_run`, `sched_stop`, `sched_instances`, `sched_runs`, `sched_run_log`입니다. 각각 위 요청과 같습니다. 요청은 `agent` 계기로 기록되고, 위의 Bypass 규칙이 적용됩니다. 에이전트는 이미 셸을 돌릴 수 있으므로 셸 Command를 만들게 해도 위험이 더 커지지 않습니다.

## 테스트

- 단위 테스트는 `tests/scheduler-executor.test.mjs`입니다. 실제 셸을 쓰고, AI 채팅과 ADE 기능은 가짜 호스트로 확인합니다.
  - Command 검사와 Bypass 규칙.
  - 확장자별 인터프리터.
  - 셸 1회의 성공, 실패, 시간 초과, 쿨다운과 연속 실행 거절 또는 건너뜀.
  - 출력의 앞뒤 보관과 글자 단위 자르기, 보관 개수.
  - 지속 실행의 여러 인스턴스, 하나씩 끄기, 끄기 알림, 중복 거절, 자동 재시작.
  - ADE 단계의 순서와 실패 처리, 호출자 만료.
  - AI 채팅의 모드와 샌드박스 설정, 프롬프트, 마지막 답, 닫기.
- `tests/scheduler-cron.test.mjs`: Cron 문법과 오류 문구, 시간대, 일광 절약 시간(없는 시각, 두 번 오는 시각), 한국어 설명, 달력 구간, 횟수 제한.
- `tests/scheduler-engine.test.mjs`: 가짜 시계로 놓친 실행 세 가지 정책, 기간 제한 건너뜀(구간마다 한 번), 총 횟수 종료와 알림, 시작과 종료 일시, 지속 실행 켜기와 끄기, 저장 검사와 Bypass 스케줄 규칙.
- `tests/scheduler-server.test.mjs`: 실제 서버에서 Command와 스케줄 요청, Cron 미리보기.
- 화면은 공용 세션에서 `scripts/verify/t-scheduler.mjs`로 확인합니다. 모드 전환, 편집기로 셸 Command 만들기, 실행과 로그, 쿨다운, Cron 미리보기와 오류, 스케줄 저장, 지속 실행의 확인 창과 스위치와 인스턴스와 끄기.
- `tests/scheduler-placements.test.mjs`: 자리 검사, 놓기와 옮기기와 순서, Command를 지우면 버튼도 지워짐, 설치형 플러그인은 놓지 못함.
- 빠른 실행 화면은 `scripts/verify/t-scheduler-quickrun.mjs`로 확인합니다. 일곱 자리에 놓기와 각 자리에서 실행, 상단 바의 지속 실행 켜기와 끄기, 위젯 옮기기와 크기와 접기, 버튼 메뉴, 보드 타일 크기, 명령 팔레트, 폰 폭에서 보드만 보이기.
- 내장 플러그인은 `tests/builtin-host.test.mjs`(한 프로세스에서 함께 실행)에서 확인합니다.
- Windows 전용 경로는 이 Mac에서 확인하지 못했습니다. `.ps1`, `.bat`과 `taskkill`이 여기에 해당하고, 인자 조합만 단위 테스트로 확인합니다.
