# 폰에서 쓰는 ADE 화면 (Remote UI)

MoonerADE 안드로이드 앱(`mooner-webapps/apps/ade`)은 PC가 이 화면을 제공하면 **데스크톱과 같은 UI**(`apps/web`)를 그대로 띄운다. Chat, 터미널, Git 그래프, 파일 편집, 피드백, 사용량, 설정을 모두 PC에서와 같은 화면과 동작으로 쓴다. 기능을 따로 옮겨 오지 않으므로, ADE에 새 기능이 생기면 다음 접속부터 폰에도 나타난다.

## 흐름

1. **폰 앱**: 로그인하고, PC 목록에서 PC를 고르고, 페어링·생체 인증을 거쳐 Noise 링크를 연다(기존 그대로).
2. **앱이 PC의 `hello.api`에 `ui/manifest`가 있는지 확인한다.** 있으면 `ui/manifest`를 부르고 앱 안에 그 PC의 화면 탭을 연다. 없거나 실패하면(옛 ADE나 옛 플러그인) 앱 자체 화면을 쓴다.
3. **앱이 PC마다 다른 `*.ade.remote` 출처를 WebView로 서빙한다.**
   - 요청이 오면 manifest의 경로와 해시를 확인한다.
   - 캐시(앱 내부 저장소, 해시 기준)에 있으면 바로 쓴다.
   - 없으면 `ui/file`로 받아 SHA-256을 검증한 뒤 저장한다. 해시가 다르면 버린다.
   - 피드백 스크린샷(`/feedback-file/...`)은 캐시 없이 매번 받는다.
4. **페이지는 `#remote=<hello base64url>`로 시작한다.**
   - `transport.ts`가 이것과 `AdeRemoteNative`를 보고 원격 모드로 동작한다.
   - 모든 `api()`는 `{k:'call'}`로, `/ws`는 `{k:'connect'|'send'}`로 링크를 탄다.
   - 앱은 첫 화면 파일과 함께 `app/state`를 미리 요청하고, 화면이 그려질 때까지 로딩 표시를 유지한다.
5. **상단에서 PC 목록, 열린 PC, 터미널을 전환한다.** 왼쪽은 PC 목록, 가운데는 열린 PC, 오른쪽은 터미널이다. 앱이 그리는 얇은 띠(상태 표시줄 위까지 덮고 그 아래 32dp, ADE의 `--surface`·`--border` 색과 같은 모양)이며 키보드가 올라와 있는 동안은 접는다. 그 아래 PC 화면의 상단 바(프로젝트와 탭)가 따로 있다. 최근에 본 PC 화면을 최대 3개 유지한다. 숨긴 PC 화면은 프로젝트 구독을 해제한다. 돌아오면 같은 WebView에서 구독을 재개하고 이미 받은 터미널 출력의 위치를 넘긴다. 탭을 길게 누르면 화면을 닫을 수 있다.

## 보안

- **페이지가 네트워크에 직접 닿지 않는다.**
  - CSP는 `connect-src 'none'`이다(`REMOTE_PAGE_CSP`, `apps/local-server/src/remote-ui.js`).
  - 모든 요청은 앱을 거쳐 플러그인 허용 목록(`mooner-ade-plugins/remote/lib/dispatch.js`)을 통과해야 한다.
- **`AdeRemoteNative`는 메인 frame에만 주입한다.**
  - 주입 방식은 `addWebMessageListener`이고, 허용 origin은 해당 PC의 `*.ade.remote` 출처이며 메인 frame만이다.
  - 채팅의 인터랙티브 UI iframe은 sandbox 처리된 opaque origin이고 모델이 쓴 HTML을 실행한다. 이 iframe은 PC 제어에 닿지 못한다.
  - `addJavascriptInterface`는 모든 frame에 주입되므로 쓰지 않는다.
- **페이지에는 계정 토큰, 기기 키, 페어링 정보가 넘어가지 않는다.**
- **보기 전용(view) 폰**
  - 허용 목록이 읽기 action만 허용한다.
  - `chat/open`은 PC에 이미 열린 채팅에만 허용한다(검사 이름 `existing-chat`).
  - UI는 `html[data-remote="view"]`일 때 쓰기 컨트롤을 숨긴다(`mobile.css`). 프로젝트는 `project/open` 대신 `snapshot`으로 읽는다.
- **PC 창 자체를 바꾸는 action은 폰에 열지 않는다.**
  - 대상: `project/close`, `app/state` 쓰기, `ui`(PC 창의 서랍·포커스까지 담은 전체 저장), `dialog/folder`, 플러그인 관리(Electron IPC).
- **프로젝트 사이드바와 최근 목록은 호스트 PC에서 공유한다.**
  - 열기, 만들기, 클론, 순서 변경과 닫기, 최근 항목의 즐겨찾기와 삭제를 하면 다른 화면도 `projects/changed`를 받아 두 목록을 다시 읽는다. 끊겼다 연결되면 목록도 다시 읽는다.
  - 원격에서 닫기는 공유 사이드바에서 프로젝트를 뺀다. 해당 프로젝트의 터미널과 채팅은 호스트에서 계속 실행된다. 다른 화면의 저장하지 않은 편집 내용은 프로젝트를 다시 열면 이어갈 수 있다.
  - 현재 보고 있는 프로젝트는 화면마다 선택한다. 보기 전용 기기는 목록 변경을 받아 표시한다.
- **일반 설정은 PC 하나를 같이 쓴다**(`app/settings`, control 전용).
  - 폰이나 원격 PC 창에서 바꾼 일반 설정(외관, 터미널, 채팅, Git, 상태 표시줄 등)은 마지막 편집 0.4초 뒤에 PC에 저장된다. 화면은 PC가 아는 값과 다른 키만 보낸다(`remote-settings.ts`).
  - PC가 저장하면 `settings/changed`를 보낸다. 열린 PC 창과 다른 원격 기기가 이 값을 받아 바로 반영한다. PC 창이 저장한 설정도 달라진 키만 원격 기기에 간다(`app/state`는 여전히 읽기 전용이다). 원격 플러그인만 이 이벤트를 받는다.
  - 동시에 바꾸면 나중에 저장된 값이 이긴다.
  - 보안·권한·신뢰 설정(`SETTINGS_LOCKED`: 에이전트 실행 인자, 터미널 셸, MCP 신뢰, 피드백 AI 관련, 오케스트레이션 등)은 PC의 설정 화면에서만 바뀌고 `SETTING_LOCKED`로 거절된다. 오케스트레이션 설정은 `orch/settings/set`이 따로 다룬다. 새 채팅 권한 모드(`chatDefaultPermission`)는 원격 기기와 ADE 조작 플러그인(AI 에이전트)도 바꿀 수 있다.
  - 화면 배율, 앱 모드, 사이드바와 패널 너비, 첫 실행 안내처럼 그 기기만의 설정(`DEVICE_SETTINGS`, `ui-state.js`와 `remote-settings.ts`가 같은 목록)은 기기에 남고 PC에 저장하지 않는다.
  - 보기 전용 기기와, `app/settings`를 모르는 옛 원격 플러그인은 지금처럼 그 화면에만 적용된다(설정 화면의 안내문이 바뀐다).
- **탭 배치는 모든 기기가 하나를 공유한다.**
  - 탭, 분할 pane, 터미널·채팅·편집기 leaf, 탭 이름, 분할 크기가 대상이다.
  - 폰은 탭만 `ui/layout`(control 전용)으로 저장한다. 서버가 `project.state.ui.paneTabs`에 쓰고 구독 중인 모든 기기에 `ui/changed`를 보낸다. 보낸 기기는 `from`(clientId)으로 자기 에코를 건너뛴다.
  - 받은 기기는 `Workspace.tsx`의 `applyLayout`으로 같은 탭을 보여 준다. 이미 같은 탭은 그대로 두고, 자기가 보던 탭과 포커스는 사라지지 않는 한 유지한다. 받은 배치는 서버로 되돌려 보내지 않는다(`fromRemote`).
  - 종료가 확인된 터미널은 늦게 도착한 배치에도 되살리지 않는다(`gone`). 연결이 끊겼다 돌아오면 구독 직후의 `snapshot`에 든 배치로 따라잡는다.
  - 보기 전용 폰은 저장하지 않고 따라가기만 한다. 옛 PC 플러그인(`ui/layout` 없음)에 붙은 폰도 같다.
  - 동시에 두 기기가 0.4초 안에 탭을 바꾸면 나중에 저장한 쪽이 이긴다.

## 데이터 절약 (`lazy-output.js`)

폰은 종량제 데이터로 붙는 일이 많다. 그래서 원격 기기는 **지금 화면에 보이는 것**과 **가벼운 상태**(터미널과 채팅의 작업 중, 질문, 완료)만 받고, 나머지는 사용자가 열거나 스크롤할 때 받는다.

