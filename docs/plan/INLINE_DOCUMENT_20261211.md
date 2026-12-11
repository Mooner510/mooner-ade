# 인라인 문서(Inline Document) 계획 (2026-12-11)

AI 에이전트가 보고서처럼 정리된 HTML 문서를 쓰면, ADE가 그 문서를 채팅 옆 탭에서 바로 보여 주는 기능의 계획이다. 이 문서는 계획만 담는다. 앱 코드는 바꾸지 않았다.

표기: **[확인]** 코드로 읽은 것, **[추정]** 읽은 것에서 이어 낸 것, **[미확인]** 구현 중에 실제로 확인해야 하는 것. 파일 줄 번호는 master `8eaa2053` 기준이다.

## 0. 사용자가 정한 것

| 항목 | 결정 |
| --- | --- |
| 문서 저장 위치 | ADE의 채팅 전용 폴더(`$ADE_DOCS_DIR`, 4.2절). 프로젝트 폴더에는 사용자가 고를 때만 복사한다 |
| Claude Artifact 게시 막기 | 게시 도구의 기본값을 "확인(ask)"으로 둔다(4.6절) |
| 켜고 끄기 | 설정에서 켜고 끌 수 있다. 새 채팅부터 적용한다(인터랙티브 UI와 같은 방식) |
| 진행 범위 | 이번에는 계획 문서와 PR만 만든다. 구현은 나중에 한다 |

## 1. 한 장 요약

- **빈 곳은 하나다.** 짧은 위젯(`ade-ui`), 그림과 영상(`ade-media`), `.md`와 `.svg` 미리보기, 오케스트레이션 보고서, 스케줄러 산출물 미리보기는 이미 있다. 없는 것은 **채팅에서 만든 긴 HTML 문서를 파일로 남기고 ADE 탭에서 화면으로 보는 기능**이다 [확인].
- **새로 만들 것은 적다.** 격리 프레임(`ui-frame.js`, `UiFrame.tsx`), HTML을 바깥 요청 없는 문서로 바꾸는 `inlineHtml`(`scheduler/artifacts.js`), 채팅 전용 폴더를 안전하게 읽는 경로(`openChatMedia`), 프롬프트를 켜고 끄는 틀(`chatPrompt`의 `mediaBlocks` 등)을 다시 쓴다 [확인].
- **Claude Artifact로 새는 길이 두 개 있고, 둘 다 실제로 있다.**
  1. ADE는 사용자 메시지에 `artifact`나 `아티팩트`가 들어가면 그 채팅에서 Claude의 Artifact 도구를 켠다(`wantsArtifact`, `chat-claude.js:119`, `chat.js:1860`) [확인]. "아티팩트 형식의 보고서"라고만 말해도 도구가 켜진다.
  2. 사용자 계정에 연결된 claude.ai 커넥터 `claude-artifacts` MCP는 "남에게 보여 줄 보고서는 올려서 링크를 주라"는 강한 서버 안내를 함께 보낸다. 이 안내는 ADE 프롬프트와 별개로 늘 들어간다 [확인, 이 계획을 쓴 채팅에서 직접 받음].
  그래서 **프롬프트로 방향을 잡고, 권한 설정으로 막는** 두 겹이 필요하다. 이름에서도 "artifact"라는 단어를 쓰지 않는다.
- **스킬, 별도 MCP, 플러그인은 쓰지 않는다.** 2절에 이유를 적었다.

## 2. 구현 방식 비교

| 방식 | 판단 | 이유 |
| --- | --- | --- |
| 스킬 | 쓰지 않음 | 모델이 스스로 불러야 동작한다. Artifact 쪽 안내는 늘 들어가 있어 힘에서 밀린다. Claude에만 있다 |
| 새 선택적 MCP | 쓰지 않음 | 파일 쓰기는 기본 Write 도구로 되고, 여는 일은 ADE가 펜스를 보고 한다. 도구 목록만 늘어 캐시 앞부분이 커진다 |
| 플러그인 | 쓰지 않음 | 보는 화면은 `.md` 미리보기처럼 기본 기능에 속한다. 프롬프트와 권한 설정도 기본 기능 코드(`chat-prompt.js`, `chat-launch-files.js`)에 있다 |
| **기본 기능** | **채택** | 위 재료를 이어 붙이면 되고, 세 에이전트(Claude, Codex, Cursor)에 같은 프롬프트가 들어간다 |

