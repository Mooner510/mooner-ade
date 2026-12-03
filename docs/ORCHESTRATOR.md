# 오케스트레이션 모드

ADE에는 화면이 두 가지 있습니다. **ADE 모드**는 프로젝트, 탭, 터미널, 채팅이 있는 기존 화면이고, **오케스트레이션 모드**는 사용자가 **오케스트레이터** 하나에게만 말하는 화면입니다. 오케스트레이터는 일을 직접 하지 않고 **러너**(프로젝트 폴더에서 일하는 다른 AI 에이전트 채팅)를 만들어 맡기고, 지켜보고, 결과를 보고서로 보여 줍니다.

이전의 프로젝트별 오케스트레이터(고정 탭, 감독 패널, 자동 모드)는 이 모드로 대체되어 없어졌습니다.

## 용어

| 용어 | 뜻 |
| --- | --- |
| 오케스트레이터 | 사용자가 직접 말하는 채팅. 프로젝트에 묶이지 않습니다. 여러 개 만들 수 있지만 하나로 쓰는 것을 권합니다 |
| 러너 | 오케스트레이터가 만들어 일을 맡긴 채팅. 실제 프로젝트 폴더에서 일합니다 |
| 작업 | 사용자의 요청 하나. 진행 단계, 맡은 러너, 보고서를 가집니다 |
| 보고서 | 작업 결과를 블록(글, 이미지와 영상, 만져 보는 미리보기, 실행 중인 앱, 수치, 변경 비교)으로 보여 주는 것 |
| 확인 필요 | 러너의 질문, 승인 요청, 프로젝트 추가 요청이 모이는 곳 |
| 장부 | 앱이 보관하는 오케스트레이터의 기억(작업, 러너, 결정, 예약, 비용). 대화가 압축되어도 남습니다 |
| 선점표 | 러너가 고치기 전에 등록하는 파일과 폴더 영역 목록 |
| 프로젝트 메모 | 러너가 알아낸 실행법과 구조 요약. 다음 러너에게 전달됩니다 |

## 구조

- **상태와 판단은 로컬 서버에 있습니다**(`apps/local-server/src/orchestration/`). 내장 플러그인 `orchestrator`(`apps/desktop/builtin-plugins/orchestrator/`)는 도구 호출을 나르는 전송 계층이고 상태가 없습니다.
- **역할은 채팅 기록에 있습니다.** 채팅 meta의 `role`(`orchestrator` 또는 `runner`)과 `orch`(속한 오케스트레이터 id)는 서버만 정합니다(`chat.js`의 `setRole`). 에이전트, 플러그인, 원격 기기는 역할을 줄 수 없습니다. 속한 오케스트레이터가 없는 역할(이전 버전이 저장한 것)은 읽을 때 지워져 일반 채팅이 됩니다.
- **도구는 역할에서 나옵니다.** 에이전트가 MCP 서버 `orchestrator`에 `tools/list`나 `tools/call`을 보내면 플러그인은 채팅의 id만 붙여 서버의 `orch/tools`, `orch/tool`로 넘깁니다(이 두 경로는 내장 플러그인 `orchestrator`에만 열려 있습니다). 서버가 그 채팅의 기록에서 역할을 읽어 목록을 정하고 호출마다 다시 확인합니다(`orchestration/tools.js`). 역할이 없는 채팅의 목록은 비어 있습니다.
- **프롬프트.** 역할이 있는 채팅은 시스템 프롬프트에 자기 일을 받습니다(`chat-prompt.js`의 `ORCHESTRATOR_PROMPT`, `RUNNER_PROMPT`). 사용자는 채팅이 아니라 보드를 보므로, 답의 첫 문장은 혼자 읽히는 한 문장이어야 하고 결과는 보고서로 냅니다.
- **오케스트레이터는 일을 직접 하지 못합니다.** 프롬프트로만 말렸을 때 셸을 돌리고 메일과 위키를 직접 읽고 코드를 고쳤기 때문에, 도구 자체를 뺍니다.
  - Claude: `--settings`의 `permissions.deny`로 셸(Bash, PowerShell, Monitor), 파일 쓰기와 검색(Edit, Write, NotebookEdit, Glob, Grep), 웹(WebFetch, WebSearch), 하위 에이전트와 워크플로, worktree, 자체 타이머(Cron, ScheduleWakeup)를 막습니다(`chat-launch-files.js` `ORCHESTRATOR_DENY`). 권한 모드가 bypass여도 목록에서 빠집니다(CLI 2.1.335에서 확인). 첨부를 위해 Read와 지연 도구를 찾는 ToolSearch는 남깁니다.
  - `--strict-mcp-config`로 ADE의 MCP 서버(orchestrator, agent_bus, ade_control 등)만 싣습니다. 사용자의 MCP(메일, 위키, 트래커)는 러너만 씁니다.
  - Codex: 고른 것과 상관없이 샌드박스를 `read-only`, 네트워크 없음으로 둡니다(`chat-rpc.js` `sandboxOf`). 셸로 읽는 것까지는 막지 못합니다.
  - 프로젝트가 없는 일은 `runner_start`의 `project: "scratch"`로 보냅니다. 오케스트레이터마다 `<데이터 폴더>/orchestration/scratch/<id>` 폴더에서 러너가 시작하고(접근 검사 없음, 프로젝트 목록에 넣지 않음, worktree와 추가 폴더 없음), 오케스트레이터를 지우면 함께 지웁니다.
  - 프롬프트는 overview, 장부, 메모, 보고서에 있는 사실로만 몇 줄 답하고, 조사와 설명도 러너에게 맡기게 합니다. 러너 프롬프트는 `task_done` 뒤 모니터나 백그라운드 대기를 남기지 않게 합니다(끝날 때마다 오케스트레이터를 깨웠음).
- **위임.** 오케스트레이터가 다른 채팅에 보내는 메시지의 머리글은 ADE가 씁니다([AGENT_BUS.md](AGENT_BUS.md)). 서버가 두 채팅의 기록으로 관계를 정해 `ADE verified` 줄로 적습니다: 러너에게는 "이 채팅이 일하는 오케스트레이터", 사용자가 위임을 허용한 일반 채팅에게는 "일을 맡길 수 있는 오케스트레이터"이고, 그 밖에는 위임 줄이 없습니다(조율만). 관계가 있을 때만 마무리 범위(`finish` 줄: 커밋, 푸시, PR)가 함께 갑니다. 사용자의 말을 그대로 인용한 줄이 언제나 우선합니다.

## 저장과 내부 프로젝트

- **목록과 장부는 파일입니다**(`<데이터 폴더>/orchestration/`, `orchestration/store.js`): `index.json`(오케스트레이터 목록), `o/<id>/config.json`(그 오케스트레이터의 선택: 프로젝트 접근 `auto` 또는 `manual`, 허용한 프로젝트, 기본값을 덮는 값), `o/<id>/ledger.json`(작업, 러너, 확인 필요), `o/<id>/journal.jsonl`(결정과 비용 기록). 전역 기본값만 설정 `orchestration`에 있습니다(`orchestration/settings.js`).
- **오케스트레이터의 대화는 ADE의 내부 프로젝트에 있습니다**(`<데이터 폴더>/orchestration/home`). 사용자의 프로젝트 목록과 최근 목록에 나오지 않고, 채팅 요청만 받습니다(파일, 터미널, Git 요청은 거부). 첫 오케스트레이터를 만들 때 열립니다. 오케스트레이터 자신은 파일을 바꾸지 않으므로 턴 스냅샷을 찍지 않습니다.
- **창과 원격 기기만 할 수 있는 요청**(`orchestration/routes.js`): `orch/state`, `orch/dev-folders`, `orch/create`, `orch/update`, `orch/delete`, `orch/config/set`, `orch/settings/set`, `orch/board` 등 화면이 쓰는 `orch/*` 전부. 플러그인 세션은 원격 접속 플러그인(`mooner-remote`)만 받고 나머지(에이전트의 도구 포함)는 거부됩니다. 보기 전용과 제어의 구분은 그 플러그인의 허용 목록이 합니다(아래 "원격과 폰"). 바뀌면 모든 창과 원격 세션에 `orch/changed`가 갑니다.

## 화면