### 켜는 방법

- 원격 접속 플러그인이 세션을 `lazyOutput: true`로 열면(`init.features`의 `workspace.lazyOutput`) 이 기능을 쓸 수 있다.
- 실제로 켜는 것은 페이지다. 첫 구독 전에 `session/lazy { on: true }`를 보낸다(`transport.ts startDataSaver`). 폰과 원격 PC 창 모두 **항상** 켜고, 끄는 설정은 없다. 이렇게 받는 편이 채팅이 더 빨리 열리고, 사용자가 느끼는 차이는 아래 "네트워크에 따라 달라지는 것"뿐이다.
- 옛 PC(`session/lazy` 없음)는 전체를 보낸다.

### 채팅

- **처음 열 때:** `chat/open { outline: true }`는 끝에서부터 본문(사용자와 에이전트의 텍스트, 도구 제외) 1,000자가 될 때까지의 턴만 보낸다. 최소 한 턴은 보내고, `/clear`에서 멈춘다(`chat-replay.js pageOf`).
  - 응답의 `before`는 받은 첫 이벤트의 seq이고, `more`는 더 오래된 턴이 남았는지다.
  - 되감기가 반영된 이벤트로 자르므로, 한 페이지는 앞 페이지 없이도 그대로 그려진다.
- **위로 스크롤:** 맨 위 근처에 오거나 "이전 대화 더 보기"를 누르면 `chat/history { id, before }`가 그 앞의 턴을 본문 4,000자만큼 보낸다. 범위는 PC가 메모리에 둔 기록까지로, 지금의 리플레이 범위와 같다.
- **안 보이는 채팅:** 숨은 탭과 프로젝트의 채팅 창은 열지 않는다. 보이다가 숨으면 `chat/unwatch`를 보내고, 다시 보이면 `chat/open { since }`로 그동안의 이벤트만 받는다. 그동안은 `chat/state`의 상태 키(`STATUS_KEYS`)만 온다.
- **`chat/state`:** 바뀐 키만 `patch: true`로 온다(`Workspace.tsx`에서 합친다). 턴 중 150ms마다 오던 수 KB가 수십 바이트가 된다.
- **도구 결과:** 성공한 결과는 본문을 비우고 `lazy: { size, lines }`만 보낸다. 카드를 열면 `chat/tool-output`으로 받는다.
  - 텍스트 도구(Bash, Read, Grep 등)는 앞 1,000자를 받고, "더 보기"를 누르면 전체를 받는다(한 번에 최대 1,000,000자). 다른 도구는 열 때 전체를 받는다.
  - 화면이 본문을 읽는 결과는 남긴다: Artifact와 MCP 생성 결과, 계획, 질문 답변은 2,000자, 에이전트 보고는 300자.
  - 오류는 300자로 남긴다. 거부와 자동 모드 차단을 본문으로 판정하기 때문이다.
- **도구 입력:** 카드 머리줄이 쓰는 값만 남기고(`summaryInput`: 긴 글은 300자, 큰 객체는 빼고, Patch는 경로만) `lazyInput: true`를 붙인다.
  - 끝난 턴의 접힌 과정 안 도구는 이름만 남는다(`lazyInput: 'stub'`). 과정 머리줄은 "도구 N개"만 쓴다.
  - 과정을 펼치면 `chat/blocks { messages }`로 그 메시지들의 요약을 받는다. 서브에이전트 서랍을 열 때도 같다.
  - 카드를 열면 `chat/tool-output { ref, input: true }`로 전체 입력(diff, 쓴 내용)과 결과를 한 번에 받는다. 파일 편집처럼 성공 결과를 그리지 않는 카드는 `limit: 0`으로 입력만 받는다.
  - 에이전트, 메시지 도구, 백그라운드 작업처럼 과정 밖에 늘 보이는 카드는 요약을 남긴다.
- **생각:** 줄이지 않고 PC와 똑같이 보낸다. 긴 생각을 매번 눌러서 열게 하지 않기 위해서다. 옛 PC가 크기(`lazy`)만 보낸 생각은 화면이 열 때 받아 온다.
- **스트리밍:**
  - 텍스트와 생각 델타는 100ms씩 모아서 보낸다. 같은 채팅의 다른 이벤트가 나가기 전에는 먼저 비운다.
  - 도구 입력 JSON 델타(`toolInput`)는 보내지 않는다. 서버가 모아서 요약이 바뀔 때만 `delta tool { id, input }`을 보낸다. 예를 들어 Write는 파일 경로만 가고 내용은 가지 않는다.
- **`!` 명령:** 출력이 있으면 끝 이벤트에서 빼고, 카드를 열 때 받는다. 실행 중인 명령은 카드가 열린 동안만 `chat/shell-watch { id, runId, on }`으로 받는다. 응답은 지금까지의 출력(서버가 보관한 마지막 256KB)이다.
- **기록에 없으면:** 서버가 이미 잘라 낸 이벤트는 `NOT_FOUND`이고, 카드가 다시 시도 버튼을 보여 준다.

### 네트워크에 따라 달라지는 것

그림과 영상만 네트워크를 따른다(`transport.ts`의 `isMetered`, `onMetered`). 폰 앱이 시작 URL의 `metered=1|0`과 `{ k: 'network', metered }` 메시지로 알리므로, 네트워크가 바뀌면 화면을 다시 불러오지 않고 바로 적용된다. 종량제는 모바일 데이터와 종량제로 표시한 Wi-Fi(대개 핫스팟 포함)다. 네트워크를 알리지 않는 옛 폰 앱은 종량제로, 원격 PC 창은 종량제가 아닌 것으로 본다.

| 항목 | 종량제 | 종량제 아님 |
| --- | --- | --- |
| 그림을 크게 볼 때 저절로 받는 원본 | 2MiB까지 | 8MiB까지(느린 회선은 2MiB) |
| 그림과 영상을 미리 받는 범위 | 화면 위아래 300px | 1200px |
| 영상, 줄일 수 없는 그림 | 크기를 적은 카드, 누르면 받음 | 가까이 오면 받음 |

### 미리 받기

글자뿐이라 작은 두 가지는 네트워크와 상관없이 사용자가 누르거나 올리기 전에 받는다.

- **화면에 보이는 도구 카드(`lazy-ahead.ts`):** 끝난 카드가 화면에 0.3초 머물면, 열 때와 똑같은 `chat/tool-output`을 `max: 4000`과 함께 보낸다. 한 번에 세 개까지다. 글이나 입력이 4,000자를 넘으면 PC가 `{ skipped: true }`만 답하고, 그 카드는 지금처럼 열 때 받는다. 지나친 카드는 보내기 전이면 취소한다.
- **이전 대화 한 묶음:** 채팅이 뜨고 1초 뒤, 그리고 한 묶음을 보여 준 뒤마다 다음 `chat/history`를 하나만 받아 둔다. 보고 있는 채팅만 받는다.

### 코드 색칠

원격 기기는 편집기(압축해서 약 800KB)를 받지 않고 `code-colors.ts`로 칠한다. Monaco의 토크나이저, 언어 정의, 테마 색만 묶은 것이라 색이 PC와 같다. 처음 한 번 약 42KB와 언어마다 몇 KB를 받고, 그 뒤로는 앱의 캐시에서 읽는다.

- 언어 정의는 편집기 API를 불러오므로 `apps/web/grammars.js`(Vite 플러그인)가 `?grammar`를 붙인 import에서 그 API를 작은 대역으로 바꾼다. 편집기가 딸려 오면 `tests/code-colors.test.mjs`가 실패한다.
- 색은 밝은 테마와 어두운 테마의 값을 함께 적고(`--light`, `--dark`) CSS가 고르므로, 테마를 바꿔도 다시 칠하지 않는다.
- 폰은 채팅이 먼저 오도록 1초 뒤에 받는다. PC 창(로컬)은 지금처럼 Monaco를 쓴다.

### 자주 바뀌지 않는 정보

- **해시로 묻기:** 모델 목록(`chat/models`, `chat/model-catalog`), 명령 목록(`chat/commands`), 설치된 에이전트(`agent/installed`), 피드백 목록(`feedback/list`), 프로젝트 트리의 git 색(`files/git-status`)은 원격 기기가 받은 답을 `localStorage`(`ade-cache:`)에 둔다. 다시 물을 때는 가진 답의 해시를 `cache`로 보낸다.
  - 같으면 PC는 `{ cache, unchanged: true }`만 보낸다(`remote-ui.js cachedReply`). 화면은 가진 값을 그대로 쓰고 다시 그리지 않는다.
  - 다르면 `{ cache, value }`가 온다. 이것이 새 값이 된다.
  - 옛 PC는 `cache`를 무시하고 전체를 보낸다. 그 답도 같은 자리에 둔다.