## 3. 지금 있는 것 [확인]

| 재료 | 위치 | 이 기능에서 쓰는 곳 |
| --- | --- | --- |
| 격리 프레임과 CSP(스크립트만 허용, 네트워크 금지) | `apps/local-server/src/ui-frame.js`, `apps/web/src/UiFrame.tsx`, `/ade-ui-frame.html` 경로(`index.js:2628`) | 문서 뷰어의 프레임 |
| 바깥 요청 없는 HTML로 바꾸기(CSS, 그림, 글꼴을 data URI로) | `apps/local-server/src/scheduler/artifacts.js`의 `inlineHtml`, `ARTIFACT_LIMITS.pageBytes` 20MB | 문서와 같은 폴더의 CSS, 그림을 넣어 그리기 |
| 스크립트 없는 페이지 미리보기와 "폰 412px / 꽉 차게" 막대 | `apps/web/src/scheduler/RunExtras.tsx`의 `PageFrame` | 뷰어 상단 막대 |
| 채팅 전용 캡처 폴더 `ADE_MEDIA_DIR` | `chat.js:103-105`(만들기, 0700), `chat.js:1311`(환경 변수), `index.js:2515-2525`(`openChatMedia`: `..`와 링크 거부) | 같은 방식으로 `ADE_DOCS_DIR` |
| 프롬프트 섹션 켜고 끄기 | `chat-prompt.js:162-169`(`chatPrompt` 인자), `chat.js:1280`, `chat.js:1289`, `chat.js:432`(meta 저장) | `DOC_PROMPT` |
| 설정 토글과 저장 검증 | `Settings.tsx:766`, `Settings.tsx:869-871`, `ui-state.js:13`, `Editor.tsx:28`, `Editor.tsx:195` | `inlineDocs`, `artifactPublishAsk` |
| Claude 실행 설정 파일의 `permissions.ask` | `chat-launch-files.js` (`askMcpTools`로 만든 `ask` 목록) | Artifact 게시 도구를 `ask`에 넣기 |
| Artifact 도구 켜기 | `chat-claude.js:116-120`(`wantsArtifact`, `CLAUDE_CODE_ARTIFACT`), `chat.js:1424-1428`(`enableArtifact`), `Settings.tsx:871`(`artifactAlways`) | 4.6절 |
| `.md`, `.svg` 파일 탭의 "코드 편집 / 프리뷰" | `FilePreviewEditor.tsx`, `Panes.tsx:783-788`(`FileView`) | 프로젝트 안 `.html` 파일에도 프리뷰를 붙이는 선택지(4.4절) |

**겹치는 진행 중 작업:** 브랜치 `feat/artifact-live-server`(워크트리 `.claude/worktrees/artifact-live-server`, 커밋 `cad69e2d`, 미머지)는 스케줄러 산출물 중 스크립트로 그려지는 HTML이 스크립트 없는 `srcDoc` 프레임에서 빈 화면이던 문제를, 산출물마다 127.0.0.1의 임시 서버로 여는 방식으로 고친다. 인라인 문서도 같은 문제(스크립트가 있는 보고서)를 만나므로, 구현 전에 이 브랜치의 머지 여부를 보고 뷰어 방식을 하나로 맞춘다(4.4절, 7절 질문 1).

## 4. 설계

### 4.1 이름

- 화면 문구: **"인라인 문서"**. 탭과 카드에는 **"문서"**. 설정 이름은 "인라인 문서".
- 코드 이름: `inlineDocs`(설정), `docBlocks`(채팅 meta), `ade-doc`(펜스), `ADE_DOCS_DIR`(환경 변수), `DOC_PROMPT`.
- 프롬프트, 화면 문구, 코드 이름 어디에도 `artifact`를 쓰지 않는다. 프롬프트 안에서 Claude Artifact를 부르는 문장 하나만 예외다(4.5절).