- **모드 스위치**(`main.tsx`): 사이드바 맨 위에서 ADE와 오케스트레이션을 오갑니다(설정 `appMode`). 오케스트레이션 쪽에는 확인 필요 개수가 붙습니다. 프로젝트 화면은 가려질 뿐 그대로 살아 있어 터미널과 채팅이 계속 돕니다. 원격으로 연 창과 폰에서는 PC의 원격 접속 플러그인이 `orch/state`를 허용할 때만 스위치가 보입니다(아래 "원격과 폰").
- **목록**(`orchestration/OrchestratorList.tsx`): 프로젝트 목록 자리에 오케스트레이터가 나옵니다. 메뉴에서 이름 바꾸기, 설정(그 오케스트레이터의 선택, 아래 "설정"), 보관, 삭제(대화와 기록이 함께 지워지므로 먼저 묻습니다). 목록 머리의 톱니바퀴는 설정 창을 "오케스트레이션" 섹션으로 엽니다(이 모드에서는 프로젝트 화면의 설정 버튼이 가려져 있습니다).
- **개발 폴더**(`DevFolders.tsx`, 서버 `orchestration/discover.js`): 처음 켤 때 앱이 모델 없이 후보(ADE가 아는 프로젝트의 상위 폴더, 홈 아래 흔한 이름 중 저장소가 있는 폴더)를 보여 줍니다. 15초 동안 손대지 않으면 후보 그대로 확정하고, 건드리면 기다립니다. 자동 접근 오케스트레이터는 이 폴더 안에서만 프로젝트를 찾습니다.
- **만들기**(`NewOrchestrator.tsx`): 이름과 프로젝트 접근(자동, 수동)을 고릅니다. 두 번째부터는 하나로 충분하다는 안내가 붙습니다.
- **대화**(`OrchestrationView.tsx`): 실제 채팅 화면(`ChatPane`의 `embed="orchestrator"`)을 그대로 씁니다. 탭 도구, AI 전환, 이전 대화 불러오기, worktree 시작은 없습니다. 답은 첫 문장 한 줄로 보이고(`orchestration/digest.ts`) 누르면 전체가 펼쳐집니다.
- **권한 모드**: 오케스트레이터는 스스로 러너를 시작하고 보드를 쓰므로 자동 모드(기본)와 Bypass만 씁니다(`chat.js`의 `ORCHESTRATOR_MODES`). 모드 목록, Shift+Tab 순환, `/permissions`, 계획 승인 후 모드에는 이 둘만 나오고, 서버도 다른 모드 요청을 거절합니다. 이 규칙 이전에 저장된 오케스트레이터가 다른 모드였다면 열 때 자동으로 바뀝니다. 러너와 일반 채팅은 모든 모드를 씁니다. Codex 오케스트레이터도 같은 id(`auto`, `bypassPermissions`)로 같은 제한입니다.

## 러너

러너는 실제 프로젝트의 채팅이고, 탭에 나오지 않을 뿐 일반 채팅과 같습니다(`orchestration/runners.js`). 러너라는 사실은 채팅 기록의 역할과 오케스트레이터 장부의 한 줄에 있습니다.

- **어디서 일하나**(`orchestration/access.js`): 수동 접근이면 사용자가 준 프로젝트만, 자동 접근이면 거기에 더해 개발 폴더 안의 폴더까지입니다. 실제 경로로 비교하므로 링크로 밖에 나갈 수 없습니다. 자세한 것은 아래 "프로젝트 접근"에 있습니다.
- **worktree와 추가 폴더**: `runner_start`의 `worktree: true`면 러너가 자기 git worktree와 브랜치에서 일하고(첫 메시지 때 ADE가 만듭니다), 기본은 프로젝트 폴더 그대로입니다. 사용자가 프로젝트에 "항상"이나 "사용 안 함"을 고정했으면 그것이 이깁니다. 러너의 worktree는 원본 체크아웃이 지금 있는 브랜치가 아니라 저장소의 기본 브랜치(`origin/HEAD`, 없으면 `master`, `main`)에서 시작하고, 시작 전에 그 브랜치를 한 번 fetch합니다(15초 제한, 실패해도 알던 커밋으로 시작). `base`로 다른 브랜치나 `"current"`(원본 폴더의 지금 커밋)를 고를 수 있습니다(`chat-worktree.js` `worktreeBase`). 일반 채팅의 worktree는 그대로 지금 커밋에서 시작합니다. `add_dirs`는 러너가 더 쓸 수 있는 폴더 8개까지이고 오케스트레이터의 프로젝트 안이어야 합니다(Cursor 러너는 받지 않음).
- **모델**: 오케스트레이터가 모델과 effort를 정하지 않으면 설정 `orchestration.runnerModel`(기본 Claude는 sonnet과 보통, Codex는 기본 모델과 보통)로 시작합니다. ADE 모드에서 마지막으로 고른 모델을 따르지 않습니다. 0.7.0-beta9의 기본값(sonnet과 높음)이 저장돼 있고 사용자가 설정에서 고른 적이 없으면(`runnerModelPicked`) 새 기본값으로 옮깁니다(`settings.js` `LEGACY_RUNNER_MODEL`, 화면은 `settings.ts`). 높음은 보통 일에서 러너 시간의 대부분을 생각에 썼습니다. opus나 effort `xhigh`, `max`는 `reason`(한 줄)이 있어야 시작하거나 바꿀 수 있고, 이유는 일지의 `runner_start`와 결정 기록에 남습니다.
- **셸 위치**: Claude 러너와 오케스트레이터는 `--settings` 파일의 `env`에 `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`을 받아, 셸 명령이 매번 작업 폴더에서 시작합니다. 이것이 없을 때 러너는 한 번 `cd`한 뒤 셸 위치를 믿지 못해 명령마다 worktree 전체 경로로 `cd`했습니다(`chat-launch-files.js` `roleSettings`).
- **저장소 하나에 러너 하나**: 여러 저장소를 고치는 일은 저장소마다 러너를 그 프로젝트에서 시작하고 같은 작업에 붙입니다(첫 러너는 `new_task`, 나머지는 `task_id`). 러너는 다른 저장소를 절대 경로나 `git -C`로 읽기만 하고, 고쳐야 하면 `task_done`에 어느 저장소에 무엇이 필요한지 적어 오케스트레이터가 그곳에 러너를 띄우게 합니다. 셸 위치가 명령마다 자기 폴더로 돌아가므로, 러너 하나가 세 저장소를 맡았을 때는 형제 worktree를 손으로 만들고 명령 120개 중 117개를 `cd`로 시작했습니다(`chat-prompt.js`, `runner_start` 설명).
- **검증 범위**: 러너는 고친 모듈의 테스트(새 로직은 테스트 추가)와 타입 검사만 돌립니다. 전체 테스트, 프로젝트 전체 lint, 기준선 실행과 전후 비교는 PR의 CI에 맡기고, 프로젝트 규칙이 요구해도 사용자가 직접 말하지 않았으면 하지 않습니다. 스크린샷은 화면에 보이는 변경에만 넣습니다. 오케스트레이터도 완료 기준에 이것들을 요구하지 않습니다. 한 러너가 전체 테스트에 9분, 또 다른 테스트 묶음에 5분을 썼습니다.
- **시스템 프롬프트**: 러너는 파일 칩, UI 블록, 색상 칩, worktree 안내를 받지 않고(답을 읽는 것은 오케스트레이터), 오케스트레이터는 색상 칩과 worktree 안내를 받지 않습니다(`chat-prompt.js` `ROLE_LEAVES_OUT`).
- **도구 바로 로딩**: 자주 쓰는 도구(`overview`, `task_upsert`, `runner_start`, `task_step`, `task_done` 등, `orchestration/tools.js` `ALWAYS_LOAD`)는 `_meta`의 `anthropic/alwaysLoad`로 세션과 함께 실립니다. 그렇지 않으면 Claude가 매 턴 도구 검색을 먼저 해서 러너 시작이 8초쯤 늦었습니다.
- **창 없는 프로젝트**: ADE에 열려 있지 않은 프로젝트는 서버가 창 없이 엽니다(최근 목록에 넣지 않고 파일과 Git을 감시하지 않음). 사용자가 같은 폴더를 열면 보통 프로젝트가 되고, 닫아도 러너가 남아 있으면 러너만 계속 돕니다. 러너는 프로젝트당 채팅 16개 제한에 들지 않고 오케스트레이터의 상한(`runners.maxActive`)으로 셉니다.
- **상태**: `live`(세션 열림) → `parked`(세션만 닫힘, 대화는 남아 `runner_send`로 이어 감) → `archived`(은퇴). 탭에서 러너를 닫아도 화면에서만 사라집니다. 오케스트레이터를 지우면 러너의 대화도 함께 지워집니다.
- **상한과 보관**: 동시에 `live`인 러너는 `runners.maxActive`개(기본 4)까지입니다. `parked`인 채 `runners.keepDays`일(기본 7) 동안 다시 쓰이지 않은 러너는 서버가 `archived`로 옮깁니다(`sweep`: 서버 시작 때와 한 시간마다, 일지에 `runner_close`와 `by: 'keep'`). 대화는 지우지 않아 읽기와 검색은 계속 됩니다. 두 값은 설정에서 바꾸고, 사용자가 오케스트레이터에게 말해서 바꿀 수도 있습니다(`runner_limits`: 그 오케스트레이터 자신의 값만, 앱의 범위 안에서).
- **일 보내기**: 서버가 버스 머리글([AGENT_BUS.md](AGENT_BUS.md))을 직접 씁니다. 위임 줄, 마무리 범위(`finish` 줄: 전역 설정을 오케스트레이터의 선택이 덮음), 오케스트레이터 대화에서 사용자가 직접 한 말의 인용이 들어갑니다. 권한은 자동 모드(안전한 것은 실행, 위험한 것만 승인 요청)로 시작합니다.
- **깨우기**(`orchestration/wake.js`): 러너의 턴이 끝나거나 멈추면 2초 묶어 오케스트레이터 채팅에 `[ADE orchestration #태그]` 알림을 보냅니다(`by: 'ade'`, 사용자 말로 인용되지 않음). 출력 없이 멈춘 러너(설정 `stallMinutes`)도 한 번 알립니다. 상한은 오케스트레이터당 시간에 30번, 러너당 6번이고, 넘친 것은 다음 알림에 개수로만 적힙니다. 승인 대기는 깨우지 않습니다(확인 필요로 갑니다).
- **재시작**: 서버가 시작할 때 오케스트레이터 채팅과 `live` 러너를 다시 엽니다. 프로젝트 폴더가 없어진 러너는 `parked`가 됩니다.
- **채팅별 키**(`orchestration/keys.js`): 모든 채팅이 같은 MCP 주소와 토큰을 쓰므로 채팅 id만으로는 누가 불렀는지 증명되지 않습니다. 서버가 채팅 id를 서명해(`<데이터 폴더>/orchestration/key`) 그 채팅의 MCP 파일에 `X-Ade-Key`로 넣고, 도구 호출은 그 키가 맞을 때만 그 채팅의 것으로 봅니다.

