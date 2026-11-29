// What a device that does not watch a terminal still learns of it (lazy-output.js): the title the program set and whether its agent asks
// something. The page reads both off its own xterm (web/src/terminal-agent.ts); here only the raw output is at hand.
// ponytail: the screen is approximated by the last 4KB of output without escape codes (no cursor moves are replayed), good enough for the CLIs'
// prompt markers; a device that opens the terminal reads the real screen again.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]/g;
const TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

// The last title set in this output (OSC 0 or 2), without the spinner glyph agent CLIs animate in front of it (as stableTitle does); undefined when none.
export function terminalTitle(data) {
  let last;
  for (const match of data.matchAll(TITLE)) last = match[1];
  return last === undefined ? undefined : last.replace(/^\s*[✳⠀-⣿]\s*/, '');
}

// Same markers as hasAgentQuestion in web/src/terminal-agent.ts (tests/lazy-output.test.mjs checks they agree).
export function hasAgentQuestion(screen, title = '') {
  const composer = [...screen.matchAll(/^[ \t]*[›❯](?:[ \t]*$|[ \t]+(?![ \t]|\d+[.)](?:[ \t]|$))\S)/gm)].at(-1);
  if (composer) screen = screen.slice(composer.index);
  return !composer && /\baction required\b/i.test(title)
    || /^\s*(?:[│┃╭╰─ ]*)action required\s*[│┃ ]*$/im.test(screen)
    || /\benter\s+to\s+(?:confirm|select|submit)\b/i.test(screen) && /\besc(?:ape)?\s+to\s+(?:cancel|exit|dismiss|go back)\b/i.test(screen)
    || /(?:do you want to|would you like to)\b[^\n]*\?/i.test(screen) && /[❯›>]\s*\d+[.)]\s/.test(screen);
}

export const terminalAsks = (tail, title) => hasAgentQuestion(tail.replace(ANSI, '').replace(/\r/g, ''), title);
