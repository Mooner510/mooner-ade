import assert from 'node:assert/strict';
import test from 'node:test';
import { delimiterFor, parseDelimited } from '../apps/web/src/csv-parse.ts';
import { previewKind } from '../apps/web/src/file-kinds.ts';
import { mediaKind } from '../apps/web/src/media-file.ts';

test('delimited text: quotes, escaped quotes, line breaks inside a cell, CRLF and a BOM', () => {
  const { rows } = parseDelimited('﻿name,note\r\n"Kim, A","said ""hi"""\r\nLee,"two\nlines"\n', ',');
  assert.deepEqual(rows, [['name', 'note'], ['Kim, A', 'said "hi"'], ['Lee', 'two\nlines']]);
  assert.deepEqual(parseDelimited('a\tb\n1\t2', '\t').rows, [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseDelimited('', ',').rows, []);
});

test('delimited text: a row limit says it cut the file', () => {
  const text = Array.from({ length: 10 }, (_, i) => `${i},x`).join('\n');
  const cut = parseDelimited(text, ',', 3);
  assert.equal(cut.rows.length, 3); assert.equal(cut.truncated, true);
  assert.equal(parseDelimited(text, ',', 50).truncated, false);
});

test('delimiter: tsv by name, semicolon by the first line, comma otherwise', () => {
  assert.equal(delimiterFor('a.tsv', 'a,b'), '\t');
  assert.equal(delimiterFor('a.csv', 'a;b;c\n1;2;3'), ';');
  assert.equal(delimiterFor('a.csv', 'a,b;c\n'), ',');
});

test('preview kinds', () => {
  const cases = { 'README.md': 'markdown', 'a/b.MDX': 'markdown', 'package.json': 'json', 'x.geojson': 'json', 'd.csv': 'csv', 'd.TSV': 'csv', 'index.html': 'html', 'g.mmd': 'mermaid', 'a.ts': null, 'json': null };
  for (const [name, kind] of Object.entries(cases)) assert.equal(previewKind(name), kind, name);
});

test('audio files open in the media viewer', () => {
  for (const name of ['a.mp3', 'b/c.WAV', 'x.flac', 'y.m4a', 'z.ogg']) assert.equal(mediaKind(name), 'audio', name);
});
