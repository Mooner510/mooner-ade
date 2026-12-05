// The particle that fits a word's last sound ("스크립트를", "이름을"), so messages need not write both ("을(를)").
// Hangul reads its final consonant; digits and Latin letters are read as Korean says them (close enough for names).
const PAIRS = { '을/를': ['을', '를'], '이/가': ['이', '가'], '은/는': ['은', '는'], '과/와': ['과', '와'], '으로/로': ['으로', '로'] };
const DIGIT_FINAL = { 0: 21, 1: 8, 2: 0, 3: 16, 4: 0, 5: 0, 6: 1, 7: 8, 8: 8, 9: 0 };
const LATIN_FINAL = { l: 8, m: 16, n: 4, r: 8, b: 17, c: 1, k: 1, p: 17, t: 19 };
// The final consonant index (0 none, 8 ㄹ) of a word's last letter, quotes and punctuation at its end skipped.
function finalOf(word) {
  const text = String(word ?? '').replace(/[\s"'”’)\]}>.,!?…]+$/u, '');
  const last = text.at(-1) ?? '', code = last.codePointAt(0) ?? 0;
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28;
  if (/\d/.test(last)) return DIGIT_FINAL[last];
  return LATIN_FINAL[last.toLowerCase()] ?? 0;
}
export function josa(word, pair) {
  const [withFinal, without] = PAIRS[pair];
  const final = finalOf(word);
  if (pair === '으로/로') return final === 0 || final === 8 ? without : withFinal;
  return final ? withFinal : without;
}
