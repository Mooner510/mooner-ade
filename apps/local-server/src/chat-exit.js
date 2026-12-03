// How a chat reports its CLI ending on its own, and how an old false report of ADE's own idle stop is read (issue #53).

// The idle stop (chat.js IDLE_MS, CURSOR_IDLE_MS) ends the CLI with taskkill on Windows, whose exit code 1 older versions stored as an error.
const IDLE_STOP_MS = { claude: 10 * 60_000, codex: 10 * 60_000, cursor: 30 * 60_000 };
const IDLE_EXIT_SLACK_MS = { before: 1_000, after: 10_000 };
const OLD_EXIT_TEXT = /^(claude|codex|cursor)가 종료되었습니다 \(1\)\. 설치와 로그인을 확인하세요\.$/;

// An error event of that old wording, stored right after a `result` (so no turn was open) by the idle timer: the gap to the result is the idle wait, give or take
// the kill. Nothing else is accepted: another wording, another code, another event in between or another gap is a real error and stays.
export function isIdleExitError(event, previous, agent) {
  if (event?.kind !== 'error' || previous?.kind !== 'result') return false;
  const match = OLD_EXIT_TEXT.exec(String(event.message ?? ''));
  if (!match || match[1] !== agent || !(agent in IDLE_STOP_MS)) return false;
  if (!Number.isFinite(event.at) || !Number.isFinite(previous.at)) return false;
  const gap = event.at - previous.at - IDLE_STOP_MS[agent];
  return gap >= -IDLE_EXIT_SLACK_MS.before && gap <= IDLE_EXIT_SLACK_MS.after;
}

// The events a chat shows when opened: the false idle-stop errors left out. The log file keeps them; only this reading drops them.
export function hideIdleExitErrors(events, agent) {
  return events.some((event, at) => isIdleExitError(event, events[at - 1], agent))
    ? events.filter((event, at) => !isIdleExitError(event, events[at - 1], agent))
    : events;
}

const tailOf = stderr => {
  const lines = String(stderr ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const text = lines.slice(-3).join(' '); // one line: the error row does not keep line breaks
  return text.length > 400 ? `…${text.slice(-400)}` : text;
};

// The error line for a CLI that ended by itself. The CLI's own last words come first; the install and login hint stays only when a turn was running and
// the CLI said nothing (the likely cause then), not for an exit between turns, which is a fact and nothing more.
export function agentExitMessage({ agent, code, signal, stderr, wasTurn }) {
  const head = `${agent}가 종료되었습니다 (${code ?? signal})`, tail = tailOf(stderr);
  if (tail) return `${head}: ${tail}`;
  return wasTurn ? `${head}. 설치와 로그인을 확인하세요.` : `${head}.`;
}