오케스트레이터의 도구(MCP 서버 `orchestrator`): `overview`, `runner_start`, `runner_send`, `runner_read`, `runner_search`, `runner_stop`, `runner_close`, `runner_set`, `runner_compact`, `runner_limits`, `ask_user`, `task_upsert`, `decision_log`, `report_publish`, `projects_find`, `project_register`, `project_request`, `claims_list`, `claims_release`, `notes_read`, `notes_write`, `usage`, `queue_add`, `queue_list`, `queue_cancel`. 러너의 도구: `ask_user`, `task_step`, `task_done`, `report_block`, `claim`, `release`, `notes_read`, `notes_append`.

## 확인 필요

사용자를 기다리는 것은 한곳에 모입니다(`orchestration/inbox.js`, 화면은 `orchestration/Inbox.tsx`). 러너의 대화를 열지 않고 그 자리에서 답합니다.

- **러너의 승인과 도구 질문**: 채팅이 가진 승인 요청을 그대로 모읍니다(`orch/inbox`). 카드는 채팅과 같은 `ApprovalCard`, `QuestionCard`이고, 답은 러너의 프로젝트를 붙여 기존 `chat/approve`로 보냅니다. 오케스트레이터 자신의 승인은 그 대화 안에서 답합니다. ADE가 오케스트레이터나 러너에게 보낸 알림(`[ADE orchestration` 머리글)은 에이전트가 읽는 글이라, 대화에는 사용자의 말이 아니라 접힌 카드("ADE 알림 N건")로 보입니다(`bus-message.ts`의 `parseAdeNotice`).
- **질문(`ask_user`)**: 오케스트레이터와 러너가 부릅니다. 질문 하나, 선택지 2~6개(권장을 첫째로), 여러 개 선택 여부, 짧은 배경을 받습니다. 직접 입력은 항상 됩니다. 도구는 바로 돌아오고 질문은 장부(`asks`)에 남습니다. 같은 채팅의 같은 질문은 카드 하나이고, 열린 질문은 채팅당 5개, 오케스트레이터당 20개까지입니다.
- **답**(`orch/ask/answer`): 질문한 채팅에 **사용자 자신의 메시지**로 갑니다(질문을 인용하고 그 아래에 답). ADE나 오케스트레이터의 말이 아니므로 사용자의 지시로 인용됩니다. 답을 받을 수 없는 턴 중이면 그 턴이 끝날 때 전달하고, 보관된(`parked`) 러너는 세션을 다시 열어 전달합니다. 서버가 꺼졌다 켜져도 전달하지 못한 답은 시작할 때 보냅니다.
- **닫기**(`orch/ask/dismiss`): 답 없이 닫으면 질문한 채팅에 `[ADE orchestration #태그]` 알림으로 알립니다(`by: 'ade'`). 러너도 이 알림의 태그를 프롬프트로 압니다. 은퇴한 러너의 열린 질문은 목록에서 빠집니다.
- **오케스트레이터가 아는 것**: `overview`에 자신의 열린 질문(`asked`)과 러너별 대기 중인 질문이 나오고, 러너의 턴 종료 알림에도 사용자의 답을 기다린다는 줄이 붙습니다. 사용자 대신 답하지 않게 하기 위해서입니다.
- **개수**: 열린 질문과 러너의 승인 수가 오케스트레이터 목록과 모드 스위치에 나옵니다(오케스트레이터 자신이 승인을 기다리면 1을 더함).
- **알림**: 서버가 `orch/changed`에 `events`를 실어 보냅니다. `needs`(승인이나 질문이 생김), `failed`(러너나 오케스트레이터의 턴이 실패, 러너가 출력 없이 멈춤), `done`(작업이 완료로 닫힘. 작업을 하나도 적지 않은 오케스트레이터는 실행 중인 러너도 열린 질문도 없이 턴이 끝날 때)입니다. 작업이 실패로 닫히거나 러너가 `task_done`으로 막힘이나 실패를 알리면 `failed`입니다. 창은 `settings.orchestration.notify`의 종류별 스위치를 보고 띄우고(`orchestration/notify.ts`), 그 오케스트레이터를 보고 있을 때는 터미널 에이전트 알림과 같은 규칙으로 팝업을 생략합니다. 원격 창과 폰도 같은 규칙으로 띄우고, 폰은 진동합니다(`remoteVibrate`).

## 작업과 보드

사용자의 요청 하나가 작업 하나입니다. 작업은 오케스트레이터의 대화가 아니라 앱의 장부(`orchestration/ledger.js`, `o/<id>/ledger.json`의 `tasks`)에 있어서, 대화가 압축되거나 새로 시작돼도 남습니다.

