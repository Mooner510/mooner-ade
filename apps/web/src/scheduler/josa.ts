// The particle that fits a word's last sound ("스크립트를", "이름을"), so messages need not write both ("을(를)").
// The same rule as the server's (apps/local-server/src/scheduler/josa.js).
type Pair = '을/를' | '이/가' | '은/는' | '과/와' | '으로/로';
const PAIRS: Record<Pair, [string, string]> = { '을/를': ['을', '를'], '이/가': ['이', '가'], '은/는': ['은', '는'], '과/와': ['과', '와'], '으로/로': ['으로', '로'] };
const DIGIT_FINAL: Record<string, number> = { 0: 21, 1: 8, 2: 0, 3: 16, 4: 0, 5: 0, 6: 1, 7: 8, 8: 8, 9: 0 };
const LATIN_FINAL: Record<string, number> = { l: 8, m: 16, n: 4, r: 8, b: 17, c: 1, k: 1, p: 17, t: 19 };
function finalOf(word: string) {
  const text = word.replace(/[\s"'”’)\]}>.,!?…]+$/u, '');
  const last = text.at(-1) ?? '', code = last.codePointAt(0) ?? 0;
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28;
  if (/\d/.test(last)) return DIGIT_FINAL[last];
  return LATIN_FINAL[last.toLowerCase()] ?? 0;
}
export function josa(word: string, pair: Pair) {
  const [withFinal, without] = PAIRS[pair], final = finalOf(word);
  if (pair === '으로/로') return final === 0 || final === 8 ? without : withFinal;
  return final ? withFinal : without;
}