- **받는 때:**
  - 모델 목록은 처음에는 가진 것을 쓰고, 모델 선택을 열 때마다 묻는다. Codex 채팅은 서버가 채팅의 선택지를 이 응답으로 정하므로 창이 뜰 때도 묻는다(답은 대개 `unchanged`).
  - 설치된 에이전트는 새 탭의 시작 화면을 열 때만 묻는다. 1분 간격 확인과 창 포커스 때의 확인은 하지 않는다.
  - 피드백 목록은 피드백 함이나 설정의 피드백을 열 때만 묻는다. 변경 푸시는 열려 있을 때만 다시 받는다.
  - 프로젝트 트리의 git 색(`files/git-status`)과 열린 폴더 목록은 60초 폴링을 하지 않는다(원격 기기는 파일 변경 알림도 받지 않는다). 트리가 보일 때, git이 바뀌었다고 알릴 때, 트리 메뉴의 "새로고침"을 누를 때만 읽는다.
- **큰 답은 gzip:** `chat/open`, `chat/history`, `chat/blocks`, `chat/tool-output`, `chat/sessions`, `files/list`, `files/read`, `git/log`, 턴의 파일 diff(`chat/turn-file`)는 `encoding: 'gzip'`을 붙여 묻는다.
- **채팅 되돌리기, 턴 diff, worktree:** 카드나 diff 탭, worktree 창을 열 때만 한 번 묻고 폴링하지 않는다. worktree 상태 요약은 채팅 상태 이벤트로 오므로 따로 묻지 않는다. 새 채팅의 worktree 기본값(`chat/worktree/default`)과 준비 명령 승인(스레드의 승인 카드, `chat/approve`로 답한다)도 같은 길이다. 준비 명령의 질문과 결과 이벤트(`worktree`의 `setup-ask`, `setup-answer`, `setup`, `shell`의 `setup`)는 계약(`workspace.js`)에 있어야 기기에 닿는다. 없으면 카드가 보이지 않아 채팅이 승인을 기다리며 멈춘다. `새 작업 보내기`(`task/*`)는 PC 창 전용이라 원격 창에서는 팔레트에서 빠진다. 계약은 `tests/remote-contract-gaps.test.mjs`가, 화면과 허용 목록은 `scripts/verify/t-worktree-remote.mjs`가 확인한다(이 스크립트는 서버 소켓에 바로 붙으므로 계약의 걸러내기는 거치지 않는다).
- **사용률:** 같은 AI 에이전트와 프로젝트의 사용률 표시는 한 번 받은 값을 나눠 쓴다. 3분마다 묻는다(서버도 3분 동안 같은 값을 쓴다). 턴의 시작과 끝에는 지금처럼 새로 읽는다.
- **Git 상태:** 프로젝트를 열 때 브랜치 이름을 위해 한 번 읽는다. 주기적인 확인(`diffRefresh`)과 파일 변경 때의 확인은 Git 패널이 열려 있을 때만 한다.

### 터미널

- 구독할 때 보이지 않는 터미널은 출력 없이 `terminal/replay { data: '', lazy: true, title, asking }`만 받는다.
- 보이는 터미널 창은 `terminal/watch { id, on: true, since }`를 보낸다. `since`는 이미 가진 출력의 끝(`stream`, `offset`)이고, 서버는 그 뒤만 `append`로 보낸다. 숨으면 `on: false`를 보낸다. 단, 후속 메시지가 대기 중인 터미널은 숨어도 계속 받는다. 보낼 때 실제 화면과 마지막 출력 번호가 필요하기 때문이다(`Panes.tsx` `watched`).
- 새 터미널에 입력할 에이전트 실행 명령(`claude` 등)은 첫 출력이 `terminal`, `terminal/replay`, `terminal/status` 가운데 무엇으로 와도 한 번 입력한다(`Workspace.tsx` `typeCommand`).
- 보지 않는 터미널의 출력 묶음은 `terminal/status { status, title, asking }`으로 바뀌고, 값이 바뀔 때만(최대 300ms에 한 번) 간다.
  - 제목은 서버가 출력의 OSC 0/2에서 읽는다.
  - 질문 여부(`asking`)는 7501 보고가 있으면 그것을 따른다. 없으면 출력의 마지막 4KB에서 이스케이프 코드를 지운 뒤 페이지와 같은 표시로 판정한다(`terminal-question.js`, 근사치).
  - 사이드바의 작업 중, 질문, 완료 표시는 그대로 유지된다.

### 앱 터미널

폰 앱은 터미널을 스스로 그린다(키 툴바, 제스처, 스니펫). 앱이 시작 URL에 `nativeTerminal=1`을 알리면 이 화면은 폰에서 터미널을 그리지 않는다(`transport.ts`의 `openNativeTerminal`). 이전 폰 앱에서는 지금까지처럼 이 화면이 그린다.

- 터미널이 앞으로 오면 `PhoneTerminal.tsx`가 한 번 앱에 넘긴다. 그 자리에는 "터미널 열기" 버튼만 남고, 뒤로 가기로 돌아왔을 때 다시 저절로 열리지 않는다.
  - 프로젝트 터미널: `{ k: 'open-terminal', projectId, root, id, command? }`. `command`는 아직 입력하지 않은 에이전트 실행 명령이고, 앱이 첫 출력 뒤에 입력한다.
  - 콘솔 탭(관리자 셸): `{ k: 'open-console', plugin, name }`. 앱이 `console/request`로 직접 셸을 연다.
- 데이터 절약은 연결 하나를 이 화면과 앱이 함께 쓴다. 앱은 `lazy: true` 재전송을 받은 터미널 중 보고 있는 것만 `terminal/watch`를 켜고, 이 화면으로 돌아올 때 끈다.
- 앱은 터미널을 앞으로 가져올 때 `terminal/resize`에 `claim: true`를 붙여 폰 크기로 맞춘다.
- 이 화면이 가려진 동안의 요청은 `REMOTE_HIDDEN`으로 거절되지만, 방금 연 탭을 저장하는 `ui/layout`은 통과한다.

### UI 파일

- `ui/manifest { known }`이 지금 버전과 같으면 `{ version, unchanged: true }`만 돌려준다(파일 1,000여 개의 목록을 접속마다 받지 않는다).
- 원격 PC 창(`remote-ui-proxy.js`)은 마지막 목록을 PC별로 저장해 둔다.
- 옛 PC는 `known`을 모르므로 전체를 보낸다.

## 미디어 미리보기 (`chat/media`)

채팅의 ` ```ade-media ` 그림과 영상은 로컬 창에서는 `GET /chat-media`로 읽는다. 원격 화면은 네트워크에 직접 닿지 못하므로(`connect-src 'none'`) 같은 파일을 `chat/media` action으로 링크를 거쳐 받는다. 허용 목록은 `chat/open`처럼 PC에 이미 열린 채팅만 읽게 하고(`existing-chat`), 경로 검사는 `/chat-media`와 같은 함수(`openChatMedia`)를 쓴다. 미디어 미리보기 탭(`MediaViewer`)은 같은 받기 코드를 `project/media`(프로젝트 폴더 안의 그림·영상 파일, `/project-media`와 같은 경로 검사)로 쓴다. 옛 PC나 옛 플러그인은 `can('chat/media')`·`can('project/media')`가 거짓이라 "로컬 ADE에서 볼 수 있어요" 문구를 보인다.

` ```ade-compare ` 이전/이후 쌍(`ChatCompare.tsx`)은 원격 화면에서 슬라이더와 전환 없이 두 장을 나란히 놓고, 각 장을 위와 같은 `ChatMedia`(`chat/media`)로 받는다. 겹쳐 보기는 파일을 로컬 URL로 읽는 창에서만 쓴다.

### 요청 (`remote-media.js`)

- `{ projectId, id, path, info: true }`: 크기, 형식, 버전만 돌려준다.
- `{ …, start, length }`: 원본의 한 구간. 한 구간은 최대 3MiB다. 화면은 1MiB씩, 영상 재생기는 256KiB씩 묻는다.
- `{ …, fit }`: 그림. `fit`(최대 4MiB) 이하면 그대로 첫 응답에 담는다. 더 크면 PC가 줄여서 `reduced: true, original`과 함께 보낸다. `fit`이 512KiB 이하면 미리보기로 본다: 크기를 0.75배 아래로 줄여야만 맞는 그림은 글자를 읽기 어려워지므로 1MiB 이하 원본이면 그대로, 더 크면 1MiB까지 줄여 보낸다. 그래도 줄일 수 없으면 `oversize: true`만 보내고 화면은 카드를 보인다.
- 아무것도 없으면: 3MiB 이하는 통째로, 더 크면 크기만 준다(화면이 구간으로 이어 받는다).
- 답의 `data`는 링크에서 base64가 아니라 바이트로 간다(플러그인 `docs/REMOTE_ACCESS.md`의 바이너리 게이트, `remote-link.js`). gzip 답과 올리는 파일(`files/upload`, 그림 붙여넣기)도 같다. 옛 플러그인과는 base64로 주고받는다.
- 영상은 200MB, 그림은 50MB까지다. 넘으면 `TOO_LARGE`다. 영상은 `fit`을 무시한다(압축하지 않는다).