- **작업**(`task_upsert`): 제목, 상태(`active`, `waiting`, `done`, `failed`, `cancelled`), 단계 목록(각각 `todo`, `doing`, `done`, `skipped`), 닫을 때의 한 줄 요약을 가집니다. 단계는 줄 때마다 전체를 바꿉니다. 열린 작업은 40개, 단계는 작업당 30개까지이고, 닫힌 작업은 200개를 넘으면 오래된 것부터 지웁니다.
- **러너와 작업**: `runner_start`와 `runner_send`에 `task_id`를 주면 그 러너가 그 작업의 러너가 됩니다. `runner_start`의 `new_task { title, steps }`는 작업을 같은 호출에서 만들고 러너를 붙입니다(검사를 모두 통과한 뒤에 만들고, 시작이 실패해도 작업은 남아 `task_id`로 다시 씁니다). 새 일을 받으면 앞선 보고는 지워집니다.
- **단계**: 작업을 맡은 러너는 첫 메시지 끝에 번호 붙은 단계 목록을 받고, 시작할 때와 끝낼 때 `task_step`(`step`, `state`, 또는 `add`)으로 직접 표시합니다. 보드는 바뀔 때마다 갱신됩니다. 러너가 `task_done`을 `done`으로 보내면 진행 중인 단계는 완료가 되고, 그 작업의 유일한 러너였다면 남은 할 일도 완료가 됩니다. 작업을 닫는 것은 여전히 오케스트레이터입니다.
- **러너의 보고**(`task_done`): 맡은 일이 끝났거나(`done`) 막혔거나(`blocked`) 실패했음(`failed`)을 한 줄 요약과 함께 알립니다. 오케스트레이터는 그 러너의 턴 종료 알림에서 한 번 읽습니다. 작업을 닫는 것은 오케스트레이터입니다.
- **결정**(`decision_log`): 왜 그렇게 했는지 한 줄씩 `journal.jsonl`에 덧붙입니다. `overview`가 열린 작업과 최근 결정을 함께 돌려주므로, 기억이 비어도 거기서 이어 갑니다.
- **비용**: 러너의 턴과 비용이 장부에 쌓이고, 보드는 작업별 합과 러너별 값을 보여 줍니다.
- **보드**(`orch/board`, 화면은 `orchestration/Board.tsx`): 작업이나 러너가 생기면 대화 옆에 나옵니다. 왼쪽에 작업 카드(진행 수, 단계, 맡은 러너), 오른쪽 위에 고른 작업의 내용과 러너별 모델, 턴, 비용, 컨텍스트 크기, 마지막 한 줄, 그 아래에 대화입니다. 작업이 없는 러너와 끝난 작업(접힘)도 왼쪽에 있습니다. 보드는 Git을 묻지 않습니다.
- **배치:** 왼쪽 사이드바 하나에 오케스트레이터와, 앞에 있는 오케스트레이터 아래 작업(제목, 진행도, 상태 한 줄)과 프로젝트가 모입니다. 가운데는 확인 필요 카드와 선택한 작업 상세, 채팅은 전체 높이의 세로 열입니다. 채팅은 오른쪽이 기본이고 상태바 버튼으로 왼쪽에 둘 수 있습니다(설정 `orchestrationLayout`, `board`는 오른쪽, `columns`는 왼쪽). 사이드바와 채팅 열의 분할선은 끌어서 조절하고, 채팅 너비는 `orchestrationChatWidth`(320 ~ 1200px)에 저장됩니다. 창이 680px보다 좁으면 채팅이 아래로 내려갑니다. 가운데의 확인 필요, 작업에 속하지 않은 러너, 작업 제목줄과 상세는 한 읽기 열(760px)에 같은 왼쪽 선으로 놓이고, 화면이 넓으면 그 열이 가운데로 갑니다(`--orch-read`, `--orch-gutter`).
- **상태바:** 맨 아래에 오케스트레이션 전용 상태바가 있습니다. 계정별 5시간과 주간 남은 %와 초기화까지 시간(오케스트레이터의 `usage` 도구와 같은 읽기, `orch/usage`), 살아 있는 러너 수와 최대치, 작업 중과 대기와 확인 필요 러너 수, 러너 누적 비용을 보여 줍니다.
- **러너 대화 읽기**(`RunnerDrawer.tsx`): 러너를 누르면 그 대화가 실제 채팅 화면(`ChatPane`의 `embed="reader"`, 입력창 없음)으로 열립니다. 창 없는 프로젝트도 서버가 열어 주고(`orch/runner/view`), 쉬고 있는 러너는 읽는 동안만 세션이 생겼다가 닫으면 사라집니다(`orch/runner/rest`). 한 프로젝트의 알림을 여러 화면이 함께 받도록 창의 구독은 프로젝트당 여러 개가 됩니다(`main.tsx`의 `useHub`).
- **ADE 모드에서 열기**: 러너의 프로젝트를 창에 열고 그 채팅을 탭으로 꺼낸 뒤 ADE 화면으로 넘어갑니다. 직접 말을 걸 수 있고, 러너는 여전히 그 오케스트레이터의 러너입니다.

## 보고서

작업의 결과는 대화의 긴 글이 아니라 보고서로 보여 줍니다(`orchestration/reports.js`, 화면은 `ReportViewer.tsx`와 `ReportBlocks.tsx`). 보고서는 작업에 붙고, 작업 내용 아래에 나옵니다. 오케스트레이터가 낸 것이 먼저, 그다음 러너가 낸 것이 새 순서로 나오고, 첫 보고서만 펼쳐져 있습니다.

- **누가 내나**: 러너는 일하면서 `report_block`으로 자기 작업의 보고서에 블록을 더합니다(오케스트레이터를 거치지 않고 바로 보임, 한 번에 12개까지). 같은 작업에 있는 동안은 같은 보고서에 이어 붙고, 다른 작업으로 옮기면 새 보고서가 됩니다. 작업에 묶이지 않은 러너는 보고서를 낼 수 없습니다. 오케스트레이터는 `report_publish`로 작업에 자기 보고서를 내거나(`task_id` 필수) 낸 것을 통째로 바꿉니다(`report`). 보고서 하나는 블록 40개까지입니다.
- **블록**: 분야를 나누지 않고 공통 블록만 둡니다.

| 블록 | 내용 | 화면 |
| --- | --- | --- |
| `text` | Markdown | 채팅의 `Markdown` |
| `media` | 작업 폴더나 캡처 폴더의 이미지와 영상(`path`), 또는 https 주소(`url`) | 채팅의 `ChatMedia` |
| `ui` | ```` ```ui ```` 블록과 같은 JSON(수치, 차트, 단계, 폼) | `UiSpecView` |
| `html` | ```` ```ade-ui ```` 블록과 같은 HTML 조각 | 격리된 프레임 `UiFrame` |
| `app` | 이 PC에서 실행 중인 앱의 주소 | `AppFrame.tsx` |
| `diff` | 파일의 변경(`base` 기본 `HEAD`, `head` 기본은 디스크의 파일. Git이 없으면 `before`, `after`) | 편집기의 `DiffView` |
| `metrics` | 이름과 값의 목록 | `UiSpecView`의 수치 |

- **복사해 둠**: 블록을 낼 때 서버가 이미지와 영상, diff의 양쪽 원문을 보고서 폴더(`o/<id>/reports/<보고서 id>/assets`)에 복사하고 줄 수를 셉니다. 러너의 worktree나 임시 파일이 사라져도 보고서는 그대로입니다. 파일은 채팅의 미디어와 같은 규칙으로 읽습니다(작업 폴더 밖, 링크, 다른 형식은 거부). 오케스트레이터는 자기 프로젝트가 없으므로 파일이 있는 러너를 `runner`로 지목합니다. 호출이 실패하면 그 호출의 파일은 하나도 남지 않습니다.
- **읽기**: 보드는 보고서마다 한 줄만 받고(`orch/board`의 `reports`), 펼칠 때 내용을 읽습니다(`orch/report`). 이미지와 영상은 `/orch-media`, diff 원문은 `orch/report/text`로 오고, 둘 다 그 보고서의 블록이 가리키는 이름만 내줍니다.
- **실행 중인 앱**(`orchestration/app-frame.js`): 창은 ADE 자신만 프레임에 넣을 수 있어서, 그 앱 하나만 프레임에 넣는 ADE의 페이지(`/orch-app-frame.html`)를 거칩니다. 주소는 블록을 낼 때와 페이지를 줄 때 서버가 검사합니다(`http`, `localhost`나 `127.0.0.1`, ADE와 플러그인의 포트는 거부). 안쪽 프레임은 `credentialless`라서 ADE의 세션 쿠키가 앱 서버로 가지 않고, sandbox로 창을 이동시키거나 새 창을 열지 못합니다. 이 기능이 없는 브라우저에서는 링크만 나옵니다. 원격 창과 폰에서는 앱이 PC의 loopback에서 돌아 띄울 수 없으므로 제목, 주소, 주소 복사 버튼과 "PC에서 실행 중인 앱이에요" 한 줄만 나옵니다. 앱이 프레임을 거부하면 "브라우저에서 열기"로 봅니다.
- **보고서 안의 클릭**(`orchestration/chips.ts`): 링크는 여는지 먼저 묻고, 색 칩은 형식을 고르고, 파일 칩은 이 PC의 편집기나 파일 관리자로 엽니다(그 파일이 있는 러너의 프로젝트 기준). 오케스트레이터 대화의 칩도 같습니다. 폼이나 HTML 조각에서 보내는 글은 오케스트레이터의 입력창으로 갑니다.
- **정리**: 작업이 지워지면 그 보고서도 지워지고, 오케스트레이터당 200개를 넘으면 닫힌 작업의 오래된 보고서부터 지웁니다. 오케스트레이터를 지우면 모두 지워집니다.

