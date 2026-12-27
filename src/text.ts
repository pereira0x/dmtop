import { stripVTControlCharacters } from 'node:util';
import width from 'string-width';
import type { Key } from 'ink';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const chars = (text: string) => Array.from(segmenter.segment(text), item => item.segment);

// Ink removes the leading Escape from SGR mouse reports. Consume clicks as
// well so a click can't type the mouse coordinates into a message.
export function wheel(input: string) {
  const report = /^\[<(\d+);\d+;\d+([Mm])$/.exec(input);
  if (!report) return undefined;
  const button = Number(report[1]) & ~28; // Ignore Shift, Alt and Ctrl.
  if (report[2] === 'm') return 0;
  return button === 64 ? -1 : button === 65 ? 1 : 0;
}

// DMs, profile names and pasted input are untrusted terminal output.
export function clean(text: string) {
  return stripVTControlCharacters(text)
    .replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/\t/g, '  ')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

export function clip(text: string, cells: number) {
  const value = clean(text).replace(/\n/g, ' ');
  if (width(value) <= cells) return value;
  let result = '';
  for (const { segment } of segmenter.segment(value)) {
    if (width(result) + width(segment) >= cells) break;
    result += segment;
  }
  return result + '…';
}

export function wrap(text: string, cells: number) {
  const lines: string[] = [];
  for (const paragraph of clean(text).split('\n')) {
    if (width(paragraph) <= cells) {
      lines.push(paragraph);
      continue;
    }
    let line = '';
    let used = 0;
    for (const word of paragraph.match(/\S+|\s+/gu) ?? []) {
      const size = width(word);
      if (used && used + size > cells) {
        lines.push(line.trimEnd());
        line = '';
        used = 0;
        if (!word.trim()) continue;
      }
      if (size > cells) {
        for (const char of chars(word)) {
          const length = width(char);
          if (used + length > cells) {
            lines.push(line);
            line = '';
            used = 0;
          }
          line += char;
          used += length;
        }
      } else {
        line += word;
        used += size;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

export const empty = { left: '', right: '' };
export type Draft = typeof empty;

export function edit({ left, right }: Draft, input: string, key: Key): Draft {
  if (key.home || (key.ctrl && input === 'a')) return { left: '', right: left + right };
  if (key.end || (key.ctrl && input === 'e')) return { left: left + right, right: '' };
  if (key.ctrl && input === 'u') return empty;
  if (key.ctrl && input === 'w') return { left: left.replace(/\S+\s*$/u, ''), right };
  if (key.leftArrow || key.backspace || key.delete) {
    const parts = chars(left);
    const prev = parts.pop() ?? '';
    return { left: parts.join(''), right: key.leftArrow ? prev + right : right };
  }
  if (key.rightArrow) {
    const parts = chars(right);
    return { left: left + (parts.shift() ?? ''), right: parts.join('') };
  }
  if (!key.ctrl && !key.meta && !key.tab) left += clean(input).replace(/\n/g, ' ');
  return { left, right };
}

export function draftLines({ left, right }: Draft, cells: number) {
  const lines = [{ before: '', cursor: '', after: '' }];
  let used = 0;
  let position = 0;
  let cursorLine = 0;
  for (const char of chars(left + (right || ' '))) {
    const size = width(char);
    if (used + size > cells) {
      lines.push({ before: '', cursor: '', after: '' });
      used = 0;
    }
    const row = lines.at(-1)!;
    if (position === left.length) {
      row.cursor = char;
      cursorLine = lines.length - 1;
    } else if (position < left.length) row.before += char;
    else row.after += char;
    position += char.length;
    used += size;
  }
  const first = Math.max(0, Math.min(cursorLine - 1, lines.length - 3));
  return lines.slice(first, first + 3);
}