### 그림을 줄이는 방법

- 로컬 서버는 순수 Node라 이미지 코덱이 없다. 서버가 IPC `media/shrink`를 앱에 보내면 앱이 `nativeImage`로 줄인다(`apps/desktop/src/image-shrink.js`). 두 쪽은 `shrinkThroughApp`과 `answerShrink`이고, IPC 메시지의 `type`은 메시지 종류이므로 그림의 형식은 양방향 모두 `mime`으로 보낸다. 10초 안에 답이 없으면 줄이지 못한 것으로 본다. 앱 없이 서버만 도는 환경은 줄이지 못해 `oversize` 카드가 된다.
- 앱은 서버가 검사한 파일을 `O_NOFOLLOW`로 다시 열고 `dev`와 `ino`가 같을 때만 읽는다. 그 사이 바뀐 링크는 거부한다.
- 디코딩은 앱의 main 스레드에서 하므로, 원본이 25MiB를 넘거나 헤더의 픽셀 수가 4천만을 넘으면 디코딩하지 않는다.
- 긴 변은 미리보기(512KB 이하) 2048px, 1MB 기준 2560px, 4MB 기준 3840px까지만 둔다. JPEG 품질 80, 62, 46과 크기 0.75, 0.55, 0.4, 0.28배 순으로 처음 맞는 것을 쓴다.
- 투명한 PNG는 PNG로 줄인다(JPEG는 투명을 검게 만든다). 움직이는 그림(GIF, APNG, 애니메이션 WebP)은 줄이지 않는다.
- 결과는 `경로|버전|fit`으로 32MiB까지 PC 메모리에 둔다. 같은 키를 동시에 물으면 한 번만 줄이고, 줄이는 일은 한 번에 하나만 한다.

### 화면 (`RemoteChatMedia.tsx`, `remote-media.ts`)

- 그림은 256KiB를 기준으로 미리보기를 요청한다. 크게 보면 원본(8MiB 이하, 종량제 네트워크는 2MiB 이하)을 이어 받아 바꾼다. 원본이 더 크면 "원본 보기"를 눌러야 받는다(진행률 표시). 원본이 1MiB를 넘으면 캡션에 "줄임, 원본 N MB"를 보인다. 그림을 줄일 수 없으면 종량제 네트워크에서는 카드를, 아니면 원본을 보여 준다.
- 종량제 네트워크에서 영상은 크기만 적은 카드에서 시작한다. 누르면 재생할 영상을 불러온다.
- 원격 PC 창과 안드로이드 앱의 재생기는 내부 URL에 바이트 범위를 요청한다. 앱이 기존 미디어 action으로 구간을 읽어 전달하므로 영상 전체를 받기 전에 재생하거나 다른 위치로 이동할 수 있다. 이 기능을 지원하지 않는 클라이언트는 구간을 받아 `blob:`으로 재생한다. 새로 받는 원본은 첫 구간과 메타데이터를 한 요청으로 받는다.
- 재생기는 같은 바이트를 여러 번 묻는다(탐색하면 Chromium이 256KiB쯤마다 요청을 끊고 다시 연다). 그래서 `remote-video.js`와 안드로이드의 `RemoteVideo.kt`는 영상을 256KiB 블록으로 나눠 받고, 받는 중이거나 받아 둔 블록을 모든 요청이 나눠 쓴다. 창마다 48MiB(안드로이드 24MiB)까지 두고 오래 안 쓴 것부터 버린다. 재생기가 읽는 만큼 앞서 묻는 블록을 1개에서 12개까지 늘린다. 30초 넘게 확인하지 않은 영상은 버전을 다시 묻고, 파일이 바뀌었으면 받아 둔 것을 버린다.
- 영상의 전체화면 버튼은 원격 PC 창과 안드로이드 앱에서 네이티브 전체화면을 사용한다. 네이티브 전체화면을 지원하지 않는 클라이언트에서는 웹 화면을 채운다. 확대 상태에서도 재생 위치가 유지된다.
- 화면 가까이(위아래 1200px, 종량제 네트워크면 300px) 올 때만 요청한다. 채팅은 자기 스크롤 상자 안에서 움직이고 `rootMargin`은 기준 상자만 넓히므로, 그 스크롤 상자를 `IntersectionObserver`의 `root`로 준다. 벗어나면 받던 것을 멈추고, 돌아오면 받은 구간 다음부터 이어 받는다. 이미 보낸 미리보기 요청의 답은 벗어난 뒤에 와도 보관해, 돌아오면 바로 보인다.
- 요청은 한 번에 여섯 개까지다(원본 하나는 네 구간까지). 링크에서 오래 걸리는 것은 대개 왕복 시간이라 여러 요청이 함께 기다린다. 채팅 이벤트와 터미널이 같은 링크를 쓰므로 더 늘리지 않는다.
- 파일 전체를 받는 경로에서는 구간을 받는 즉시 `Blob`에 담아 JS 힙에 큰 배열이 남지 않게 한다. 그림은 합계 40MB(메모리 2GB 이하 기기는 20MB)까지, 영상은 쓰지 않는 마지막 하나만 둔다. 메모리 2GB 이하 기기에서 `Blob`으로 재생하는 영상 한도는 100MB다.
- **끊기거나 네트워크가 바뀔 때:** 링크 때문에 실패한 요청은 `remote-media.ts`의 `ask`가 다음 연결을 기다렸다가 다시 보낸다. 그동안 화면에는 "다시 연결하는 중"이 나온다. 원본은 받아 둔 조각부터 이어 받고, 영상은 끊긴 블록만 다시 받으므로 재생기는 기다리기만 한다. PC가 이유를 들어 거절한 요청은 바로 오류로 끝난다.
- **느린 회선:** 요청이 진행되는 동안 들어온 양으로 회선 속도를 잰다. 초당 250KiB(2Mbps)보다 느리면 요청을 2개로, 조각을 256KiB로, 미리보기를 96KiB(긴 변 1440px, 최소 배율 0.5)로 줄이고, 크게 볼 때 저절로 받는 원본도 2MiB까지로 낮춘다. 영상은 약 1.5초 분량까지만 미리 받는다.
- 우클릭 메뉴는 미리보기의 `Blob`으로 복사·저장한다. 구간으로 재생하는 영상은 저장할 때 원본을 받는다.

### 배포 순서

미리보기와 영상 UI는 호스트 ADE가 제공한다. 구간 재생은 이 UI와 구간 응답을 지원하는 원격 PC 앱 또는 안드로이드 앱을 함께 써야 한다. `app/settings`와 `project/media`는 원격 플러그인의 허용 목록(`remote/lib/dispatch.js`)에도 있어야 한다.

`chat/media`와 `git/show`는 한동안 플러그인 계약(`apps/plugin-api/v1/workspace-requests.json`)에 빠져 있어, 플러그인이 허용해도 ADE가 `NOT_FOUND`를 줬다. 지금은 계약에 있다.

## 오케스트레이션 모드

원격 창과 폰도 PC와 같은 오케스트레이션 화면을 쓴다. 권한, 기기별 모드, 전역 설정 저장, 보고서 미디어(`orch/media`), 폰 배치, 푸시는 docs/ORCHESTRATOR.md "원격과 폰"에 있다. `can('orch/state')`가 거짓인 옛 플러그인에서는 스위치가 숨는다. 오케스트레이터의 규칙 변경 제안 카드는 `orch/ask/answer`로 폰에서도 눌리고, 설정의 "지속 규칙"(`orch/rules`, `orch/rules/set`, `orch/rules/revert`), 효율의 비용(`orch/spend`), 작업 지우기(`orch/task/remove`), 넘기기와 떼기(`orch/promote`, `orch/detach`)도 PC와 같이 쓴다(옛 플러그인에서는 `can()`으로 숨는다). 배포는 ADE, 그다음 플러그인이다.

## 원격에서 막는 것

원격 화면은 PC 창과 같은 기능을 쓴다. 허용 목록(`remote/lib/dispatch.js`)에서 빠진 것은 다음뿐이다.