## 프로젝트 접근

오케스트레이터마다 접근 방식이 있습니다(`orchestration/access.js`, 설정은 `o/<id>/config.json`의 `access`와 `projects`).

| | 수동 | 자동 |
| --- | --- | --- |
| 일할 수 있는 곳 | 사용자가 준 프로젝트 | 그 프로젝트와, 개발 폴더 안의 폴더 |
| `projects_find` | 자기 프로젝트(`yours`)와 사용자가 ADE에서 연 프로젝트(`requestable`) | 자기 프로젝트와 개발 폴더 안의 Git 저장소와 폴더(`available`, 깊이 3단계, 숨김 폴더와 의존성 폴더 제외) |
| 프로젝트 추가 | `project_request`로 사용자에게 요청 | `project_register`로 직접(개발 폴더 안만). 그 안에서 러너를 시작해도 목록에 들어갑니다 |
| 개발 폴더 밖 | `project_request` | `project_request` |

- **요청 카드**: `project_request`는 폴더와 이유를 받아 확인 필요에 카드를 올리고 바로 돌아옵니다. 프로젝트 하나에 카드 하나입니다. 사용자가 허용하면 그 폴더가 오케스트레이터의 `projects`에 들어가고, 답은 오케스트레이터에게 사용자의 메시지로 갑니다. 거절도 사용자의 답으로 가고, 닫으면 닫았다는 ADE 알림이 갑니다. 허용 전에는 그 폴더에서 러너를 시작할 수 없습니다.
- **프로젝트가 될 수 없는 폴더**: 홈 폴더, 드라이브 루트, ADE의 데이터 폴더.
- **강제되는 범위**: 러너가 시작하는 폴더와 추가 폴더는 서버가 검사합니다. 플러그인 세션이 러너의 추가 폴더를 바꿀 때도 같은 검사를 거칩니다. 그 뒤에 에이전트가 셸로 하는 일은 막지 않고, 아래처럼 턴이 끝날 때 알아챕니다.
- **쓰기 가드**(`orchestration/write-guard.js`, Claude 러너): 러너는 자동 권한 모드라 CLI가 안전하다고 본 파일 쓰기는 묻지 않고 실행합니다. 그래서 러너의 `--settings` 파일에 `PreToolUse` 훅을 넣어, 파일 도구(`Edit`, `Write`, `MultiEdit`, `NotebookEdit`)가 범위 밖을 쓰려 하면 묻게 합니다. CLI가 평소의 승인 요청을 보내므로 확인 필요에 승인 카드로 뜨고, 허용하면 그대로 실행됩니다. 범위는 오케스트레이터가 쓸 수 있는 폴더(프로젝트, 자동이면 개발 폴더도)와 러너 자신의 폴더(작업 폴더 또는 worktree, 추가 폴더)이고, 링크는 실제 위치로 봅니다. CLI 자신의 폴더(계획, 메모리)와 임시 폴더는 묻지 않습니다. 가드는 거절하지 않으며 판단할 수 없으면 아무 말도 하지 않아 호출을 깨지 않습니다. 범위는 채팅 기록의 `writeGuard`에 두고(세션 API `setWriteGuard`), 러너를 시작하거나 다시 열 때마다 새로 넣습니다. 실행 중에 바뀌면 조용해졌을 때 프로세스만 다시 띄웁니다. 셸 명령은 여기서 보이지 않습니다. Codex는 자기 샌드박스가 쓰기를 막고, Cursor에는 이런 장치가 없습니다.
- **턴 끝 감지**(`orchestration/claims.js`): 러너의 턴이 바꾼 파일 목록(`turn_changes`)을 봅니다. 바뀐 폴더가 러너의 프로젝트, 자기 worktree, 추가 폴더, 오케스트레이터의 프로젝트 어디에도 들지 않으면 오케스트레이터에게 알리고 확인 필요에 알림 카드를 올립니다. 다른 러너가 선점한 파일을 바꿨을 때도 같습니다. 알림 카드는 읽고 닫는 것이며 답을 기다리는 채팅이 없습니다. 같은 일이 다시 보이면 열려 있는 카드에 더해지고, 열린 알림은 오케스트레이터당 12개까지입니다.

## 선점표

러너가 고치기 전에 "여기를 고친다"고 적어 두는 목록입니다(`orchestration/claims.js`, `<데이터 폴더>/orchestration/claims.json`). 모든 오케스트레이터의 러너가 한 표를 같이 씁니다.

- **선점**: 러너가 `claim`으로 작업 폴더 안의 파일이나 폴더를 올립니다(한 번에 32개, 러너당 64개까지). 폴더는 그 안의 모든 것을 덮습니다. 아무도 잡지 않은 곳은 러너의 것이 되고(`claimed`), 다른 러너가 잡은 곳은 누가 잡았는지와 그 채팅 id와 함께 돌아옵니다(`held`). 그 러너와는 에이전트 버스로 순서를 정합니다.
- **비교**: 전체 경로로 비교합니다. 자기 worktree에서 일하는 러너끼리는 경로가 달라 겹치지 않고, 같은 폴더를 쓰는 러너끼리만 겹칩니다.
- **잠금이 아님**: 선점은 약속이고 쓰기를 막지 않습니다. 어긴 것은 턴이 끝날 때 알립니다(위 "턴 끝 감지").
- **일반 채팅**: ADE 모드의 채팅은 선점하지 않습니다. 그 채팅의 최근 턴이 바꾼 파일은 한 시간 동안 약한 선점으로 보고, 러너가 그곳을 선점하면 허용하되 `recent`로 알려 줍니다. 서버 메모리에만 있습니다.
- **해제**: `release`(일부나 전부), `task_done`의 `done`과 `failed`(`blocked`는 유지), 러너를 보관하거나 은퇴시킬 때, 오케스트레이터를 지울 때. 오케스트레이터는 `claims_list`로 표 전체를 보고 `claims_release`로 자기 러너의 것만 풉니다. 사용자는 프로젝트 화면에서 풉니다. 서버가 시작할 때 없어진 러너의 선점은 지웁니다.

## 프로젝트 메모

러너가 알아낸 것을 다음 러너가 다시 알아내지 않게 프로젝트별로 적어 둡니다(`orchestration/notes.js`). 프로젝트 폴더가 아니라 ADE 데이터에 둡니다: `<데이터 폴더>/orchestration/projects/<폴더 경로의 해시>/`.

| 파일 | 내용 |
| --- | --- |
| `notes.md` | 실행법, 결과를 보거나 찍는 법, 구조. Markdown 24,000자까지 |
| `prefs.json` | `worktree`: `auto`(오케스트레이터가 판단), `always`, `never` |

- 러너는 `notes_read`로 자기 프로젝트의 메모를 읽고 `notes_append`로 덧붙입니다(한 번에 4,000자, 이미 있는 내용은 다시 넣지 않음, 가득 차면 오케스트레이터에게 넘기라는 답). 오케스트레이터는 자기 프로젝트의 메모를 읽고 `notes_write`로 정리해 바꿉니다.
- 새 러너에게는 일과 함께 메모의 앞 2,000자가 "확인해 볼 힌트"라는 표시와 함께 갑니다.
- 메모는 에이전트에게 그대로 전달되므로 비밀값을 적는 곳이 아닙니다.
- 화면: 보드의 작업 목록 아래에 프로젝트가 나옵니다(오케스트레이터의 프로젝트와 러너가 일하는 폴더). 하나를 고르면 작업 상세 자리에 worktree 규칙, 메모(읽기는 Markdown, 편집은 글), 그 폴더의 선점이 보입니다. 창의 요청은 `orch/project`, `orch/project/notes`, `orch/project/prefs`, `orch/claim/release`이고 그 오케스트레이터의 프로젝트와 보드에 보이는 선점만 받습니다.

## 사용량과 크레딧

오케스트레이터와 러너가 쓸 수 있는 양을 서버가 지킵니다(`orchestration/limits.js`). 기본은 모두 허용 안 함입니다.

