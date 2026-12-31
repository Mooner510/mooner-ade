// What a program's terminal output looks like on the screen, as lines of text. The sign-in CLIs draw with cursor moves (a gap is a move to the right, the next line
// is a jump) and redraw only the cells that changed, so their output without its escape sequences runs words together and can miss letters: an address or a token
// read from that would be wrong. Kept small: positions, erasing, scrolling and wrapping. Colours, wide letters and the alternate screen are left out.
const SEQUENCE = /\u001b(?:\[([0-?]*)[ -/]*([@-~])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[PX^_][^\u001b]*\u001b\\|[()*+][0-9A-Za-z]|([ -',-OQ-WYZ`-~\\]))/y;
// The start of one whose rest has not arrived yet.
const PARTIAL = /^\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b]*\u001b?|[PX^_][^\u001b]*\u001b?|[()*+])?$/;
const KEPT_LINES = 400;

export function createScreen({ cols = 1000, rows = 40 } = {}) {
  // One row: its cells, and `wrapped` when it goes on in the next one because it was full.
  const blank = () => ({ cells: [], wrapped: false });
  let gone = [], screen = Array.from({ length: rows }, blank), x = 0, y = 0, saved = [0, 0], rest = '';
  const clamp = (value, max) => Math.max(0, Math.min(max, value));
  const down = () => { if (y < rows - 1) { y++; return; } gone.push(screen.shift()); screen.push(blank()); if (gone.length > KEPT_LINES) gone = gone.slice(-KEPT_LINES); };
  const erase = (row, from, to) => { for (let at = from; at < Math.min(to, row.cells.length); at++) row.cells[at] = ' '; if (to >= cols) row.wrapped = false; };
  function control(params, final) {
    if (/[?<=>]/.test(params)) return; // modes and questions, nothing that is drawn
    const values = params.split(';').map(Number), n = Math.max(1, values[0] || 1), row = screen[y];
    if (final === 'H' || final === 'f') { y = clamp(n - 1, rows - 1); x = clamp((values[1] || 1) - 1, cols - 1); }
    else if (final === 'A') y = clamp(y - n, rows - 1); else if (final === 'B') y = clamp(y + n, rows - 1);
    else if (final === 'C') x = clamp(x + n, cols - 1); else if (final === 'D') x = clamp(x - n, cols - 1);
    else if (final === 'E') { y = clamp(y + n, rows - 1); x = 0; } else if (final === 'F') { y = clamp(y - n, rows - 1); x = 0; }
    else if (final === 'G') x = clamp(n - 1, cols - 1); else if (final === 'd') y = clamp(n - 1, rows - 1);
    else if (final === 'K') erase(row, values[0] ? 0 : x, values[0] === 1 ? x + 1 : cols);
    else if (final === 'J') {
      if (!values[0]) { erase(row, x, cols); for (let at = y + 1; at < rows; at++) screen[at] = blank(); }
      else if (values[0] === 1) { erase(row, 0, x + 1); for (let at = 0; at < y; at++) screen[at] = blank(); }
      else screen = screen.map(blank);
    } else if (final === 'X') erase(row, x, x + n);
    else if (final === 'P') row.cells.splice(x, n);
    else if (final === '@') { while (row.cells.length < x) row.cells.push(' '); row.cells.splice(x, 0, ...Array(Math.min(n, cols)).fill(' ')); row.cells.length = Math.min(row.cells.length, cols); }
    else if (final === 'L') { screen.splice(y, 0, ...Array.from({ length: Math.min(n, rows - y) }, blank)); screen.length = rows; }
    else if (final === 'M') { screen.splice(y, Math.min(n, rows - y)); while (screen.length < rows) screen.push(blank()); }
    else if (final === 's') saved = [x, y]; else if (final === 'u') [x, y] = saved;
  }
  function put(char) {
    if (x >= cols) { screen[y].wrapped = true; x = 0; down(); }
    const { cells } = screen[y];
    while (cells.length < x) cells.push(' ');
    cells[x++] = char;
  }
  return {
    // Output may arrive cut in the middle of a sequence: the start of one waits for the rest.
    write(data) {
      const text = rest + data; rest = '';
      for (let at = 0; at < text.length; at++) {
        const char = text[at];
        if (char === '\u001b') {
          SEQUENCE.lastIndex = at;
          const found = SEQUENCE.exec(text);
          if (!found) { if (text.length - at < 4096 && PARTIAL.test(text.slice(at))) { rest = text.slice(at); return; } continue; }
          if (found[2]) control(found[1], found[2]); else if (found[3] === '7') saved = [x, y]; else if (found[3] === '8') [x, y] = saved; else if (found[3] === 'c') { screen = screen.map(blank); x = y = 0; }
          at += found[0].length - 1;
        } else if (char === '\r') x = 0; else if (char === '\n') down(); else if (char === '\b') x = Math.max(0, Math.min(x, cols - 1) - 1); else if (char === '\t') x = Math.min(cols - 1, (x >> 3) + 1 << 3);
        else if (char >= ' ' && char !== '\u007f') put(char);
      }
    },
    // The lines scrolled out of sight, then the screen; what follows the last line with anything on it is left out.
    text() { return [...gone, ...screen].map(row => row.wrapped ? row.cells.join('') : `${row.cells.join('').trimEnd()}\n`).join('').trimEnd(); }
  };
}

/** All of a program's output at once. */
export function screenText(output, size) { const screen = createScreen(size); screen.write(String(output)); return screen.text(); }
