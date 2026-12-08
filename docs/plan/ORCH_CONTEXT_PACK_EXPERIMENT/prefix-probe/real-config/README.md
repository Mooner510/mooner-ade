# 실제 러너 설정으로 시작 캐시 재기 (2026-12-08)

ADE의 러너 시작 코드를 그대로 쓰고, 사용자의 실제 스킬·플러그인·사용자 MCP 서버를 시험 전용 설정 폴더에 복사해(`mkcfg.mjs`: 로그인은 격리 시험 계정, 실제 `~/.claude`는 쓰지 않음), ADE 자신의 MCP 서버 일곱은 실제 도구 목록을 베낀 stub으로 붙여(`dump-mcp.mjs`가 이 채팅의 서버에서 읽기만 해서 JSON으로 저장, `stub-mcp.mjs`) 같은 주제의 러너 세 개를 차례로 띄운다(`rig-real.mjs`). 실제 러너와 도구 293개·슬래시 77개·첫 요청 약 45k토큰으로 맞는다. 플래그 줄이기는 `claude-wrap.mjs`(실행 파일 자리에 끼는 래퍼)가 `PROBE_EXTRA`를 덧붙여 켠다: 배포 코드는 바꾸지 않는다.

```
node mkcfg.mjs <설정 폴더>
node dump-mcp.mjs <채팅의 claude-mcp.json> <ade-mcp.json>
ARM=both PROBE_EXTRA="--disable-slash-commands --strict-mcp-config" CLAUDE_CODE_ARTIFACT는 rig가 0으로 고정 node rig-real.mjs <출력 폴더> <설정 폴더> <ade-mcp.json> 3
node agg.mjs <출력 폴더들의 부모>      # 판 이름-번호 폴더의 result.json을 모아 표로
node compact-test.mjs [플래그]           # stream-json에서 /compact가 먹는지
```

## 두 세션의 요청 대조와 첫 메시지를 상수로 두는 시험 (같은 날 이어서)

- `cmp-req.mjs <프록시 폴더> i,j ...`: 프록시가 기록한 첫 요청들(메시지 둘짜리)을 쌍으로 비교한다. 조각별(도구, 시스템 블록, 메시지) 같음/다름, 캐시 표시(`CC`), 환경 블록의 줄 차이.
- `opener-test.mjs <설정 폴더> <덧붙임 파일> <작업 폴더> [세션 수]`: `ARMS=X,Y,Z`. X는 지금처럼 달라지는 첫 메시지 하나, Y는 상수 첫 메시지(`ok`로만 답하게 함) 뒤에 달라지는 메시지, Z는 첫 메시지를 지역 명령(`/context`)으로. `MCPFILE`로 `--mcp-config`를 주면 init이 MCP 연결까지 기다리는 ADE와 같아진다. 프록시를 쓰려면 `ANTHROPIC_BASE_URL`.