| 종류 | 어디에 정하나 | 뜻 |
| --- | --- | --- |
| 크레딧 | 설정 `orchestration.credit[에이전트][계정] = { allow, capUsd }` | 플랜을 넘는 추가 사용량과 API 키(쓰는 만큼 과금) |
| 오케스트레이터 제한 | `o/<id>/config.json`의 `limit` | 오케스트레이터와 그 러너 전체에 거는 규칙 |

- **API 키 계정**: 허용하지 않은 계정에서는 러너를 시작하지 않습니다(`CREDIT_NOT_ALLOWED`). 허용했으면 상한(`capUsd`, 0이면 없음)까지이고, 쓴 금액은 이번 달에 모든 오케스트레이터의 러너가 그 계정에서 쓴 비용의 합입니다.
- **구독 계정**: 허용하지 않았으면 플랜 창(5시간, 주간)이 100%에 닿거나 제공자가 보고하는 추가 사용액이 늘 때 그 계정을 멈춥니다. 추가 사용액이 늘어 멈춘 계정은 가장 많이 찬 창이 초기화될 때까지(창을 모르면 한 시간) 쉽니다. 허용했으면 추가 사용액이 상한에 닿을 때 멈춥니다.
- **오케스트레이터 제한**(`limit`): 채팅 하나의 제한과 같은 세 가지입니다(`chat-limit.js`). `cost`는 오케스트레이터 자신과 러너 전체의 비용 합, `share`(할당)와 `usage`(한도)는 러너가 쓰는 계정마다 따로 봅니다. `accounts['<에이전트>:<계정>']`에 계정 하나의 `cost`, `share`, `usage`를 더 둘 수 있습니다. 창 전용 요청 `orch/config/set`으로만 바뀝니다.
- **정지**: 규칙에 닿으면 장부의 `limit.stops`에 적고(`{ id, scope, rule, label, at, resetsAt? }`, `scope`는 `all` 또는 `<에이전트>:<계정>`), 그 범위의 러너가 돌고 있으면 중단합니다. 그 범위에서는 `runner_start`와 `runner_send`가 거부되고(`SPEND_LIMIT`), 러너 채팅 자체도 메시지를 받지 않습니다(`chat.js`의 `guard`, 사용자가 러너 대화에 직접 보내도 같음). 오케스트레이터 자신의 채팅은 계속 됩니다: 사용자에게 알리고 다른 계정으로 돌리거나 예약해야 하기 때문입니다. 오케스트레이터에게 알림이 가고, 창에는 `usage` 종류의 이벤트가 갑니다(설정 `notify.usage`).
- **해제**: 규칙이 더는 성립하지 않으면 다음 확인에서 풀리고 오케스트레이터에게 알립니다(창이 초기화됨, 사용자가 상한을 올리거나 크레딧을 허용함). 확인은 러너를 시작하거나 일을 보낼 때, 그리고 러너가 열려 있거나 정지가 있는 동안 1분마다 합니다.
- **`usage` 도구**: 모든 에이전트의 모든 계정에 대해 플랜 창별 사용과 남은 비율, 초기화 시각, 크레딧 허용 여부와 상한, 지금 성립하는 정지를 돌려줍니다. `fresh: true`면 제공자에게 다시 읽습니다.
- **읽지 못할 때**: 제공자의 답은 5초까지만 기다립니다(러너 시작이 제공자 때문에 멈추지 않게). 숫자를 읽지 못한 동안에는 그 계정에 걸려 있던 정지를 그대로 두고, 창이 초기화될 시각(모르면 6시간)이 지나면 풉니다. 걸린 정지가 없으면 읽지 못한 창 규칙은 막지 않습니다.
- **늦음**: 플랜 숫자는 제공자에게서 30초에서 3분마다 읽는 추정값이라 정지는 그만큼 늦습니다. 제공자가 추가 사용량으로 넘어가는 것 자체는 ADE가 끌 수 없습니다.
- 화면: 정지는 보드 작업 목록 맨 위 "사용 제한"에 규칙, 계정, 초기화 시각으로 나옵니다.

## 예약

오케스트레이터가 일을 나중으로 미루는 큐입니다(`orchestration/queue.js`, `<데이터 폴더>/orchestration/queue.json`). 오케스트레이터의 대화가 아니라 ADE가 들고 있으므로 그 채팅이 쉬고 있어도 실행됩니다.

- **넣기**(`queue_add`): `action`은 `runner_start` 또는 `runner_send`이고 `args`는 그 도구에 지금 줄 인자 그대로입니다. 때는 `at`(시각), `in_minutes`, `when_reset { agent, account?, window }`(그 계정의 플랜 창이 초기화될 때) 중 하나입니다. 넣을 때 실행될 수 없는 것은 거부합니다(자기 프로젝트가 아닌 폴더, 없는 러너). 오케스트레이터당 대기 20개, 최대 30일입니다.
- **실행**: 대기 항목이 있는 동안 가장 이른 시각 또는 1분 뒤에 확인합니다(절전에서 깨어난 컴퓨터는 긴 타이머를 지키지 않으므로). 서버가 시작할 때 이미 지난 항목은 바로 실행합니다. `when_reset` 항목은 실행 직전에 창을 다시 읽어, 아직 100%면 새 초기화 시각으로 옮깁니다.
- **미루기와 실패**: 러너 상한, 작업 중인 러너, 사용 제한처럼 지금만 막는 이유면 10분 뒤로 옮기고, 여섯 번째에 실패로 끝냅니다. 그 밖의 오류는 바로 실패입니다. 결과는 오케스트레이터에게 알림으로 가고, 실패는 창에 `failed` 이벤트(`reason: 'queue'`)로도 갑니다.
- **사용자**: 보드 작업 목록의 "예약"에 대기 항목과 지난 하루의 실패가 나옵니다. 취소(`orch/queue/cancel`, 오케스트레이터에게 알림)와 지금 실행(`orch/queue/run`, 창 조건은 묻지 않음)을 할 수 있습니다. 지금 실행이 지금만 막는 이유로 안 되면 이유를 알리고 예약은 그대로 둡니다.
- 보관한 오케스트레이터의 예약은 때가 되면 취소되고, 지운 오케스트레이터의 예약은 함께 지워집니다.

## 압축

러너의 컨텍스트가 언제 요약되는지는 두 층으로 정합니다. 자동 압축 창은 안전망이고, 실제 정리는 작업 경계에서 오케스트레이터가 판단합니다(이어 쓰기, `runner_compact`, 은퇴).

- **창**: 러너는 설정 `orchestration.compact.window`(기본 388,000 토큰, 0은 끔)로 시작합니다. 오케스트레이터가 `runner_start`의 `compact_window`나 `runner_set`으로 러너 하나의 창을 바꿉니다(50,000에서 2,000,000, 0은 끔). 장부의 러너 줄에 `compactWindow`로 남습니다.
- **채팅에 전하는 법**(`chat.js`의 `setCompactWindow`, meta `compactWindow`): 러너 채팅에만 쓰고, 일반 채팅은 전과 같이 사용자의 CLI 설정을 그대로 따릅니다.

| AI 에이전트 | 방법 |
| --- | --- |
| Claude | 채팅의 `--settings` 파일에 `autoCompactEnabled`, `autoCompactWindow`(`claude-auto-compact.js`의 `chatCompactSettings`). CLI가 사용자 설정 뒤에 읽으므로 이깁니다. 100,000 미만은 100,000으로 올립니다(CLI는 그보다 작은 값을 무시합니다). 모델의 창보다 커도 그대로 넘깁니다: CLI가 모델의 창으로 낮추고, ADE는 첫 응답 전에는 모델의 창을 추정만 하기 때문입니다. 0이면 `autoCompactEnabled: false` |
| Codex | 스레드 설정 `model_auto_compact_token_limit`. 끌 수는 없습니다 |
| Cursor | 조절할 수 없습니다. 도구가 그렇게 답합니다 |

