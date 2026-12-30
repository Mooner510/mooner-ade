# ADE CLI 단일 실행 파일

ADE CLI 호스트와 클라이언트는 같은 `ade` 실행 파일을 사용합니다. 명령을 받는 PC에는 MoonerADE 앱, Node.js, npm, Go, SSH 서버가 필요 없습니다. 호스트와 CLI 게이트 0.2.0은 같은 ADE Hub 계정으로 로그인합니다.

## 설치

| 대상 PC | Intel·AMD 64비트 | ARM 64비트 |
| --- | --- | --- |
| macOS | `ade-darwin-amd64` | `ade-darwin-arm64` |
| Linux | `ade-linux-amd64` | `ade-linux-arm64` |
| Windows | `ade-windows-amd64.exe` | `ade-windows-arm64.exe` |

[공개 ADE CLI 릴리스](https://github.com/Mooner510/mooner-ade-cli/releases/latest)에서 대상 PC에 맞는 실행 파일과 `ade-cli-SHA256SUMS`를 받습니다. GitHub 계정 없이 다운로드할 수 있습니다. [터미널 설치 안내](https://github.com/Mooner510/mooner-ade-cli#macos와-linux에서-설치)에는 OS별 설치 명령이 있습니다. 로컬에서 빌드한 경우 체크섬 파일 이름은 `SHA256SUMS`입니다. macOS·Linux는 `uname -m`의 `x86_64`가 amd64이고 `arm64` 또는 `aarch64`가 arm64입니다. Windows는 **설정 → 시스템 → 정보 → 시스템 종류**에서 확인합니다. Windows 대화형 터미널에는 ConPTY를 지원하는 Windows 10 버전 1809 이상이 필요합니다.

macOS 예시입니다. Linux에서는 파일명을 바꾸고 `sha256sum`으로 해시를 계산할 수도 있습니다.

```sh
shasum -a 256 ./ade-darwin-arm64
# 출력값을 체크섬 목록의 같은 파일 항목과 비교
mkdir -p "$HOME/.local/bin"
install -m 755 ./ade-darwin-arm64 "$HOME/.local/bin/ade"
export PATH="$HOME/.local/bin:$PATH"
ade --help
```

macOS에서 브라우저로 받은 빌드가 Gatekeeper에 차단되면 배포 출처와 체크섬을 확인하고 macOS의 해당 파일 실행 승인 절차를 따릅니다. 이 빌드 스크립트는 Apple 공증이나 Windows Authenticode 서명을 수행하지 않습니다.

Windows PowerShell 예시입니다. 설치 폴더를 사용자 PATH에 추가하면 새 PowerShell에서 `ade`로 실행할 수 있습니다.

```powershell
Get-FileHash .\ade-windows-amd64.exe -Algorithm SHA256
# 출력값을 체크섬 목록의 같은 파일 항목과 비교
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\Programs\ADE" | Out-Null
Copy-Item .\ade-windows-amd64.exe "$env:LOCALAPPDATA\Programs\ADE\ade.exe"
& "$env:LOCALAPPDATA\Programs\ADE\ade.exe" --help
```

## 기기 등록과 사용

```sh
ade login --host --name work-pc
ade host
```

로그인 명령이 출력한 주소를 열어 Hub 계정으로 코드를 승인합니다. 게이트의 **CLI 기기와 대화**에서 기기를 선택해 대화하거나, 명령을 허용한 호스트를 터미널 대상으로 지정합니다. `ade host`가 실행되는 동안 같은 계정의 클라이언트가 이 OS 사용자의 권한으로 명령을 실행할 수 있습니다. 메시지 전용 기기는 `ade host --messages-only`로 실행합니다.

다른 PC에서 같은 계정으로 로그인해 명령 전용 클라이언트를 사용할 수 있습니다.

```sh
ade login
ade hosts
ade run work-pc -- 'git status --short'
ade run work-pc -t -- 'claude'
ade profile --alias '작업 PC' --note '빌드 머신' --memory '한국어로 답해 주세요.'
ade message work-pc --provider desktop --text '원격 확인 요청입니다.'
ade message work-pc --provider desktop
```

`ade profile`은 실행한 PC의 프로필을 읽거나 수정합니다. `ade run`은 `--cwd DIR`을 지원하고 원격 프로세스의 종료 코드를 반환합니다. Windows 호스트에는 PowerShell 문법을, macOS·Linux 호스트에는 로그인 셸 문법을 사용합니다. 호스트 종료는 Ctrl+C, 기기 등록 해제는 `ade logout --host`입니다.

### Claude Desktop

Claude Desktop을 사용하는 OS 사용자로 `ade host --messages-only`를 실행합니다. `ade desktop-config`가 출력한 `mcpServers.ade_cli` 항목을 Claude Desktop의 로컬 MCP 설정에 합친 뒤 Desktop을 다시 엽니다. 바이너리를 옮기면 설정을 다시 생성합니다.

Claude Desktop 채팅에서 ADE 받은 편지함을 읽고 답장하도록 요청합니다. `read_inbox`로 받은 메시지를 읽고 `reply`로 답장하거나 `send`로 먼저 보낼 수 있습니다. 받은 편지함은 사용자가 Claude Desktop에서 새 턴을 시작할 때 확인합니다.

### Claude Code CLI

공식 Claude Code CLI에 호스트의 OS 사용자로 로그인하고, 같은 환경에서 `claude`가 PATH에 있는지 확인합니다. `ade host --messages-only --claude-code`를 실행하고 다른 PC에서 `ade message work-pc --provider code --text '안녕하세요'`로 보냅니다. 호스트가 로그인한 Claude 계정으로 답장하며 다음 메시지에서 동일한 Claude Code 세션을 재개합니다.

## Node CLI에서 이어 쓰기

기존 Node 호스트를 종료하고 바이너리를 같은 OS 사용자로 실행합니다. 이전에 `ADE_CLI_STATE_DIR` 또는 `ADE_HUB_URL`을 지정했다면 같은 값을 사용합니다. 기기 등록과 별명·메모·메모리, 받은 메시지와 답장, Claude Code 세션 ID를 기존 SQLite 파일에서 읽습니다. 등록을 유지하려면 교체하기 전에 로그아웃하지 않습니다. Claude Code 세션 재개에도 기존 Claude Code 사용자 환경과 작업 폴더를 사용합니다.

| OS | 기본 상태 위치 |
| --- | --- |
| macOS | `~/Library/Application Support/MoonerADE CLI` |
| Linux | `$XDG_STATE_HOME/mooner-ade-cli` 또는 `~/.local/state/mooner-ade-cli` |
| Windows | `%LOCALAPPDATA%\MoonerADE CLI` |

## 빌드와 상호운용 테스트

빌드 머신에는 Go 1.26 이상이 필요합니다. 저장소 루트에서 다음을 실행합니다.

```sh
sh apps/ade-cli/go/build.sh tmp/ade-cli-go-dist
```

별도 테스트용 MoonerADE Hub 빌드와 v0.39.0에서 추출한 CLI 게이트 0.2.0 디렉터리로 상호운용 테스트를 실행합니다. Node.js는 테스트에서 기존 CLI 및 게이트를 실행하는 데 사용합니다.

```sh
ADE_GO_BIN=tmp/ade-cli-go-dist/ade-darwin-arm64 \
ADE_TEST_HUB_BIN=/path/to/local/hub \
ADE_TEST_GATE_DIR=/path/to/extracted/cli-gate \
node --test tests/ade-cli-go.test.mjs
```