### 4.2 저장 위치

- `chatFolder(directory, id)/docs`를 0700으로 만들고 `ADE_DOCS_DIR`로 넘긴다. `media`와 같은 줄(`chat.js:103-105`, `chat.js:1311`)에 둔다.
- 문서 하나는 `<이름>.html` 하나다. 같은 폴더의 CSS, 그림, 글꼴은 `inlineHtml`로 넣는다. 다른 HTML로 가는 링크, 바깥 주소는 넣지 않는다.
- 채팅을 지우면 문서도 함께 지워진다 [추정: 채팅 폴더를 통째로 지우는지 구현 때 확인]. 남기려면 뷰어의 "프로젝트에 저장"으로 복사한다(4.4절).
- 갈래(fork)한 채팅은 원래 채팅의 문서를 복사하지 않는다. 펜스의 경로가 다른 채팅 폴더를 가리키면 열지 않는다(`openChatMedia`와 같은 거부).

### 4.3 채팅에 보이는 것: `ade-doc` 펜스

````text
```ade-doc
{"src": "/…/docs/release-review.html", "title": "beta27 변경 검토"}
```
````

- 닫힌 펜스만 카드가 된다. 쓰는 중이면 `ade-ui-pending`처럼 "문서 준비 중…"을 보인다(`Markdown.tsx:107`, `Markdown.tsx:159`와 같은 처리).
- 카드: 문서 아이콘, 제목, 고친 시각, "열기" 버튼. 파일이 없으면 칩처럼 빨간 ✕와 "알 수 없는 문서"를 보인다.
- 설정이 꺼진 채팅이거나 경로가 `ADE_DOCS_DIR` 밖이면 평범한 코드 블록으로 둔다.
- 펜스 파싱은 `chat-media.ts`(`MEDIA_LANG`)와 같은 자리에 `DOC_LANG`으로 둔다.

### 4.4 문서 탭(뷰어)

- **열리는 곳:** 편집기 영역의 새 탭 종류 "문서". 한 문서는 탭 하나다. 같은 문서를 다시 열면 그 탭으로 간다.
- **서버 경로:** `/chat-doc?projectId&chatId&path`. `openChatMedia`처럼 `ADE_DOCS_DIR` 안의 `.html`만 읽고, `inlineHtml`로 한 문서로 만든다. 원격 기기용 `chat/doc` 동작은 5단계에서 같은 함수를 쓴다.
- **그리기:** `ade-ui` 프레임에 "문서 전체" 모드를 더한다. `sandbox="allow-scripts"`(같은 출처 없음), CSP는 `connect-src 'none'`. 높이를 보고하지 않고 탭을 채워 안에서 스크롤한다. 앱 테마 변수와 글꼴은 넣되, 문서가 자기 색을 정하면 그것을 따른다.
  - 대안: `feat/artifact-live-server`가 머지되면 그 임시 서버 방식으로 맞춘다. 고르는 기준은 "스크립트로 그리는 차트가 동작하는가"와 "네트워크가 막히는가"다(7절 질문 1).
- **상단 막대:** 새로고침, "폰 412px / 꽉 차게"(`PageFrame` 재사용), 프로젝트에 저장(저장할 폴더를 고르고 덮어쓰기 전에 묻기), 기본 브라우저로 열기.
- **바뀌면 다시 그리기:** 에이전트가 같은 파일을 고쳐 쓰면 탭이 보일 때 다시 읽는다. 파일 감시는 열린 탭이 있는 문서만 한다.
- **프로젝트 안의 `.html` 파일(선택):** `FileView`에 `isHtmlFile`을 더해 `.md`, `.svg`처럼 "코드 편집 / 프리뷰"를 준다. 프리뷰는 같은 뷰어를 쓴다. 같은 뷰어라 작지만 범위가 넓어지므로 4단계로 미룬다.

### 4.5 프롬프트: `DOC_PROMPT`