- **바뀌는 때**: CLI는 시작할 때 창을 읽습니다. 실행 중인 러너의 창을 바꾸면 조용해졌을 때 프로세스만 다시 띄웁니다(대화는 그대로).
- **유휴 압축**: Claude 러너는 설정 `orchestration.compact.idle`(기본 켬)에 따라 캐시가 식기 전에 압축합니다(채팅의 `idleCompact`). `runner_set`의 `idle_compact`로 러너마다 바꿉니다.
- **`runner_compact`**: 쉬고 있는 러너에게 ADE가 `/compact`를 보냅니다(한 턴이므로 끝나면 오케스트레이터에게 알림). 한 번도 턴을 끝내지 않은 러너와 작업 중인 러너는 거부합니다. 사용 제한이 걸린 계정에서도 거부합니다.
- **기록**: 에이전트가 압축을 알리면(자동, 수동, 유휴) 러너 줄의 `compactions`에 `{ at, trigger, pre, post }`로 남기고(최근 20개) 일지에 `compact`로 적습니다. `overview`는 창, 유휴 압축 여부, 횟수와 마지막 압축을 돌려줍니다.
- 화면: 러너 줄에 컨텍스트 크기와 압축되는 지점(모델의 창보다 작을 때), 압축 횟수가 나오고, 횟수에 올리면 마지막 압축의 전후 크기가 보입니다.

## 설정

두 층입니다(`orchestration/settings.js`). 화면은 둘 다 `apps/web/src/orchestration/OrchSettings.tsx`이고 설정 창의 행(`settings-rows.tsx`)을 그대로 씁니다.

- **이전 기본 모델**: 0.7.0-beta8까지 새 오케스트레이터의 기본은 opus와 높음이었습니다. 저장된 설정이 그 값 그대로이고 사용자가 고른 적이 없으면(`modelPicked` 없음) 새 기본값으로 읽습니다. 이미 있는 오케스트레이터도 대화가 그 값 그대로면 처음 열 때 한 번 새 기본값으로 바꿉니다(`orchestration/model-moved.json`에 기록).
- **전역 기본값**: 설정 창의 "오케스트레이션" 섹션(설정 `orchestration`, 에이전트가 바꿀 수 없는 잠긴 키). 서버는 범위를 벗어난 값을 고쳐 받지 않고 통째로 거절하므로, 화면의 입력은 범위 안의 값이 됐을 때만 저장합니다.

| 묶음 | 항목 | 기본값 |
| --- | --- | --- |
| 개발 폴더 | 자동 접근 오케스트레이터가 프로젝트를 찾는 폴더(16개까지) | 처음 켤 때 확정한 목록 |
| 러너 | 동시에 여는 러너(1에서 16), 쉬는 러너 보관(1에서 365일), 응답 없음 알림(2에서 120분) | 4, 7일, 10분 |
| 마무리 | 작업을 마치면(보고만, 커밋, 커밋하고 푸시, PR까지), PR 대상 브랜치, 추가 지시 | 커밋하고 푸시 |
| 압축 | 자동 압축과 창(천 토큰 단위 50에서 2000), 유휴 압축 | 388, 켬 |
| 새 오케스트레이터 | AI 에이전트(Claude Code, Codex), 모델, Effort. 이미 만든 오케스트레이터는 자기 대화의 입력창에서 바꿉니다. 여기서 고르면 `modelPicked`가 켜집니다 | Claude Code, sonnet, 보통 |
| 러너 기본 모델 | Claude Code와 Codex 각각의 모델과 Effort. 오케스트레이터가 정하지 않을 때 씁니다 | sonnet과 높음, 기본 모델과 보통 |
| 알림 | 확인 필요, 작업 완료, 실패와 멈춤, 사용 제한 | 모두 켬 |
| 크레딧 | 계정마다 허용과 상한(달러, 0은 상한 없음). 말할 것이 없는 계정은 저장하지 않습니다 | 모두 허용 안 함 |

- **오케스트레이터별**(`o/<id>/config.json`, 창 전용 요청 `orch/config/set`): 목록 메뉴의 "설정"이 여는 창입니다. 프로젝트 접근(자동, 수동)과 프로젝트 목록, ADE 모드의 채팅에게 일도 맡길지(`adeChats`), 그리고 마무리, 러너, 압축을 기본값 대신 따로 정할지(끄면 그 부분 전체가 그 오케스트레이터의 것이 되고, 켜면 지워집니다), 사용 제한(`limit`: 비용 상한, 사용량 한도, 사용량 할당, 계정별로 같은 세 가지)입니다. 바꿀 때마다 바로 저장하고, 서버가 거절하면 저장된 값으로 되돌려 창 안에 이유를 보입니다.
- 원격으로 연 창과 폰에서는 제어 권한(`orch/settings/set` 허용)일 때만 이 섹션이 보입니다(`settings-sections.ts`의 `REMOTE_HIDDEN`, `visibleSections`의 세 번째 인자).

## 원격과 폰

폰 앱과 다른 PC의 원격 창은 이 PC의 `apps/web`을 그대로 띄우므로(docs/REMOTE_UI.md) 같은 오케스트레이션 화면을 씁니다(`apps/web/src/orchestration/remote.ts`).

- **켜지는 조건**: `can('orch/state')`. 옛 원격 접속 플러그인은 이 요청을 허용 목록에 두지 않으므로 스위치와 화면이 숨습니다. 옛 MoonerADE는 원격에서 스위치를 숨기는 웹 화면을 주므로, ADE와 플러그인 중 어느 쪽이 먼저 배포돼도 깨지지 않습니다(ADE 먼저가 순서).
- **권한**: 보기 전용 기기는 `orch/state`, `orch/board`, `orch/inbox`, `orch/usage`, `orch/report`, `orch/report/text`, `orch/media`, `orch/project`, `orch/runner/view`, `orch/runner/rest`만 씁니다. 답 버튼, 목록 메뉴, 새 오케스트레이터, 메모 편집, 예약 취소와 실행, 선점 해제, worktree 선택은 `can()`으로 숨기거나 막습니다. 제어 기기는 PC와 같습니다. `orch/tools`와 `orch/tool`은 어느 원격 권한에도 없습니다.
- **모드와 배치는 기기별**: 원격은 `app/state`를 쓰지 않습니다. `appMode`, `orchestrationLayout`, `orchestrationChatWidth`는 기기의 `localStorage`(`ade-remote-orch`)에 둡니다. 기본은 ADE 모드입니다.
- **전역 설정은 PC의 값 하나**: 원격은 `orch/state`의 `settings`를 받아 화면의 `settings.orchestration`으로 쓰고, 바꾸면 400ms 뒤 `orch/settings/set`으로 통째로 저장합니다. 서버는 `validOrchestrationSettings`로 검사해 `app-state.json`에 쓰고, 창에 `settings/changed`, 모두에 `orch/changed`를 보냅니다. 거절되면 PC의 값으로 되돌립니다. 창은 `settings/changed`를 `main.tsx`에서 받으므로 열린 프로젝트가 없어도 반영됩니다.
- **보고서 그림과 영상**: 원격 화면은 HTTP에 닿지 못하므로 `/orch-media` 대신 `orch/media { id, report, asset, start, length, fit, info }`로 링크를 거쳐 받습니다. 구간, 축소, 원본 보기는 채팅 미리보기(`chat/media`)와 같은 코드입니다.
- **ADE 모드에서 열기**: `orch/state`의 각 오케스트레이터에 `roots`(보관하지 않은 러너의 프로젝트 루트)가 있어, 원격 접속 플러그인의 `project/open` 검사(열려 있거나 최근 목록에 있는 프로젝트만)가 러너의 프로젝트도 받습니다.
- **폰 배치**(760px 이하): 상단 바에 서랍 버튼, 오케스트레이터 이름, `대화 | 보드` 전환(보드에 확인 필요 개수)이 있고 한 번에 하나만 보입니다. 목록에서 오케스트레이터를 고르면 대화로, 작업이나 프로젝트를 고르면 보드로 가며 서랍이 닫힙니다. 러너 서랍은 전체 화면입니다. 뒤로 가기는 대화상자, 러너 서랍, 보드, 사이드바 서랍 순으로 닫습니다(`orchBack`).
- **푸시**: 폰이 연결되어 있지 않을 때 원격 접속 플러그인이 자기 세션으로 받은 `orch/changed`의 `needs`, `done`, `failed`, `usage`를 오케스트레이터 채팅의 `agent` 푸시로 보냅니다(플러그인 저장소의 docs/REMOTE_ACCESS.md "푸시 알림"). 누르면 그 PC 화면이 열립니다.

## 채팅 판정

`apps/local-server/src/orchestrator.js`는 채팅 하나의 상태를 판정하는 순수 함수입니다. 오케스트레이터의 현황 도구가 씁니다.

