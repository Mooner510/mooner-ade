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
- **위임.** 오케스트레이터가 다른 채팅에 보내는 메시지의 머리글은 ADE가 씁니다([AGENT_BUS.md](AGENT_BUS.md)). 서버가 두 채팅의 기록으로 관계를 정해 `ADE verified` 줄로 적습니다: 러너에게는 "이 채팅이 일하는 오케스트레이터", 사용자가 위임을 허용한 일반 채팅에게는 "일을 맡길 수 있는 오케스트레이터"이고, 그 밖에는 위임 줄이 없습니다(조율만). 관계가 있을 때만 마무리 범위(`finish` 줄: 커밋, 푸시, PR)가 함께 갑니다. 사용자의 말을 그대로 인용한 줄이 언제나 우선합니다.

## 저장과 내부 프로젝트

- **목록과 장부는 파일입니다**(`<데이터 폴더>/orchestration/`, `orchestration/store.js`): `index.json`(오케스트레이터 목록), `o/<id>/config.json`(그 오케스트레이터의 선택: 프로젝트 접근 `auto` 또는 `manual`, 허용한 프로젝트, 기본값을 덮는 값), `o/<id>/ledger.json`(작업, 러너, 확인 필요), `o/<id>/journal.jsonl`(결정과 비용 기록). 전역 기본값만 설정 `orchestration`에 있습니다(`orchestration/settings.js`).
- **오케스트레이터의 대화는 ADE의 내부 프로젝트에 있습니다**(`<데이터 폴더>/orchestration/home`). 사용자의 프로젝트 목록과 최근 목록에 나오지 않고, 채팅 요청만 받습니다(파일, 터미널, Git 요청은 거부). 첫 오케스트레이터를 만들 때 열립니다. 오케스트레이터 자신은 파일을 바꾸지 않으므로 턴 스냅샷을 찍지 않습니다.
- **창만 할 수 있는 요청**(`orchestration/routes.js`): `orch/state`, `orch/dev-folders`, `orch/create`, `orch/update`, `orch/delete`, `orch/config/set`, `orch/board`. 플러그인 세션(에이전트의 도구, 원격 기기)은 거부됩니다. 바뀌면 모든 창에 `orch/changed`가 갑니다.

## 화면

- **모드 스위치**(`main.tsx`): 사이드바 맨 위에서 ADE와 오케스트레이션을 오갑니다(설정 `appMode`). 오케스트레이션 쪽에는 확인 필요 개수가 붙습니다. 프로젝트 화면은 가려질 뿐 그대로 살아 있어 터미널과 채팅이 계속 돕니다. 원격으로 연 창에는 스위치가 없습니다.
- **목록**(`orchestration/OrchestratorList.tsx`): 프로젝트 목록 자리에 오케스트레이터가 나옵니다. 메뉴에서 이름 바꾸기, 보관, 삭제(대화와 기록이 함께 지워지므로 먼저 묻습니다).
- **개발 폴더**(`DevFolders.tsx`, 서버 `orchestration/discover.js`): 처음 켤 때 앱이 모델 없이 후보(ADE가 아는 프로젝트의 상위 폴더, 홈 아래 흔한 이름 중 저장소가 있는 폴더)를 보여 줍니다. 15초 동안 손대지 않으면 후보 그대로 확정하고, 건드리면 기다립니다. 자동 접근 오케스트레이터는 이 폴더 안에서만 프로젝트를 찾습니다.
- **만들기**(`NewOrchestrator.tsx`): 이름과 프로젝트 접근(자동, 수동)을 고릅니다. 두 번째부터는 하나로 충분하다는 안내가 붙습니다.
- **대화**(`OrchestrationView.tsx`): 실제 채팅 화면(`ChatPane`의 `embed="orchestrator"`)을 그대로 씁니다. 탭 도구, AI 전환, 이전 대화 불러오기, worktree 시작은 없습니다. 답은 첫 문장 한 줄로 보이고(`orchestration/digest.ts`) 누르면 전체가 펼쳐집니다.

