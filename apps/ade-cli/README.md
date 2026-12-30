# ADE CLI

ADE CLI는 같은 MoonerADE Hub 계정으로 등록한 PC에서 터미널 명령 한 건을 실행하고 결과를 받는 도구입니다. 호스트와 클라이언트는 Hub에 WebSocket으로 연결합니다. PC에 SSH 서버 설정이나 인바운드 포트가 필요 없습니다.

## 설치

대상 PC에 맞는 실행 파일을 [공개 ADE CLI 릴리스](https://github.com/Mooner510/mooner-ade-cli/releases/latest)에서 받으세요. [Go 실행 파일 설치 안내](go/README.md)에서 설치와 데이터 승계 절차를 확인할 수 있습니다.

### 기존 Node.js 패키지 빌드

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

## 기기별 정보와 메시지


```sh
ade login --host --name work-pc
ade host --messages-only
# 또는 명령 실행과 대화형 터미널을 함께 허용
ade host
```

별명·메모·메모리는 호스트 OS 사용자 프로필의 로컬 DB에 저장되며 프로세스 종료, 재부팅, 로그아웃 뒤에도 남습니다. 상태 폴더를 삭제하거나 다른 OS 프로필로 바꾸면 그 데이터에 접근할 수 없습니다. 호스트에서 직접 설정할 수도 있습니다.

```sh
ade profile --alias '작업 PC' --note '빌드 머신' --memory '대화는 한국어로 답해 주세요.'
```

## 원격 Claude와 메시지 주고받기

### 공식 Claude Desktop

Claude Desktop을 사용하는 것과 같은 OS 사용자로 호스트를 실행하고 `ade desktop-config`를 실행합니다. 출력된 `mcpServers.ade_cli` 항목을 Claude Desktop의 로컬 MCP 설정에 추가하고 Claude Desktop을 다시 엽니다. 이미 설정한 다른 MCP 서버가 있다면 그 항목들과 합쳐 저장합니다. [Claude Desktop 로컬 MCP 설정](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)

다른 PC에서 `ade message HOST --provider desktop --text TEXT`로 메시지를 보냅니다. 해당 PC의 Claude Desktop 채팅에서 “ADE 받은 메시지를 확인하고 답장해 줘”라고 요청하면 `read_inbox`와 `reply` 도구로 답장을 돌려보낼 수 있습니다. Desktop에서 먼저 보낼 때는 `send` 도구를 사용합니다. 로그인한 Desktop 계정이 Claude 응답을 만들고 ADE CLI는 기기 간 메시지를 전달합니다. Desktop이 새 턴을 시작해야 받은 메시지를 조회할 수 있습니다.

### 공식 Claude Code CLI

호스트를 실행하는 OS 사용자로 Claude Code에 먼저 로그인하고, 같은 환경의 PATH에서 `claude`를 실행할 수 있게 합니다. `ade host --messages-only --claude-code`를 실행하고, 다른 PC에서 `ade message HOST --provider code --text TEXT`로 메시지를 보냅니다. CLI는 호스트의 별도 대화 세션을 열고 후속 메시지에서 그 세션을 이어갑니다. 메시지 응답은 내장 도구와 MCP 서버를 비운 상태에서 실행되며, ADE CLI 전용 메모리가 문맥으로 들어갑니다.

동일한 Hub 계정의 ADE CLI 터미널에서도 메시지를 보낼 수 있습니다.

```sh
ade message work-pc --provider desktop --text '원격 확인 요청입니다.'
ade message work-pc --provider desktop
```

메시지와 답장은 CLI 호스트에 보관합니다. 같은 ADE Hub 계정에 등록된 클라이언트는 연결된 호스트의 대화와 프로필을 열 수 있습니다. 호스트당 Desktop과 Code 대화를 각각 유지합니다. Claude 계정은 PC별로 달라도 됩니다. 호스트가 오프라인일 때 새 메시지를 보내려면 다시 연결될 때까지 기다려야 합니다.
