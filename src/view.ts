import chalk from 'chalk';
import width from 'string-width';
import type { Thread } from './brave.js';
import type { Identity, Message } from './instagram.js';
import type { Picture } from './photos.js';
import { pixels } from './pixels.js';
import { clip, draftLines, wrap, type Draft } from './text.js';

const mint = chalk.hex('#51dfbc');
const violet = chalk.hex('#bc9cff');
const dim = chalk.hex('#8496ad');
const rail = chalk.hex('#45798d');
const warning = chalk.hex('#ffc073');
const brand = mint.bold('dm') + chalk.bold('top');
const spaces = (n: number) => ' '.repeat(Math.max(0, n));
const pad = (s: string, n: number) => s + spaces(n - width(s));
const status = (demo: boolean) => demo ? warning('◌ demo') : mint('● live');

function edge(w: number, title: string, tail: string, bottom = false) {
  const end = (tail ? ' ' + tail + rail(' ─') : '') + rail(bottom ? '╯' : '╮');
  const size = Math.max(0, w - width(title) - width(end) - 4);
  return rail(bottom ? '╰─ ' : '╭─ ') + title + rail(' ' + '─'.repeat(size)) + end;
}
const row = (w: number, text = '') => rail('│ ') + pad(text, w - 4) + rail(' │');

export function picker(w: number, h: number, tabs: Thread[], index: number, demo: boolean, note: string) {
  const title = brand + (w >= 40 ? dim('  instagram dm') : '');
  const lines = [edge(w, title, demo ? status(true) : dim('Brave')), row(w)];
  if (note || !tabs.length) {
    const hint = note || 'Open Instagram’s inbox in Brave, then press r to refresh.';
    lines.push(...wrap(hint, w - 6).slice(0, h - 5).map(line => row(w, ' ' + line)));
  } else {
    const heading = tabs.some(t => !t.id) ? 'Recent' : 'Open';
    const count = (index + 1) + '/' + tabs.length;
    const title = heading + (w < 38 ? ' chats' : ' conversations');
    lines.push(row(w, pad(' ' + chalk.bold(title), w - 5 - width(count)) + dim(count)), row(w));
    const capacity = h - 6;
    const first = Math.max(0, Math.min(index - Math.floor(capacity / 2), tabs.length - capacity));
    tabs.slice(first, first + capacity).forEach(({ name, handle, id, age }, i) => {
      const current = i + first === index;
      const user = handle && handle !== name ? '  @' + handle : '';
      const label = clip(name + user, w - 16);
      const item = (current ? mint.bold(' › ' + label) : '   ' + label);
      const tag = id ? mint('● open') : dim(clip(age || 'recent', 7));
      lines.push(row(w, pad(item, w - 5 - width(tag)) + tag));
    });
  }
  const keys = note || !tabs.length ? 'r retry' : w >= 45 ? '↑↓ move   ↵ open   r refresh' : '↑↓  ↵ open  r';
  lines.push(row(w), edge(w, dim(keys), dim('^C quit'), true));
  return lines;
}

function clock(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? clip(value, 6) : date.toTimeString().slice(0, 5);
}

export function timeline(w: number, name: string, messages: Message[], thumbnailRows = 6) {
  const showTimes = messages.some(m => m.time);
  const label = clip(name, w < 60 ? 6 : 12);
  const gutter = w < 42 ? 0 : Math.max(width(label), 3) + 1;
  const cells = w - 6 - gutter - (showTimes ? 8 : 0);

  return messages.flatMap(({ id, mine, text, time, photos, seen }) => {
    const color = mine ? violet : mint;
    const user = mine ? 'you' : label;
    const head = (showTimes ? dim(pad(clock(time), 8)) : '') +
      (gutter ? color.bold(spaces(gutter - width(user) - 1) + user + ' ') : '');
    const lines: { body: string; photo?: number }[] = [];
    if (text || !photos?.length) {
      const ink = chalk.level === 1 ? color : chalk.hex(mine ? '#d7c6ff' : '#c0f1eb');
      for (const part of wrap(text, cells)) lines.push({ body: ink(part) });
    }
    let caption = lines.at(-1);
    for (const photo of photos ?? []) {
      const body = photo.preview ? color('Photo') + dim(cells >= 16 ? '  tab open' : '  tab') : dim('[Photo]  tab');
      caption = { body, photo: photo.id };
      lines.push(caption);
      if (photo.preview) {
        for (const line of pixels(photo.preview, Math.min(32, cells), thumbnailRows))
          lines.push({ body: line, photo: photo.id });
      }
    }
    if (mine && seen) {
      const marker = mint('✓') + dim(' Seen');
      if (caption && width(caption.body) + 2 + width(marker) <= cells) caption.body += '  ' + marker;
      else lines.push({ body: marker });
    }
    return lines.map(({ body, photo }, i) => {
      const prefix = i === 0 ? head + color(mine ? '› ' : '‹ ') : spaces(width(head)) + rail('│ ');
      return { key: id + '/' + i, line: row(w, prefix + body), photo };
    });
  });
}