- `digestEvents(events)`: 사용자가 직접 입력한 요청(플러그인, ADE, 다른 에이전트가 보낸 것은 제외), 마지막 답, 턴 결과, 턴이 바꾼 파일.
- `judge(...)`: 표시 `approval`, `question`, `stalled`, `limit`, `error`, `uncommitted`, `unpushed`. 일하는 중인 채팅에는 커밋을 요구하지 않습니다.
- `chatGit`, `sharedGitState`: 공유 폴더에서는 그 채팅의 턴이 바꾼 파일만 그 채팅의 것으로 봅니다. 자기 worktree가 있으면 폴더 전체가 그 채팅의 것입니다.
- `finishPolicy`, `finishRequest`: 마무리 범위(`report`, `commit`, `push`, `pr`)와 그에 맞는 요청 문장. master, main, stage로 바로 푸시하라고는 하지 않습니다.
- `transcriptTail`: 대화의 끝부분을 글로.

## 이전 데이터

| 이전 | 지금 |
| --- | --- |
| `role: 'orchestrator'`인 채팅 | 역할만 지워진 일반 채팅(대화는 그대로) |
| 레이아웃의 `orchestrator: true` | 오류 없이 지워지고 일반 채팅 탭이 됩니다(`ui-state.js`의 `validateLayout`, 웹 `api.ts`의 `dropRetired`) |
| 설정 `orchestrator` | 웹이 읽을 때 지웁니다(`Editor.tsx`의 `migrateSettings`). 새 설정 키는 `orchestration`이고 에이전트가 바꿀 수 없습니다(`SETTINGS_LOCKED`) |
| 요청 `chat/role`, `orchestrator/overview`, `orchestrator/read`, `chat/open`의 `role` | 없음 |

## 테스트

- `tests/orchestrator.test.mjs`: 판정, 마무리 범위, 이전 데이터, 프롬프트, 역할 저장, 도구 등록.
- `tests/mcp-http.test.mjs`: 플러그인이 호출을 서버로 넘기는지.
- `tests/agent-bus.test.mjs`: 머리글의 관계 줄.
- `tests/orchestration-store.test.mjs`, `tests/orchestration-home.test.mjs`: 설정 검증, 저장, 내부 프로젝트와 창 전용 요청, 가짜 CLI로 러너 한 바퀴와 재시작 복구(실제 서버).
- `tests/orchestration-shell.test.mjs`: 한 줄 요약, 기본값 일치, 개발 폴더 후보.
- 원격: `tests/orchestrator.test.mjs`(플러그인 계약의 `orch/*`와 결과 필드), `tests/orchestration-home.test.mjs`(원격 세션의 요청과 `orch/changed`, `orch/settings/set`의 검사와 방송, 다른 플러그인 거부), `tests/orchestration-reports.test.mjs`(`orch/media`). 화면은 `scripts/verify/t-orchestration-remote.mjs`.
- `scripts/verify/t-orchestration-shell.mjs`: 화면(스위치, 개발 폴더, 만들기, 대화, 목록 메뉴, 접힌 사이드바). 끝나면 세션을 처음 상태로 되돌립니다.
- `tests/orchestration-runners.test.mjs`: 러너 시작과 접근 범위, 상한, 보관과 이어 가기, 읽기와 검색, 깨우기와 상한, 채팅별 키, 버스의 관계 줄.
- `tests/orchestration-inbox.test.mjs`: 질문과 답 전달(사용자 말로), 닫기 알림, 턴 중 보류와 재시작 뒤 전달, 러너 승인 모으기, 알림 종류와 문구. 실제 서버와 가짜 CLI로 승인과 질문을 한 바퀴 도는 것은 `tests/orchestration-home.test.mjs`에 있습니다.
- `tests/orchestration-ledger.test.mjs`: 작업 만들기와 고치기와 닫기, 닫을 때의 알림, 러너 연결과 `task_done`, `overview`와 보드가 읽는 내용, 보드 화면의 소스 가드.
- `scripts/verify/t-orchestration-board.mjs`: 화면(작업 카드와 단계, 작업 내용, 두 배치, 러너 대화 읽기, 쉬는 러너, ADE 모드에서 열기). 자기 프로젝트 폴더를 세션 안에 만들어 쓰고, 끝나면 지웁니다.
- `tests/orchestration-reports.test.mjs`: 러너의 블록과 오케스트레이터의 보고서, 복사와 원본 삭제 뒤 제공, 작업 폴더 밖과 보고서에 없는 이름 거부, Git과 두 글에서 만든 diff와 줄 수, 앱 주소 검사와 프레임 페이지, 바꾸기와 정리.
- `scripts/verify/t-orchestration-report.mjs`: 화면(블록 종류별 표시, 실행 중인 앱이 실제로 뜨고 세션 쿠키가 가지 않음, 링크와 폼의 클릭). 앱은 드라이버가 띄운 작은 서버입니다.
- `tests/orchestration-access.test.mjs`: 수동과 자동의 범위와 링크, 프로젝트 찾기와 등록과 요청(허용, 거절, 닫기), 러너의 worktree와 사용자의 고정, 추가 폴더, 프로젝트 메모(덧붙이기, 바꾸기, 발췌 전달, 창의 요청).
- `tests/orchestration-claims.test.mjs`: 선점과 거절, 오케스트레이터 사이의 공유, 해제되는 때, 재시작 뒤 정리, 턴 끝 감지와 알림 카드, 일반 채팅의 약한 선점. 두 파일은 `tests/orchestration-helpers.mjs`의 대역 서버를 같이 씁니다.
- `tests/orchestration-limits.test.mjs`: 제한 규칙 검증과 저장, API 키 계정의 허용과 상한, 구독 계정의 창 소진과 추가 사용, 오케스트레이터 제한(전체 비용, 계정별 창, 계정 하나), 정지와 해제, `usage` 도구.
- `tests/orchestration-queue.test.mjs`: 넣기 검증, 제때 실행과 알림, 꺼져 있던 동안 지난 예약, 창 초기화 대기와 옮기기, 취소와 지금 실행, 미루기와 실패, 오케스트레이터 보관과 삭제. 시계와 타이머는 가짜입니다.
- `tests/orchestration-compact.test.mjs`: 러너의 창(설정, 오케스트레이터의 선택, 에이전트별 한계), `runner_set`, `runner_compact`, 압축 기록. 채팅 쪽은 `tests/claude-auto-compact.test.mjs`(창의 우선순위와 설정 파일 내용), `tests/chat-session.test.mjs`(실제 세션: 넘기는 값, 표시, 바꿀 때 재시작), `tests/chat-launch-files.test.mjs`에 있습니다.
- `tests/orchestration-write-guard.test.mjs`: 쓰기 가드(안과 밖의 판정, 링크, 새 폴더의 새 파일, 훅을 프로세스로 실행, 설정 파일의 훅과 인용, 채팅이 범위를 지니고 바꾸는 것, 러너가 범위를 받는 것).
- `scripts/verify/t-orchestration-settings.mjs`: 화면(설정 창의 섹션과 오케스트레이터별 설정 창: 숫자 입력과 범위, 스위치, 선택, 폴더 추가와 빼기, 계정별 크레딧, 기본값 덮기와 되돌리기, 제한 규칙, 검색). 저장된 값은 서버에서 다시 읽어 확인합니다. 보관 기간과 `runner_limits`는 `tests/orchestration-runners.test.mjs`, 섹션 목록은 `tests/settings-sections.test.mjs`에 있습니다.
- `scripts/verify/t-orchestration-queue.mjs`: 화면(예약 목록, 취소, 사용 제한 줄). 예약과 정지는 세션 데이터에 써 넣고 서버를 다시 읽힙니다.
- `scripts/verify/t-orchestration-access.mjs`: 화면(프로젝트 요청 카드와 알림 카드, 프로젝트 목록, worktree 규칙, 메모 편집, 선점 해제). 카드와 선점은 세션 데이터에 써 넣고 서버를 다시 읽힙니다.
- `scripts/verify/t-orchestration-inbox.mjs`: 화면(스위치의 개수, 카드, 답하기와 닫기, 러너 승인). 공용 세션에는 내장 플러그인이 없어 질문을 장부에 써 넣고 서버를 다시 읽힙니다. 승인 부분은 세션의 `claude`가 가짜일 때만 돕니다.