## 러너

러너는 실제 프로젝트의 채팅이고, 탭에 나오지 않을 뿐 일반 채팅과 같습니다(`orchestration/runners.js`). 러너라는 사실은 채팅 기록의 역할과 오케스트레이터 장부의 한 줄에 있습니다.

- **어디서 일하나**(`orchestration/access.js`): 수동 접근이면 사용자가 준 프로젝트만, 자동 접근이면 거기에 더해 개발 폴더 안의 폴더까지입니다. 실제 경로로 비교하므로 링크로 밖에 나갈 수 없습니다.
- **창 없는 프로젝트**: ADE에 열려 있지 않은 프로젝트는 서버가 창 없이 엽니다(최근 목록에 넣지 않고 파일과 Git을 감시하지 않음). 사용자가 같은 폴더를 열면 보통 프로젝트가 되고, 닫아도 러너가 남아 있으면 러너만 계속 돕니다. 러너는 프로젝트당 채팅 16개 제한에 들지 않고 오케스트레이터의 상한(`runners.maxActive`)으로 셉니다.
- **상태**: `live`(세션 열림) → `parked`(세션만 닫힘, 대화는 남아 `runner_send`로 이어 감) → `archived`(은퇴). 탭에서 러너를 닫아도 화면에서만 사라집니다. 오케스트레이터를 지우면 러너의 대화도 함께 지워집니다.
- **일 보내기**: 서버가 버스 머리글([AGENT_BUS.md](AGENT_BUS.md))을 직접 씁니다. 위임 줄, 마무리 범위(`finish` 줄: 전역 설정을 오케스트레이터의 선택이 덮음), 오케스트레이터 대화에서 사용자가 직접 한 말의 인용이 들어갑니다. 권한은 자동 모드(안전한 것은 실행, 위험한 것만 승인 요청)로 시작합니다.
- **깨우기**(`orchestration/wake.js`): 러너의 턴이 끝나거나 멈추면 2초 묶어 오케스트레이터 채팅에 `[ADE orchestration #태그]` 알림을 보냅니다(`by: 'ade'`, 사용자 말로 인용되지 않음). 출력 없이 멈춘 러너(설정 `stallMinutes`)도 한 번 알립니다. 상한은 오케스트레이터당 시간에 30번, 러너당 6번이고, 넘친 것은 다음 알림에 개수로만 적힙니다. 승인 대기는 깨우지 않습니다(확인 필요로 갑니다).
- **재시작**: 서버가 시작할 때 오케스트레이터 채팅과 `live` 러너를 다시 엽니다. 프로젝트 폴더가 없어진 러너는 `parked`가 됩니다.
- **채팅별 키**(`orchestration/keys.js`): 모든 채팅이 같은 MCP 주소와 토큰을 쓰므로 채팅 id만으로는 누가 불렀는지 증명되지 않습니다. 서버가 채팅 id를 서명해(`<데이터 폴더>/orchestration/key`) 그 채팅의 MCP 파일에 `X-Ade-Key`로 넣고, 도구 호출은 그 키가 맞을 때만 그 채팅의 것으로 봅니다.

오케스트레이터의 도구(MCP 서버 `orchestrator`): `overview`, `runner_start`, `runner_send`, `runner_read`, `runner_search`, `runner_stop`, `runner_close`, `runner_set`. 작업, 보고서, 질문, 사용량, 예약 도구는 다음 단계에서 붙습니다.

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
- `scripts/verify/t-orchestration-shell.mjs`: 화면(스위치, 개발 폴더, 만들기, 대화, 목록 메뉴, 접힌 사이드바). 끝나면 세션을 처음 상태로 되돌립니다.
- `tests/orchestration-runners.test.mjs`: 러너 시작과 접근 범위, 상한, 보관과 이어 가기, 읽기와 검색, 깨우기와 상한, 채팅별 키, 버스의 관계 줄.
