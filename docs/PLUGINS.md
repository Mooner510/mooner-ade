# 플러그인

MoonerADE가 기본으로 갖고 있지 않은 기능을, 받은 플러그인을 넣어 더하는 방법입니다. 설치하는 플러그인은 기본으로 꺼져 있고
하나씩 승인해야 합니다. MoonerADE에는 [내장 플러그인](#내장-플러그인)이 몇 개 함께 들어 있고, MoonerADE Hub에 로그인하면
[마켓](#hub-마켓)에서 Hub가 제공하는 플러그인을 골라 설치할 수도 있습니다.

## 플러그인 API 버전

ADE 0.6.3의 플러그인 계약을 API v1로 정의합니다. `plugin.json`의 `apiVersion`은 사용할 계약을 지정하는 양의 정수입니다.
`version`은 플러그인 자체의 패키지 버전이고, ADE 버전은 앱 릴리스 버전입니다. 앱은 선언된 API의 매니페스트를 검증하고
같은 API로 호스트 IPC와 작업공간 세션을 실행합니다. 여러 API를 지원하는 앱에서도 각 플러그인의 선언은 유지됩니다.

- **지원** 상태의 API는 일반 설치·승인 절차를 따릅니다. **지원 종료 예정**의 API는 동일하게 실행되며 설정에서 전환 안내를 보여 줍니다.
- **지원 종료** 또는 **미지원** 버전의 설치·실행은 차단됩니다. 이미 설치된 항목의 버전·폴더·데이터·사용자 설정은 보존됩니다.
- 앱에 포함되는 버전과 상태는 [버전 목록](../apps/plugin-api/versions.json)에서 정합니다. 종료된 버전은 데스크톱·로컬 서버 패키지에서 해당 구현을 제외합니다.
- 필드·메시지·권한·기본값·작업 범위를 바꾸거나 추가할 때 다음 API 버전을 등록합니다. v1의 [매니페스트 스키마](../apps/plugin-api/v1/manifest.schema.json), [IPC 메시지 스키마](../apps/plugin-api/v1/ipc.schema.json),
  [작업공간 요청 목록](../apps/plugin-api/v1/workspace-requests.json) 및 [응답·이벤트 형식](../apps/plugin-api/v1/workspace.js)이 기준입니다.
  앱 내부 수정과 계약을 복원하는 버그 수정은 같은 버전에 반영합니다. 호환되는 패키지를 제공하고 안정 릴리스에서 한 번 이상 예고한 뒤 종료합니다.

| API | 지원 | 바뀐 것 |
|---|---|---|
| v1 | 지원 | ADE 0.6.3의 계약 |
| v2 | 지원 | v1에 [콘솔 탭](#콘솔-탭-console-api-v2)(`console`)을 더함. 매니페스트 `console`, `init.features`의 `console`, `console` 메시지. 작업공간은 v1과 같음 ([스키마](../apps/plugin-api/v2/manifest.schema.json), [IPC](../apps/plugin-api/v2/ipc.schema.json)) |
| v3 | 지원 | v2에 [채팅 명령](#채팅-명령-slashcommands-api-v3)(`slashCommands`)과 [피드백 제안](#피드백-제안-feedbackpropose-api-v3)(`feedback/propose`)을 더함. `init.apiVersions`(이 앱이 실행하는 API 목록), `init.features`에 `slashCommands`·`feedback.propose`와 v1의 `workspace.quiet`·`workspace.lazyOutput`·`confirm.alt` ([스키마](../apps/plugin-api/v3/manifest.schema.json), [IPC](../apps/plugin-api/v3/ipc.schema.json)) |
| v4 | 지원 | v3에 [스케줄러](#스케줄러-api-v4)를 더함. 작업공간 요청 `sched/list`·`sched/run`·`sched/stop`·`sched/runs`·`sched/instances`·`sched/run-log`와 이벤트 `sched/changed`, `init.features`의 `scheduler` ([스키마](../apps/plugin-api/v4/manifest.schema.json), [IPC](../apps/plugin-api/v4/ipc.schema.json)) |
| v5 | 지원 | v4에 [오케스트레이션 화면](#오케스트레이션-화면-uiorchestration-api-v5)(`ui.orchestration`)을 더하고 `main`을 선택으로 바꿈(화면만 있는 플러그인). `init.features`의 `ui.orchestration`. 작업공간은 v4와 같음 ([스키마](../apps/plugin-api/v5/manifest.schema.json), [IPC](../apps/plugin-api/v5/ipc.schema.json)) |
| v6 | 지원 | v5에 [플러그인 페이지와 스케줄러 데이터](#플러그인-페이지와-스케줄러-데이터-uipage-scheduler-api-v6)(`ui.page`, `scheduler`)를 더함. `commands`·`page` 메시지, `notify`의 `push`. `init.features`의 `ui.page`·`scheduler.data`·`palette`·`notify.push` ([스키마](../apps/plugin-api/v6/manifest.schema.json), [IPC](../apps/plugin-api/v6/ipc.schema.json)) |
| v7 | 지원 | v6에 [플러그인 패널](#플러그인-패널-uipanels-api-v7)(`ui.panels`, `read`)을 더함. `page` 메시지의 `panel`·`projectId`, `init.features`의 `ui.panels`·`panel.read`. 작업공간은 v6과 같음 ([스키마](../apps/plugin-api/v7/manifest.schema.json), [IPC](../apps/plugin-api/v7/ipc.schema.json)) |
| v8 | 지원 | v7에 [플러그인 카드](#플러그인-카드-uicards-api-v8)(`ui.cards`)와 [사용자를 기다리는 도구](#사용자를-기다리는-도구-mcpwaits-api-v8)(`mcp.waits`)를 더함. [앱의 일을 맡는 권한](#앱의-일을-맡는-권한-host-api-v8)(`host`)도 더함. `init.features`의 `ui.cards`, `mcp.waits`, `host`. 작업공간은 v7과 같음 ([스키마](../apps/plugin-api/v8/manifest.schema.json), [IPC](../apps/plugin-api/v8/ipc.schema.json)) |

v2는 v1의 모듈을, v3는 v1·v2의 모듈을, v4는 v3의 모듈을, v5는 v4의 모듈을, v6은 v4·v5의 모듈을, v7은 v6의 모듈을, v8은 v7의 모듈을 다시 씁니다(`apps/plugin-api/v2/host.js`, `v3/host.js`, `v3/workspace.js`, `v4/host.js`, `v4/workspace.js`, `v5/host.js`, `v5/workspace.js`). 앞 버전을 종료하려면 뒤 버전이 쓰는 부분을 그 폴더로 먼저 옮깁니다.

## 내장 플러그인

앱에 함께 들어 있는 플러그인(`apps/desktop/builtin-plugins/<id>/`)입니다. 같은 플러그인 API로 만들어졌고 설정 → 플러그인에 **내장**
표시로 나옵니다. 설치한 플러그인과 다른 점은 이렇습니다.

- **승인이 없습니다.** 앱의 일부이므로 승인 확인 창도, 파일 해시 고정도 없습니다. 위의 **플러그인 사용** 스위치와도 상관없이 실행됩니다.
- **각자 켜고 끕니다.** 기본은 켜짐입니다. 오케스트레이터 V1(`orchestrator`)만 예외로, 오케스트레이터를 만든 적이 있는 기기에서만 켜진 채 시작합니다([ORCHESTRATOR.md](ORCHESTRATOR.md#v1-동결)). 상세 화면의 **사용** 스위치로 끄면 플러그인 프로세스를 멈추고 에이전트에 주던 도구도 거둡니다.
  확인 창은 없습니다(끄는 것은 더하는 것이 아니고, 켜는 것도 앱에 들어 있는 기능일 뿐입니다). 선택은 `plugins.json`에 저장됩니다.
- **프로세스 하나를 함께 씁니다.** 켜진 내장 플러그인은 각자 프로세스를 띄우지 않고 Node 프로세스 하나(`shared-host.mjs`)에 모듈로 올라갑니다(셋이 따로일 때 약 190MB, 함께일 때 약 65MB). 앱 쪽에서는 플러그인마다 대신 서는 객체(`apps/desktop/src/builtin-host.js`)가 있어 각자의 메시지, 켜고 끄기, 재시작은 지금과 같습니다. 호스트는 `process` 대신 `host-channel.mjs`의 채널로 앱과 주고받고, 다시 켤 때마다 모듈을 새로 불러와 이전 상태가 남지 않습니다. 하나가 예외로 죽으면 프로세스가 끝나 셋이 함께 다시 시작합니다. 마지막 하나를 끄면 프로세스도 끝납니다. 도구 목록은 프로세스를 띄우지 않고 그 HTTP 주소에 물어 읽습니다.
- **새 판을 서버에서 받습니다(MoonerADE 업데이트 없이).** 앱에 들어 있는 판은 씨앗으로 남고, 공개 릴리스 전용 저장소 `Mooner510/mooner-ade-builtin-plugins`의 최신 릴리스에 더 높은 호환 판이 있으면 그것을 받아 둡니다(`apps/desktop/src/builtin-updates.js`). 시작 1분 뒤와 10분마다 `releases/latest/download/plugin-releases.json`과 `SHA256SUMS`를 웹 주소로 확인하고(GitHub API를 부르지 않음), 계정이나 로그인은 필요 없습니다.
  - **받는 것**: 내장 id 네 개만, 코드에 고정한 저장소에서만, HTTPS(공식 주소는 github.com 계열로 끝나는 응답만)로 받습니다. zip은 `SHA256SUMS`와 같아야 하고, 안에 `<id>/plugin.json` 폴더 하나가 있어야 하며, 그 id와 버전이 목록과 같고, 플러그인 매니페스트 검사를 통과해야 합니다. 서명은 쓰지 않습니다(앱 업데이트도 같은 GitHub 계정을 믿으므로 같은 계정이 지키는 서명은 보안을 더하지 않습니다). 서명을 켜는 방법은 [RELEASE_SIGNATURES.md](RELEASE_SIGNATURES.md)에 있습니다.
  - **호환 번호**: `plugin.json`의 `hostContract`는 이 플러그인이 쓰는 앱 내부 요청 묶음의 번호입니다(`chat-worktree-routes.js`의 `BUILTIN` 표, `peerbus`, `app/restart`; 지금 2, `tests/builtin-updates.test.mjs`). 앱이 지원하는 범위(`HOST_CONTRACT`)를 벗어난 판은 받지 않습니다. 요청을 더하는 변경은 번호를 올리고(그 요청을 쓰는 플러그인만 새 번호), 없애거나 바꾸는 변경은 최소 번호를 올립니다. **서버가 씨앗에서 직접 import하는 파일**(`index.js`와 `orchestration/rules.js`의 `bus.mjs`, `mcp-shared.mjs`, `agent-options.mjs`)은 이 경로로 바뀌지 않으므로, 이 파일을 호환 없이 바꾸는 변경은 앱을 먼저 릴리스합니다.
  - **낮은 판 거부와 복귀**: id마다 받아 본 가장 높은 버전을 기억하고 그보다 낮은 판은 받지 않습니다. 받은 판이 1분 안에 3번 죽으면 그 버전을 쓰지 않고 앱 안 판(또는 더 낮은 사본)으로 돌아갑니다. 설정 → 플러그인 상세의 **앱 안 버전으로 되돌리기**로도 같습니다.
  - **적용 시점**: 받은 판은 `<userData>/builtin-updates/<id>/<버전>/`에 두고, **다음 앱 시작 때** 씨앗보다 높으면 그 판으로 시작합니다. 실행 중에는 바꾸지 않으며, 상세 화면의 **지금 적용**(그 플러그인만 다시 시작, 공유 프로세스는 그대로)을 누르면 바로 바꿉니다. 앱이 더 높은 판을 싣고 오면 씨앗이 이깁니다. 사본 정리: 지금 쓰는 판과 최신 둘만 남깁니다.
  - **개발과 시험**: `ADE_BUILTIN_UPDATES=off`면 확인하지 않고, `ADE_BUILTIN_UPDATES_URL=http://127.0.0.1:<포트>`로 이 PC의 가짜 사이트를 가리킬 수 있습니다(그 밖의 주소는 받지 않음). 배포는 [RELEASING.md](RELEASING.md)의 "내장 플러그인 배포".
- **id는 내장 플러그인이 먼저 갖습니다.** 플러그인 폴더에 같은 id의 플러그인을 넣거나 같은 id의 zip을 설치할 수 없습니다.
- 에이전트 도구를 **확인 없이 실행**하도록 요청할 수 있습니다(`terminal` 메시지의 `autoApprove`). 설치한 플러그인이 보내면 무시됩니다. 계획 모드에서도 묻지 않습니다.
- MCP 서버를 **HTTP로도 내놓을 수 있습니다**(`terminal` 메시지의 `mcpHttp: { port, token }`, 127.0.0.1의 `/mcp`, Bearer 토큰). 채팅의 에이전트는 이 주소를 받아 채팅마다 프로세스를 띄우지 않고, 어느 채팅이 부르는지는 `X-Ade-Chat`·`X-Ade-Project`·`X-Ade-Agent` 헤더로 알립니다(`apps/desktop/builtin-plugins/mcp-shared.mjs`). 터미널과 HTTP를 못 쓰는 에이전트는 stdio 명령(`mcp.mjs`)을 그대로 씁니다. 설치한 플러그인이 보내면 무시됩니다.
- 에이전트 버스, 오케스트레이터, 스케줄러는 작업공간 계약(v1) 밖의 앱 내부 요청 몇 개(`chat/worktree/*`의 일부, 줄이지 않은 `chat/peers`, `orch/tools`와 `orch/tool`, `sched/*`)를 쓸 수 있습니다. 앱의 일부라서이며, 플러그인 API 계약이 아니고 설치한 플러그인에는 열리지 않습니다(`chat-worktree-routes.js`의 `builtinWorkspaceRequest`).

지금 들어 있는 것:

- **에이전트 버스**(`agent-bus`) — 채팅의 Claude·Codex 에이전트가 서로 메시지를 주고받습니다. [AGENT_BUS.md](AGENT_BUS.md) 참고.
- **ADE 조작**(`ade-control`, API v3) — 채팅의 에이전트가 MCP 도구(`ade_control`)로 MoonerADE를 조작합니다. 아래 [ADE 조작](#ade-조작-ade-control).
- **오케스트레이터 V1**(`orchestrator`) — 동결한 오케스트레이션 모드의 오케스트레이터와 러너가 쓰는 도구를 나릅니다. 도구의 목록과 동작은 로컬 서버가 채팅의 역할로 정합니다. [ORCHESTRATOR.md](ORCHESTRATOR.md) 참고.
- **스케줄러**(`scheduler`) — 채팅의 에이전트가 스케줄러 워크플로를 만들고 실행하고 기록을 읽으며, 이슈 DB의 이슈와 초안을 다룹니다. Bypass 모드와 바깥 실행(Jira, Teams)은 사용자가 정합니다. [SCHEDULER.md](SCHEDULER.md) 참고.

### ADE 조작 (`ade-control`)

사용자가 채팅에서 "오른쪽에 Codex 채팅 열어 줘", "설정의 Git 섹션 열어 줘", "테마 바꿔 줘"처럼 말하면 에이전트가 쓰는 도구입니다. 도구는 그 채팅의
프로젝트를 연 창에만 작용하고, 호스트는 부른 쪽이 열린 채팅인지 `chat/peers`로 확인합니다. 내장이라 도구를 확인 없이 실행합니다(`autoApprove`).

| 도구 | 하는 일 |
|---|---|
| `ade_state` | 앱 버전, 열린 프로젝트, 이 프로젝트 창의 탭과 pane. 포커스된 pane, 편집기의 열린 파일과 활성 파일, 응답을 기다리거나 작업 중인 채팅 |
| `ade_command` | 창의 명령 하나(명령 팔레트와 같음): 새 탭, `new<agent>`·`split<agent>`, 분할, 탭과 pane 닫기·이동·최대화, 편집기 파일 탭의 이전·다음, Git 로그, 팔레트, 테마 전환 등. `target`에 `ade_state`의 탭·pane id를 주면 그 대상을 포커스한 뒤 실행합니다. `renameTab`은 `title`로 이름을 바로 정합니다(채팅 pane이면 채팅 이름). 목록은 `builtin-plugins/ade-control/commands.mjs` |
| `ade_open` | 변경 내역, 사용 기록, 피드백, 플러그인, Git, 팔레트, 단축키, 설정 또는 `settings:<섹션>` |
| `ade_open_file` | 프로젝트 안의 파일을 편집기에서 엽니다. 경로는 프로젝트 기준(`src/app.ts`)이고 줄·열을 지정할 수 있습니다. 읽기 전용이거나 원격 화면이면 여는 방법을 고르는 창이 뜹니다 |
| `ade_settings_get` / `ade_settings_set` | 앱 설정(`app-state.json`의 `settings`) 읽기와 바꾸기. 바꾼 값은 열린 창에 바로 적용됩니다(`settings/changed`) |
| `ade_update_check` | 앱, CLI 에이전트, 설치한 플러그인의 새 버전 확인(설치는 하지 않음) |
| `ade_restart` | 앱을 다시 시작(받아 둔 새 버전이 있으면 먼저 설치). 터미널·채팅은 유지되고, 끊길 작업이 있으면 하지 않고 이유를 돌려줌 |
| `ade_feedback_submit` | MoonerADE에 대한 피드백을 [피드백 제안](#피드백-제안-feedbackpropose-api-v3)으로 보냄. 사용자가 확인 창에서 **제출**을 눌러야 보내집니다 |
| `ade_notify` | 에이전트가 사용자에게 OS 알림을 띄웁니다(예: 사용자가 실행해야 할 명령, 오래 기다리다 끝난 일). 누르면 그 채팅이 열리고, `level: 'attention'`이면 경고 알림이며 그 채팅이 사이드바에 붉게 표시됩니다. 제목은 "<채팅 이름> 채팅이 기다립니다"로 고정이라 본문이 앱을 사칭할 수 없고, 본문은 200자까지(제어 문자는 공백으로), 채팅마다 1분에 3개까지입니다 |

- **바꿀 수 없는 설정**(`ui-state.js`의 `SETTINGS_LOCKED`): 채팅 기본 권한과 자동 설정, 에이전트 실행 인자, 터미널 셸, MCP 신뢰, 피드백 초안 도구와 AI 문맥, WakaTime.
  플러그인 승인·켜기, 업데이트 방식, API 키, Hub·GitHub 로그인은 앱 설정 파일에 없으므로 도구가 닿지 않습니다. 이미 저장된 설정 키만, 같은 형식의 값으로만 바뀝니다.
- `ui/command`, `settings/get`, `settings/patch`는 이 플러그인만 쓰는 앱 내부 요청입니다(`chat-worktree-routes.js`의 `builtinWorkspaceRequest`). 창은 자기 명령 목록에 있는 것만 실행하고, 터미널에 입력하는 명령(`sendEof`)은 받지 않습니다. 파일을 열 때는 서버가 프로젝트 안의 파일인지 확인한 경로만 창에 보냅니다(`openPath`).
- 채팅에서만 씁니다(`chatOnly`). 끄면 새로 시작하는 채팅부터 도구가 빠집니다.

## 쓰는 법

1. 받은 플러그인 zip을 플러그인 폴더에 넣거나, 설정 → 플러그인 → **zip으로 설치**로 고릅니다.
   - 플러그인 폴더는 설정 → 플러그인 → 폴더 아이콘(플러그인 폴더 열기)으로 엽니다.
   - Windows: `%APPDATA%\@mooner\ade-desktop\plugins`
   - macOS: `~/Library/Application Support/@mooner/ade-desktop/plugins`
   - 개발 중에는 `ADE_PLUGINS_DIR`로 바꿉니다.
2. 확인 창에 플러그인 이름과 버전, 받는 권한, SHA-256이 나옵니다. **설치**를 누르면 설치되고 바로 실행됩니다.
   - 플러그인 기능이 꺼져 있으면 함께 켭니다.
   - 같은 플러그인이 이미 있으면 업데이트(현재 버전 → 새 버전)로 표시되고, 플러그인이 저장한 데이터는 그대로 남습니다.
   - 플러그인 폴더에 넣은 zip은 설치한 뒤 지워집니다. **취소**하면 zip은 그대로 두고, 앱을 다시 켤 때까지 다시 묻지 않습니다.
3. zip 안에는 맨 위에 `plugin.json`이 있거나, 폴더 하나가 있고 그 안에 `plugin.json`이 있어야 합니다.

압축을 푼 플러그인 폴더(안에 `plugin.json`이 있는 폴더)를 직접 넣어도 됩니다. 이때는 목록에서 플러그인을 열고
**승인하고 실행**을 누릅니다(플러그인 사용이 꺼져 있으면 **켜고 승인**으로 함께 켭니다).

### 개발 폴더 (직접 만드는 플러그인)

직접 만들고 있는 플러그인은 개발 폴더로 추가하면, 파일을 고칠 때마다 확인 없이 바로 다시 실행됩니다.

1. 설정 → 플러그인 → 설치됨 탭의 코드 아이콘(**개발 폴더 추가**)을 누르고 `plugin.json`이 있는 폴더를 고릅니다. 플러그인 폴더 밖의 어느 폴더든 됩니다(git 저장소 그대로).
2. 확인 창에서 **추가하고 실행**을 누릅니다. 확인은 이때 한 번뿐입니다.
3. 그 폴더의 파일이 바뀌면 0.3초 뒤에 플러그인을 멈추고 새 파일로 다시 시작합니다. MCP 도구 목록과 오케스트레이션 화면도 새로 읽습니다.
   - `node_modules`, `.git`, `dist`, `build`, `.next`, `.turbo`, `.cache` 폴더는 보지 않습니다(해시에서도 빠지고, 안에 링크가 있어도 됩니다). 여기만 바꿨다면 상세 화면의 **다시 불러오기**를 누르세요.
   - 계속 종료되던 플러그인도 파일을 고치면 처음부터 다시 시도합니다.
4. 목록과 상세 화면에는 `개발 중` 태그가 붙습니다. 앱 전체에 따로 표시하지는 않습니다.
5. 끄려면 목록이나 상세의 스위치를 끕니다. 개발 폴더 목록에서 빠지고, 플러그인이 저장한 데이터는 남습니다.

- 같은 id의 플러그인이 플러그인 폴더에 설치되어 있으면 개발 폴더가 대신 실행되고, 설치본은 `같은 id` 오류로 표시됩니다. 내장 플러그인의 id는 쓸 수 없습니다.
- 개발 폴더는 업데이트 확인에서 빠지며, zip 설치나 업데이트가 개발 폴더를 지우거나 덮어쓰지 않습니다.
- `plugin.json`의 id를 바꾸면 실행하지 않고 다시 추가하라고 표시합니다.
- 공용 검증 세션(브라우저)에서는 폴더 선택 창 대신 경로를 입력합니다.

### 설정 화면

설정 → 플러그인은 설치된 플러그인 목록입니다. 한 줄에 이름, 상태, 제공하는 것(명령, MCP 도구 수, 작업공간)이 나오고,
남은 설정 단계(`설정 n단계 남음`)와 새 버전(`업데이트 vX`)도 표시됩니다. 손이 가야 하는 플러그인이 위로 옵니다. 누르면 그
플러그인의 상세 화면이 열립니다(왼쪽 위 **← 플러그인**으로 돌아갑니다). 업데이트는 목록에서 확인하고 설치합니다.

- **시작하기**: 설치한 뒤 무엇을 해야 쓸 수 있는지 단계로 보여 줍니다. MoonerADE의 단계(승인, 실행)와 플러그인의 단계
  (`plugin.json`의 [`setup`](#설정-단계-setup))가 한 목록이고, 지금 할 단계가 펼쳐져 그 단계에 필요한 입력칸·값·버튼이 그 안에
  나옵니다. 플러그인이 실행되기 전에도 단계 이름과 설명은 보입니다(`실행 후 확인`). 모든 단계를 마치면 한 줄(`설정을 마쳤습니다`)로
  접히고, 단계 안에 있던 입력칸은 아래 **설정**으로 옮겨 가 언제든 바꿀 수 있습니다.
- **설정**: 플러그인이 실행 중에 바꿀 수 있게 보여 주는 값과 입력칸, 그리고 하나씩 관리하는 목록(페어링한 기기 등, 항목마다 버튼).
- **제공하는 기능**: 터미널 명령(`terminal.bin` 폴더의 실행 파일 이름), 플러그인이 넣는 환경 변수 이름(값은 보이지 않음),
  에이전트 도구(MCP), 작업공간 권한.
- **에이전트 도구 (MCP)**: 플러그인이 MCP 서버를 주기 시작하면 MoonerADE가 그 서버를 에이전트와 같은 방식으로 한 번 실행해
  `tools/list`로 도구 목록(이름, 설명, 인자, 읽기 전용/변경 작업 표시)을 받아 보여 줍니다. 서버 전체와 도구 하나하나를
  끄고 켤 수 있습니다. 바꾼 설정은 새로 시작하는 에이전트부터 적용됩니다.
  - 서버를 끄면 터미널과 채팅의 에이전트에 그 서버를 주지 않습니다.
  - 도구를 끄면 Claude Code에는 `--settings`의 `permissions.deny`(`mcp__<서버>__<도구>`)로, Codex에는
    `mcp_servers.<서버>.disabled_tools`로 전합니다. Grok Build(ACP)는 도구 하나만 뺄 수 없어, 끈 도구가 있는 서버는 `mcp-filter.js`를 거쳐 그 도구 이름만 목록에서 빼고 호출을 거부합니다.
  - 이 선택은 `plugins.json`에 저장되고, 플러그인을 다시 승인하거나 업데이트해도 남습니다.
- **정보**: id, 버전, 폴더, SHA-256. **사용 중지**는 맨 아래에 있습니다.

목록 아래 **GitHub 연결**은 비공개 저장소에서 받는 플러그인의 업데이트에 쓰는 계정입니다([업데이트](#업데이트)).

## Hub 마켓

MoonerADE Hub(기본 `https://ade-hub.mooner510.kr`, 개발 중에는 `ADE_HUB_URL`)에 계정이 있으면 설정 → 플러그인 → **마켓**에서 Hub가
제공하는 플러그인을 목록으로 보고 골라 설치합니다. GitHub 계정도 zip 파일도 필요 없습니다.

- **로그인**: 설정 → **정보**에서 **Hub 로그인**을 누르면(로그인하기 전에는 마켓 탭이 보이지 않습니다)  브라우저에 Hub의 로그인 페이지가 열립니다. MoonerADE에 보이는 코드(`XXXX-XXXX`)가
  맞는지 확인하고 승인하면 이 PC의 MoonerADE가 계정의 기기(종류 `app`)로 등록됩니다. Hub의 기기 목록에서 해제할 수 있고, 마켓의
  **로그아웃**도 Hub에 알립니다. 이 로그인은 플러그인 목록, 설치, 업데이트 확인에만 쓰고 플러그인에는 주지 않습니다(원격 접속처럼
  Hub에 로그인하는 플러그인의 로그인과는 따로입니다).
- **목록**: 플러그인마다 이름, 버전, 크기, 설명과 요청하는 권한(터미널 명령, 에이전트 도구, 프로젝트·터미널 조작, 피드백 전송, 상단 바
  버튼)이 나옵니다. 이미 설치한 것은 **설치됨**, Hub에 더 높은 버전이 있으면 **업데이트 vX**입니다. 내장 플러그인이 쓰는 id는
  **설치할 수 없음**입니다. 마켓 탭의 점은 새 버전이 있다는 표시입니다. 목록은 마켓을 열 때 받고(1분 안의 답은 다시 쓰고) 새로고침
  버튼으로 다시 받습니다.
- **설치**: **설치**를 누르면 zip 설치와 같은 확인 창이 뜹니다(받은 곳: MoonerADE Hub, 받는 권한, SHA-256). 받은 파일이 Hub가 알려 준
  체크섬과 다르거나, 파일 안의 `plugin.json` id·버전이 목록과 다르면 설치하지 않습니다. 압축 검사, 승인 고정, 저장된 데이터 유지는
  zip 설치와 같습니다.
- Hub는 로그인한 계정에게만 목록과 파일을 줍니다. 계정의 권한이 없어지면 로그인이 풀리고 이유가 마켓에 나옵니다. 마켓에서 계정은
  이름만 보입니다.

## 업데이트

`plugin.json`에 [`source`](#plugin-json)가 있는 플러그인은 MoonerADE가 그 출처에서 업데이트를 받습니다. 출처는 **MoonerADE Hub**
(`source.hub`) 또는 **GitHub 릴리스**(`source.github`)만 받습니다(일반 다운로드 링크는 출처로 쓸 수 없습니다). 둘 다 적혀 있으면
Hub가 출처이고, GitHub는 Hub를 모르는 옛 MoonerADE와 Hub에 로그인하지 않은 때를 위한 것입니다. 내장 플러그인은 MoonerADE와 함께 업데이트되고, 그와 별도로 공개 저장소에서 새 판을 받습니다([내장 플러그인](#내장-플러그인)).

**Hub에서 가져올 수 있는 플러그인은 Hub에서만 받습니다.** Hub에 로그인한 동안 `source.hub`를 적은 플러그인과, Hub의 목록에 같은 id가 있는
플러그인(마켓에서 설치한 것, 예전에 GitHub 릴리스로 설치한 것 포함)은 Hub에서만 확인하고 받습니다. GitHub 릴리스는 묻지 않고, 그런 플러그인만 있으면
목록 위의 **GitHub 연결** 버튼도 보이지 않습니다. Hub의 목록에 없는 플러그인은 `source.github`대로 GitHub에서 받습니다. 로그인하지 않았으면 모두
예전처럼 GitHub 릴리스에서 받습니다(`source.hub`만 적은 플러그인은 로그인을 기다립니다). 로그인했는데 Hub 목록을 읽지 못하면 GitHub로 대신 가지 않고
다음 확인을 기다립니다. Hub로 옮겨 가는 업데이트는 이미 Hub가 출처이므로 `업데이트 출처가 바뀝니다` 확인을 하지 않습니다.

**새 버전 알림과 자동 업데이트.** Hub에 로그인하면 MoonerADE가 시작 1분 뒤부터 10분마다 Hub의 목록을 읽습니다(요청 1번). 설치한 플러그인보다
높은 버전이 올라오면 그 플러그인만 확인하고, 방식이 **자동**이면 MoonerADE 본체처럼 바로 받아 설치합니다. 새 버전이 있으면 빨간 점이 상단 **설정** 버튼,
설정의 **플러그인**, 플러그인 탭(설치한 플러그인 또는 마켓), 업데이트가 있는 플러그인 줄에 뜹니다. 점은 목록만으로 켜지므로 방식이 **수동**이어도 보입니다.

**Hub 플러그인** (`source.hub: true`)

- 확인과 설치 방식은 아래와 같습니다. 새 버전은 Hub의 목록에서 찾고, 받은 파일은 Hub가 알려 준 체크섬과 맞춰 봅니다.
- **Hub에 로그인하지 않았으면:** `source.github`도 적혀 있으면 그 GitHub 릴리스에서 받습니다. Hub만 적었다면 로그인할 때까지 업데이트 확인을 건너뜁니다. 로그인은 설정 → 정보에서 하며, 자동 또는 알림 후 설치 방식이면 로그인할 때 바로 확인합니다.
- Hub가 서빙하는 것으로 이미 확인된 플러그인의 업데이트는 출처가 바뀐 것으로 치지 않습니다. 그 밖에 GitHub와 Hub 사이를 오가는 업데이트(예: 마켓에서 직접 설치)는 자동이어도
  확인 창에 `업데이트 출처가 바뀝니다`가 나옵니다.

**방식**은 플러그인 페이지 상단의 **…**에서 고릅니다. 현재 설치한 플러그인과 앞으로 설치할 플러그인에 공통으로 적용됩니다.

| 방식 | 확인 | 설치 |
|---|---|---|
| 자동 | 시작 1분 뒤, 그 뒤 6시간마다(Hub 플러그인은 10분마다) | 확인 창 없이 설치하고 다시 시작한 뒤 OS 알림으로 알립니다 |
| 알림 후 설치 (기본) | 시작 1분 뒤, 그 뒤 6시간마다(Hub 플러그인은 10분마다) | 새 버전을 한 번 알리고, 목록에서 **업데이트 vX**를 누르면 설치 확인 창이 뜹니다 |
| 수동 | 목록 상단의 **모든 플러그인 업데이트 확인**을 누를 때 | 목록에서 **업데이트 vX**를 누르면 설치 확인 창이 뜹니다 |

- **자동으로 켜는 것은 네이티브 확인 창을 거칩니다.** 업데이트를 배포할 수 있는 사람이 이 PC에서 코드를 실행할 수 있게 되기 때문입니다. 알림·수동으로 바꾸는 것은 확인 창이 없습니다.
- **자동이어도 묻는 업데이트가 있습니다.** 새 버전이 전에 없던 권한(`terminal`, `mcp`, `workspace`, `feedback`, 다른 `envPrefix` 등)을
  요청하거나 업데이트 출처(`source.github`) 또는 플러그인 API가 바뀌면 설치하지 않고 알립니다. 목록의 **업데이트 vX**를 누르면 확인 창에 바뀌는 점이 표시됩니다. 승인되어 실행할 수 있는 플러그인만 자동으로 업데이트합니다.
- 설치는 zip 설치와 같은 길을 갑니다(압축 검사, 승인 고정, 저장된 데이터 유지). 받은 zip의 `plugin.json` id와 버전이 릴리스에서
  찾은 것과 다르면 설치하지 않습니다.

**릴리스 규칙** (플러그인 배포자)

1. 저장소의 릴리스(초안·프리릴리스 제외) 중 `source.asset` 이름의 파일이 있는 가장 최근 것을 씁니다. `asset`에 `{version}`을
   넣으면(`my-plugin-{version}.zip`) 파일 이름의 버전과 맞춰 찾습니다.
2. 버전은 이 순서로 읽습니다: 릴리스의 `versions.json`(`{"<plugin id>": "<version>"}`, 플러그인 여럿을 한 릴리스로 내는 저장소용),
   파일 이름의 `{version}`, 릴리스 태그(`v1.2.0`, `my-plugin-v1.2.0`). 지금 버전보다 높으면(semver) 업데이트입니다.
3. 받는 파일은 모두 체크섬을 맞춰 봅니다. 릴리스에 `SHA256SUMS`(`<sha256>  <파일 이름>` 줄)를 올리거나, GitHub이 파일에 붙이는
   `sha256` digest가 있어야 합니다. 둘 다 있으면 둘 다 맞아야 하고, 하나도 없으면 받지 않습니다. `versions.json`도 같습니다.
4. 파일은 32 MiB까지 받습니다.
5. 여러 API 버전을 배포할 때는 체크섬을 포함한 `plugin-releases.json`에 `plugins: [{id, version, apiVersion, asset}]`를 적습니다.
   ADE는 지원하는 API에 해당하는 패키지 중 가장 높은 버전을 선택하고, 설치 전에 ZIP 안의 선언과 대조합니다.
   0.6.3은 기존 에셋 이름과 `versions.json`을 사용하므로 해당 이름의 ZIP과 버전 항목은 API v1에 사용합니다.

**GitHub 계정** (비공개 저장소)

공개 저장소는 계정 없이 확인합니다. 비공개 저장소는 이 순서로 찾은 로그인을 씁니다.

1. 설정 → 플러그인 → **GitHub 연결**에서 연결한 계정. **토큰으로 연결**에 개인 액세스 토큰을 붙여 넣으면 GitHub에 계정 이름을
   물어 네이티브 확인 창(`GitHub 계정 <이름>을 연결할까요?`)에 보여 주고, 승인하면 `plugins.bin`에 봉인합니다. Fine-grained 토큰에서
   플러그인 저장소만 고르고 **Contents: Read-only**만 주세요. **GitHub로 로그인**(기기 코드 방식)은 MoonerADE에 GitHub App 또는
   OAuth App의 client id가 들어 있을 때만 나옵니다(`plugin-updates.js`의 `GITHUB_CLIENT_ID`, 개발 중에는 `ADE_GITHUB_CLIENT_ID`).
2. `gh`가 있으면 **GitHub 연결**에서 `gh auth`에 등록된 github.com 계정을 선택합니다. 계정 이름만 저장하고 요청할 때
   `gh auth token --hostname github.com --user <계정>`으로 인증을 가져옵니다. gh의 활성 계정은 바꾸지 않습니다.
   선택 전에는 공개 저장소만 조회하며, 선택한 계정의 인증 실패 시 다른 계정으로 전환하지 않습니다.
   `gh`가 없을 때만 기존 시스템 Git 인증(`git credential fill`, github.com)을 이용합니다. 어떤 창이나 프롬프트도 띄우지 않습니다.
3. 없으면 로그인 없이 요청합니다. 저장소를 찾지 못하면 GitHub 연결을 안내합니다.

토큰은 GitHub API(`api.github.com`)에만 보냅니다. 파일 저장소로 넘겨주는 주소에는 붙이지 않고, 로그에 남기거나 화면에 보이거나
플러그인에 주지 않습니다. 화면에는 계정 이름만 나옵니다.

## 패치노트 (`changelog.json`)

플러그인은 버전별 변경 내역을 `plugin.json` 옆의 `changelog.json`에 담을 수 있습니다. MoonerADE가 앱 본체의 변경 내역 창처럼 전체 화면을
차지하지 않고, 플러그인 자기 페이지 안에서 보여 줍니다(플러그인은 앱만큼 중요하지 않아 인트로도, 별도 창도 없습니다).

- **어디에 두나:** 플러그인 패키지 루트(zip 안의 `<id>/changelog.json`). 파일은 플러그인과 함께 설치되므로 승인 해시에 포함됩니다.
  마켓에서 설치하기 전에도 보이도록, Hub는 서빙하는 최신 zip의 `changelog.json`을 목록 항목의 `notes`로 함께 보냅니다. 오래된 버전의 zip을 따로
  보관할 필요가 없도록 **최신 zip이 모든 지난 버전의 기록을 함께 담습니다**.
- **모양:** 최신 버전이 맨 앞인 배열. 항목은 앱 변경 내역과 같은 종류(`신규 기능`, `개선`, `변경`, `버그 수정`, `최적화`)를 씁니다.

```json
[
  { "version": "0.2.0", "date": "2026-11-30", "items": [
    { "kind": "신규 기능", "title": "짧은 제목", "text": "사용자 말로 쓴 한두 문장." },
    { "kind": "버그 수정", "title": "…", "text": "…" }
  ] },
  { "version": "0.1.0", "date": "2026-11-08", "items": [{ "kind": "신규 기능", "title": "…", "text": "…" }] }
]
```

- 버전은 semver, `date`는 `YYYY-MM-DD`, `title` 80자, `text` 600자, 버전당 항목 40개, 최근 30개 버전까지 읽습니다(파일은 256 KiB까지).
  `icon`(소문자·숫자·하이픈)은 선택입니다. 글은 순수 텍스트로만 그립니다(마크업 없음).
- 형식이 틀린 항목·버전은 건너뜁니다. 파일이 없거나 읽을 수 없으면 변경 내역이 보이지 않을 뿐 플러그인은 그대로 동작합니다.
- **어디에 보이나:** 설치한 플러그인의 상세 페이지 **변경 내역**(새 버전이 있으면 설치한 버전 뒤의 새 내용이 먼저 열림)과, 마켓의 각 줄 **변경 내역**(설치 전에
  무엇이 들어 있는지, 업데이트 전에 무엇이 바뀌는지).

## 보안 모델

플러그인은 이 컴퓨터에서 MoonerADE와 같은 사용자 권한으로 실행되는 프로그램입니다. 그래서 막을 수 있는 것은 "몰래
설치되거나 바뀐 플러그인이 실행되는 것"이고, 승인한 플러그인이 하는 일 자체가 아닙니다. 믿을 수 있는 곳에서 받고 배포처의
`SHA256SUMS`와 맞춰 본 것만 승인하세요.

- **기본 꺼짐.** 플러그인 사용, 플러그인마다의 승인, zip 설치는 Electron main의 네이티브 확인 창에서만 됩니다. 화면(렌더러)은
  상태를 읽고 단계를 시작할 수만 있습니다. 렌더러 XSS나 터미널 안의 에이전트가 플러그인을 켜거나 승인할 수 없습니다.
- **승인은 내용에 고정됩니다.** 승인할 때 폴더 전체의 SHA-256(파일 경로, 크기, 내용)을 `plugins.bin`에 저장합니다.
  실행 직전에 다시 계산해서 다르면 실행하지 않고 `파일이 바뀜` 상태로 둡니다. 폴더 감시로 실행 중에 바뀐 것도 멈춥니다.
  예외는 사용자가 직접 추가한 [개발 폴더](#개발-폴더-직접-만드는-플러그인)뿐입니다. 승인은 내용이 아니라 그 폴더의 절대 경로에 묶이고,
  확인 창에 "에이전트나 다른 프로그램이 이 폴더를 고쳐도 바로 실행됩니다"라고 알립니다. 추가는 네이티브 확인 창에서만 됩니다.
  링크(symlink, junction)나, 파일도 폴더도 아닌 것(FIFO, 소켓 등)이 들어 있는 폴더는 받지 않습니다.
- **zip도 확인 창 하나를 거칩니다.** 플러그인 폴더에 zip을 넣어도 확인 창에서 **설치**를 누르기 전에는 아무것도 실행되지
  않습니다. 링크나 플러그인 폴더 밖을 가리키는 경로가 든 zip, 파일 수나 크기가 한도를 넘는 zip은 받지 않습니다. 확인 창이
  떠 있는 동안 zip이나 풀어 둔 파일이 바뀌면 설치하지 않습니다.
- **설정 봉인.** 승인 목록, 플러그인이 저장한 데이터(예: 플러그인의 키), GitHub 토큰, Hub 로그인(액세스·리프레시 토큰)은 `<userData>/plugins.bin`에
  `safeStorage`로 봉인합니다. 켜짐 여부, 내장 플러그인과 MCP·업데이트 선택, 연결한 GitHub 계정 이름, Hub 계정 이름은 비밀이 아니라 `plugins.json`에 둡니다.
  승인한 플러그인을 시작하거나 GitHub·Hub 토큰을 쓸 때 `plugins.bin`을 엽니다. macOS에서 키체인에 조용히 접근할 수 없으면 저장된 승인이 필요한 플러그인의 시작을 건너뜁니다. [macOS 서명 및 기존 키체인 권한](MAC_SIGNING.md)을 참고하세요.
  암호화를 쓸 수 없으면 승인이 필요한 플러그인은 쓸 수 없습니다. 파일을 열 수 없으면 승인이 없는 것으로 봅니다.
- **분리된 프로세스.** 승인한 플러그인은 각자 Node 프로세스로 실행되고 main과는 IPC로만 이야기합니다. 렌더러에는
  접근할 수 없습니다. 화면에 보이는 플러그인 내용은 정해진 모양(상태, 정보, 입력칸, 버튼)의 텍스트로만 그려집니다.
  하나의 예외는 API v5의 [오케스트레이션 화면](#오케스트레이션-화면-uiorchestration-api-v5)입니다. 그 스크립트는 격리된 프레임(sandbox, 다른 출처)에서만 돌고,
  네트워크·쿠키·저장소·앱 화면에 닿지 못하며, ADE가 넘긴 현황을 그리고 포커스·열기만 요청할 수 있습니다.
- **선언한 것만 더합니다.** 터미널에 더하는 환경 변수는 `plugin.json`의 `terminal.envPrefix`로 시작하는 것만 받습니다
  (`PATH`, `NODE_*`, `ADE_*`, `CLAUDE*`, 그리고 셸 시작·프록시·TLS 신뢰·언어 런타임에 닿는 `BASH_*`, `PROMPT_*`,
  `HTTPS_*`, `SSL_*`, `JAVA_*` 같은 접두사는 선언할 수 없습니다). PATH에는 플러그인의 `terminal.bin` 폴더만,
  에이전트에는 `mcp.script`만 더합니다.
- **피드백은 선언한 플러그인만.** `plugin.json`의 `feedback: true`는 피드백 요청에서 제출한 피드백(본문과 스크린샷)을 받아 대신
  보내는 권한이고, 승인 확인 창에 "피드백 요청에서 제출한 피드백(본문과 스크린샷)을 받아 개발자에게 전송합니다."로 표시됩니다.
  선언하지 않은 플러그인의 `feedback` 메시지는 무시됩니다. 제출 요청은 실행 중이고 `available: true`를 보낸 플러그인 하나에만
  가며, 사람이 확인하고 제출한 피드백만 옵니다(AI·에이전트 초안은 사람이 연 뒤에만).
- **업데이트도 승인의 연장입니다.** 출처는 승인한 `plugin.json`의 `source`에서만 오고(화면이 정하지 않습니다), 받은 파일은 릴리스의
  체크섬과 맞춰 봅니다. 자동 업데이트를 켜는 것은 네이티브 확인 창을 거치고, 새 권한을 요청하거나 출처가 바뀌는 업데이트는 자동이어도
  확인 창 없이 설치하지 않습니다. GitHub 토큰은 `plugins.bin`에 봉인되고 GitHub API에만 갑니다([업데이트](#업데이트)).
- **Hub 로그인과 Hub의 플러그인.** Hub 주소는 앱의 설정(`ADE_HUB_URL` 또는 기본 Hub)이고 `plugin.json`이 정하지 않으므로, 플러그인이
  로그인을 다른 서버로 보내게 할 수 없습니다. 토큰은 그 주소에만 가고(https, 개발 중에는 이 PC만 예외), 리다이렉트는 따르지 않으며,
  로그·화면·플러그인에 나오지 않습니다. 로그인 페이지는 Hub와 같은 주소일 때만 브라우저에 열립니다. Hub에서 받은 플러그인도 zip 설치와
  같은 길(확인 창, 파일 해시 고정, 새 권한·출처 변경 시 묻기)을 거치므로, Hub는 플러그인을 몰래 설치하거나 실행할 수 없습니다. 다만
  승인한 플러그인의 새 버전을 자동으로 받게 한 경우, Hub에 플러그인을 올릴 수 있는 사람은 GitHub 릴리스를 올릴 수 있는 사람과 같은
  영향력을 갖습니다.
- **확인 창 표시.** 플러그인이 요청한 확인 창은 제목이 항상 `플러그인: <이름>`이고 본문 끝에 요청한 플러그인을 적습니다.
  MoonerADE 자체의 확인 창으로 보이게 할 수 없습니다.
- 3번 넘게 1분 안에 죽은 플러그인은 다시 시작하지 않습니다(설정에서 **다시 시작**).

## `plugin.json`

```json
{
  "id": "example",
  "name": "예시",
  "version": "0.1.0",
  "apiVersion": 1,
  "description": "…",
  "main": "host.js",
  "icon": "icon.svg",
  "terminal": { "bin": "bin", "envPrefix": "EXAMPLE_" },
  "mcp": { "name": "example_tools", "script": "bin/example.js", "args": ["mcp"], "chatOnly": false },
  "workspace": true,
  "feedback": true,
  "header": true,
  "source": { "github": "owner/repo", "asset": "example.zip" },
  "setup": [
    { "id": "account", "label": "계정 연결", "detail": "…" },
    { "id": "device", "label": "기기 추가", "detail": "…", "optional": true }
  ]
}
```

- `id`: `[a-z0-9][a-z0-9-]{1,39}`. 폴더가 둘이면 먼저 읽힌 것만 씁니다.
- 경로는 모두 플러그인 폴더 안의 상대 경로이고 `/`로 씁니다. `..`과 절대 경로, `:`(NTFS 대체 데이터 스트림)는 받지 않습니다.
- `name`과 `description`은 승인 확인 창에 그대로 나오므로 제어 문자와 글자 방향을 바꾸는 문자를 쓸 수 없습니다.
  `name`에 있으면 받지 않고, `description`에서는 지웁니다(줄바꿈은 두 줄까지 남깁니다).
- `terminal`, `mcp`, `workspace`, `feedback`, `header`, `icon`은 선택입니다. API v2는 `console`(콘솔 탭)도, API v3는 `slashCommands`(채팅 명령)도, API v5는 `ui`(오케스트레이션 화면)도 받습니다. API v5에서는 `main`도 선택이지만 `main`과 `ui` 중 하나는 있어야 합니다.
- `icon`은 플러그인을 나타내는 SVG 파일 하나(플러그인 폴더 안, `.svg`, 32 KiB 이하)입니다. 설정 → 플러그인 목록과 상세 화면, 헤더 패널, 상단 바 버튼에 이 아이콘이 나옵니다.
  MoonerADE는 이 SVG를 모양(투명도)만 쓰는 마스크로 그리고 색은 주변 글자색으로 칠하므로, 앱의 다른 아이콘처럼 테마와 버튼 상태를 따릅니다.
  그래서 `viewBox="0 0 24 24"`, 채움 없이 선 굵기 1.7 정도의 선 아이콘으로 그리면 잘 어울립니다(선 색은 상관없습니다). 이미지로만 쓰여 SVG 안의 스크립트는 실행되지 않고 외부 파일도 읽지 않습니다.
  파일이 없거나 SVG가 아니거나 너무 크면 플러그인은 그대로 쓰고 아이콘만 기본 플러그인 아이콘으로 나옵니다. 아이콘도 승인한 파일 내용(SHA-256)에 포함됩니다.
- `header: true`인 플러그인이 승인되어 실행되면 앱 상단 바(새 탭·검색·Git·피드백·설정이 있는 줄)에 플러그인 버튼이 하나 더해집니다.
  새 탭 줄이나 별도 화면은 만들지 않습니다. 버튼을 누르면 피드백처럼 오른쪽 패널이 열려 기존 `view`의 입력칸·목록·버튼을 같은
  렌더러로 보여 주며, HTML이나 플러그인 스크립트는 실행하지 않습니다. 중지·승인 취소 시 버튼과 패널은 사라집니다. 버튼은 프로젝트를 연 작업 화면의 상단 바에 있습니다.
- `mcp.chatOnly: true`는 MCP 서버를 **채팅의 에이전트에게만** 주고 터미널에는 주지 않는다는 뜻입니다. 이 서버는 자기가 섬기는 채팅을
  환경 변수 `ADE_CHAT_ID`, `ADE_PROJECT_ID`, `ADE_CHAT_AGENT`(claude, codex, grok)로 받습니다. 이 변수는 채팅에서만 생깁니다.
- **stdio MCP 서버는 MoonerADE가 프로젝트 폴더마다 한 번만 띄우고 그 폴더의 모든 채팅이 HTTP로 함께 씁니다**(`apps/local-server/src/mcp-gateway.js`). 설정이나 `terminal` 메시지로 고르지 않으며(예전 `mcpShared`는 무시됩니다), 채팅마다 따로 프로세스가 뜨지 않습니다. 서버 프로세스는 어느 채팅이 부르는지 모르므로(호출마다 `_meta`로 알 수 있을 뿐입니다) 채팅 상태, 로그인, 브라우저 세션을 서버 메모리에 두면 채팅끼리 섞입니다. 어느 채팅인지 알아야 하는 서버만 매니페스트의 `mcp.chatOnly: true`로 선언하세요. 그 서버는 채팅마다 환경변수(`ADE_CHAT_*`)와 함께 따로 뜹니다.
  - **호출한 채팅 알아내기**: 서버 프로세스는 채팅을 모르지만, 채팅의 `tools/call`마다 MoonerADE가 `params._meta["ade/chat"] = { id, projectId, agent }`를 붙여 줍니다(채팅 설정 파일의 `X-Ade-Chat`·`X-Ade-Project`·`X-Ade-Agent` 헤더에서 옵니다. 도구 호출이 같은 키를 직접 넣어도 지워지고 MoonerADE의 값만 남습니다. 서명 키는 주지 않습니다). 이 값을 알림의 `chat`·`projectId`에 넣으면 알림을 눌렀을 때 그 채팅으로 갑니다. 터미널의 에이전트는 자기 프로세스로 서버를 띄우므로 환경 변수 `ADE_PANE_ID`(그 터미널 pane의 id)와 `ADE_PROJECT_ID`를 씁니다.
  - 첫 호출에 시작하고 10분 동안 아무도 부르지 않으면 멈추며, 다음 호출에 다시 시작합니다. 서버는 그 폴더에서 실행되고(`process.cwd()`), 환경 변수는 앱과 플러그인 것입니다. 어느 채팅이 부르는지는 `tools/call`의 `_meta`로만 알려 줍니다(아래).
  - 여러 채팅이 같은 프로세스를 쓰므로 채팅마다 상태를 들고 있으면 안 됩니다. 도구 호출은 서로 독립이어야 합니다.
  - 서버가 보내는 진행 알림(progress)과 요청(sampling, roots)은 전달하지 않고(요청에는 오류로 답합니다), 취소도 전달하지 않아 호출은 끝까지 돕니다. 30분 동안 답이 없는 호출은 오류로 끝냅니다.
  - 터미널의 에이전트는 예전처럼 자기 프로세스로 띄웁니다. `ADE_MCP_SHARE=0`으로 앱을 시작하면 채팅도 전부 예전 방식입니다.
  - 내장 플러그인은 `mcpHttp`로 자기 호스트에서 직접 MCP를 내놓아 서버 프로세스가 아예 없습니다(위 참고).
- `workspace: true`는 플러그인이 이 PC의 프로젝트와 터미널을 열고 조작할 수 있는 권한입니다. 승인 확인 창에 표시됩니다.
  선언하지 않은 플러그인의 `workspace` 메시지는 무시됩니다.
- `feedback: true`는 피드백 요청에서 제출한 피드백(본문과 스크린샷 파일)을 받아 대신 보내는 권한입니다. 승인 확인 창에
  표시됩니다. 아래 [피드백](#피드백-feedback)을 보세요.
- `source`는 업데이트를 받을 곳입니다. `hub: true`는 MoonerADE Hub(위 [Hub 마켓](#hub-마켓)), `github`는 `소유자/저장소`, `asset`은 릴리스의 zip 이름(없으면 `<id>.zip`, `{version}` 가능)입니다.
  `{ "hub": true }`만 적어도 되고, `github`와 `asset`을 함께 적으면 Hub를 모르는 옛 MoonerADE는 `hub`를 무시하고 GitHub에서 업데이트를 받습니다(`hub`만
  적은 플러그인은 그런 MoonerADE에서 쓸 수 없습니다). 둘 중 하나는 있어야 합니다.
  승인·설치 확인 창에 출처로 표시됩니다. 위 [업데이트](#업데이트)를 보세요.
- `setup`은 설치한 뒤 사용자가 할 일을 순서대로 적은 단계(8개까지)입니다. 아래 [설정 단계](#설정-단계-setup)를 보세요.

### 설정 단계 (`setup`)

설치한 플러그인을 쓰려면 무엇이 필요한지 상세 화면의 **시작하기**에 단계로 보여 줍니다. `plugin.json`의 `setup`은 단계의 순서와
이름(`label` 60자)과 설명(`detail` 300자)이고, 플러그인이 실행되기 전(승인 전)에도 그대로 보입니다. `optional: true`인 단계는 마치지
않아도 설정이 끝난 것으로 봅니다. `id`는 `[a-z][a-z0-9-]{0,31}`입니다.

실행 중인 플러그인은 `view.setup`으로 단계마다 어디까지 왔는지 알립니다(아래 [호스트 프로토콜](#호스트-프로토콜-apiversion-1)의 `view`).

```js
setup: [
  { id: 'server', status: 'done', fields: ['url', 'serverKey'], actions: ['save'] },
  { id: 'connect', status: 'error', detail: '연결하지 못했습니다: …', info: ['command'], actions: ['test'] }
]
```

- `status`: `done`(마침), `todo`(아직), `active`(진행 중, 예: 브라우저 로그인을 기다림), `error`(확인 필요).
- `fields`, `info`, `actions`는 그 단계 안에 그릴 입력칸(`key`), 정보(`key`가 있는 `info` 항목), 버튼(`id`)이고, `qr: true`면 QR 코드도
  그 단계에 그립니다. 설정을 마치기 전에는 이것들이 단계 안에만 나오고, 모두 마치면 아래 **설정**에 함께 나옵니다.
- `label`, `detail`, `optional`을 보내면 `plugin.json`의 값 대신 씁니다(`detail`로 지금 상황에 맞는 안내를 보여 줍니다).
  `plugin.json`에 없는 `id`는 `label`이 있어야 나옵니다.
- 지금 할 단계는 오류인 단계, 없으면 마치지 않은 첫 필수 단계입니다. 그 단계가 펼쳐집니다.

## 호스트 프로토콜 (apiVersion 1)

`main`은 MoonerADE에 들어 있는 Node로 실행됩니다(`cwd`는 플러그인 폴더). `process.send` / `process.on('message')`로
JSON 메시지를 주고받습니다.

MoonerADE → 플러그인

| 메시지 | 뜻 |
|---|---|
| `{type:'init', apiVersion, id, appVersion, dataDir, storage, features}` | 시작. `dataDir`은 `<userData>/plugin-data/<id>`(0700). `storage`는 지난번에 저장한 값. `features`는 이 MoonerADE가 아는 추가 기능(`view.setup`, `view.lists`, `view.document`, `view.password`, `view.folder`, `header`, `updates`, `hub`, `workspace.quiet`, `workspace.lazyOutput`, `confirm.alt`, `header.panels`)입니다. 0.6.3 이전 앱에서는 일부 항목이 없을 수 있습니다. `hub`는 `source.hub`를 아는 MoonerADE입니다 |
| `{type:'action', id, action, values, item?}` | 설정 화면에서 버튼을 눌렀습니다. `values`는 입력칸 값, `item`은 목록(`view.lists`) 항목의 버튼일 때 그 항목의 `id` |
| `{type:'confirm-result', id, ok, alt?}` | 확인 창 결과. `altLabel`을 보낸 확인 창이면 `alt`(두 번째 버튼을 눌렀는지)가 함께 옵니다 |
| `{type:'workspace', ...}` | 작업공간 세션의 응답과 출력(아래 [작업공간](#작업공간-workspace)) |
| `{type:'feedback/submit', ...}` | 피드백 제출 요청(아래 [피드백](#피드백-feedback)) |
| `{type:'shutdown'}` | 2초 안에 끝내세요. 안 끝나면 종료시킵니다 |

플러그인 → MoonerADE

| 메시지 | 뜻 |
|---|---|
| `{type:'ready'}` | 준비 끝. 이때부터 터미널 추가가 적용됩니다 |
| `{type:'view', view}` | 설정 화면 내용: `{status:{tone,text}, info:[{key?,label,value,mono,copy}], fields:[{key,label,type,value,placeholder,hint,required?,options}], actions:[{id,label,primary,danger?}], qr:{label,value}, setup:[…], lists:[…]}`. `qr`의 `value`(1000자 이하)는 MoonerADE가 QR 코드로 그립니다. `type`은 `text`(기본), `select`(`options:[{value,label}]` 필요), `switch`, `number`이고 값은 늘 문자열입니다(스위치는 `'true'`/`'false'`). 입력칸은 24개, 버튼은 12개까지입니다. `required`는 입력칸에 `필수`를, `danger`는 버튼을 위험 표시로 그립니다. `info`의 `key`는 설정 단계가 그 줄을 가리킬 때 씁니다. `setup`은 [설정 단계](#설정-단계-setup), `lists`는 아래 |
| `{type:'notify', title, body, chat?, projectId?, level?}` | OS 알림. 제목은 `플러그인: <이름>`이고, `title`(100자)과 `body`(300자)가 본문입니다. 플러그인마다 1분에 10개까지 보여 주고 나머지는 버립니다. 누르면 설정 → 플러그인이 열립니다. `chat`(채팅 또는 터미널 pane의 id, `[\w.:-]` 128자 이하)을 주면 누를 때 그 채팅이 열리고(`projectId`는 어느 프로젝트인지 가려 주는 힌트이며 없어도 됩니다. 그 pane이 없으면 아무것도 열지 않습니다), `level: 'attention'`은 사용자가 직접 해야 할 일입니다: 제목에 ⚠가 붙고 알림이 저절로 사라지지 않으며, 그 채팅이 사이드바에서 붉은 경고로 표시되다가 사용자가 열면 지워집니다. 어느 채팅이 불렀는지는 아래 [호출한 채팅 알아내기](#호출한-채팅-알아내기)를 보세요 |
| `{type:'badge', badge}` / `{type:'badge', badge:null}` | 상태바 표시 `{text, tone}`(24자, 한 줄) / 지움. 실행 중인 동안 항상 보이고(숨길 수 없음), 누르면 설정 → 플러그인이 열립니다. 플러그인이 멈추면 사라집니다 |
| `{type:'storage', value}` | 봉인해 저장할 값(JSON 64 KiB 이하). 다음 `init`의 `storage`로 돌아옵니다 |
| `{type:'confirm', id, message, detail, confirmLabel, altLabel?}` | 네이티브 확인 창. `altLabel`(30자)을 주면 두 번째 선택 버튼이 생깁니다(예: 보기만 허용 / 제어 허용). 기본 버튼은 늘 취소입니다(`init.features`의 `confirm.alt`. 없는 앱은 `altLabel`을 무시하고 버튼 2개만 그립니다) |
| `{type:'terminal', env, mcpArgs, autoApprove}` / `{type:'terminal', enabled:false}` | 새 터미널에 더할 환경 변수와 MCP 인자 / 더하지 않음. `autoApprove`와 `mcpHttp`(MCP 서버를 loopback HTTP로도 내놓는 `{port, token}`)는 내장 플러그인만 쓸 수 있습니다 |
| `{type:'action-result', id, ok, message?, error?}` | `action`에 대한 답 |
| `{type:'log', level, message}` | MoonerADE 로그에 남깁니다 |
| `{type:'workspace', ...}` | 작업공간 세션 요청(아래 [작업공간](#작업공간-workspace)) |
| `{type:'feedback', ...}` / `{type:'feedback/result', ...}` | 피드백 제출 가능 여부와 제출 결과(아래 [피드백](#피드백-feedback)) |

`view.lists`는 사용자가 하나씩 관리하는 것(페어링한 기기, 등록한 키 등)입니다. 번호를 입력칸에 적게 하는 대신 항목마다 버튼을 둡니다.

```js
lists: [{ id: 'phones', title: '페어링한 폰', empty: '아직 없습니다.', items: [
  { id: 'phone-1', label: 'Galaxy', detail: '제어 권한 · 마지막 접속 …', tag: { text: '접속 중', tone: 'warn' },
    actions: [{ id: 'scope-view', label: '보기만으로' }, { id: 'remove-device', label: '해제', danger: true }] }
] }]
```

목록은 4개, 항목은 50개, 항목의 버튼은 4개까지입니다. 항목 `id`는 `[\w.-]{1,64}`이고, 버튼을 누르면 `action`에 `item`으로 옵니다.

### 헤더 패널의 입력과 문서

`init.features`의 `header`, `view.password`, `view.folder`, `view.document`로 지원 여부를 확인합니다. 이전 앱에서 비밀 입력을
일반 텍스트 입력으로 대체하지 마세요. 지원하지 않으면 입력과 실행을 제공하지 말고 앱 업데이트를 안내합니다.

- `fields[].type: 'password'`: 가려진 입력칸입니다. 플러그인이 보낸 `value`는 항상 빈 문자열로 바꾸고, 버튼을 누르면 입력값을
  한 번 전달한 뒤 화면에서 지웁니다. 저장한 비밀을 `view`에 다시 넣지 마세요. 비밀 저장에는 기존 `storage` 봉인을 사용합니다.
- `type: 'folder'`: 경로 입력과 데스크톱 폴더 선택, `type: 'textarea'`: 여러 줄 텍스트 입력입니다.
- `view.formId`(64자 이하): 다른 작업이나 문서로 바뀌어 입력을 초기화해야 할 때 함께 바꿉니다.
- `view.panel`: 헤더 패널에 보여 줄 별도 `view`(같은 모양, `panel` 안의 `panel`은 무시). 있으면 설정 → 플러그인의 상세 화면은 `view`(설정)만,
  헤더 패널은 `view.panel`(작업)만 그립니다. 없으면 패널도 `view`를 그립니다. 설정은 설정 화면에, 매번 쓰는 작업은 패널에 나누세요.
- `view.panels`(`init.features`의 `header.panels`, 8개까지): 헤더 패널을 여러 개로 나눕니다. 항목은 `{id, title, view}`이며 `id`는 `[a-z][a-z0-9-]{0,31}`로
  바뀌지 않는 이름(나중에 배치를 저장할 때 쓰므로 정하면 바꾸지 마세요), `title`은 40자 이하, `view`는 그 패널의 내용(같은 모양, 안의 `panel`·`panels`는 무시)입니다.
  패널이 둘 이상이면 헤더 패널 위에 탭으로 나오고, 하나이거나 없으면 기존과 같습니다(`view.panel`, 없으면 `view`). 같은 `id`는 먼저 온 것만 씁니다.
  패널마다 입력칸 이름(`key`)과 버튼 `id`는 따로 셉니다. 버튼을 누르면 지금 보이는 패널의 입력값이 `action`의 `values`로 옵니다.
  끌어서 배치하기와 배치 저장은 아직 없습니다.
- `view.document: {title, text}`: 헤더 패널에서 표시하는 긴 원문입니다(제목 100자, 본문 65,536자). 코드나 HTML을 실행하지 않는
  일반 텍스트로 그립니다. 한도를 넘으면 일부만 잘라 보여 주지 않고 문서 전체를 거절합니다.

### 콘솔 탭 (`console`, API v2)

`"apiVersion": 2`와 `"console": true`를 선언한 플러그인은 작업 화면에 자기 콘솔 탭을 가질 수 있습니다. 실행 중이면 새 탭 메뉴와
빈 탭 런처에 플러그인 이름이 나오고, 누르면 탭이 열립니다. 사람이 명령을 입력하면 플러그인이 실행하고 출력을 돌려보냅니다.
승인 창에 "콘솔 탭" 권한이 표시됩니다. 예: 비공개 플러그인 저장소의 관리자 셸(`admin-shell`).

- **로컬 서버를 지나지 않습니다.** 요청과 출력은 MoonerADE main 프로세스와 그 창 사이(`ade:plugins:console`, `ade:plugins-console`)로 오갑니다.
  작업공간 세션(`workspace`)은 콘솔을 쓸 수 없고, MCP나 터미널 PATH·환경 변수도 주지 않으므로 AI 에이전트가 쓸 수 있는 길이 아닙니다.
- **원격 화면과 폰**(다른 PC의 창, 폰 앱)은 원격 접속 플러그인을 거쳐 같은 탭을 씁니다(`plugin-core.js` "console tabs on a remote device").
  - 탭 목록: `plugins/list`의 행에 `console: true`와 `icon`이 붙은 플러그인입니다.
  - 출력: 기기가 콘솔 탭을 열면 `console/watch { on: true }`를 보내고, 그동안만 MoonerADE가 콘솔 이벤트를 원격 접속 플러그인에
    `{type:'console/event', event}`로 넘깁니다. 기기에는 `{type:'plugin/console', event}` 메시지로 갑니다. 원격 탭은 다른 곳(PC 창, 다른 기기)에서 시작한 명령도
    보이도록 `run` 요청마다 `{op:'command', run, command}`를 받습니다.
  - 요청: `console/request { plugin, request }`(제어 권한만)를 플러그인이 `{type:'console/request', id, plugin, request}`로 넘기면 MoonerADE가 위 표의
    계약으로 검사해 그 플러그인에 보내고 `{type:'console/result', id, ok, error?}`로 답합니다. 보기 권한 기기는 출력만 봅니다.
  - 확인 창: 마지막 콘솔 요청이 원격 기기에서 왔으면 플러그인의 `confirm`(예: 새 서버를 신뢰하고 저장)을 PC 대화 상자 대신 기기에
    `{op:'confirm', id, message, detail, confirmLabel}`로 보냅니다(제어 권한 기기만). 기기가 `request: {op:'confirm', id, ok}`로 답하면 `confirm-result`가 갑니다.
    2분 안에 답이 없거나 보는 기기가 모두 떠나면 거절로 답합니다. 플러그인 설정의 버튼(`action`)이나 PC 창의 요청 뒤에는 PC에서 묻습니다.
- 탭은 화면 배치에 `{ kind: 'console', plugin: '<id>' }`로 저장되어 다시 열면 돌아옵니다. 지난 출력은 저장하지 않습니다.
  탭을 닫으면 그 탭이 시작한 명령에 `TERM`을 보냅니다.
- 화면은 출력을 일반 텍스트로 그립니다(ANSI 제거). 명령마다 1 MiB(넘으면 오래된 앞부분부터 버립니다), 탭마다 최근 200개까지 보관합니다.
- 명령은 시작 전에 무엇을 기다리는지(`phase`), 끝나면 성공·실패와 걸린 시간을 보여 줍니다. 탭 머리에는 서버와의 연결(`link`)이 나옵니다.

MoonerADE → 플러그인

| 메시지 | 뜻 |
|---|---|
| `{type:'console', op:'run', run, command}` | 명령 실행. `run`은 탭이 정하는 `[A-Za-z0-9_-]{1,64}`, `command`는 64 KiB 이하 |
| `{type:'console', op:'signal', run, signal}` | `INT`(중지 버튼, 실행 중 Ctrl+C), `TERM`(탭 닫기), `KILL` |
| `{type:'console', op:'password', run, value?, save?}` | `prompt`에 대한 답. `value`가 없으면 플러그인이 저장한 값을 씁니다. `save`는 `value`가 있을 때만 옵니다(1024자, 줄바꿈 없음) |
| `{type:'console', op:'warm'}` | 탭이 열릴 때 보냅니다. 첫 명령 전에 서버와 연결해 두라는 뜻이며, 명령을 실행하지는 않습니다. 플러그인은 `link`로 답합니다. `run`이 없습니다 |
| `{type:'console', op:'focus', id, on}` | 이 화면을 보고 있는지. `id`는 탭이 정하는 `[A-Za-z0-9_-]{1,64}`이고 `on`은 포커스 여부입니다. 플러그인이 조용한 터미널을 멈추고, 다시 보면 잇는 데 씁니다 |

플러그인 → MoonerADE

| 메시지 | 뜻 |
|---|---|
| `{type:'console', run, op:'started'}` | 시작됨 |
| `{type:'console', run, op:'out', fd, data}` | 출력. `fd`는 1(stdout) 또는 2(stderr, 실패한 명령에서는 빨갛게 표시). `data`는 UTF-8 텍스트이며 64 KiB에서 자릅니다 |
| `{type:'console', run, op:'phase', phase}` | 시작 전에 기다리는 것: `confirm`(MoonerADE 확인 창), `connect`(서버 연결). 시작하면 `started`가 옵니다 |
| `{type:'console', run, op:'prompt', saved?, retry?}` | 비밀번호를 기다립니다. 탭에 가려진 입력칸이 뜨고, 사람이 누를 때만 `password`를 보냅니다. `saved`는 플러그인이 쓸 수 있는 저장한 값이 있다는 뜻이라 탭이 한 번 눌러 입력하는 버튼을 보입니다. `retry`(`wrong`, `saved-wrong`)는 앞서 보낸 값을 서버가 거부했다는 뜻이며, 거부된 저장 값은 플러그인이 지웁니다 |
| `{type:'console', op:'link', state, who?, text?, until?}` | 서버와의 연결(`run` 없음). `state`는 `connecting`, `ready`, `down`, `off`(설정 전), `who`는 접속한 계정, `text`는 끊긴 이유, `until`은 잠금 해제가 풀리는 시각(ms)입니다. 탭 머리의 연결 표시에 쓰입니다 |
| `{type:'console', run, op:'exit', code, signal, timedOut, durationMs}` | 끝. 탭에 종료 코드, 신호, 시간 초과와 걸린 시간을 보여 줍니다 |
| `{type:'console', run, op:'error', message}` | 실행하지 못함(500자) |

모양이 다른 메시지와 `console`을 선언하지 않은 플러그인의 메시지는 버립니다.

#### 터미널 모드 (`console.pty`)

`init.features`에 `console.pty`가 있고, 플러그인이 `link`에 `pty: true`를 보내면(서버가 의사 터미널을 열 수 있다는 뜻) 탭은 명령 목록 대신
xterm 터미널을 그립니다. 글꼴, 색, 커서 같은 설정은 앱의 터미널과 같습니다. 서버가 이전 데몬이어서 `pty`가 없으면 탭은 명령 모드로 돌아갑니다.
터미널 모드는 사람이 누른 키만 플러그인에 보냅니다. 명령 모드와 같이 로컬 서버를 지나지 않고, AI 에이전트에게 길을 주지 않습니다.

| 방향 | 메시지 |
|---|---|
| MoonerADE → 플러그인 | `{type:'console', op:'pty', run, cols, rows}`: 터미널을 엽니다. `run`은 탭이 정하고, 크기는 1~500입니다 |
| | `{type:'console', op:'input', run, data}`: 탭에서 사람이 입력한 키(UTF-8 텍스트, 64 KiB 이하). Ctrl-C는 `\x03`이라 `signal`이 필요 없습니다 |
| | `{type:'console', op:'resize', run, cols, rows}`: 탭 크기가 바뀌었습니다 |
| | `{type:'console', op:'attach', run, since?}`: 연결이 끊겼던 기기가 열어 둔 터미널로 돌아왔습니다. `since`는 그 기기가 이미 받은 출력의 글자 수(처음부터 센 값)입니다. 이 요청을 모르는 플러그인은 무시해도 됩니다 |
| | `password`(`value` 없이): `prompt`의 버튼을 눌렀습니다. 플러그인이 저장한 값을 터미널에 입력합니다 |
| | `signal`(`TERM`)은 탭을 닫을 때 쏩니다 |
| 플러그인 → MoonerADE | 명령 모드와 같은 `phase`, `started`, `out`(`fd`는 항상 1, 서버가 stderr를 합칩니다), `exit`, `error`, `link` |
| | `prompt`: 터미널이 비밀번호를 기다립니다. `saved: true`면 탭이 저장된 비밀번호를 입력하는 버튼을 보이고, `retry`가 있으면 저장된 값이 거부됐다고 알립니다. 값은 탭에 보내지 않습니다 |
| | `{type:'console', run, op:'replay', offset, append, data}`: `attach`에 대한 답. `data`는 `offset`번째 글자부터의 출력입니다. `append`가 거짓이면 화면을 비우고 다시 그립니다. 여러 개로 나눠 보낼 수 있고, 새 출력보다 먼저 모두 보냅니다. 모르는 `run`에는 `error`로 답합니다 |

플러그인이 터미널을 잠그면, 잠긴 동안 온 `input`은 쌓아 두지 말고 버립니다. 잠그지 않고, 화면이 포커스가 아니고 출력도 없을 때 세션을 끊을 수도 있습니다. 그때 `exit`의 `signal`을 `IDLE`로 보내면 탭은 그 화면이 다시 포커스될 때 새 터미널을 엽니다.

### 채팅 명령 (`slashCommands`, API v3)

`"apiVersion": 3`인 플러그인은 채팅의 `/` 메뉴에 명령을 더할 수 있습니다(8개까지). 사람이 `/이름 나머지 글`을 보내면 채팅에는 입력한 그대로 남고,
에이전트에게는 플러그인이 정한 지시문이 갑니다. 지시문의 `$ARGUMENTS`는 나머지 글로 바뀌고, `$ARGUMENTS`가 없으면 나머지 글이 지시문 끝에 붙습니다.

```json
"slashCommands": [{ "name": "plugin-maker", "description": "플러그인 만들기", "hint": "[만들 플러그인 설명]", "prompt": "commands/plugin-maker.md" }]
```

- `name`은 `[a-z][a-z0-9-]{1,31}`, `description` 200자, `hint` 60자, `prompt`는 플러그인 폴더 안 `.md` 파일(16 KiB 이하)입니다. 파일은 승인한 내용(SHA-256)에 포함됩니다.
- 플러그인이 실행 중일 때만 메뉴에 나옵니다. 에이전트에게 같은 이름의 명령이 있으면 그 명령이 이름을 갖고, 플러그인 명령은 `<플러그인 id>:<이름>`으로 나옵니다.
- 지시문은 로컬 서버가 `chat/send`에서 바꿔 넣으므로 PC 창, 원격 화면, 폰 모두 같습니다. 승인 확인 창과 업데이트 검토에 명령 이름이 나옵니다.

### 피드백 제안 (`feedback/propose`, API v3)

`workspace` 권한이 있는 v3 플러그인은 MoonerADE에 대한 피드백을 제안할 수 있습니다: `{type:'workspace', op:'api', action:'feedback/propose', input:{title, body, types?}}`.

- MoonerADE가 네이티브 확인 창(제목 `플러그인: <이름>`, 피드백 제목과 본문 앞부분, **제출**/취소)을 띄웁니다. **제출**을 누를 때만 사람이 확인한 피드백으로 피드백 요청에 남기고 보냅니다.
- 취소하면 `CANCELLED` 오류로 답합니다. 보내지 못하면 오류로 답하고 피드백은 피드백 요청에 남습니다. 답은 사람이 고를 때까지 오지 않습니다.
- 확인 창은 앱이 직접 띄우고 로컬 서버는 앱이 확인했다고 표시한 요청만 받으므로, 플러그인이 확인을 건너뛸 수 없습니다.

### 스케줄러 (API v4)

`workspace` 권한이 있는 v4 플러그인은 사용자의 [스케줄러](SCHEDULER.md) 워크플로를 읽고 실행할 수 있습니다. 만들기, 고치기, 지우기, 스케줄, 버튼, 이슈 DB는 사용자의 것이라 쓰지 못합니다.

스케줄러가 저장하고 실행하는 것은 이제 워크플로뿐이지만, 이 계약은 처음 낸 이름을 그대로 씁니다. 아래의 Command는 워크플로이고(`kind`는 늘 `workflow`), `commandId`는 워크플로 id입니다.

| 요청 | 입력 | 결과 |
| --- | --- | --- |
| `sched/list` | — | `{ commands, summary }`. Command는 `id`, `name`, `kind`, `scope`, `description`, `icon`, `color`만(스크립트, 폴더, 환경 변수, 프롬프트는 빠짐). `summary[id]`는 `{ running, last, cooldownUntil }` |
| `sched/run` | `id`, `note?` | 시작한 실행. 실행 기록의 계기는 "플러그인" |
| `sched/stop` | `id`, `runId?` | `{ stopped }` |
| `sched/runs` | `id`, `limit?` | `{ runs }` 최신 순 |
| `sched/instances` | `id` | `{ instances }` 셸 노드가 켜 둔 프로세스 |
| `sched/run-log` | `id`, `runId` | `{ run, output }` |

- 이벤트 `{ type: 'sched/changed', commandId, removed? }`가 워크플로가 바뀌거나 실행이 시작되고 끝날 때 옵니다. 실행 결과 알림의 내용은 오지 않습니다.
- 쿨다운과 연속 실행 규칙은 버튼과 같습니다. 막히면 오류로 답합니다.

### 오케스트레이션 화면 (`ui.orchestration`, API v5)

오케스트레이션 화면의 보기 전환("스페이스 | 목록")에 플러그인의 보기를 하나 더합니다(예: 캐릭터 무대 `orch-stage`). PC와 다른 PC의 원격 창에서 보이고, 폰은 목록만 씁니다.
플러그인을 설치한 뒤 처음 한 번은 이 보기로 열리고, 그 뒤로는 마지막에 고른 보기를 기억합니다.

```json
{ "id": "orch-stage", "name": "무대", "version": "0.1.0", "apiVersion": 5, "ui": { "orchestration": { "entry": "ui/stage.js", "name": "무대" } } }
```

- `entry`는 하위 폴더 안의 `.js` 파일입니다. 그 폴더의 `.js`, `.css`, `.json`, `.svg`, `.png`(링크 제외, 400개, 16 MiB 이하)가 화면 파일입니다. 다른 파일과 폴더 밖은 넘기지 않습니다.
  `name`은 보기 전환에 나오는 이름(20자 이하)입니다.
- 승인되고 켜진 동안만 보입니다. 화면만 있는 플러그인은 프로세스를 띄우지 않고 설정에서 `켜짐`으로 보입니다. 승인 확인 창에는 "오케스트레이션 화면에 보기를 더합니다"가 나옵니다.
- 창이 `plugins/ui-files`로 파일을 받아 `/orch-stage-frame.html`(쿠키 없음, CSP: `default-src 'none'`, 인라인 스크립트·스타일과 `data:` 그림만, `connect-src 'none'`, `sandbox allow-scripts`)에 넘깁니다.
  CSS를 먼저 넣고, 스크립트는 이름 순으로 실행하되 `entry`를 마지막에 실행합니다.
- 프레임 안의 `window.ade`([다리](../apps/local-server/src/orch-stage-frame.js), 버전 `ade.bridge` = 1):

| | 내용 |
| --- | --- |
| `ade.on('board', fn)` | 오케스트레이터(`name`, `agent`, `family`, `status`, `label`, `effort`), 러너(`id`, `name`, `agent`, `family`, `state`, `parked`, `task {id,title}`, `steps {done,total}`, `line`, `ask`, `cost`, `topic`, `label`(사람이 읽는 모델 이름), `effort`, `since`(시작 시각), `lastAt`, `turns`, `project`(폴더 이름만), `subagents`), 러너 없는 확인 필요 `asks`, `tasks`(열린 작업과 지난 하루에 끝난 작업, 최근 순, 이전 버전은 최대 24개. `id`, `title`, `state` `active`·`waiting`·`need`·`done`·`failed`, `steps`, `runner`, `at`), `log`(최근 결과와 결정 최대 8개: `at`, `kind` `result`·`decision`, `text`, `who`), `counts {running,need,queued,max,done}`(`done`: 지난 하루에 끝난 작업), `cost`. 새 칸은 이전 ADE에서 오지 않을 수 있으니 없을 때도 그려야 합니다. `state`는 스페이스와 같은 말입니다: `need`(결정), `fresh`(새 결과), `stop`(멈춤), `run`(진행 중), `wait`(대기), `done`(끝남), `idle` |
| `ade.on('events', fn)` | 보드 사이에 일어난 일: `assign`(러너가 작업을 맡음), `result`(결과를 돌려줌), `leave`(러너가 끝나고 사라짐). 처음 받은 보드에는 없습니다 |
| `ade.on('stream', fn)` | 오케스트레이터의 답(`mine`, `answer`, `done`, `phase`, `opacity`, `where`) 또는 `null`. 사라지는 규칙(본 뒤 5초, 3초에 걸쳐 흐려짐)은 ADE가 계산해 `opacity`로 보냅니다. 무대에서는 입력창 위 대화 줄 대신 무대가 이것을 그립니다 |
| `ade.on('focus', fn)` | ADE 쪽에서 상세 창이 열린 러너 `{id, cover}`(`cover`: 그 창이 가린 무대 오른쪽 폭, px), 닫히면 `null`. 무대는 이것에 맞춰 보이는 쪽에서 확대하거나 확대를 풉니다 |
| `ade.on('inset', fn)` | 무대 아래쪽에서 ADE의 입력창이 덮는 높이 `{bottom}`(px). 무대는 입력창 밑까지 그려지므로(색 띠가 생기지 않게), 사람과 책상은 이 높이 위에 둡니다 |
| `ade.on('theme' \| 'visible', fn)` | 테마 변수(앱 변수, `--model-<계열>`, `--effort-<수준>`, `--brand-<에이전트>`), 화면이 앞에 있는지 |
| `ade.focus(kind, id)`, `ade.open(kind, id)` | `runner`(러너 대화 서랍), `task`(작업 서랍), `orchestrator`·`conversation`(대화 전체). 답하기와 승인은 ADE의 서랍에서만 합니다 |
| `ade.asset(path)` | 화면 폴더의 그림(`data:` URL), `.json`(읽은 값), 글 |

- 무대 안의 클릭·키 입력은 ADE에 "봄"으로 전해져, 답이 사라지기 시작하는 조건이 됩니다.
- 파일을 넘겨받고 8초 안에 `ready`를 보내지 않거나 다리 버전이 다르면 ADE는 스페이스로 돌아가고 한 줄로 알립니다.

### 플러그인 페이지와 스케줄러 데이터 (`ui.page`, `scheduler`, API v6)

스케줄러는 워크플로를 돌리고 데이터를 저장합니다. 흐름에 맞는 화면은 플러그인이 그립니다. 플러그인은 스케줄러 사이드바의 **화면** 아래에 자기 페이지를 더하고, `plugin.json`에 선언한 DB와 워크플로만 읽고 쓰고 실행합니다.
개발 폴더(아래 "개발 폴더")로 두면 파일을 저장할 때마다 바로 다시 그려집니다.

```json
{
  "id": "my-flow", "name": "내 일감", "version": "0.1.0", "apiVersion": 6,
  "main": "host.js",
  "ui": { "page": { "entry": "ui/page.js", "name": "내 일감" } },
  "scheduler": { "dbs": ["할 일", "업무 일감"], "workflows": ["초안 만들기", "이대로 진행"] }
}
```

- `ui.page`: `entry`와 `name`은 `ui.orchestration`과 같은 규칙입니다(하위 폴더의 `.js`, 그 폴더의 파일만 넘김, 이름 20자 이하). `main`이 없어도 됩니다(페이지만 있는 플러그인).
- `scheduler`: 쓰는 DB와 워크플로를 id나 이름으로 적습니다(각 32개까지). 승인 확인 창에 그대로 나옵니다. 선언 밖은 `FORBIDDEN`으로 거절합니다.
  아직 없는 DB 이름이면 플러그인이 `sched/db/create`로 그 이름의 DB를 한 번 만들 수 있습니다. 워크플로는 사람이 만듭니다.
- 요청에서도 DB와 워크플로를 선언한 이름으로 부를 수 있습니다(ADE가 id로 바꿉니다).
- `scheduler`만 있고 `workspace`가 없는 플러그인도 세션을 열 수 있지만, 그 세션은 `sched/*`만 씁니다.

**페이지** (`/plugin-page-frame.html`, 다리 버전 `ade.bridge` = 1): 오케스트레이션 화면과 같은 격리 창입니다(네트워크, 쿠키, 저장소 없음). 기본 모양은 채팅의 인터랙티브 UI와 같아, `card`, `row`, `stack`, `badge`, `muted`, `ok`/`warn`/`err`, `button.primary`, 표와 입력 칸이 ADE처럼 보입니다.

| | 내용 |
| --- | --- |
| `ade.sched(action, input)` | 아래 스케줄러 요청. Promise로 답하고, 실패하면 `error.code`(`FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `CANCELLED` 등)를 가진 오류로 거절합니다 |
| `ade.run(workflow, input?, { wait?, issue?, note? })` | `sched/run`의 줄임. `wait`(초)를 주면 끝날 때까지 기다려 `{ run, ended, output }`으로 답합니다(`output.text`: 출력 요약) |
| `ade.send(data)` | 플러그인 프로세스에 보냅니다(`{ type: 'page', op: 'message', data }`로 받음). 256 KiB 이하 |
| `ade.on('message', fn)` | 플러그인 프로세스가 `{ type: 'page', data }`로 보낸 것. 열린 페이지 모두가 받습니다 |
| `ade.on('changed', fn)` | 선언한 DB나 워크플로가 바뀜 `{ db?, issueId?, workflowId?, removed? }` |
| `ade.on('theme' \| 'visible', fn)` | 테마 변수, 페이지가 앞에 있는지 |
| `ade.open('db' \| 'workflow', id)` | 스케줄러의 그 DB나 워크플로 화면으로 갑니다 |
| `ade.open('link', url)` | `http(s)`, `mailto:`, `msteams:` 주소를 ADE의 다른 링크처럼 엽니다(이슈 출처 같은 것) |
| `ade.copy(text)` | 글을 클립보드에 넣습니다. 프레임은 클립보드를 직접 쓸 수 없습니다 |
| `ade.asset(path)` | 페이지 폴더의 그림, `.json`, 글 |

**스케줄러 요청** (페이지의 `ade.sched`, 프로세스의 `workspace` `api`). v4의 `sched/list|run|stop|runs|instances|run-log`에 더해:

| 요청 | 입력 | 뜻 |
| --- | --- | --- |
| `sched/run` | `id`, `input?`, `issue? {db,id}`, `wait?`, `note?` | `input`(JSON 객체, 32 KB 이하)은 워크플로가 `${input.<키>}`로, 셸 노드가 `ADE_INPUT`으로 읽습니다 |
| `sched/wait` | `id`, `runId`, `wait` | 실행이 끝나길 기다림 |
| `sched/db/list`, `sched/db/get` | `id` | 선언한 DB만 |
| `sched/db/create` | `db { name, template?, kind?, fields? }` | 선언한 이름, 아직 없는 DB만. `template: 'table'`은 필드만 있는 표(collection) |
| `sched/issue/find\|get\|save\|remove\|note` | [SCHEDULER.md](SCHEDULER.md#요청-sched) | 레코드(이슈) 읽기와 쓰기 |
| `sched/issue/move\|answer\|tell\|check` | | 사람의 조작으로 남습니다(기록의 `by`는 `plugin:<id>`). AI는 이 이동을 확인해야 다시 상태를 바꿉니다. 상태를 묻는 질문은 `answer`에 그 질문의 `askId`를 함께 보냅니다. `check`는 AI 결과의 할 일 체크(`at`은 결과의 `at`, `index`, `checked`) |
| `sched/draft/get\|save\|edit\|revert\|fill\|sent` | | 초안. 고친 것은 사람의 수정으로 남습니다 |
| `sched/draft/exec` | `db`, `issue`, `id`, `reviewed { body, target }` | 초안 보내기. ADE가 대상과 본문을 자기 확인 창에 먼저 보이고, **보내기**를 눌러야 실행합니다. `reviewed`가 지금 초안과 다르면 `CONFLICT`. 메일은 보내지 않습니다 |

- 워크플로 고치기, DB 설정 바꾸기, 이슈 결과 쓰기, AI에게 Jira 쓰기 허락은 열지 않습니다.

**진입점** (API v6)

| | 내용 |
| --- | --- |
| 명령 팔레트 | 프로세스가 `{ type: 'commands', commands: [{ id, label }] }`를 보내면(20개까지, `id`는 `[a-z][a-z0-9-]{0,31}`) 실행 중인 동안 팔레트에 나옵니다. 고르면 보기의 버튼과 같은 `{ type: 'action', id, action: <명령 id> }`를 받고 `action-result`로 답합니다. 페이지가 있는 플러그인은 팔레트에 "화면 열기: <이름>"도 나옵니다 |
| 폰 알림 | `notify`에 `push: true`를 더하면 원격 접속 플러그인을 거쳐 폰에도 갑니다(스케줄러 알림과 같은 길, 조용한 시간 규칙이 적용됨). 분당 한도는 `notify`와 같습니다 |
| 도구 확인 | 설정의 플러그인 페이지에서 사용자가 "에이전트가 이 도구를 쓸 때 묻지 않기"를 켜면, 에이전트가 그 플러그인의 MCP 도구를 확인 없이 씁니다. 플러그인이 스스로 켤 수는 없습니다. MoonerADE Hub나 `Mooner510/mooner-ade-plugins`에서 받은 플러그인은 처음부터 켜져 있고(받은 곳은 설치할 때 승인 기록의 `from`에 남깁니다), 끄면 그 선택이 남습니다 |
- 페이지는 PC 창과 원격 창, 폰에서 같게 보입니다([원격에서](#원격에서-플러그인-쓰기)).

### 플러그인 패널 (`ui.panels`, API v7)

플러그인이 직접 그리는 화면을 작업 화면의 탭이나 분할 칸으로 엽니다. 채팅, 터미널, 편집기와 같은 자리이므로 나란히 두고, 머리줄을 끌어 옮기고, 크기를 바꾸고, 최대화할 수 있습니다. 배치는 프로젝트마다 저장됩니다.

```json
{
  "id": "my-desk", "name": "작업판", "version": "0.1.0", "apiVersion": 7,
  "main": "host.js",
  "ui": { "panels": [
    { "id": "projects", "name": "프로젝트", "entry": "ui/projects.js" },
    { "id": "request", "name": "요청", "entry": "ui/request.js" }
  ] },
  "read": ["projects", "chats"]
}
```

- 패널은 8개까지입니다. `id`는 `[a-z][a-z0-9-]{0,31}`이고 저장된 배치가 이 이름으로 패널을 찾으므로 버전이 올라가도 바꾸지 않습니다. `name`은 20자 이하, `entry`는 `ui.page`와 같은 규칙입니다. `main`이 없어도 됩니다.
- 여는 곳: 새 탭 메뉴와 빈 탭의 목록, 명령 팔레트의 "패널 열기: <이름>"(지금 칸의 오른쪽에 엶). 같은 패널은 프로젝트마다 하나이고, 다시 열면 열려 있는 것으로 갑니다.
- 패널에는 `entry`가 있는 폴더의 파일을 넘깁니다. 그 폴더의 `.js`는 이름순으로 모두 실행하고 `entry`를 마지막에 실행하지만, **같은 플러그인의 다른 화면의 `entry`는 넘기지 않습니다**. 함께 쓰는 코드는 같은 폴더에 다른 이름으로 둡니다. 패널 둘이 같은 `entry`를 쓰고 `ade.panel`로 나눠도 됩니다.
- 격리 창과 `ade` 함수는 [플러그인 페이지](#플러그인-페이지와-스케줄러-데이터-uipage-scheduler-api-v6)와 같고, 아래를 더합니다.

| | 내용 |
| --- | --- |
| `ade.panel`, `ade.projectId` | 이 패널의 `id`, 이 작업 화면의 프로젝트 id(페이지에서는 둘 다 `null`) |
| `ade.setState(value)`, `ade.state` | 패널이 보관할 JSON(64 KiB 이하). 프로젝트마다 따로 저장합니다 |
| `ade.read('projects')` | 최근 프로젝트와 열린 프로젝트 `{ id, name, root, open, pinned, openedAt }`의 목록 |
| `ade.read('chats')` | 열린 채팅 `{ id, projectId, title, agent, status, cwd }`의 목록. `status`는 `idle`, `working`, `attention`(답이나 승인을 기다림), `closed`. 오케스트레이터와 러너의 채팅은 빠집니다 |
| `ade.on('changed', fn)` | 위 목록이 바뀌면 `{ read: 'projects' \| 'chats' }`(1초에 두 번까지). 다시 `ade.read`로 읽습니다 |
| `ade.open('chat', id)`, `ade.open('project', id)` | 그 채팅의 탭이나 그 프로젝트로 갑니다(닫힌 프로젝트는 엽니다). 사람이 패널을 쓰고 있을 때만 됩니다 |

- `read`에 적은 목록만 읽을 수 있고 승인 창에 나옵니다. 적지 않은 것은 `FORBIDDEN`입니다. **대화 내용은 주지 않습니다.** 채팅을 만들거나 메시지를 보내는 일은 `ade.send`로 플러그인 프로세스에 맡기고, 프로세스가 `workspace` 권한으로 합니다.
- **칸을 옮기거나 최대화하면 패널이 처음부터 다시 로드됩니다**(브라우저가 옮겨진 프레임을 새로 읽습니다). 쓰던 글, 고른 항목, 스크롤 위치처럼 남아야 하는 것은 바뀔 때마다 `ade.setState`로 맡기고, 시작할 때 `ade.state`로 그립니다. 앱을 다시 켰을 때도 같은 값을 받습니다. 탭을 바꿔 가려진 동안에는 그대로 살아 있습니다.
- 플러그인 프로세스와의 메시지: 패널의 `ade.send(data)`는 `{ type: 'page', op: 'message', panel, projectId, data }`로 옵니다. 프로세스가 `{ type: 'page', panel, data }`를 보내면 그 패널만, `panel`이 없으면 열린 페이지와 패널이 모두 받습니다. 여러 프로젝트에 같은 패널이 열려 있으면 모두 받으므로, 가려야 하면 `data`에 프로젝트 id를 넣습니다.
- 패널 안에서도 탭과 칸 이동, 프로젝트 이동, 명령 팔레트 단축키는 동작합니다. 닫기와 분할 같은 나머지 앱 단축키는 넘기지 않습니다(플러그인 코드가 키를 흉내 낼 수 있기 때문입니다).
- 플러그인을 끄거나 지워도 칸은 남아 안내를 보여 주고, 다시 켜면 돌아옵니다. 원격 창과 폰에서도 같은 패널이 열립니다([원격에서](#원격에서-플러그인-쓰기)).

### 플러그인 카드 (`ui.cards`, API v8)

에이전트가 **이 플러그인의 MCP 도구**를 실행하는 동안, 채팅에 도구 한 줄 대신 플러그인이 그린 카드를 보여 줍니다. 사람의 확인을 기다리는 도구에 씁니다.

```json
{ "apiVersion": 8, "main": "host.js", "mcp": { "name": "my_server", "script": "mcp.js" },
  "ui": { "cards": [{ "id": "run", "tool": "handoff_wait", "name": "서버에서 실행", "entry": "ui/run.js" }] } }
```

- 카드는 8개까지, 도구 하나에 하나입니다. `mcp`와 `main`이 있어야 하고 `id`는 패널과 겹칠 수 없습니다. 나머지 규칙과 격리 창은 [패널](#플러그인-패널-uipanels-api-v7)과 같습니다.
- `ade.card.input`이 도구의 입력입니다. 높이는 내용에 맞춰집니다(900px까지). 도구가 끝나거나 플러그인이 꺼져 있으면 보통의 도구 줄이 나옵니다.
- `ade.send(data)`는 `{ type: 'page', op: 'message', panel: <카드 id>, projectId, data }`로 오고, 프로세스는 `{ type: 'page', panel: <카드 id>, data }`로 답합니다. 같은 카드가 여러 곳에 떠 있으면 모두 받으므로 `data`에 대상을 넣습니다.
- **누른 것만으로 위험한 일을 하지 마세요.** 프로세스가 `confirm`으로 한 번 더 물으면 누른 기기(이 PC 또는 폰)에 확인 창이 뜨고, 카드의 코드는 거기에 답할 수 없습니다.

### 사용자를 기다리는 도구 (`mcp.waits`, API v8)

플러그인의 MCP 도구가 **사람이 무언가 할 때까지 기다린다면** 선언합니다. 그 도구가 도는 동안 채팅은 질문이 있을 때처럼 "응답 필요"로 표시되고 알림이 갑니다. MoonerADE는 어떤 도구도 이름으로 알지 못하며, 선언한 것만 이렇게 다룹니다.

```json
"mcp": { "name": "my_server", "script": "mcp.js",
  "waits": [{ "tool": "run_wait", "label": "실행을 기다리는 중", "by": "name", "done": "--- 출력의 끝 ---", "expired": ["시작되지 않았습니다"] }] }
```

| 항목 | 뜻 |
| --- | --- |
| `tool` | 이 플러그인의 MCP 도구. 8개까지 |
| `label` | 기다리는 동안 채팅 아래에 보일 말(30자까지, 줄임표는 붙여 줍니다) |
| `by` | 무엇을 기다리는지 담은 입력 이름. 값이 같은 호출은 하나의 요청으로 묶입니다. 없으면 도구의 모든 호출이 하나입니다 |
| `done` | 기다리던 일이 끝났을 때(성공이든 실패든) 답에 들어가는 글. `expired`보다 먼저 봅니다 |
| `expired` | 끝나지 않은 채 시간이 다 됐을 때 답에 들어가는 글. 8개까지. `done` 없이 실패한 호출도 시간이 다 된 것으로 봅니다 |

- `done`과 `expired`는 정규식이 아니라 그대로 찾는 글입니다. 시간이 다 된 뒤 에이전트가 다시 기다리거나 같은 서버의 다른 도구만 쓰면 표시가 이어지고, 다른 일을 시작하면 사라집니다.
- 카드(`ui.cards`)와 따로 쓸 수 있습니다. 카드가 없으면 보통의 도구 줄이 과정에 접히지 않고 보입니다.

### 앱의 일을 맡는 권한 (`host`, API v8)

보통의 플러그인이 닿지 못하는 앱의 일을 맡을 때 선언합니다. **본체는 플러그인의 이름을 보지 않습니다.** 선언하고 사용자가 승인한 플러그인이면 누구든 쓸 수 있습니다.

```json
{ "apiVersion": 8, "main": "host.js", "workspace": true, "host": ["devices", "clipboard"] }
```

| 값 | 할 수 있는 일 |
| --- | --- |
| `devices` | 작업공간 세션이 사람의 기기(폰, 다른 PC)로 다뤄집니다. 이 창에서처럼 프로젝트, 채팅, 스케줄러, 설정, 플러그인 관리까지 씁니다. `workspace`가 있어야 합니다 |
| `clipboard` | `clipboard`, `clipboard/send`, `clipboard/stage`로 PC의 클립보드를 주고받습니다. 연결된 기기는 설정 화면의 목록 `phones`에서 태그가 `접속 중`인 항목으로 읽습니다 |
| `peers` | `bus/*`, `circle/*`, `sibling/*`로 내 PC끼리 에이전트 메시지와 연결을 주고받습니다. 이 PC의 등록 id는 `storage`의 `hostId`에 둡니다 |
| `console` | `console/watch`, `console/request`로 다른 플러그인의 콘솔 탭을 기기에 전달합니다 |
| `self-update` | 기기에서 이 플러그인을 업데이트할 수 있습니다. 새 버전이 `remote/online`을 제때 보내지 않으면 이전 버전으로 돌아갑니다 |

- 승인 창에 하나씩 적힙니다. 업데이트가 새로 요청하면 다시 확인을 받고, 개발 폴더도 권한이 늘면 다시 승인받습니다.
- 권한마다 한 번에 플러그인 하나만 가집니다. 먼저 승인한 플러그인이 쓰고 있으면 나중 것은 시작하지 않고 이유를 보여 줍니다.
- `devices` 세션이 주고받는 형식은 플러그인의 API 버전과 상관없이 v1의 것입니다. 이미 나가 있는 폰과 PC가 그대로 읽어야 하기 때문입니다.
- 플러그인에 넘기지 않는 것: 확인 창, 승인, 비밀 값 봉인. 넘기면 플러그인이 스스로 승인할 수 있습니다.
- v8 이전의 원격 접속 플러그인은 선언할 수 없어 `apps/desktop/src/legacy-grants.js`가 대신 줍니다. 본체에서 외부 플러그인의 이름이 나오는 곳은 여기뿐이며 `tests/plugin-independence.test.mjs`가 지킵니다.

### 원격에서 플러그인 쓰기

원격 접속으로 연 창(다른 PC, 폰)도 PC와 같은 플러그인 화면을 씁니다(`apps/desktop/src/plugin-remote.js`, `apps/web/src/plugins-remote.tsx`).

- 제어 권한 기기: `plugins/state`가 PC 창과 같은 상태를, `plugins/manage { op, args }`가 PC 창과 같은 동작(켜기와 끄기, 승인, 설치와 업데이트, 플러그인 설정, 도구, 마켓, Hub 로그인, 개발 폴더)을 줍니다. 두 요청은 `mooner-remote`만 할 수 있습니다. 다른 플러그인이 쓰면 스스로를 승인할 수 있기 때문입니다.
- 확인 창은 **요청한 기기**에 뜹니다(`plugins/state`의 `asks`, 답은 `op: 'answer'`). 2분 안에 답이 없거나 연결이 끊기면 취소입니다. 원격에서 누른 버튼 때문에 플러그인이 띄우는 `confirm`도 10분 동안 그 기기로 갑니다. 그 뒤와 PC 창에서 누른 것은 PC 대화 상자입니다.
- 20초 넘게 걸리는 일은 `{ job }`으로 답하고 기기가 `op: 'job'`으로 이어 기다립니다. zip은 `op: 'upload'` 조각으로 보낸 뒤 `op: 'installZip'`으로 설치합니다.
- 상태가 바뀌면 내용 없는 `plugins/changed` 이벤트를 보내고(1초에 한 번까지, 확인 창은 바로) 기기가 다시 읽습니다. 아이콘, 변경 내역, 도구 목록, 마켓 목록은 해시로 나눠 기기에 없는 것만 보냅니다.
- Hub 로그인은 기기의 브라우저에서 코드를 입력하는 방식으로 합니다(PC의 loopback 주소로 돌아올 수 없음).
- 페이지(`ui.page`)와 패널(`ui.panels`)은 같은 격리 프레임으로 원격에서도 뜹니다. 요청은 `mooner-remote` 세션만 받고, 보기 권한 기기는 화면만 봅니다.
- **예외는 원격 접속 플러그인 자신입니다.** 상태만 보이고 바꾸는 요청은 `REMOTE_SELF`로 거부합니다. 이 연결이 그 플러그인으로 이어져 있기 때문입니다. "설치한 플러그인 실행"을 끄는 것도 같습니다.
- 보기 권한 기기와 옛 원격 접속 플러그인은 `plugins/list { detail: true }`로 읽기 전용 화면을 봅니다(설정 내용, 폴더, 환경 변수 이름 없음).

### 작업공간 (`workspace`)

`plugin.json`에 `"workspace": true`가 있는 플러그인은 세션을 열어 MoonerADE 화면과 같은 방식으로 프로젝트와 터미널을 쓸 수
있습니다. 세션은 선언한 API 버전에서 제공하는 프로젝트 상태·터미널 출력·채팅 이벤트를 받습니다.

플러그인 → MoonerADE

| 메시지 | 뜻 |
|---|---|
| `{type:'workspace', op:'open', session, quiet?, lazyOutput?}` | 세션을 엽니다. `session`은 `[A-Za-z0-9_-]{1,64}`로 플러그인이 정합니다. `quiet: true`는 사람이 기다리지 않는 플러그인 자신의 세션(예: 알림을 보내려고 에이전트 상태만 지켜보기)이라 자동 업데이트의 "작업 중"에 세지 않습니다(`init.features`의 `workspace.quiet`). `lazyOutput: true`는 느린 링크로 화면을 띄우는 세션(폰, 다른 PC)이라 데이터 절약을 쓸 수 있게 합니다. 페이지가 `session/lazy`로 켜면 화면에 없는 채팅과 터미널은 상태만, 도구 입력과 결과, 지난 턴은 열거나 스크롤할 때 받습니다(`workspace.lazyOutput`, docs/REMOTE_UI.md "데이터 절약". 없는 앱에서는 무시되고 전체가 옵니다) |
| `{type:'workspace', op:'close', session}` | 세션을 닫습니다 |
| `{type:'workspace', op:'api', session, id, action, input}` | 화면의 API와 같은 작업을 실행합니다(예: `recent`, `app/state`, `project/open`, `snapshot`, `terminal/open`, `terminal/close`). `id`는 정수 |
| `{type:'workspace', op:'send', session, message}` | 화면이 보내는 것과 같은 메시지를 보냅니다(예: `{type:'subscribe', projectId}`, `{type:'terminal/input', projectId, id, data}`, `{type:'terminal/resize', …}`). 터미널 크기는 [터미널 크기](#터미널-크기) |

`action: 'app/activity'`(입력 없음)는 MoonerADE가 직접 답합니다(로컬 서버에 가지 않음). 지금 사람이 이 앱을 쓰는 중인지 `{focused, idleMs, seen}`으로 알려 줍니다. `focused`는 MoonerADE 창에 포커스가 있는지, `idleMs`는 포커스가 있으면 키보드·마우스 입력이 없던 시간(OS 기준), 없으면 마지막으로 포커스를 잃은 뒤 지난 시간입니다. `seen`은 사람이 확인한 터미널과 채팅의 `{id: 확인한 시각(ms)}`입니다. 끝났거나 답을 기다리는 채팅·터미널을 화면에서 보고 있거나 포커스를 줬을 때 화면이 알리고, 4시간 지나면 잊으며 500개까지만 갖습니다(`activity.js`). 이미 본 일의 푸시를 미루다 취소하는 데 씁니다. 원격 접속 플러그인(`mooner-remote`)만 쓸 수 있고, 다른 플러그인은 `UNSUPPORTED`를 받습니다. 폰에 보낼 푸시를 사용 중에는 미루는 데 씁니다(마지막 포커스 뒤 정해 둔 시간이 지나면 보냄). 이 동작이 없는 옛 MoonerADE는 `NOT_FOUND`나 `INVALID_INPUT`을 주므로 플러그인은 막지 않고 그대로 동작해야 합니다.

MoonerADE → 플러그인

| 메시지 | 뜻 |
|---|---|
| `{type:'workspace', op:'api-result', session, id, ok, value?, error?}` | `api`의 결과. `error`는 `{code, message}` |
| `{type:'workspace', op:'message', session, text}` | 세션이 받은 알림(JSON 문자열) |
| `{type:'workspace', op:'closed', session}` | 세션이 닫혔습니다(열 수 없었을 때도 옵니다) |
| `{type:'workspace', op:'reset'}` | MoonerADE가 다시 시작되어 모든 세션이 닫혔습니다. 필요한 세션을 다시 여세요 |

#### 채팅 열기 (`chat/open`)

`workspace` 권한이 있으면 `api`로 채팅도 열 수 있습니다(`chat/open` → `chat/send` → 이후 받는 `chat/event`). 플러그인용으로 더해진 입력은 이렇습니다.

- `path`: 프로젝트 폴더 밖이어도 **그 프로젝트 저장소의 git worktree**이면 채팅의 작업 폴더로 쓸 수 있습니다(다른 폴더는 거절).
- `account`: 이 채팅이 시작할 계정의 id. **설정 → AI 툴의 계정**에 등록된 것만 쓸 수 있습니다: 구독 로그인(터미널의 CLI에서 한 로그인도 같은 계정입니다), API 키. 없는 id는 `404`입니다. 예전 이름 `'cli'`는 그 로그인이 된 계정을 가리킵니다. 플러그인이 키나 토큰을 보내거나 받지 않습니다. 채팅 상태의 `account`(`{ id, kind, label, hint }`)로 지금 계정을 볼 수 있습니다.
- `auth`: 예전 방식의 이름. `'login'`은 기본 계정이 로그인이면 그 계정, 아니면 첫 번째 로그인, `'key'`는 기본 계정이 키이면 그 키, 아니면 첫 번째 키입니다(키가 없으면 `409 API_KEY_MISSING`).
  둘 다 생략하면 설정의 "기본 계정"을 그 순간 복사합니다. 정해진 계정은 채팅이 갖고 있으며(앱 재시작·`/clear`에도 유지), 설정을 바꿔도 바뀌지 않습니다. 사용자가 그 채팅의 상태 줄 계정 버튼에서만 바꿀 수 있고, `chat/set`의 `account`로도 바꿀 수 있습니다.
- `show: true`: 그 프로젝트를 연 창에 채팅이 새 탭으로 나타납니다. 창이 그 프로젝트를 열고 있지 않으면 탭은 생기지 않고 채팅은 그대로 실행됩니다.
- 턴이 끝나면 `{type:'chat/event', id, event:{kind:'result', status:'success'|'failed', text, costUsd, durationMs}}`가 옵니다(먼저 `subscribe`).

- 플러그인 하나가 세션을 16개, 터미널을 8개까지 열 수 있습니다. 원격 접속 플러그인(`mooner-remote`)의 터미널은 PC의 한도(프로젝트마다 32개, 전체 128개)만 따릅니다.
- 알림을 읽지 않아 쌓이면 그 세션을 닫습니다.
- 플러그인이 멈추거나 종료되면 그 플러그인의 세션을 모두 닫습니다.
- 세션이 열려 있는 동안 자동 업데이트는 작업 중으로 보고 기다립니다. `quiet`로 연 세션은 세지 않습니다.

#### 터미널 크기

터미널 하나를 MoonerADE 창과 여러 세션이 함께 볼 수 있지만, 터미널의 크기(열 × 행)는 하나뿐입니다. 크기는 마지막으로 입력한 쪽을
따르고, 모두가 그 크기로 그립니다. 세션 하나가 화면 하나이므로, 기기마다 세션을 따로 여세요.

- `{type:'terminal/resize', projectId, id, cols, rows}`는 "이 화면에 맞는 크기"입니다. 지금 크기를 가진 쪽이 보냈거나 아무도 크기를
  갖지 않았으면 바로 적용되고, 보낸 쪽이 크기를 갖습니다. 다른 쪽이 크기를 갖고 있으면 기억만 해 둡니다.
- 크기를 갖지 않은 쪽이 `terminal/input`이나 `terminal/paste-image`를 보내면 그쪽이 크기를 갖고, 기억해 둔 크기가 있으면 입력을
  쓰기 전에 그 크기로 바꿉니다. 터미널 화면이 스스로 보내는 답(프로그램의 질의에 대한 답, 포커스 알림, 버튼 없는 마우스 이동)은
  입력으로 치지 않습니다.
- 크기를 가진 세션이 닫히거나 그 프로젝트 구독을 끊으면 아무도 크기를 갖지 않습니다. 크기 자체는 그대로입니다.
- 크기가 실제로 바뀔 때마다 그 프로젝트를 구독한 모두(보낸 쪽 포함)가 `{type:'terminal/size', projectId, id, cols, rows}`를 받습니다.
  구독하면 터미널마다 `terminal/replay` 바로 앞에 `terminal/size`가 오고, `snapshot`의 `terminals` 항목에도 `cols`·`rows`가 있습니다.
  크기를 아직 모르는 터미널(업데이트 전부터 열려 있던 터미널 등)은 둘 다 없으니, 그때는 화면에 맞는 크기로 그리세요.
- 받은 크기로 그리세요. 화면보다 크면 줄이거나 스크롤해서 보여 주세요.
- 화면 키보드처럼 잠깐 바뀌는 영역 때문에 `terminal/resize`를 보내지 마세요. 크기가 바뀔 때마다 프로그램이 화면을 다시 그립니다.

#### 이어 받기 (`since`)

구독할 때마다 터미널마다 최대 256K자의 `terminal/replay`가 옵니다. 이미 받은 출력을 가진 화면은 그 뒤만 받을 수 있습니다.

- 터미널의 출력 버퍼에는 이름(`stream`)이 있고, `offset`은 그 버퍼에 지금까지 쓰인 글자 수입니다. `terminal/replay`에는
  `stream`·`offset`·`sequence`가 함께 옵니다. 구독 중에 열린 터미널은 `{type:'terminal/stream', projectId, id, stream, offset, sequence}`가
  먼저 옵니다.
- 화면은 터미널마다 `offset`을 셉니다. replay의 `offset`에서 시작해, 그 뒤로 받은 `terminal` 출력 중 `sequence`가 replay보다 큰
  것의 `data` 길이를 더합니다. `terminal/exit`를 받은 터미널은 세지 않습니다.
- 다시 구독할 때 `{type:'subscribe', projectId, since:{[terminalId]:{stream, offset}}}`를 보냅니다. 버퍼 이름이 같고 그 뒤의 출력이
  아직 남아 있으면 replay는 `append:true`이고, `data`는 그 뒤의 출력뿐입니다(없으면 빈 문자열). 화면을 지우지 말고 이어 붙이세요.
  그렇지 않으면(재시작, 오래되어 밀려남, 잘못된 값) `append` 없이 전체를 보냅니다.
- `snapshot`의 `terminals` 항목에는 `startedAt`(연 시각), `activeAt`(마지막 출력), `inputAt`(어느 기기에서든 마지막으로 직접 입력한
  시각)이 ms로 옵니다. 아직 없으면 `null`입니다. 화면이 스스로 보내는 답은 입력으로 치지 않습니다.
- `recent` 항목에는 PC에서 마지막으로 연 시각 `openedAt`(ms)이 있습니다. 이 기능 이전에 기록된 항목에는 없습니다.

### 피드백 (`feedback`)

`plugin.json`에 `"feedback": true`가 있는 플러그인은 피드백 요청의 **제출**을 맡습니다. 피드백은 사람이 확인하고 제출을 누른
것만 옵니다(AI·에이전트가 쓴 초안도 사람이 연 뒤에만 제출할 수 있습니다).

플러그인 → MoonerADE

| 메시지 | 뜻 |
|---|---|
| `{type:'feedback', available, account?, reason?}` | 지금 제출할 수 있는지. `ready` 뒤에 한 번, 바뀔 때마다 보내세요. `account`(100자)는 피드백 요청에 보이는 계정 이름, `reason`(200자)은 제출할 수 없을 때 보여 줄 한 문장입니다 |
| `{type:'feedback/result', id, ok, issueUrl?, issueNumber?, error?}` | `feedback/submit`에 대한 답. `issueUrl`은 `https://github.com/<owner>/<repo>/issues/<n>` 모양만 받습니다. `error`는 `{code, message, retryAfter?}`이고 `message`가 사용자에게 보입니다. `retryAfter`(초)가 있으면 그만큼 기다렸다 다시 보냅니다 |

MoonerADE → 플러그인

| 메시지 | 뜻 |
|---|---|
| `{type:'feedback/submit', id, meta, images}` | `meta`: `{clientKey, title, body, source:'human'\|'ai'\|'agent', appVersion, platform, ghLogin, gitName, gitEmailPrefix, deviceUUID}`. `images`: `[{path, mime}]`(PNG/JPEG 10장 이하, 순서대로, MoonerADE 데이터 폴더 안의 절대 경로). `id`는 정수 |

- 실행 중이고 `available: true`인 플러그인 하나에만 보냅니다. 120초 안에 답이 없으면 실패로 보고, MoonerADE의 전송 큐가 나중에 같은 `clientKey`로 다시 보냅니다. 제출할 수 있는 플러그인이 없으면 MoonerADE가 Hub에 익명으로 보냅니다.
- `clientKey`는 피드백마다 고정입니다. 같은 피드백을 다시 제출하면 같은 `clientKey`가 오므로, 받는 쪽은 이것으로 중복을 막으세요.
- 플러그인이 멈추거나 종료되면 진행 중인 제출은 실패로 끝나고, 제출할 수 없는 상태가 됩니다.

#### 처리 상태 조회 (선택)

제출한 건이 대기인지, beta·릴리스에 반영됐는지 앱에 보여 주려면 플러그인이 Hub의 `GET /v1/feedback/status`를 계정 토큰으로 대신 호출해 줄 수 있습니다. 계약과 Hub 쪽 규칙은 [FEEDBACK_STATUS.md](FEEDBACK_STATUS.md)에 있습니다.

| 방향 | 메시지 | 뜻 |
|---|---|---|
| 플러그인 → MoonerADE | `{type:'feedback', available, ..., statusQuery:true}` | 조회를 할 수 있다는 선언. 없으면 MoonerADE는 묻지 않습니다 |
| MoonerADE → 플러그인 | `{type:'feedback/status', id, keys, have}` | 이 `clientKey`들의 처리 상태를 알려 주세요(50개 이하). `have`: `{[clientKey]: 이미 받아 둔 댓글 수}`이며 Hub 쿼리 `have=key:n,…`로 그대로 전달합니다 |
| 플러그인 → MoonerADE | `{type:'feedback/status-result', id, ok, items?, latestStable?, error?}` | `items`: `{[clientKey]:{state:'pending'|'beta'|'released'|'closed'|'declined', version?, commentCount?, comments?:[{at, body}]}}`(댓글은 Hub가 준 그대로 전달하며 작성자 정보는 없습니다). 모양이 다른 항목은 버려지고, 40초 안에 답이 없으면 실패로 칩니다. `error`는 `{code, retryAfter?}` |

## 터미널과 에이전트

승인되어 실행 중인 플러그인이 `terminal`을 보내면, 그 뒤로 여는 ADE 터미널에:

- PATH 앞에 플러그인의 `terminal.bin` 폴더가 들어가고, `ADE_PLUGIN_NODE`(MoonerADE의 Node 경로)가 생깁니다.
- 플러그인이 보낸 환경 변수가 들어갑니다(선언한 접두사만).
- ADE 터미널에서 실행한 `claude`에는 `--mcp-config <파일>`이, `codex`에는 `-c mcp_servers.<name>.command=…`,
  `-c mcp_servers.<name>.args=[…]`가 붙습니다. 사용자 설정 파일은 바꾸지 않습니다.

이미 열린 터미널은 바뀌지 않습니다.

### 격리 브라우저 테스트

검증 세션(`node scripts/verify/session.mjs up`)에서도 플러그인을 설치·승인하고 상단 탭에서 사용할 수 있습니다. 실행 코어와 호스트 IPC는 데스크톱과 같고, 확인창·zip 선택·저장소는 테스트 전용 구현입니다. 일반 웹 서버에서는 활성화되지 않습니다. 로컬 소스는 `VERIFY_PLUGIN_DIR=<플러그인 폴더>`로 지정하며 공개 저장소에 비공개 플러그인을 넣지 않습니다. 키 보호 수준·실제 CLI 모드·재시작·정리는 [TESTING_GUIDE 7절](TESTING_GUIDE.md#7-브라우저에서-플러그인-검증)을 따릅니다.

### 규격 지원 상태 변경 검증

지원 목록은 앱 배포물마다 하나입니다. 해당 목록은 설치 스캔, 호스트 IPC, 로컬 서버 세션, 마켓 조회, 패키징에서 같이 씁니다.
구형 ADE의 마켓 목록과 직접 다운로드는 API v1을 제공합니다. 현재 ADE는 후보의 ID·패키지 버전·API 버전·체크섬을 유지하고
목록이 바뀌면 다시 선택하도록 합니다. 업데이트가 실패하면 기존 폴더와 승인을 복구합니다.

지원 종료를 적용할 때는 버전 목록에서 실행 버전을 빼고 종료 목록에 기록합니다. 빌드는 실행 버전 디렉터리만 복사하고 그 버전을
지원하지 않는 내장 플러그인이 남아 있으면 실패합니다. 전체 설치 및 Windows 앱 전용 업데이트를 검증할 때, 설치되어 있던 패키지의
설정과 데이터 보존, 비활성화 표시, 실행 코드 제외를 같이 확인합니다.