- PC 창 자체에 작용하는 것: 프로젝트 닫기, 창의 서랍·포커스와 전체 앱 상태 쓰기(`ui`, `app/state`의 `state`), 시스템 폴더 선택 창, IDE 열기(`ide/open`).
- AI 계정의 로그인과 키(`agent-accounts/*`의 로그인·추가·가져오기)와 계정 편집(`default`, `update`, `remove`, `refresh`, `discover`). 설정의 AI 툴은 계정 목록을 읽기 전용으로 보이고(편집 줄은 `can()`이 거짓이면 숨는다) 채팅마다 쓰는 계정만 채팅 상태바에서 바꾼다. 프롬프트 캐시 유지 시간(`agent-accounts/cache-ttl`)은 바꿀 수 있다.
- 원격 접속 플러그인(`devices` 권한을 가진 플러그인) 자신을 바꾸는 것: 켜기와 끄기, 승인, 재시작, 설정, 설치, 전체 "설치한 플러그인 실행" 끄기. 이 연결이 그 플러그인으로 이어져 있어 PC에서만 한다(`plugin-remote.js` `guard`, `REMOTE_SELF`). 상태만 보이고 설정 내용(기기 목록, 페어링 링크)은 보내지 않는다. 자기 업데이트만 제어 권한 기기(폰과 PC 창)에서 `plugins/update`로 한다.
- 플러그인 폴더를 PC의 파일 관리자로 여는 버튼(보는 사람이 PC 앞에 없다).
- PC 창이 Hub와 맞추는 사용량 장부(`usage/ledger/*`), 검증용 요청.
- 계약(`apps/plugin-api/v1/workspace.js`, `workspace-requests.json`)에 없는 필드, 이벤트, 상태 키는 조용히 떨어진다. `devices` 권한을 가진 플러그인은 API 버전과 상관없이 이 v1 계약을 쓴다. 웹이 새로 쓰는 것은 계약에도 같이 더하고 `tests/remote-contract-gaps.test.mjs` 꼴로 확인한다(턴의 바뀐 파일 카드와 파일 되돌리기, 라이브 비용, 컨텍스트 방식, 스케줄러 결과 조치 등이 이 때문에 폰에서 빠졌었다).
- 보기 권한 기기의 비밀 파일 경로(`.env`, 키 파일 등). 메시지 전용(`peer`) 기기는 버스만 쓴다.

제어 권한 기기는 그 PC의 앱 설정(기본 모델, 셸, CLI 인자, AI 툴 신뢰)을 PC와 같게 저장하고, GitHub 목록의 복제와 새 작업 보내기도 쓴다. 원격에서 바꿀 수 없는 앱 설정은 오케스트레이션 스위치뿐이다(`ui-state.js` `DEVICE_LOCKED`). ADE의 AI 도구(`ade_control`)에는 권한과 신뢰 설정이 계속 잠겨 있다.

터미널 수는 PC와 같다(프로젝트마다 32개, 전체 128개). 플러그인 콘솔 탭(관리자 셸, 서버 셸)도 원격에서 열린다(docs/PLUGINS.md "콘솔 탭").

## PC 업데이트 (원격에서)

원격 화면도 설정 → 정보에서 PC의 업데이트 설정을 로컬과 똑같이 바꾼다: 새 업데이트 감지, 자동 업데이트(감지가 켜져 있을 때만), 베타 업데이트 받기, 업데이트 카운트다운 위치.

- 요청: `app/update-prefs`(보기 전용도 읽기), `app/update-prefs/set`(제어, `beta detect auto countdownPosition` 부분 변경). 데스크톱 `remoteAppAction`이 처리하고 `update-channel.json`에 저장한다. 채널 설정이 없으면 지금 버전이 프리릴리스일 때 베타를 따른다(정식만 보던 기본값 때문에 베타를 쓰는 PC가 원격에서 "최신 버전"으로만 답하던 문제).
- `app/update`는 다운로드를 시작하자마자 `{ started, version }`으로 답한다(링크 60초, 플러그인 120초 제한에 걸리지 않게). 진행은 이벤트로 알린다.
- 이벤트 `app/update`(`state`): 업데이터의 상태(`progress`, `ready`, `countdown`, `restarting`, `error`)를 메인 프로세스가 `app/update-state`로 서버에 넘기고, 서버가 웹 화면과 원격 접속 플러그인에 보낸다(진행률은 1초에 한 번). v1 계약의 `events`에 들어 있다.
- 화면(`AppUpdate.tsx`): 원격 화면은 사이드바에 진행률을 보이고, `countdown`이면 로컬과 같은 반투명 30초 카운트다운(클릭과 포커스를 가져가지 않음), `restarting`이면 "이 기기가 업데이트 중입니다" 전체 화면을 띄운다. 링크가 다시 열리면(`remoteUpdateReconnected`) 그 화면을 지우고 `app/update-status`로 지금 상태를 다시 읽는다.
- 새 버전의 화면은 각 클라이언트가 다시 불러온다: PC 창은 다시 연결될 때 manifest를 다시 받아 버전이나 hello가 바뀌었으면 `?v=`를 바꿔 새로 불러오고(`remote.js` `refreshScreen`), 폰 앱은 띠 대신 바로 새로 불러온다(`RemoteScreen.kt` `fits()`).
- 원격 접속 플러그인의 허용 목록(`remote/lib/dispatch.js`)에 두 요청이 있어야 한다. 옛 플러그인에서는 설정 행이 보이지 않을 뿐 나머지는 동작한다.

## 화면 배치 (`mobile.ts`, `mobile.css`)

폭이 760px 이하이면 데스크톱 창이라도 같은 배치가 된다.

- **상단 바**: 한 줄(44px)에 사이드바 아이콘 버튼, 그 프로젝트의 탭 띠, 새 탭, 작업 메뉴를 둔다. 가장 자주 쓰는 프로젝트와 탭을 메뉴에 숨기지 않는다. 사이드바 버튼(프로젝트 이름은 접근성 이름에만 든다)을 누르면 서랍(프로젝트와 탭 전체)이 열리고, 탭 띠의 탭을 누르면 그 탭으로 바뀐다(`Workspace.tsx`의 `.m-project`, `.m-tabs`). 탭 띠는 가로로 스크롤하며 쓰는 탭이 항상 보이게 따라간다. 탭마다 작업 중, 확인 필요, 응답 필요 표시가 있다. 설정, 명령 팔레트, 파일 트리, Git, 사용 기록 등은 작업 메뉴에서 연다(설정이 맨 위). 서랍의 pane 분할 목록은 그대로다.
- **분할 pane**: 탭 하나에 pane 하나씩, 포커스된 pane만 보인다. 기존 zoom을 재사용하고, 서랍에서 pane을 바꾼다.
- **터미널 보조 키 줄**: Esc, Tab, sticky Ctrl, 방향키, ^C 등을 둔다. 길게 누르면 기존 context menu가 열린다(Android의 contextmenu).
- **Git, 파일 트리, 오른쪽 패널**: 작업 영역을 덮는다. 설정, 프로젝트 선택, 폴더 선택은 전체 화면으로 뜬다.
- **폴더 선택**: 폰은 PC의 시스템 대화상자를 볼 수 없다. 그래서 `fs/folders`로 PC 폴더를 페이지 안에서 탐색한다(`remote-folder.tsx`).
- **설정**: 카테고리를 고르면 해당 설정만 표시한다. 실제 기기의 앱 설정은 설정 → 이 기기 → ADE 앱 설정에서 열고, 뒤로 가면 원격 화면으로 돌아온다. 이 항목은 폰 앱이 시작 URL에 `deviceSettings=1`을 알렸을 때 `open-device-settings` 메시지로 앱의 내장 설정 화면을 연다. 이전 폰 앱에서는 PC 목록에서 앱 설정을 열 수 있다.
- **뒤로 가기 제스처**: 설정 하위 페이지에서 목록으로 돌아온다. 열린 대화상자, 작업 메뉴, (오케스트레이션 모드면 러너 서랍과 보드,) 서랍을 순서대로 닫고 닫을 것이 없으면 PC 목록으로 돌아간다.

## 검증

- **단위 테스트**
  - ADE: `tests/remote-ui.test.mjs`
  - 플러그인: `tests/remote-dispatch.test.mjs`, `tests/remote-plugin.test.mjs`
  - 앱: `RemoteUiFilesTest.kt`
- **폰 없이 브라우저로 확인**: 공유 테스트 세션에서 `VERIFY_TAB=<이름> node scripts/verify/t-remote-ui.mjs [control|view] --plugins <mooner-ade-plugins>`를 실행한다.
  - 앱과 플러그인 역할을 대신하며, 실제 허용 목록을 거쳐 이 세션의 서버에 닿는다.
  - 모바일 크기 에뮬레이션은 CDP로 따로 건다.

