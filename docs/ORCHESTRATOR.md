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
