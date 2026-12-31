import assert from 'node:assert/strict';
import test from 'node:test';
import { findLoginUrl, findToken } from '../apps/local-server/src/account-login.js';
import { createScreen, screenText } from '../apps/local-server/src/screen-text.js';

const TOKEN = `sk-ant-oat01-${'Ab3_-'.repeat(18)}AA`, ADDRESS = `https://claude.ai/oauth/authorize?${'x1Y_'.repeat(11)}`;
// As `claude setup-token` draws on Windows: gaps are moves to the right, a new line is a jump, and the cells that already hold the right letter are skipped.
const DRAWN = [
  '\u001b[?25l\u001b[2J\u001b[m\u001b[H\u001b]0;claude\u0007',
  '\u001b[2;2HBrowser\u001b[1Cdidn\'t\u001b[1Copen?\u001b[1CUse\u001b[1Cthe\u001b[1CURL\u001b[1Cbelow\u001b[1Cto\u001b[1Csign\u001b[1Cin',
  `\u001b[4;1H\u001b[38;2;150;150;150m${ADDRESS}\u001b[m\u001b[6;2HPaste\u001b[1Ccode\u001b[1Chere\u001b[1Cif\u001b[1Cprompted\r\n >\u001b[1C`
];
const TOKEN_SCREEN = `\u001b[2;2H\u001b[KYour\u001b[1COAuth\u001b[1Ctoken\u001b[1C(valid\u001b[1Cfor\u001b[1C1\u001b[1Cyear):\u001b[4;1H\u001b[K${TOKEN}\u001b[6;2HStore\u001b[1Cthis\u001b[1Ctoken\u001b[K\u001b[7;1H\u001b[K`;

test('what is on the screen: words apart, lines apart, nothing glued to an address or a token', () => {
  const shown = screenText(DRAWN.join(''));
  assert.equal(shown, `\n Browser didn't open? Use the URL below to sign in\n\n${ADDRESS}\n\n Paste code here if prompted\n >`);
  assert.equal(findLoginUrl(shown), ADDRESS);
  assert.equal(findToken(screenText(DRAWN.join('') + TOKEN_SCREEN)), TOKEN);
  // The same text again with only some of its cells drawn: the ones left out are still there.
  assert.equal(findToken(screenText(`${TOKEN}\u001b[1;5H${TOKEN.slice(4, 20)}\u001b[1;40H${TOKEN.slice(39)}\u001b[3;1HStore`)), TOKEN);
});

test('output cut anywhere gives the same screen, and an unknown sequence does not stop it', () => {
  const output = DRAWN.join('') + TOKEN_SCREEN, whole = screenText(output);
  for (const size of [1, 2, 3, 5, 17]) { const screen = createScreen(); for (let at = 0; at < output.length; at += size) screen.write(output.slice(at, at + size)); assert.equal(screen.text(), whole, `in pieces of ${size}`); }
  assert.equal(screenText('a\u001b[38:2::1:2:3mb\u001b[한c\u001b(Bd\u001b=e'), 'ab[한cde');
});

test('erasing, moving, scrolling and wrapping', () => {
  assert.equal(screenText('one\r\ntwo\r\nthree\u001b[2A\u001b[2Kuno\u001b[1;1HO'), 'O    uno\ntwo\nthree');
  assert.equal(screenText('abcdef\u001b[3D\u001b[K!\bX'), 'abcX'); assert.equal(screenText('abcdef\r\u001b[2P\u001b[1@'), ' cdef'); assert.equal(screenText('abcdef\u001b[2G\u001b[2X'), 'a  def');
  assert.equal(screenText('1\r\n2\r\n3\u001b[2;1H\u001b[L'), '1\n\n2\n3'); assert.equal(screenText('1\r\n2\r\n3\u001b[1;1H\u001b[M'), '2\n3'); assert.equal(screenText('1\r\n2\r\n3\u001b[2;1H\u001b[J'), '1');
  assert.equal(screenText('1\r\n2\r\n3\r\n4', { rows: 2 }), '1\n2\n3\n4', 'lines that scrolled away are kept');
  assert.equal(screenText('abcdefgh\r\nij', { cols: 5 }), 'abcdefgh\nij', 'a line the terminal broke is one line');
  assert.equal(screenText('ab\u001b7\r\ncd\u001b8e\tf'), 'abe     f\ncd');
});