## PC에서 PC로 (다른 PC에 접속)

같은 계정의 다른 PC에 있는 ADE를 이 PC의 창으로 띄운다. 폰 앱이 하던 클라이언트 역할을 데스크톱 앱(main 프로세스)이 한다. 호스트 쪽(플러그인)은 폰과 같고, Hub만 새 기기 종류 `desktop`을 받는다.

### 내 PC끼리 자동 연결

폰과 제어 권한으로 페어링한 PC끼리는 따로 할 일이 없다. 폰 앱이 한 번 열리면 서로 이어지고, 목록에서 **접속**을 누르거나 에이전트끼리 메시지를 보내면 된다.

- **누가 보증하나:** 폰이다. 폰은 QR로 고정한 각 PC의 키를 갖고 있고 그 PC들의 제어 권한이 있다. 폰이 PC마다 `circle/sync`로 다른 PC의 키와 접속용 카드를 건넨다(mooner-ade-plugins `docs/REMOTE_ACCESS.md`). Hub가 준 키는 쓰지 않으므로 Hub가 뚫려도 기기를 끼워 넣을 수 없다.
- **이 앱의 몫**(`remote-circle.js`): 플러그인이 `circle/hosts`로 넘긴 PC를 `remote.bin`에 제어 권한과 메시지 연결로 저장한다(`remote-link.js` `adoptHosts`). 메시지 전용으로 이어져 있던 PC는 제어로 올린다. 키체인이 아직 열리지 않았으면 승인 창을 띄우지 않고 기다린다.
- **로그인은 PC마다 한 번:** 원격 접속, 다른 PC에 접속, 플러그인 마켓 가운데 하나에 로그인하면 나머지는 그 로그인으로 저절로 된다(Hub `POST /v1/enroll/sibling`). 옛 Hub(404)에서는 지금처럼 브라우저에서 로그인한다.
- **사용자가 정한 것이 이긴다:** 여기서 연결을 해제한 PC는 폰이 다시 알려도 되살아나지 않고, 손으로 다시 페어링하면 풀린다. **다른 PC에 접속**에서 로그아웃하면 다시 로그인할 때까지 저절로 로그인하지 않는다.
- 폰에서 PC의 페어링을 해제하면 다른 PC에서도 그 PC가 빠진다. 폰의 목록에 없다는 이유만으로는 빠지지 않는다.
- 옛 폰 앱, 옛 플러그인, 옛 ADE가 하나라도 섞이면 아래의 연결 요청이나 링크를 쓴다. 두 앱이 다른 계정으로 로그인되어 있어도 잇지 않는다.

### 쓰는 법

아래 2번은 폰이 아직 이어 주지 않은 PC에만 나온다.

1. 사이드바 아래쪽(또는 프로젝트가 없는 첫 화면)의 **다른 PC에 접속**을 누르고 **로그인**한다. 브라우저에서 로그인하고 승인하면 이 PC로 돌아와 끝난다(PKCE와 loopback 복귀, `loopback.js`. Hub 기기 종류 `desktop`). PKCE를 모르는 예전 Hub에서는 대화상자의 8자리 코드를 브라우저에 입력한다. 키는 이 PC에 한 번 만들어 두고 같은 계정으로 다시 로그인해도 그대로 쓴다. 그래서 Hub가 로그인을 끝내도 페어링한 PC가 남는다(그 PC는 Hub가 보낸 `replacedBy`로 승인을 새 기기 id로 옮긴다). 로그아웃하면 키와 페어링이, 다른 계정으로 로그인하면 페어링이 지워진다.
2. 목록에서 아직 연결하지 않은 PC의 **연결 요청**을 누른다. 대화상자에 QR 코드가 뜬다. 그 PC에 제어 권한으로 연결된 폰의 앱으로 스캔하고 **허용**(생체 인증)을 누르면, 이 PC가 QR 코드의 비밀로 그 PC와 페어링하고 끝난다. 비교할 코드는 없다. 그 PC에는 확인 창이 뜨지 않고 설정의 연결 요청 목록에 **거부**만 있다. 폰에는 푸시 알림도 가지만, 알림을 놓쳐도 QR 코드를 스캔하면 된다. 그 PC의 원격 접속 플러그인이 0.9.0보다 오래되었으면 업데이트하라고 안내하고 멈춘다. 대화상자를 닫아도 요청은 메인 프로세스에서 이어지고, 다시 열면 그 요청이 보인다. 대화상자를 닫았거나 창이 뒤에 있으면 끝났을 때 알림이 뜨고, 승인 알림을 누르면 그 PC가 열린다. 10분 안에 답이 없거나 거부되면 아무것도 저장하지 않는다.
   - QR 코드(`moonerade://approve?v=1&h=&t=&d=&n=`)의 비밀 `t`가 페어링 psk가 된다. `d`는 이 PC의 Hub 기기 id로(로그인할 때 저장한 `deviceId`), 폰이 `pair/approve`에 같이 보내 그 PC가 `approve`와 기기 id가 모두 같은 요청만 승인하게 한다. 코드를 본 다른 기기가 같은 `approve`로 요청을 내도 거절된다. 이 PC는 요청에 그 해시(`approveId`)만 싣고, 폰이 스캔해 그 PC에 psk를 넘기면 그 PC가 `pair-now`로 알린다. 이 PC는 Hub 목록의 PC 키와 그 psk로 Noise IKpsk2 페어링을 하므로, Hub가 어느 쪽 키를 바꿔치든 handshake가 실패한다. 프로토콜은 mooner-ade-plugins `docs/REMOTE_ACCESS.md`의 "연결 요청".
   - 링크 방식도 그대로 쓸 수 있다. 접속할 PC의 설정 → 플러그인 → 원격 접속에서 **기기 추가**를 눌러 나온 `moonerade://pair?…` 링크를 복사해, 이 대화상자에 붙여넣고 **연결 요청**을 누른다. 그 PC의 확인 창에서 보기만 또는 제어로 승인하면 끝난다.
   - **메시지만**을 누르면 같은 QR 승인으로 `peer` 권한(메시지 전용)이 맺어진다. 요청은 프로토콜 v3으로 나가고 `scope: 'peer'`이며, 허용된 권한이 다르면 저장하지 않는다. 이 PC는 창 없이 연결을 백그라운드로 유지하고(`remote-peer-links.js`), 목록에는 **메시지 전용**과 연결 상태(연결 중, 연결됨, 끊김) 태그가 붙고 **접속** 단추는 없다. 두 PC의 AI 에이전트가 메시지와 작은 텍스트 파일만 주고받는다. docs/AGENT_BUS.md "메시지 전용 PC".
3. 목록에서 **접속**을 누르면 그 PC의 ADE가 새 창에 뜬다. 창 제목은 `<PC 이름> — Remote`이고, **앱 전체에 초록 테두리**가 있어 이 PC의 ADE와 구분된다(모달 뒤 배경에도 같은 테두리가 그려진다). 창은 PC마다 하나이고, 닫아도 이 ADE는 계속 켜져 있다.

### 구조 (`apps/desktop/src`)

- `remote-link.js`: Hub 세션(PKCE와 loopback 복귀 로그인, 예전 Hub에는 device code. 토큰 갱신), 페어링 링크 해석(`PairLink.kt`와 같은 규칙), Noise 링크(`start → hello`, `api`/`ws`, ping 30초, 끊기면 1→10초 백오프로 다시 연결, PC가 의도한 끊김은 최종). `vendor/noise.js`는 플러그인의 `shared/noise.js` 복사본이며 같은 cacophony 벡터를 `tests/noise.test.mjs`가 돌린다.
  - **끊김 감지:** 네트워크가 바뀐 소켓은 닫혔다는 신호를 주지 않는다. 응답을 기다리는 요청이 있는데 3초 동안 아무것도 오지 않으면 ping을 보내고, 5초 안에 답이 없으면 새로 연결한다(업로드 중에는 30초 뒤에 확인). 이 PC의 IP 주소가 바뀌면 바로 확인하고(3초), 재연결 대기 중이면 곧바로 시도한다. 안드로이드의 `RemoteLink.kt`도 같고, 기본 네트워크가 바뀐 것을 `ConnectivityManager`로 안다.
  - 새 세션의 `start`에는 직전 세션의 id(`replaces`)를 넣는다. 데이터가 들어오고 있는 요청은 60초가 지나도 최대 5번까지 더 기다린다.
