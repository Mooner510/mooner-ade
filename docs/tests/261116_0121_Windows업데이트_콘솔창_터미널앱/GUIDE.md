# Windows 업데이트 뒤 CMD 창: 실제 릴리스·설치 스크립트 확인

- 일시: 2026-11-16 01:21 (KST) · 브랜치/커밋: `fix/windows-update-console` `c5fa4c2` (기준 `origin/master` 3956ad5)
- 이 GUIDE는 이번 세션에서 확인하지 못한 항목만 담습니다. 모두 확인되면 이 폴더를 삭제합니다.

## 목적
Windows에서 기본 터미널이 Windows Terminal일 때도 업데이트 중에 콘솔(터미널) 창이 한 번도 뜨지 않아야 한다. 이전 버전 도우미가 시작하는 첫 업데이트에서는 창이 뜨더라도, 그 창을 닫는 것만으로 앱이 종료되면 안 된다.

원인: 업데이트 도우미(PowerShell)를 WMI로 띄우면 보이는 콘솔 창이 생기고, `-WindowStyle Hidden`은 창이 생긴 뒤에야 숨기며 Windows Terminal에서는 아예 숨기지 못한다([microsoft/terminal#12464](https://github.com/microsoft/terminal/issues/12464)). 새로 시작한 ADE는 Electron의 기본 동작대로 그 콘솔에 붙어, 창을 닫으면 같이 종료된다. 수정은 도우미를 `CREATE_NO_WINDOW`로 만들고, 새 앱을 `ELECTRON_NO_ATTACH_CONSOLE`로 띄우며, 콘솔에 붙은 채 시작한 앱은 스스로 분리된 복사본으로 다시 시작하는 것이다.

격리 사본(`t-update-win.mjs`)으로 하는 확인은 끝났다(Windows 10에서도 기본 터미널을 Windows Terminal로 지정해 재현할 수 있다: [TESTING_GUIDE](../../TESTING_GUIDE.md) 9절). 아래는 격리 사본으로는 할 수 없는 항목만 남았다.

## 미확인 항목
| 항목 | 못 한 이유·필요한 것 | 확인 절차 | 기대 |
|---|---|---|---|
| 1. 실제 릴리스로 업데이트 | 이 수정이 들어간 릴리스가 있어야 한다 | Windows Terminal 기본 상태에서 설치된 앱을 수정된 릴리스로 올리고, 이어서 그다음 릴리스로 한 번 더 올린다 | 첫 업데이트는 터미널 창이 있어도 닫아도 앱이 살아 있고, 두 번째 업데이트부터는 창이 아예 뜨지 않는다 |
| 2. 설치 스크립트 직후의 앱 | 설치 스크립트는 `master`의 것을 받아 실제 설치 위치(`%LOCALAPPDATA%\Programs\MoonerADE`)와 바로 가기를 바꾼다. 격리해서 돌릴 수 없고, 이 세션에서는 문법 검사(`ParseFile` 오류 0)만 했다 | 수정이 `master`에 올라간 뒤 README의 설치 명령을 실행하고, 앱이 뜬 다음 그 PowerShell 창을 닫는다 | 앱이 계속 실행된다(`ELECTRON_NO_ATTACH_CONSOLE`을 이 실행에만 넣고 지운다. 실행 뒤 `$env:ELECTRON_NO_ATTACH_CONSOLE`이 비어 있어야 함) |

## 참고
- 관련 파일: `apps/desktop/src/update-windows.js`, `console-detach.js`, `updater.js`, `main.js`, `scripts/verify/t-update-win.mjs`, `console-watch.ps1`, `console-tool.ps1`.
