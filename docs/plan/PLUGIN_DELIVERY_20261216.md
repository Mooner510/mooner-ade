# 내장 플러그인 서버 배포와 공개/내부 구분 (2026-12-16)

상태: **1단계 구현 중**(브랜치 `feat/builtin-plugin-updates`). 결정은 2026-12-16 사용자 답변을 따릅니다. 동작의 정본은
[PLUGINS.md](../PLUGINS.md#내장-플러그인)와 [RELEASING.md](../RELEASING.md)이고, 이 문서는 왜 그렇게 했는지를 적습니다.

## 1. 왜 하는가

내장 플러그인 4개(`ade-control`, `agent-bus`, `orchestrator`, `scheduler`, `apps/desktop/builtin-plugins/`)는 ADE 앱 안에 들어 있어서, 고치면
ADE를 릴리스해야 사용자에게 갑니다. 이 4개도 별도 경로로 받게 하면 플러그인만 바뀐 변경은 ADE 릴리스 없이 반영됩니다.

**효과의 한계(실측).** 내장 폴더를 건드린 커밋 54개(최근 400개 중) 가운데 48개는 로컬 서버나 화면도 같이 바꿨습니다. 플러그인만 바뀐 것은 6개입니다.
내장 플러그인은 합쳐서 약 2천 줄의 얇은 연결층이고, 스케줄러의 화면, 엔진, 이슈 DB와 오케스트레이션 본체는 `apps/web`, `apps/local-server`에 있습니다.
그래서 이 작업만으로 줄어드는 ADE 릴리스는 약 1할이고, 나머지는 4.2의 화면 이전이 있어야 줄어듭니다.

## 2. 결정 사항

| 항목 | 결정 |
|---|---|
| 방식 | 하이브리드. 앱 안의 판은 씨앗으로 남기고, 서버에 더 높은 호환 판이 있으면 그것으로 교체. 처음 실행, 오프라인, 계정 없는 사용자도 4개가 그대로 동작 |
| 내부 플러그인(`mooner-ade-plugins`) | 지금 그대로. 비공개 저장소, Hub 로그인한 계정의 기기에만 배포 |
| 저장소 | `Mooner510/mooner-ade-builtin-plugins`(공개, 릴리스 전용). 소스는 `mooner-ade`에 둠 |
| 확인 주기 | 앱 시작 1분 뒤와 10분마다, 웹 주소(`releases/latest/download/...`)로 |
| 적용 시점 | 다음 앱 시작 때. 설정의 "지금 적용"은 그 플러그인만 다시 시작 |
| 계정 없는 사용자 | 받는다(계정 불필요) |
| 패키징 | 플러그인별 zip. 공용 파일(`mcp-shared.mjs`, `host-channel.mjs`, `agent-options.mjs`)을 zip 안에 넣고 import를 `./`로 고침 |
| 서명 | **강제하지 않음**(3장) |

## 3. 별도 공개 저장소로 하는 이유, 서명을 쓰지 않는 이유

- **공개 ADE가 개인 서버(Hub)에 기대지 않습니다.** Hub 방식은 로그인하지 않은 호출에 주는 익명 경로를 서버에 새로 열어야 하고, 서버가 내려가면 공개 ADE의 업데이트도 멈춥니다.
- **경계가 물리적입니다.** 공개 여부를 필드로 구분하면 실수로 내부 플러그인이 나갈 수 있지만, 저장소가 다르면 그럴 수 없습니다.
- **같은 저장소(`Mooner510/mooner-ade`)의 릴리스에 올리면 안 됩니다.** 앱 업데이트가 그 저장소의 `/releases/latest`를 읽으므로(`apps/desktop/src/updater.js`) 플러그인 릴리스가 섞이면 앱이 엉뚱한 릴리스를 최신으로 봅니다.
- **GitHub API 호출 한도.** 인증 없는 API는 IP당 시간당 60회이고, 앱 업데이트가 사무실 IP에서 10분마다 확인하다 한도(HTTP 403)를 쓴 전례가 있어서, 확인은 API가 아니라 웹 주소로 합니다.
- **서명은 쓰지 않습니다.** 앱 본체 업데이트도 같은 GitHub 계정이 올린 릴리스를 믿고 있고, 지금 서명 공개키 목록(`release-keys.js`)은 비어 있어 앱도 서명을 확인하지 않습니다. 같은 계정의 CI가 갖는 키는 계정이 털리면 함께 털리므로 보안을 더하지 않고 키 관리만 늘립니다. 서명을 켜는 방법은 `docs/RELEASE_SIGNATURES.md`에 적었습니다.
- **대신 둔 방어**: `SHA256SUMS` 일치, 코드에 고정한 저장소와 호스트, 4개 id만 허용, 낮은 버전 거부(받아 본 최고 버전을 기억), `hostContract` 범위, 받은 판이 1분 안에 3번 죽으면 씨앗으로 복귀.

## 4. 구현

### 4.1 1단계(이 브랜치)

**ADE**
- `apps/desktop/src/builtin-updates.js`(새): 확인, 받기, 검사, 보관(`<userData>/builtin-updates/<id>/<버전>/`), 상태(`state.json`: 최고 버전, 나쁜 버전, 호환 때문에 건너뛴 버전), 시작 때 고르기(`pick`, 한 번 정하면 그 실행 동안 바꾸지 않음), `apply`, `markBad`, 사본 정리.
- `plugin-core.js`: `rescan()`이 씨앗 스캔 결과를 `builtinUpdates.pick`에 통과시킴. 받은 판도 `item.builtin`이라 승인 면제, 공유 프로세스, 앱 내부 요청, `autoApprove`가 그대로 따라감. 3번 죽으면 `markBad`와 재스캔, `restart`는 `apply`, `revertBuiltin`, 스냅샷 행의 `builtinUpdate`.
- `plugins.js`: 만들고 연결, 시작과 정지, `revertBuiltin` 핸들러. 개발용 `ADE_BUILTIN_UPDATES=off`, `ADE_BUILTIN_UPDATES_URL`(이 PC의 주소만).
- 화면: 설정 → 플러그인 상세에 "새 버전 vX를 받았습니다. 다음 앱 시작 때 적용됩니다"와 "지금 적용", "앱 안 버전으로 되돌리기"(`PluginSettings.tsx`).
- 호환 번호: 4개 `plugin.json`에 `hostContract: 1`, 지원 범위 `HOST_CONTRACT`, 허용 표 동결(`builtinRequests`, `tests/builtin-updates.test.mjs`).

**빌드와 배포**
- `scripts/build-builtin-plugins.mjs`: zip 4개, `plugin-releases.json`, `SHA256SUMS`. 낮은 버전, "같은 버전인데 내용이 바뀜"은 실패.
- `.github/workflows/builtin-plugins.yml`: PR에서는 빌드와 검사만, master 푸시에서 어떤 플러그인 버전이 올랐을 때만 공개 저장소에 릴리스(매번 4개 전부).

### 4.2 2단계: 스케줄러 화면을 플러그인이 그리기 (별도 설계, 범위 밖)

스케줄러는 2026-12-05에 앱 본체 기능으로 한꺼번에 들어왔습니다(서버 코어, 화면, 빠른 실행이 같은 날 커밋). 그때의 플러그인 화면 규격은 상태, 정보, 입력칸, 버튼의 텍스트 위젯(v1)과 콘솔 탭(v2)이었고 노드 그래프 편집기나 이슈 보드를 그릴 수 없었습니다. 격리된 프레임에서 화면을 그리는 길(`ui.orchestration`, API v5)은 그 뒤에 생겼고 오케스트레이션 화면 하나만 대상입니다. 스케줄러를 옮기려면 같은 방식의 `ui.scheduler`와 화면이 `sched/*` 요청을 안전하게 쓰는 다리가 필요하며, 보안 면에서 가장 큰 변경이라 따로 설계합니다. 이것이 되어야 스케줄러의 화면과 엔진 변경이 ADE 릴리스 없이 갑니다. "플러그인으로 해야 한다"는 규칙이나 결정은 코드와 문서에서 찾지 못했고, 위는 이력에서 읽은 경위입니다.

## 5. 배포 순서와 사용자 확인이 필요한 일

1. **ADE를 먼저 릴리스**(로더 포함). 로더가 없는 옛 ADE는 공개 저장소를 보지 않으므로 안전합니다.
2. 공개 저장소 `Mooner510/mooner-ade-builtin-plugins` 생성, 쓰기 토큰(그 저장소 하나에만 Contents write) 발급과 저장소 비밀값 `BUILTIN_PLUGINS_TOKEN` 등록.
3. 첫 플러그인 릴리스. 실제 업데이트로 한 바퀴 확인.

저장소 생성, 토큰, 푸시, PR, 머지, ADE 릴리스(버전은 그때 질문)는 사용자 확인 뒤에 합니다.

## 6. 알려진 한계

- 서버가 씨앗에서 직접 import하는 파일(`index.js`와 `orchestration/rules.js`의 `bus.mjs`, `mcp-shared.mjs`, `agent-options.mjs`)은 이 경로로 바뀌지 않습니다. 호환 없이 바꾸는 변경은 앱을 먼저 릴리스합니다.
- 씨앗은 다음 앱 릴리스 전까지 그대로입니다. 플러그인 버전을 올린 채 앱을 릴리스하면 새 판이 씨앗에도 들어갑니다.
- 새 판은 다음 앱 시작 때 적용되므로, 업데이트를 받은 직후에는 옛 판이 계속 동작합니다.
- 서명이 없으므로 신뢰의 뿌리는 GitHub 계정입니다. 앱 본체 업데이트와 같은 수준입니다.