- `remote-ui-proxy.js`: 폰 앱의 `RemoteUiActivity`와 같다. `ui/manifest`로 목록을 받고 `ui/file`을 해시별로 받아 SHA-256을 확인한 뒤 `userData/remote-ui/<해시>`에 둔다(동시 3개). 해시가 다르면 버린다.
- `remote.js`: 봉인 저장소(`remote.bin`, safeStorage — 대화상자를 처음 쓸 때 한 번 읽는다), `ade-remote://<호스트 해시>/` 프로토콜, PC마다 별도 세션(partition)의 창, 메인 창의 대화상자용 IPC(`ade:remote:*`). 창의 페이지는 인터넷으로 나갈 수 없고(요청은 모두 링크를 거친다) 권한 요청은 모두 거부된다.
- `remote-preload.cjs`: 창에는 `AdeRemoteNative`(`client: 'desktop'`)만 준다. `adeDesktop`을 주지 않는 이유: 폴더 선택·업데이트·플러그인 설정이 이 PC에 작용하기 때문이다. 메인 프레임만 브리지를 쓴다(채팅의 샌드박스 iframe은 못 쓴다).
- `remote-bridge.js`: 페이지 ↔ 앱 메시지(`transport.ts`의 계약).
- 에이전트 버스: 연결이 열려 있고 control 또는 peer(메시지 전용, 창 없이 `remote-peer-links.js`가 유지)이며 호스트가 `hello.features`에 `bus`를 알리면, `remote.js`의 `busLinks()`/`busCall()`이 그 PC를 에이전트 버스에 내줍니다. PC가 보내는 `peer` 프레임은 `remote-link.js`의 `on.peer`가 받고, 같은 조건을 다시 확인한 뒤에만 `peers`와 `send`를 에이전트 버스에 넘깁니다. 자세한 것은 docs/AGENT_BUS.md "다른 PC의 채팅".

### 웹 UI

- 원격 창에는 이 PC의 파일 경로가 없다(`pathForFile` 없음). 터미널에 파일을 끌어 놓거나 채팅 `@` 목록의 **내 기기에서 파일 선택**으로 고른 파일은 `files/upload`로 그 PC에 올리고, 돌아온 그 PC의 경로를 쓴다(`upload.ts`). 터미널에 붙이는 경로의 따옴표는 그 PC의 OS(`hello.host.platform`)를 따른다. 올린 파일은 붙여넣은 이미지와 함께 오래되면 지워진다(`prunePastes`).
- 채팅의 이미지 첨부는 원격 기기에서 1,200,000바이트를 넘으면 기본으로 줄인다. 보내기 전에 **줄임** 썸네일을 열고 **원본으로 첨부**를 누르면 장당 5MB까지 원본 그대로 보낼 수 있다. 장당 5MB를 넘는 이미지는 **+ → 파일**에서 고르면 8MB까지 PC에 원본 파일을 올리고 채팅에 `@경로`를 넣는다.

- `transport.ts`가 `AdeRemoteNative.client`로 `html[data-remote-client="phone"|"desktop"]`를 설정한다. 폰 전용(한글 웹폰트 생략)은 `phone`일 때만 적용하고, 데스크톱 창은 PC와 같은 폰트를 쓴다.
- 초록 테두리는 `style.css`(`:root[data-remote-client="desktop"]`)의 고정색 `--remote-green`이다. 테마나 강조색이 바꾸지 못한다. 폰에는 그리지 않는다.
- 호스트 쪽 `remoteApi` 허용 목록이 창 단위 작업(`project/close`, `app/state` 쓰기, `ui`, `dialog/folder`)을 막는 것은 폰과 같다. 폴더 선택은 `remote-folder.tsx`.

### 검증

- 단위: `tests/remote-link.test.mjs`(가짜 Hub와 가짜 상대 PC, 연결 요청의 QR 승인 뒤 페어링, 거부, 취소, 예전 플러그인, 바뀐 PC 키), `tests/remote-ui-proxy.test.mjs`(실제 `remote-ui.js`가 호스트), `tests/remote-bridge.test.mjs`, `tests/noise.test.mjs`.
- 실제 앱: `node scripts/verify/t-remote-pc.mjs --plugins <mooner-ade-plugins>`. 격리된 Electron(별도 `ADE_USER_DATA_DIR`·`ADE_DATA_DIR`·`HOME`, Chromium mock keychain, 브라우저 없음)이 이 PC, 일회용 ADE 서버와 가짜 Hub가 다른 PC 역할이다. 로그인, 대화상자의 연결 요청(QR 코드 표시, 폰 승인 뒤 그 비밀로 페어링), 링크 페어링, 창, 초록 테두리(모달 포함), 네트워크 차단, 프로젝트·터미널 열기, 터미널에 끌어 놓은 파일의 업로드와 그 PC 경로 입력, 닫기, 연결 해제를 확인한다. `apps/web/dist`가 필요하다(`pnpm --filter @mooner/ade-web build`).
- 내 PC끼리 자동 연결: `node scripts/verify/t-my-pcs.mjs --hub <mooner-ade-hub> --plugins <mooner-ade-plugins> [--shots <폴더>]`(약 30초). 격리된 Electron 두 대, 실제 플러그인, 로컬 Hub, 폰 역할 하나로 로그인 한 번과 페어링만 한 뒤 양방향 에이전트 메시지, 닫힌 채팅 깨우기, 원격 창, 해제 전파를 확인한다. `--android`를 붙이면 폰 역할 대신 에뮬레이터의 진짜 폰 앱(debug, `-PhubUrl=http://127.0.0.1:47213`으로 빌드)이 로그인하고 페어링한다.

## 폰 종단 테스트 (실제 폰, 지문·실제 Hub 로그인·AI 사용 없이)

USB로 연결한 실제 폰의 debug 앱(`com.roufin.ade.dev`)이 일회용 테스트 ADE에 로그인·페어링하고, `RemoteUiActivity`에 그 ADE의 화면을 띄워 가짜 `claude`와 채팅하는 전체 사슬을 사람 없이 반복해서 돌린다. 사용자의 설치 앱(`com.roufin.ade`), 실제 Hub(`ade-hub.mooner510.kr`), 공용 세션 `tmp/main`, 진짜 AI는 쓰지 않는다.

```text
node scripts/verify/t-phone-e2e.mjs all [--hub <mooner-ade-hub>] [--plugins <mooner-ade-plugins>] [--webapps <mooner-webapps>]
```

`all`은 아래를 차례로 한다. 단계마다 따로도 실행한다(`up`, `link`, `apk`, `login`, `pair`, `open`, `scenarios [이름…]`, `shot <이름>`, `describe [--remote|--any] [--eval <js>]`, `status`, `down`). 오래 걸리는 `all`과 `apk`(첫 빌드)는 백그라운드로 로그 파일에 받아 확인한다.

### 준비물

- 폰 1대(`adb devices`에 하나. 여럿이면 `ANDROID_SERIAL`)와 화면이 켜져 있고 잠금이 풀린 상태. 폰 설정은 바꾸지 않는다.
- `apps/web/dist`: 폰은 PC의 이 빌드를 `ui/manifest`로 받는다(`pnpm --filter @mooner/ade-web build`, 웹을 고친 뒤에는 다시). 개발 서버(Vite)만 쓰면 `ui/manifest`가 `UI_UNAVAILABLE`이라 폰이 옛 화면으로 돌아간다.
- macOS에서는 Go, JDK 21(`JAVA_HOME`, 없으면 `/usr/libexec/java_home -v 21`), Android SDK(`ANDROID_HOME`, 기본 `~/Library/Android/sdk`), Chrome. 스크린샷은 임시 폴더의 `phone-e2e`에 남는다.
- Windows에서는 `scripts/verify/bin/claude.exe`(`powershell.exe -File scripts/verify/bin/build-claude-exe.ps1`), Go, JDK 21(`JAVA_HOME`, 기본 `C:\Program Files\Java\jdk-21`), Android SDK(`ANDROID_HOME`, 기본 `%LOCALAPPDATA%\Android\Sdk`), Chrome.
- 같은 층의 체크아웃: `mooner-ade-hub`, `mooner-ade-plugins`, `mooner-webapps`(`wt/hub-e2e`, `wt/plugins-e2e`, `wt/webapps-e2e` 같은 worktree가 있으면 그쪽을 먼저 찾고, 아니면 `--hub`/`--plugins`/`--webapps`나 `PHONE_E2E_HUB`/`PHONE_E2E_PLUGINS`/`PHONE_E2E_WEBAPPS`). 시험하려는 브랜치를 체크아웃해 둔다.

### 구성