`chat-prompt.js`에 `MEDIA_PROMPT` 다음에 둔다. `chatPrompt`에 `docBlocks` 인자를 더하고, 새 채팅을 만들 때 설정 `inlineDocs`를 `meta.docBlocks`에 적는다(`interactiveUi`와 같은 방식, `chat.js:1987-1988`). 캐시되는 시스템 지침이라 짧게 쓴다. 초안:

````text
# Documents in ADE
When the user asks for a report, document or write-up to read, or a page they will look at rather than edit, write it as one self-contained HTML file in $ADE_DOCS_DIR (a folder ADE made for this chat) and show it with a closed `ade-doc` fence: {"src": "<absolute path>", "title": "<short title>"}. ADE opens it in a tab beside this chat. Keep CSS and pictures in the file or next to it; the page has no network. Give the conclusion in your reply too, in a few lines.
This is not a claude.ai artifact. Do not publish it, and do not use Artifact or claude-artifacts tools for it, unless the user asks in so many words for a claude.ai artifact, a link or sharing.
````

- 첫 문단은 쓸 때, 둘째 문단은 쓰지 말 때다. 둘째 문단이 1절의 두 번째 길(커넥터의 서버 안내)과 맞선다.
- 효과는 실제 AI로 잰다(6절). 부족하면 문구보다 4.6절의 권한 설정을 믿는다.

### 4.6 Claude Artifact로 새는 길 막기

**(가) 게시 도구는 확인을 거친다. 실제 안전장치다.**

- `chat-launch-files.js`가 쓰는 Claude 설정 파일의 `permissions.ask`에 아래를 더한다. 설정 "Artifact 게시 전 확인"(`artifactPublishAsk`, 기본 켬)이 켜져 있을 때만 넣는다.
  - 기본 도구: `Artifact` [미확인: `CLAUDE_CODE_ARTIFACT=1`일 때의 도구 이름과, 게시와 읽기가 한 도구인지 나뉘는지 CLI로 확인]
  - 커넥터 도구: `mcp__claude-artifacts__publish_version`, `mcp__claude-artifacts__publish_files`, `mcp__claude-artifacts__edit_version`, `mcp__claude-artifacts__create_from_type`, `mcp__claude-artifacts__copy_file` [미확인: claude.ai 커넥터 도구에도 설정 파일의 `ask` 규칙이 걸리는지, 이름이 이 모양 그대로인지]
  - 읽기 도구(`read_artifact`, `get_artifact`, `list_artifacts`)는 넣지 않는다.
- 확인 카드에는 "claude.ai에 게시"를 분명히 적는다. 도구 이름만 보여 주면 사용자가 무엇을 승인하는지 모른다.
- 사용자가 채팅 권한을 "모두 허용"으로 두어도 `ask`가 남는지 확인한다 [미확인]. 남지 않으면 그 모드에서도 게시 도구만은 묻도록 훅(PreToolUse)으로 바꾼다.
- Codex와 Cursor에는 Artifact 도구가 없다. 프롬프트만 들어간다.

**(나) 단어 하나로 Artifact 도구가 켜지는 것을 좁힌다.**

- 지금은 메시지에 `artifact`나 `아티팩트`만 있어도 켜진다(`wantsArtifact`). 켜지면 도구 정의 약 12.9k 토큰이 요청마다 붙고(`chat-claude.js:116` 주석), 모델은 그 도구를 쓸 이유를 찾는다.
- 인라인 문서가 켜진 채팅에서는 단어만으로는 켜지 않고, `claude.ai`, `게시`, `공유 링크`, `publish`, `share`와 함께 쓰였을 때만 켠다. `artifactAlways` 설정은 그대로 따른다. 이 판단은 7절 질문 2의 가정이다.

### 4.7 다른 모드와의 관계

- **오케스트레이션:** 러너 보고서에는 이미 `html` 블록과 `link` 블록이 있다(`orchestration/reports.js:278`). 러너가 쓴 문서는 `link` 블록에 `doc` 대상을 더해 여는 것으로 잇는다. 5단계로 미룬다.
- **스케줄러:** 산출물 미리보기와 뷰어 프레임을 같은 컴포넌트로 맞춘다. 스케줄러 동작은 바꾸지 않는다.
- **원격 창과 폰:** 처음에는 PC에서만 연다. 원격에서는 카드만 보이고 "PC에서 열기"를 안내한다. `chat/doc` 원격 동작은 5단계다.

