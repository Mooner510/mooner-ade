# ADE CLI

ADE CLI는 같은 MoonerADE Hub 계정으로 등록한 PC에서 터미널 명령 한 건을 실행하고 결과를 받는 도구입니다. 호스트와 클라이언트는 Hub에 WebSocket으로 연결합니다. PC에 SSH 서버 설정이나 인바운드 포트가 필요 없습니다.

## 설치

호스트와 클라이언트 각각에 Node.js 24.21 이상을 설치하고 같은 설치 패키지를 사용합니다. 아래 명령은 Windows PowerShell, macOS, Linux에서 실행할 수 있습니다.

```sh
npm install --global ./ade-cli.tgz
ade --help
```

PowerShell의 스크립트 실행 정책으로 npm 실행이 막힌 경우 `npm.cmd install --global ./ade-cli.tgz`로 설치하고 `ade.cmd`를 사용합니다.

Linux에서는 PTY 모듈을 빌드하기 위해 Python 3, make, C++ 컴파일러가 필요합니다. Windows는 ConPTY를 지원하는 Windows 10/11이 필요합니다. [node-pty 요구 사항](https://github.com/microsoft/node-pty#dependencies)

저장소에서 설치 패키지를 만들려면 루트에서 아래 명령을 실행합니다.

```sh
pnpm install --frozen-lockfile
node apps/ade-cli/pack.mjs
npm install --global ./tmp/ade-cli-package/ade-cli.tgz
```

## 실행

명령을 받을 PC에서 실행합니다. 로그인 명령이 표시하는 Hub 주소를 브라우저에서 열고 코드를 승인합니다.

```sh
ade login --host --name work-pc
ade host
```

다른 PC에서 같은 Hub 계정으로 로그인하고 호스트를 골라 실행합니다.

```sh
ade login
ade hosts
ade run work-pc -- 'git status --short'
ade run work-pc --cwd /path/to/repo -- 'codex exec "이 변경을 점검해줘"'
ade run work-pc -t -- 'claude'
```

호스트에서 이미 설치하고 로그인한 AI CLI를 사용할 수 있습니다. Windows 호스트의 명령은 PowerShell 문법을 쓰고 macOS·Linux 호스트는 로그인 셸 문법을 씁니다. `--` 뒤에는 호스트 셸에서 평가할 문자열 한 개를 전달합니다. 기본 작업 폴더는 `ade host`를 시작한 폴더입니다.

기본 모드는 파이프로 전달한 stdin과 분리된 stdout·stderr를 지원합니다. `-t`는 stdout에 합쳐진 PTY 출력과 대화형 입력·창 크기를 전달합니다. 호출자는 원격 프로그램의 종료 코드로 결과를 확인할 수 있습니다. 같은 이름의 호스트가 여러 개면 `ade hosts --json`에 나온 ID를 사용합니다.

호스트를 중지하려면 호스트 터미널에서 Ctrl+C를 누릅니다. 등록까지 해제하려면 호스트에서 `ade logout --host`를 실행합니다. 클라이언트 등록은 `ade logout`으로 해제할 수 있습니다.

## 접근 권한

Hub가 같은 계정의 활성 기기만 연결합니다. `ade host`를 실행하는 동안 해당 계정으로 연결한 CLI 클라이언트는 호스트를 시작한 OS 사용자의 권한으로 명령을 실행합니다. Hub가 전달한 기기 정보와 공개 키를 신뢰하며, 기존 Noise 링크를 사용해 명령과 출력을 암호화합니다. CLI 전용 프로토콜로 접속하며 한 번의 연결로 명령 하나를 실행합니다.

기기 토큰과 키는 실행한 OS 사용자의 로컬 상태에 보관합니다. macOS·Linux는 사용자 전용 파일 권한을, Windows는 사용자 프로필의 파일 권한을 사용합니다.