| 조각 | 무엇 | 파일 |
| --- | --- | --- |
| 로컬 Hub | `mooner-ade-hub`를 `go build`해 `DEV_LOGIN=1`(메모리 저장소, 이름만으로 로그인)로 loopback에 띄운다. 깨끗한 환경(OIDC·DB·GitHub 토큰 없음) | `phone-rig.mjs` |
| 중계 | Hub 앞의 TCP 프록시(고정 기본 포트 47213, 바쁘면 빈 포트). 폰(`adb reverse`)과 플러그인이 둘 다 이 주소로 온다. `cut(ms)`로 모든 연결을 끊고 잠시 받지 않는다 | `phone-rig.mjs` |
| 테스트 ADE | `lib.mjs boot`의 서버(`ADE_DEV=1`, `ADE_VERIFY_PLUGINS=1`)가 실제 플러그인 관리자와 플러그인 호스트 프로세스(게이트웨이, Noise 링크 포함)를 돌린다. 확인 창은 하네스 큐에 쌓이고 스크립트가 승인한다. 가짜 `claude` | `t-phone-e2e.mjs` |
| 플러그인 | `mooner-ade-plugins/remote`를 릴리스 zip과 같은 모양으로 꾸린 사본(`// @shared` 대체). `plugin.json`의 `source`만 뺀다(플러그인 업데이트 확인이 GitHub에 가지 않게) | `phone-rig.mjs` |
| 폰 | `adb`(설치, `reverse`, 스크린샷, 입력 키)와 debug 앱의 WebView DevTools(`adb forward`로 `webview_devtools_remote_<pid>`). DOM 읽기·터치 | `phone-adb.mjs`, `phone-steps.mjs` |
| 시나리오 | 아래 6개 | `phone-scenarios.mjs` |

세션 폴더는 `tmp/ade-phone-e2e`(`rig.json`에 포트·PID·폰에 더한 `adb reverse`/`forward`를 적는다). 소유 프로세스(`owner`)가 Hub·중계·ADE 서버를 들고 있고, 제어용 loopback HTTP(`/cut`, `/relay`, `/stop`)가 있다.

### 로그인·페어링을 자동으로 하는 방법

- 로그인: 앱의 설정 → "계정으로 로그인"을 누른다. 옛 Hub에서는 폰에 8자리 코드가 뜨고, 스크립트가 그 코드를 DOM에서 읽는다. PKCE를 쓰는 Hub에서는 코드가 없으므로, 앱이 연 로그인 주소(`/enroll?request=…`)를 로그인 패널의 props(React fiber)에서 읽는다. 그다음 Hub의 dev-login 폼(`POST /enroll/dev-login`, `POST /enroll/decide`)을 일반 HTTP로 눌러 승인한다. 사용자가 브라우저에서 하는 일과 같다. PKCE에서는 승인 화면의 "앱으로 돌아가기" 링크(`moonerade://enrolled?…`)를 `adb`로 앱에 넘긴다.
- PC 쪽: 같은 방식으로 플러그인의 "계정 연결"을 승인하고, 플러그인 켜기·승인·원격 접속 켜기의 확인 창은 하네스 큐에서 승인한다.
- 페어링: 플러그인의 "기기 추가 (제어)"가 만든 링크(`moonerade://pair?…`)를 `adb shell am start -a android.intent.action.VIEW -p com.roufin.ade.dev -d '…'`로 앱에 넘긴다(QR 스캔과 같은 경로, 릴리스 앱이 아닌 debug 앱만 지정). 앱의 "페어링 요청"을 누르고, PC의 승인 창을 승인한다. 앱이 보여 준 PC 키 지문이 플러그인의 것과 같은지 로그에 남긴다.
- PC 열기: 앱의 PC 목록 카드를 눌러 해당 PC의 화면 탭이 뜨는 것을 확인한다.
- 지문 확인 생략: debug 빌드이면서 Hub 주소가 로컬 http(127.0.0.1, localhost, 10.0.2.2)일 때만 제어 PC를 열기 전의 화면 잠금 확인을 건너뛴다(`ScreenLockPolicy`, mooner-webapps). 릴리스 빌드와 https Hub를 쓰는 debug 빌드는 그대로 묻는다. debug 빌드의 `network_security_config`는 127.0.0.1 http를 허용한다.

### 시나리오 (`scenarios`)

| 이름 | 확인하는 것 |
| --- | --- |
| `s1-phone-roundtrip` | 폰에서(실제 키 입력 `adb input text`) 친 메시지가 테스트 ADE의 fake claude에 닿고 답이 폰에 나타난다 |
| `s2-live-stream` | fake claude의 답(`e2e-stream <n> [표식]`)이 폰에 한 줄씩 이어서 나타난다(중간 상태를 여럿 본다) |
| `s3-desktop-to-phone` | 우리 헤드리스 Chrome(데스크톱 폭, 자기 프로필, 인터넷 차단)에서 보낸 메시지와 답이 폰에 나타난다 |
| `s4-autoscroll` | 맨 아래에 있는 동안 새 줄이 올 때 폰의 채팅 스크롤이 따라간다(대화가 화면보다 길어져야 인정) |
| `s5-reconnect` | 중계를 9초 끊었다 되살려도 폰이 다시 붙고, 끊긴 동안 PC에서 나온 줄까지 빠짐·중복 없이 따라잡는다 |
| `s6-offline-safety` | rig의 모든 프로세스(소유 프로세스 아래 전부와 Chrome)가 loopback 밖으로 연결하지 않았다 |
| `s7-shell-switch` | 터미널로 전환한 동안 원격 출력을 구독하지 않고, 돌아올 때 같은 페이지와 연결에서 누락된 대화를 이어받는다 |

스크린샷은 `C:\AI\claude-temp\phone-e2e`(저장소 밖)에, 결과는 세션 폴더의 `results.json`에 남는다.

### 안전장치

- Hub 주소는 모든 곳에 명시한다(`MOONER_REMOTE_HUB_URL`은 중계 주소, 앱은 `-PhubUrl`, `ADE_HUB_URL`은 닫힌 포트). 실제 Hub로는 가지 않는다.
- `scripts/verify/loopback-only.cjs`를 rig의 모든 Node 프로세스(소유 프로세스, ADE 서버, 플러그인 호스트)에 `NODE_OPTIONS --require`로 미리 올린다. 소켓은 loopback으로만 연결할 수 있고, 나머지(예: Claude Code 업데이트 알림이 부르는 npm 레지스트리)는 DNS·TCP 전에 거부하고 `blocked-connections.log`에 남긴다. Hub는 Go 바이너리이며 loopback에만 열고 바깥 설정이 없다. Chrome은 죽은 프록시와 `--host-resolver-rules`로 막는다. `s6`은 `Get-NetTCPConnection`으로 한 번 더 확인한다.
- 프로세스는 기록한 PID와 명령줄이 맞을 때만 끝낸다(이름으로 죽이지 않는다). `down`은 앱을 로그아웃(Hub에서 폰 삭제, 키·페어링 삭제)하고, 이 rig가 더한 `adb reverse`/`forward`만 지운 뒤 owner를 멈춘다. 앱의 SSH 서버·설정과 `com.roufin.ade`는 건드리지 않는다.
- 스크립트는 PC 화면이 이미 열려 있으면 그대로 쓴다.

### 데이터 측정 (`t-phone-measure.mjs`)

`login`과 `pair`를 마친 뒤 `node scripts/verify/t-phone-measure.mjs [--seed n] [--idle s]`를 실행한다. 이 스크립트는 다음 순서로 동작한다.

1. 테스트 ADE의 데스크톱 창에서 가짜 `claude`의 무거운 턴(`e2e-heavy`, 한 턴에 약 60KB)을 n번 쌓는다.
2. 아래를 차례로 잰다.
   - 폰에서 채팅을 다시 불러온다.
   - 1분 동안 아무것도 하지 않는다.
   - 보고 있는 채팅에 무거운 턴 2개를 보낸다.

바이트는 중계(`/relay`의 `traffic['/v1/connect']`)가 센 폰 쪽 연결의 양이다. 암호화와 WebSocket 프레임은 포함하고, TCP/IP 헤더는 빠진다. 단계마다 폰 화면이 받은 메시지를 액션별과 종류별로 나눈 값도 로그에 남긴다.

### 못 하는 것

- 실제 AI 응답과 사용량, 실제 Authentik 로그인(권한 있는 계정 확인), 지문 프롬프트 자체, 사용자의 릴리스 앱 경로, 실제 네트워크 단절(모바일↔Wi-Fi 전환). 중계 끊기는 같은 PC의 TCP 연결을 끊는 것이라 라우팅이 바뀌는 경우는 시험하지 못한다.
- Hub를 재시작하는 시험은 하지 않는다. DEV_LOGIN Hub는 메모리 저장소라 재시작하면 토큰이 모두 사라져 로그아웃 상태가 된다.
- 폰이 USB로 연결되어 화면이 켜져 있는 동안의 동작이다(백그라운드, 절전, 알림은 확인하지 않는다).