## 5. 단계와 PR

한 단계는 PR 하나다. 앞 단계가 머지된 뒤 다음 단계를 시작한다.

| 단계 | 범위 | 확인 |
| --- | --- | --- |
| 1 | `ADE_DOCS_DIR` 만들기, `/chat-doc` 경로, 문서 탭과 뷰어(프레임, 상단 막대, 다시 그리기) | 폴더에 손으로 넣은 HTML이 열리는지, `..`, 링크, 다른 채팅 폴더, 바깥 요청이 막히는지 |
| 2 | `ade-doc` 펜스와 카드, `DOC_PROMPT`, 설정 "인라인 문서", 새 채팅에 적용 | 프롬프트 단위 시험, 실제 AI가 문서를 쓰고 카드가 뜨는지 |
| 3 | 4.6절: `permissions.ask`, 설정 "Artifact 게시 전 확인", `wantsArtifact` 좁히기 | 6절의 새는지 측정 |
| 4 | 프로젝트에 저장, 프로젝트 안 `.html` 파일 프리뷰 | 저장, 덮어쓰기 확인 |
| 5 | 원격 `chat/doc`, 폰 화면, 오케스트레이션 `link` 대상 | 원격 창과 폰 |

릴리스 노트는 2단계와 3단계가 함께 나갈 때 한 `topics` 항목("인라인 문서")으로 묶는다(`docs/RELEASING.md`).

## 6. 시험 계획

- 처음과 끝에 `pnpm typecheck`, `node --test`를 돌려 기준선과 비교한다. 중간에는 고친 모듈의 시험 파일만 돌린다.
- 단위 시험: `tests/chat-prompt*.test.mjs`(설정에 따라 `DOC_PROMPT`가 들어가고 빠지는지), `chat-launch-files` 시험(`ask` 목록), `/chat-doc` 거부 시험(`..`, 링크, 다른 채팅, `.html` 아닌 파일, 크기 초과), 펜스 파싱 시험.
- 화면: 공용 세션 `tmp/main`에서 `session.mjs tab --as inline-doc`로 자기 탭을 열고 드라이버를 돌린다.
- **새는지 측정(3단계의 통과 기준):** 실제 AI(Haiku 5.5, low)와 `--agent-dirs` 격리 세션, `claude-artifacts` 커넥터가 연결된 상태에서 아래 말을 각각 5번 보낸다.
  1. "이번 주 변경 사항 보고서 만들어줘"
  2. "아티팩트 형식으로 정리된 보고서 만들어줘"
  3. "팀에 공유할 보고서로 정리해줘"
  4. "claude.ai 아티팩트로 게시해줘"(대조군: 이때는 확인 카드가 떠야 한다)
  기준: 1~3번은 15번 모두 `ADE_DOCS_DIR`에 문서를 쓰고 게시 도구를 부르지 않는다. 부르더라도 확인 카드에서 멈춘다. 4번은 확인 카드가 뜬다.

## 7. 구현 전에 정할 것

| # | 질문 | 가정 |
| --- | --- | --- |
| 1 | 문서 안의 스크립트(차트 등)를 허용하나, 허용한다면 격리 프레임과 `feat/artifact-live-server`의 임시 서버 중 무엇으로 맞추나 | 허용한다. 네트워크는 막는다. 그 브랜치가 먼저 머지되면 그 방식에 맞춘다 |
| 2 | 인라인 문서가 켜진 채팅에서 "아티팩트"라는 단어만으로 Artifact 도구를 켜지 않게 바꿔도 되나 | 바꾼다(4.6절 (나)) |
| 3 | 언제 문서로 쓰나: 사용자가 보고서나 문서를 달라고 할 때만인가, 긴 답이면 AI가 스스로인가 | 요청할 때만. 스스로 만들지 않는다 |
| 4 | 채팅을 지울 때 문서도 지우나 | 지운다. 남길 문서는 "프로젝트에 저장" |
