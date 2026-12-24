// A reply to something said before (답장): what it answers stands over the input until it is sent, and over the words afterwards. On the way to the agent it
// is an ordinary Markdown quote before the words, so every agent reads it, it stays in the record, and no part of the server has to know of it.
// Pure (tests/chat-reply.test.mjs).
import { shorten } from './chat-send.ts';

/** The words as they are sent: the quote, an empty line, the words. */
export const withReply = (quote: string, words: string) => `${shorten(quote.trim()).text.split('\n').map(line => `> ${line}`.trimEnd()).join('\n')}\n\n${words}`;

/** A message that begins with a quote, taken apart again; anything else has no `quote`. */
export function splitReply(text: string): { quote: string; words: string } {
  const lines = text.split('\n'); let at = 0;
  while (at < lines.length && /^>( |$)/.test(lines[at])) at++;
  if (!at || lines[at]?.trim() !== '' || !lines.slice(at).join('').trim()) return { quote: '', words: text };
  return { quote: lines.slice(0, at).map(line => line.replace(/^> ?/, '')).join('\n').trim(), words: lines.slice(at + 1).join('\n').replace(/^\n+/, '') };
}

/** One line for the bar and the bubble. */
export const flatQuote = (quote: string) => quote.replace(/\s+/g, ' ').trim();

/** What an answer is called when all of it is replied to: its first words, without the Markdown around them. */
export function excerptOf(answer: string, max = 160): string {
  const plain = answer.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[ \t]*$|$(?![\s\S]))/gm, '').split('\n')
    .map(line => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)+/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '').trim());
  const line = plain.find(item => /[\p{L}\p{N}]/u.test(item) && !/^\|/.test(item)) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
