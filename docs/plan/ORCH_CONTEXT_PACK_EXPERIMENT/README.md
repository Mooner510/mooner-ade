# 주제 맥락 묶음 설계의 0단계 캐시 실험 (2026-12-08)

`docs/plan/ORCH_CONTEXT_PACK_20261208.md`의 10.3절이 이 폴더의 결과를 해석한다. 여기는 재현에 필요한 것만 둔다.

실제 `claude -p`(Claude Code 2.1.337)로 **새 세션이 앞 세션의 프롬프트 캐시를 읽는지**를 쟀다. 앱(ADE) 코드는 쓰지 않았다.

| 파일 | 내용 |
| --- | --- |
| `run.mjs` | 본 실험(조건 ①~⑥: 같은 폴더, worktree·복사본, 채팅별 태그의 위치, 시간 간격, 이어 쓰기, 동시 시작, 하위 에이전트, 같은 세션 id) |
| `run-fork.mjs`, `run-fork-repeat.mjs` | 포크(`--fork-session`)와 `--resume` 변형. 두 번째 이후 포크가 99%를 읽는지 반복 확인 |
| `run-flags.mjs` | `--disable-slash-commands`, `--strict-mcp-config`가 세션마다 다시 쓰는 부분을 줄이는지 |
| `analyze.mjs` | 결과 JSONL을 표로 |
| `cost.mjs` | 측정한 앞부분 구조로 6번 입력의 비용을 다시 계산(Sonnet 5.5 단가) |
| `results.jsonl` | 81개 세션의 원자료(요청별 입력·읽기·쓰기 토큰, 비용). 경로와 오류 전문은 뺐다 |

## 돌리는 법

사용자의 평소 `~/.claude`를 쓰지 않도록 시험 전용 설정 폴더(`~/.ade-test/agents/claude`)를 쓴다. 로그인은 사용자가 직접 한다(AI는 못 한다).

```
node scripts/verify/agents.mjs login claude     # 터미널에서 한 번(브라우저 로그인)
node scripts/verify/agents.mjs status           # claude 로그인됨 확인
node docs/plan/ORCH_CONTEXT_PACK_EXPERIMENT/run.mjs <빈 출력 폴더>     # 약 9분(6분 간격 시험 때문), 모델은 Haiku 5.5·effort low
node docs/plan/ORCH_CONTEXT_PACK_EXPERIMENT/analyze.mjs <출력 폴더>/results.jsonl
```

- 출력 폴더를 안 주면 임시 폴더에 만든다. 이미 있으면 거부한다(지우지 않는다).
- `DRY=1`이면 모델을 부르지 않고 조건표만 낸다. `ONLY=p1,p3`으로 일부만, `MAXUSD`(기본 3)로 비용 상한을 둔다.
- 앞부분 크기는 계정에 붙은 연결 도구와 스킬에 따라 달라진다. 숫자(44.8k 등)는 그 PC의 값이고 구조(세션 id가 든 환경 메시지가 세션마다 다시 쓰임)가 결과다.

## 알아둘 점

- `results.jsonl`의 `run` 열: `smoke`, `smoke2`, `diag`는 준비 단계(같은 가짜 팩을 다시 써서 일부 값이 앞 시험의 캐시를 읽었다. `smoke2`의 `p1x`와 `full`의 `p1x.A`), `full`이 본 실험, `follow`, `follow2`, `flags`는 이어서 한 변형이다.
- 포크와 `--resume` 세션의 `costUsd`는 원본 세션의 비용을 누적한 값이다(요청별 토큰이 정확하다).
- 표시 비용은 Haiku 5.5 기준이고 구독 계정이라 실제 청구가 아니라 사용량 한도에서 차감된다.
