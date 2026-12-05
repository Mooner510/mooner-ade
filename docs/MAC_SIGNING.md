# macOS 서명

macOS는 개인정보 권한(문서·다운로드 폴더, 앱 관리, 전체 디스크 접근)과 키체인 항목의 접근 목록에서 앱의 서명을 검사한다. 릴리스는 자체 서명 인증서로 앱의 서명 조건을 유지한다. Apple 개발자 계정 없이 서명할 수 있으며 첫 실행의 Gatekeeper 경고에는 공증이 필요하다.

- 서명 조건은 `identifier "com.mooner.ade" and certificate leaf = H"<인증서 지문>"`이다. 같은 인증서는 이 조건을 유지한다.
- 로그인 키체인은 앱 목록을 확인한 뒤 서명 파티션도 검사한다. 자체 서명 앱에는 Apple Team ID가 없어 파티션이 빌드의 코드 해시로 기록된다. 자체 서명 인증서를 유지해도 키체인에 저장된 승인이 다음 빌드까지 이어진다는 보장은 없다. [Apple securityd의 서명 분류](https://github.com/apple-oss-distributions/Security/blob/main/securityd/src/clientid.cpp)
- 인증서를 바꾸면 모든 사용자가 승인을 한 번 더 해야 한다. `.p12`는 잃어버리지 않게 보관하고, 저장소에는 넣지 않는다.
- macOS 업데이트는 서명된 전체 zip만 쓴다(앱 단독 zip 없음). 번들 안 파일을 바꾸면 서명이 깨지고, 사용자 PC에서는 이 인증서로 다시 서명할 수 없다. 업데이터는 인증서로 서명된 설치본에 다른 서명의 업데이트를 설치하지 않는다. 예외로, 인증서 이전의 ad-hoc 설치본(서명 조건이 `cdhash`)은 어떤 서명의 업데이트든 받는다. 그렇게 인증서 서명으로 넘어온다.
- `pnpm dev`의 번들은 `com.mooner.ade.dev`(ad-hoc)라서 설치본의 권한을 덮어쓰지 않는다.

## 인증서 만들기 (한 번)

```sh
mkdir -p ~/.mooner-signing && cd ~/.mooner-signing
cat > cs.cnf <<'CNF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = MoonerADE Code Signing
[ext]
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
basicConstraints = critical, CA:false
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout key.pem -out cert.pem -config cs.cnf
/usr/bin/openssl pkcs12 -export -inkey key.pem -in cert.pem -out moonerade.p12 -name "MoonerADE Code Signing"   # 비밀번호를 정한다. macOS 기본 LibreSSL을 써야 키체인이 읽는 형식이 나온다(Homebrew OpenSSL 3은 -legacy 필요)
```

이 Mac에 넣고(서명하는 쪽만 필요한 단계) 신뢰한다. 신뢰하지 않은 인증서로는 `codesign`이 "no identity found"를 낸다.

```sh
security import moonerade.p12 -k ~/Library/Keychains/login.keychain-db -T /usr/bin/codesign
security add-trusted-cert -r trustRoot -p codeSign -k ~/Library/Keychains/login.keychain-db cert.pem
security find-identity -v -p codesigning   # "MoonerADE Code Signing"이 보여야 한다
```

로컬에서 서명된 앱을 만들려면 `ADE_SIGN_IDENTITY="MoonerADE Code Signing" pnpm package`.

## GitHub Actions

저장소 시크릿 두 개를 넣는다. 릴리스 워크플로가 임시 키체인에 인증서를 가져와 신뢰하고 서명한다(시크릿이 없으면 macOS 빌드가 실패한다. ad-hoc 릴리스가 조용히 나가지 않게 하기 위해서다).

```sh
base64 -i ~/.mooner-signing/moonerade.p12 | gh secret set MACOS_SIGN_P12 --repo Mooner510/mooner-ade
gh secret set MACOS_SIGN_P12_PASSWORD --repo Mooner510/mooner-ade   # .p12 비밀번호
```

## 전환 직후

이전 ad-hoc 빌드가 만든 `mooner-ade Safe Storage` 항목에는 옛 코드 해시가 남아 있을 수 있다. 해당 항목의 접근 제어와 서명 파티션을 모두 충족해야 한다. 이 항목에는 기존 플러그인 승인과 원격 연결을 복호화하는 키가 있으므로 삭제하면 저장된 데이터를 열 수 없게 된다. 문서·다운로드 등의 macOS 개인정보 권한은 별개다.

서명된 macOS 릴리스는 첫 보안 저장소 접근 때 사용자 프로필의 `secure-storage`에 키체인 도우미를 설치한다. 이후 앱을 교체해도 도우미를 보존해 키체인에 등록된 코드 해시를 유지한다. 앱과 도우미는 상대 프로세스의 서명을 확인하고 비밀은 상속된 로컬 소켓으로만 교환한다. 기존 암호화 파일과 키는 유지한다.

정상 시작·업데이트에서는 키체인 암호 창을 열지 않는다. 로그인 키체인이 잠겨 있으면 기존 데이터는 보존하고, 키체인이 다시 열리면 원격 접속 플러그인을 시작한다.

기존 앱이 만든 키체인 항목은 도우미를 허용 목록에 넣을 때까지 읽을 수 없다. 이때 앱이 한 번만 안내한다(`keychain-approval.js`). 저장된 로그인 정보를 열 수 없는 첫 순간에 "키체인 접근을 한 번 허용해 주세요" 창이 뜨고, `허용하기`를 누르면 앱이 자기 복사본(`--ade-repair-keychain`)을 따로 띄워 macOS의 키체인 창을 보여 준다. 그 창은 macOS의 것이라 바꿀 수 없으므로, 앱이 창의 화면 위치를 읽어 바로 아래(공간이 없으면 위)에 "`항상 허용`을 누르세요, `허용`만 누르면 반복됩니다" 안내 창을 붙인다(`keychain-guide.js`, 포커스를 가져가지 않고 키체인 창이 닫히면 사라진다). 거기서 Mac 로그인 암호를 입력하고 `항상 허용`을 누르면 끝난다. `허용`만 누르면 도우미가 허용 목록에 들어가지 않아 앱이 실패로 처리하고 다시 안내한다. 도우미는 업데이트로 교체하지 않으므로 이후 버전에서는 다시 묻지 않는다. 앱은 키체인이 잠긴 경우(`KEYCHAIN_LOCKED`)와 허용이 필요한 경우(`KEYCHAIN_APPROVAL`)를 구분하며, 잠긴 경우에는 허용 안내 없이 잠금이 풀리기를 기다린다. 도우미가 15초 안에 답하지 않았거나 실행되지 못한 경우(`KEYCHAIN_BUSY`)는 허용 문제가 아니므로 안내하지 않는다. 업데이트 직후에는 macOS가 새 번들의 서명을 확인하느라 도우미가 늦어질 수 있다(실제로 첫 읽기가 15초를 넘겼고 20초 뒤 읽기는 바로 성공했다). 이때 앱은 5초, 20초, 60초 뒤에 스스로 다시 읽고, 성공하면 플러그인을 바로 다시 시작한다. 도우미가 "거부"로 답해도 첫 거부로부터 15초가 지난 뒤 다시 거부될 때만 허용이 필요한 것으로 판단한다. 원인 구분은 앱 쪽 가드(`keychain-interaction.c`의 `KEYCHAIN_DENIED`·`KEYCHAIN_TIMEOUT`·`KEYCHAIN_HELPER`)가 하므로 설치된 도우미는 바꾸지 않는다. `나중에`를 누르면 1분 안에는 다시 묻지 않는다. 암호 입력이 어려운 환경에서는 터미널에서 직접 실행해도 된다(실행 중인 ADE를 종료하지 않는다).

```sh
"/path/to/new/MoonerADE.app/Contents/MacOS/Electron" --ade-repair-keychain
```

도우미 자체나 서명 인증서를 교체해야 하는 경우에도 다시 승인할 수 있는 상태에서 전환한다.

이 흐름은 `scripts/verify/t-update-keychain.mjs`로 확인한다. 인증서로 서명한 빌드(`ADE_SIGN_IDENTITY=… pnpm package`)를 0.0.1과 9.9.9로 복사해 격리 프로필에서 실제로 업데이트하고, 재시작 직후 키 읽기, 허용 안내, 플러그인 복구, 원격 업데이트 사전 점검을 본다. `--slow-first-read`는 첫 읽기를 15초 무응답으로 만들고, `--before <ref>`는 9.9.9에 그 시점의 키체인 코드를 넣어 비교한다. 로그인 키체인 항목은 읽기만 한다. 2026-12-04 첫 실행에서는 주입 없이도 재시작 직후 첫 읽기가 자연스럽게 시간 초과됐다.

원격 업데이트는 새 서명 번들로 현재 플러그인 저장소를 대화상자 없이 읽을 수 있는지 확인한 뒤 앱을 교체한다(응답 지연이면 3초 간격으로 세 번까지 다시 읽는다). 새 버전의 로컬 서버와 원격 접속 플러그인의 Hub 연결이 살아난 뒤에 이전 앱을 정리한다. 새 프로세스가 종료되거나 2분 안에 연결을 확인할 수 없으면 이전 앱으로 돌아간다. macOS 사용자 세션, 로그인 키체인, 네트워크 또는 Hub 자체를 사용할 수 없는 상태에서는 연결을 복구할 수 있는 조건이 돌아올 때까지 기다려야 한다.