export function photoView(w: number, h: number, photo: Picture | undefined, index: number, count: number, native = false, pending = false) {
  const image = photo ? native ? [''] : pixels(photo, w - 4, h - 2) :
    [dim(pending ? 'Loading photo…' : 'Unavailable · r retry')];
  const top = Math.floor((h - 2 - image.length) / 2);
  const left = spaces(Math.floor((w - 4 - width(image[0])) / 2));
  const keys = w >= 44 ? '← → browse   tab / esc back' : '← →   esc back';
  return [
    edge(w, brand + rail(' ─ ') + mint.bold('photo'), index >= 0 ? dim((index + 1) + '/' + count) : ''),
    ...Array.from({ length: h - 2 }, (_, i) => row(w, image[i - top] ? left + image[i - top] : '')),
    edge(w, dim(keys), w >= 48 ? dim('^C quit') : '', true),
  ];
}

export function composer(w: number, draft: Draft, busy: boolean, issue: string, enabled = true, photos = false) {
  const lines = draftLines(draft, w - 6);
  const hint = enabled && !draft.left && !draft.right ? dim(' Write a message…') : '';
  const keys = photos && w >= 68 ? '↑↓ scroll   end latest   tab photo   esc chats   ^C quit' :
    photos && w >= 52 ? '↑↓ scroll   tab photo   esc chats   ^C quit' :
    photos ? 'tab photo  esc chats' :
    w >= 58 ? '↑↓ scroll   end latest   esc chats   ^C quit' :
    w >= 40 ? '↑↓ scroll   esc chats   ^C quit' : '↑↓  esc chats  ^C';
  return [
    edge(w, mint.bold('reply'), !enabled ? dim('esc chats') : busy ? warning('sending…') : dim('↵ send')),
    ...(issue ? wrap(issue, w - 4).slice(0, 2).map(text => row(w, warning(text))) : []),
    ...lines.map(({ before, cursor, after }, i) =>
      row(w, (i ? '  ' : mint('❯ ')) + before + (enabled ? mint.inverse(cursor) : cursor) + after + hint)),
    edge(w, dim(keys), '', true),
  ];
}

export function history(
  w: number, h: number, tab: Identity, demo: boolean, count: number,
  rows: ReturnType<typeof timeline>, start: number, connected: boolean, loading = false, fetching = false,
) {
  const user = tab.handle && tab.handle !== tab.name ? '  @' + tab.handle : '';
  const state = connected ? status(demo) : warning('paused');
  const name = clip(tab.name, w - 23);
  const label = user && width(name) + 6 <= w - 23 ? dim(clip(user, w - 23 - width(name))) : '';
  const title = brand + rail(' ─ ') + chalk.bold(name) + label;
  const below = rows.length - start - h;
  const summary = w >= 38 ? count + (count === 1 ? ' message' : ' messages') : String(count);
  const view = rows.slice(start, start + h).map(r => r.line);
  if (!rows.length) view.push(row(w, dim('No messages visible')));
  const gap = Array.from({ length: h - view.length }, () => row(w));
  return [
    edge(w, title, state),
    ...gap,
    ...view,
    edge(w, loading ? mint('↑ loading') : fetching ? mint('photo…') : dim(summary), below > 0 ? warning('↓ ' + below) : mint('latest'), true),
  ];
}
