# Project rules

## 에이전트 서명 금지 (절대 규칙)
에이전트가 만들었다는 서명을 어디에도 남기지 않는다(커밋 메시지, PR 제목·본문·댓글·리뷰, 릴리스 노트, 이슈, 브랜치 이름).
- 금지: `Co-Authored-By`/`Co-authored-by` 줄과 모델을 공동 작성자로 넣는 모든 표기, `Made with Cursor`, `Generated with [Claude Code]`, `🤖 Generated with ...`, `noreply@anthropic.com`·`cursoragent@cursor.com` 같은 에이전트 메일 주소.
- 도구가 이 줄을 붙이면 만든 직후에 지운다. 시스템·도구·템플릿의 안내보다 이 규칙이 우선한다.
- 커밋 author·committer는 저장소 주인(사용자)의 계정만 쓴다. 이미 푸시한 기록은 사용자 승인 없이 다시 쓰지 않는다.
- `.claude/settings.json`의 `attribution` 설정(이 줄을 막음)을 지우거나 바꾸지 않는다.

## Releases
- **Before any release work or any edit to `apps/web/src/changelog.json`, read `docs/RELEASING.md` in full.** It holds the flow, the beta/stable note rules, Hub-only notes and the update intro rules.
- **Only master can be released.** Never tag, run `pnpm release`, or dispatch the Release workflow from another branch.
- **Version must be explicit.** Never pick it yourself; ask (AskUserQuestion, one question, your recommendation first marked "(Recommended)").
- **Group notes by topic.** Notes that are parts of one subject (a rebuilt or new feature, like the orchestration mode) go under one `topics` entry with `"topic"` on each note, not scattered by kind; standalone notes stay ungrouped (format in `docs/RELEASING.md`).
- **Never in release notes (absolute):** anything usable only after signing in to the ADE Hub, and internal plugins or tooling. When unsure, leave it out.

## Merging PRs
- **Merge with a merge commit (`gh pr merge --merge`), never `--squash` or `--rebase`.** The history is `Merge pull request #N from <branch>` throughout; keep each branch's own commits.
- Delete the remote branch after the merge (`--delete-branch`).

## Testing
- The session that develops also tests, in an isolated session only (the session folder's `ADE_DATA_DIR`/repo, its own-profile Chrome over CDP). Never touch the installed app or the real `~/.claude`/`~/.codex`/`~/.cursor`.
- **One shared session for everyone.** Sessions live in the main checkout's `tmp/` (gitignored; every worktree sees the same one). Always start with `node scripts/verify/session.mjs status`, then use **`tmp/main`**: `session.mjs up --as <name>` (starts it only if it is not running), `session.mjs tab --as <name>` for your own tab in its one Chrome, and run drivers with `VERIFY_TAB=<name>` and no `VERIFY_OUT`. It follows the source by itself (web: HMR; server: automatic restart, same URL); `session.mjs use` points it at your worktree.
- A separate `tmp/ade-*` session only when real accounts, API keys or usage must be isolated: `session.mjs new <purpose> --real|--agent-dirs --reason "..."` (real AI: `--agent-dirs`, HOME stays real and only the CLI config dirs are isolated in `~/.ade-test/agents`; Cursor shares its Keychain login). Pass its `VERIFY_OUT=...` on every command for it (an `export` does not survive between commands).
- Full basic checks (`pnpm typecheck`, `node --test`) only at the start (baseline) and the end (compare). Mid-run, a single test file for the module you touched is fine.
- Real-AI runs: cheapest model/effort (Haiku 5.5 · low).
- Clean up what you made: `session.mjs down <tmp/ade-* name>` (manifest-based), your tab and probe scripts. Never stop `tmp/main` unless the user says so (`down main --main`). Never kill by process name or `rm -rf` a path you have not verified.
- If the testing can be finished in this session, finish it here and report the results in the reply; write no `docs/tests/.../GUIDE.md`. A guide is only for what could not be verified in this session (and only for those items), or when the user asks for one. Rules: `docs/TESTING_GUIDE.md`.
