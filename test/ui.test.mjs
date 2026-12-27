import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { createElement } from 'react';
import { render } from 'ink';
import width from 'string-width';
import { App } from '../dist/app.js';
import { clean, clip, draftLines, edit, empty, wrap } from '../dist/text.js';
import { pixels } from '../dist/pixels.js';
import { composer, history, photoView, picker, timeline } from '../dist/view.js';

test('wrapping, clipping and editing keep grapheme clusters whole', () => {
  const emoji = '👩🏽‍💻';
  assert.deepEqual(wrap('界' + emoji + 'a', 4), ['界' + emoji, 'a']);
  assert.deepEqual(wrap('first\nsecond longword', 7), ['first', 'second', 'longwor', 'd']);
  assert.equal(clip(emoji + 'abc', 3), emoji + '…');
  const draft = edit(empty, 'a' + emoji + 'e\u0301', {});
  const moved = edit(draft, '', { leftArrow: true });
  assert.equal(moved.right, 'e\u0301');
  assert.equal(edit(moved, '', { delete: true }).left, 'a');
  assert.equal(draftLines(moved, 3)[1].cursor, 'e\u0301');
  assert.deepEqual(edit(moved, 'u', { ctrl: true }), empty);
});

test('pasted text and messages cannot issue terminal control commands', () => {
  assert.equal(clean('\x1b[2Jabc\x1b[0m\x07\u202e'), 'abc');
  assert.doesNotMatch(clean('\x1b]52;c;ZGVtbw==\x07'), /[\x00-\x1f]/);
  assert.equal(edit(empty, 'hello\r\nworld', {}).left, 'hello world');
});

test('frames fit narrow and wide terminals with mixed-width names, messages and long drafts', () => {
  const user = { name: 'Ana 👩🏽‍💻 and André', handle: 'demo', id: '12345678' };
  const messages = [
    { id: 1, text: '界'.repeat(49), mine: false, time: '14:29' },
    { id: 2, text: 'A new message\nwith emoji ☕👩🏽‍💻', mine: true, time: '~14:30' },
  ];
  for (const w of [28, 30, 34, 39, 42, 48, 53, 60, 75, 80, 120]) {
    const rows = timeline(w, user.name, messages);
    const input = composer(w, { left: 'a'.repeat(230), right: '🦊' }, false, 'Check Brave.');
    const body = history(w, 6, user, true, 2, rows, 0, true);
    assert.equal(body.length, 8);
    const choices = picker(w, 10, Array(12).fill(user), 11, true, '');
    assert.ok(choices.length <= 10);
    for (const line of [...body, ...input, ...choices]) assert.equal(width(line), w, line);
  }
});

function terminal(t, tabs) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, ref() {}, unref() {}, setRawMode(on) { this.isRaw = on; },
  });
  const stdout = Object.assign(new PassThrough(), { columns: 64, rows: 14, isTTY: true });
  let frame = '';
  stdout.on('data', data => {
    const text = stripVTControlCharacters(data.toString());
    if (text.includes('dmtop') || text.includes('Resize')) frame = text;
  });

  const app = render(createElement(App, { demo: true, list: async () => tabs }),
    { stdin, stdout, patchConsole: false, debug: true });
  t.after(() => { app.unmount(); app.cleanup(); });
  async function waitFor(condition) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (condition(frame)) return frame;
      await tick();
    }
    assert.fail('Unexpected frame\n' + frame);
  }

  return { app, stdin, stdout, waitFor };
}

test('one terminal bell per incoming update, even while scrolled up, only in the open chat', async t => {
  const history = Array.from({ length: 14 }, (_, id) => ({ id, text: 'line-' + id, mine: false }));
  let update;
  const { stdin, stdout, waitFor } = terminal(t, [{
    name: 'Rae', handle: 'rae.test', id: '123',
    async open(notify) {
      update = notify;
      notify(history);
      return { identity: this, async close() {} };
    },
  }]);
  let bells = 0;
  stdout.on('data', data => { bells += data.toString().split('\x07').length - 1; });
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('line-13') && !frame.includes('Checking'));
  stdin.write('draft');
  stdin.write('\x1b[A');
  await waitFor(frame => frame.includes('↓ 1') && frame.includes('draft'));
  const mine = { id: 14, text: 'Hey', mine: true };
  update([...history, mine]);
  update([...history, { ...mine, seen: true }]);
  await waitFor(frame => frame.includes('↓ 2'));
  assert.equal(bells, 0);
  const incoming = [15, 16].map(id => ({ id, text: 'Hey\x07', mine: false }));
  update([...history, mine, ...incoming.map(m => ({ ...m, arrived: true }))]);
  await waitFor(frame => frame.includes('↓ 4') && frame.includes('draft'));
  assert.equal(bells, 1);
  update([...history, mine, ...incoming]);
  stdin.write('\x1b[F');
  await waitFor(frame => frame.includes('latest') && frame.includes('Hey'));
  assert.equal(bells, 1);
  const next = { id: 17, text: 'Again', mine: false, arrived: true };
  update([...history, mine, ...incoming, next]);
  await waitFor(frame => frame.includes('Again'));
  assert.equal(bells, 2);
  stdin.write('\x1b');
  await waitFor(frame => frame.includes('› Rae'));
  update([{ ...next, id: 18 }]);
  await tick();
  assert.equal(bells, 2);
});

test('Ink selects, scrolls, follows new messages, handles paste, resizes and leaves the chat', async t => {
  let notify;
  const messages = Array.from({ length: 20 }, (_, i) => ({ id: i, text: 'item-' + i, mine: i % 2 === 0 }));
  const sent = [];
  let closed = false;
  const tab = {
    name: 'Rae', handle: 'rae.test', id: '123456',
    async open(update) {
      notify = update;
      update([...messages]);
      return {
        async send(text) { sent.push(text); },
        async close() { closed = true; },
      };
    },
  };
  const { app, stdin, stdout, waitFor } = terminal(t, [{ ...tab, name: 'Robin' }, tab]);
  await waitFor(frame => frame.includes('› Robin'));
  stdin.write('\x1b[B');
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('item-19') && frame.includes('Rae') && !frame.includes('Checking'));
  stdin.write('\x1b[A');
  const before = await waitFor(frame => frame.includes('↓ 1'));
  const anchor = before.split('\n').find(line => line.includes('item-'));
  messages.push({ id: 20, text: 'item-20', mine: false });
  notify([...messages]);
  await waitFor(frame => frame.includes('↓ 2') && frame.includes(anchor));
  stdin.write('\x1b[6~');
  await waitFor(frame => frame.includes('latest') && frame.includes('item-20'));

  stdin.write('\x1b[<64;5;4M\x1b[<64;5;4M');
  await waitFor(frame => frame.includes('↓ 6'));
  stdin.write('\x1b[<65;5;4M');
  await waitFor(frame => frame.includes('↓ 3'));
  stdin.write('\x1b[F');
  await waitFor(frame => frame.includes('latest') && frame.includes('item-20'));
  stdin.write('\x1b[<0;7;9M\x1b[<0;7;9m');
  stdin.write('\x1b[200~coffee ☕\nplease\x1b[201~');
  await waitFor(frame => frame.includes('coffee ☕ please'));
  assert.equal(sent.length, 0);
  stdout.columns = 32;
  stdout.emit('resize');
  await waitFor(frame => frame.split('\n').some(line => width(line) === 32) && frame.includes('coffee'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('Write a message'));
  assert.deepEqual(sent, ['coffee ☕ please']);
  notify(null);
  await waitFor(frame => frame.includes('paused'));
  stdin.write('nope');
  stdin.write('\r');
  stdin.write('\x1b');
  await waitFor(frame => closed && frame.includes('Open chats'));
  assert.equal(sent.length, 1);
  stdin.write('\x03');
  await app.waitUntilExit();
  assert.equal(stdin.isRaw, false);
});

test('the picker pages through recent rows and uses the latest selection for rapid Enter', async t => {
  const tabs = Array.from({ length: 14 }, (_, i) => ({
    name: 'Person ' + i, handle: '', age: i + 'm',
    async open(update) {
      update([{ id: 1, text: 'in chat ' + i, mine: false }]);
      return { identity: { name: this.name, handle: 'person' + i }, async close() {} };
    },
  }));
  const { stdin, waitFor } = terminal(t, tabs);
  await waitFor(frame => frame.includes('Recent conversations') && frame.includes('› Person 0'));
  stdin.write('\x1b[6~');
  await waitFor(frame => frame.includes('› Person 8') && frame.includes('9/14'));
  stdin.write('\x1b[<65;12;10M');
  await waitFor(frame => frame.includes('› Person 9'));
  stdin.write('\x1b[B\r');
  await waitFor(frame => frame.includes('@person10') && frame.includes('in chat 10'));
});

test('fills the terminal, loads older pages on demand and keeps a stable top row', async t => {
  const all = Array.from({ length: 69 }, (_, i) => ({ id: i, text: 'line-' + (100 + i), mine: false }));
  let start = 64;
  let loads = 0;
  let release;
  const tab = {
    name: 'Rae', handle: 'rae.test', id: '123456',
    async open(update) {
      update(all.slice(start));
      return {
        identity: this,
        async older() {
          loads++;
          if (loads === 3) await new Promise(resolve => { release = resolve; });
          if (start === 0) return false;
          start = Math.max(0, start - 6);
          update(all.slice(start));
          return true;
        },
        async close() {},
      };
    },
  };
  const { stdin, stdout, waitFor } = terminal(t, [tab]);
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  const filled = await waitFor(frame => frame.includes('17 messages') && frame.includes('line-168'));
  assert.equal(loads, 2);
  assert.equal(filled.trimEnd().split('\n').length, stdout.rows);
  assert.equal(filled.match(/line-/g).length, stdout.rows - 5);
  stdin.write('\x1b[5~');
  await waitFor(frame => frame.includes('loading') && frame.includes('line-152') && release);
  // One more up event arrives before the virtualized page has finished loading.
  stdin.write('\x1b[A');
  await tick();
  release();
  await waitFor(frame => frame.includes('23 messages') && frame.includes('line-150') && frame.includes('↓ 10'));
  stdout.rows = 30;
  stdout.emit('resize');
  const resized = await waitFor(frame => frame.includes('29 messages') && frame.includes('line-150'));
  assert.equal(resized.match(/line-/g).length, 25);
  assert.equal(resized.trimEnd().split('\n').length, 30);
  stdin.write('\x1b[F');
  await waitFor(frame => frame.includes('line-168') && frame.includes('latest'));
  stdout.rows = 82;
  stdout.emit('resize');
  await waitFor(frame => frame.includes('69 messages') && loads === 12 && frame.includes('line-100') && frame.includes('line-168'));
  assert.equal(loads, 12);
});

const samplePhoto = {
  width: 2, height: 2,
  data: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255]),
};

test('Seen fits beside a reply or on a continuation line without breaking text or thumbnails', () => {
  const outgoing = { id: 8, mine: true, text: 'Hi 👋', time: '10:14', seen: true };
  const plain = rows => rows.map(row => stripVTControlCharacters(row.line)).join('\n');
  for (const w of [28, 29, 34, 41, 42, 60, 80, 120]) {
    const short = timeline(w, 'Rae', [outgoing]);
    assert.equal(short.length, 1);
    assert.match(plain(short), /Hi 👋  ✓ Seen/);
    for (const payload of [
      { text: '界'.repeat(35) },
      { text: '', photos: [{ id: 1 }] },
      { text: 'Sky', photos: [{ id: 1 }, { id: 2, preview: samplePhoto }] },
    ]) {
      const message = { ...outgoing, ...payload };
      const rows = timeline(w, 'Rae', [message]);
      assert.equal(plain(rows).match(/✓ Seen/g)?.length, 1);
      assert.ok(rows.every(row => width(row.line) === w));
      const unmarked = timeline(w, 'Rae', [{ ...message, seen: false }]);
      assert.deepEqual(rows.filter(r => r.photo).map(r => r.photo), unmarked.filter(r => r.photo).map(r => r.photo));
      assert.doesNotMatch(plain(unmarked), /✓ Seen/);
    }
  }
  assert.doesNotMatch(plain(timeline(64, 'Rae', [{ ...outgoing, mine: false }])), /✓ Seen/);
});

test('Ink shows and clears a read receipt without a new message or changes to the draft', async t => {
  let update;
  const reply = { id: 1, mine: true, text: 'Coffee?' };
  const { stdin, waitFor } = terminal(t, [{
    name: 'Rae', handle: 'rae.test', id: '123',
    async open(notify) {
      update = notify;
      notify([reply]);
      return { identity: this, async close() {} };
    },
  }]);
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('Coffee?') && !frame.includes('Checking'));
  stdin.write('draft');
  await waitFor(frame => frame.includes('draft') && !frame.includes('✓ Seen'));
  update([{ ...reply, seen: true }]);
  await waitFor(frame => frame.includes('Coffee?  ✓ Seen') && frame.includes('draft'));
  update([reply]);
  await waitFor(frame => frame.includes('Coffee?') && frame.includes('draft') && !frame.includes('✓ Seen'));
});

test('image previews use both halves of each cell and adapt to the terminal palette', () => {
  const [rgb] = pixels(samplePhoto, 8, 8, 3);
  assert.equal(stripVTControlCharacters(rgb), '▀▀');
  assert.ok(rgb.includes('\x1b[38;2;255;0;0m\x1b[48;2;0;255;0m▀'));
  assert.ok(rgb.includes('\x1b[38;2;0;0;255m\x1b[48;2;255;255;255m▀'));
  const [palette] = pixels(samplePhoto, 2, 1, 2);
  assert.ok(palette.includes('\x1b[38;5;196m\x1b[48;5;46m▀'));
  const [mono] = pixels(samplePhoto, 2, 1, 0);
  assert.equal(width(mono), 2);
  assert.doesNotMatch(mono, /\x1b/);
  const [tiny] = pixels(samplePhoto, 1, 1, 3);
  assert.ok(tiny.includes('38;2;128;0;128m'));
  assert.equal(width(tiny), 1);
});

test('photo captions, fallbacks and full-screen previews fit every supported width', () => {
  const picture = { width: 141, height: 105, data: new Uint8Array(141 * 105 * 4).fill(200) };
  const photos = [{ id: 8, preview: picture }, { id: 9 }];
  for (const w of [28, 29, 36, 42, 44, 48, 52, 59, 67, 68, 105]) {
    const lines = timeline(w, 'Kai 🌳', [{ id: 1, mine: false, text: 'caption', time: '14:29', photos }]);
    assert.ok(lines.some(r => r.line.includes('caption')));
    assert.ok(lines.some(r => r.photo === 8));
    assert.ok(lines.some(r => r.line.includes('[Photo]')));
    const full = photoView(w, 10, picture, 23, 24);
    assert.equal(full.length, 10);
    for (const line of [...lines.map(r => r.line), ...full, ...composer(w, empty, false, '', true, true)]) {
      assert.equal(width(line), w, line);
    }
  }
});

test('Tab opens the visible photo, arrows browse and the viewer protects the draft across updates', async t => {
  const sent = [];
  let notify;
  const picture = id => ({ id, text: '', mine: true, photos: [{ id, preview: samplePhoto }] });
  const messages = [picture(31), picture(32)];
  const tab = {
    name: 'Rae', handle: 'rae.test', id: '123456',
    async open(update) {
      notify = update;
      update([...messages]);
      return {
        identity: this,
        async send(text) { sent.push(text); },
        async close() {},
      };
    },
  };
  const { stdin, stdout, waitFor } = terminal(t, [tab]);
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('tab photo') && frame.includes('tab open'));
  stdin.write('keep me');
  await waitFor(frame => frame.includes('keep me'));
  stdin.write('\t');
  await waitFor(frame => frame.includes('2/2') && frame.includes('esc back') && !frame.includes('keep me'));
  stdin.write('\r');
  stdin.write('\x1b[200~do not insert\nplease\x1b[201~');
  stdin.write('\x1b[D');
  await waitFor(frame => frame.includes('1/2'));
  let bells = 0;
  stdout.on('data', data => { if (data.toString() === '\x07') bells++; });
  messages.push(picture(33));
  notify([...messages, { id: 34, text: 'Still there?', mine: false, arrived: true }]);
  await waitFor(frame => frame.includes('1/3'));
  assert.equal(bells, 1);
  stdin.write('\x1b[<65;10;3M');
  await waitFor(frame => frame.includes('2/3'));
  stdout.columns = 28;
  stdout.rows = 10;
  stdout.emit('resize');
  await waitFor(frame => frame.includes('2/3') && frame.trimEnd().split('\n').length === 10);
  stdin.write('\x1b');
  await waitFor(frame => frame.includes('keep me') && !frame.includes('insert'));
  assert.equal(bells, 1);
  assert.deepEqual(sent, []);
  // Ink can deliver Shift+Tab and Enter in the same batch, before the next render.
  stdin.write('\x1b[Z\r');
  await waitFor(frame => frame.includes('esc back'));
  assert.deepEqual(sent, []);
  stdin.write('\t');
  await waitFor(frame => frame.includes('keep me'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('Write a message'));
  assert.deepEqual(sent, ['keep me']);
});

test('only visible history photos load and a preview can be fetched again after eviction', async t => {
  const calls = [];
  let cached;
  const photo = id => ({ id, text: '', mine: false, photos: [{ id, preview: cached === id ? samplePhoto : undefined }] });
  const between = Array.from({ length: 22 }, (_, i) => ({ id: i + 1, text: 'message ' + i, mine: false }));
  const tab = {
    name: 'Rae', handle: 'rae.test', id: '123456',
    async open(update) {
      const notify = () => update([photo(100), ...between, photo(200)]);
      notify();
      return {
        identity: this,
        async loadPhoto(id) {
          calls.push(id);
          cached = id; // Only the most recently viewed photo stays in this simulated cache.
          notify();
          return true;
        },
        async close() {},
      };
    },
  };
  const { stdin, waitFor } = terminal(t, [tab]);
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => frame.includes('tab open') && frame.includes('latest'));
  assert.deepEqual(calls, [200]);
  stdin.write('\x1b[5~\x1b[5~\x1b[5~');
  await waitFor(frame => frame.includes('tab open') && frame.includes('message 0'));
  assert.deepEqual(calls, [200, 100]);
  stdin.write('\x1b[F');
  await waitFor(frame => frame.includes('tab open') && frame.includes('latest'));
  assert.deepEqual(calls, [200, 100, 200]);
});

test('Tab selects a placeholder instead of a different cached photo and r retries just that photo', async t => {
  const calls = [], sent = [];
  let release;
  const tab = {
    name: 'Rae', handle: 'rae.test', id: '123456',
    async open(update) {
      const show = preview => update([
        { id: 1, text: '', mine: false, photos: [{ id: 18, preview: samplePhoto }] },
        { id: 2, text: '', mine: true, photos: [{ id: 24, preview }] },
      ]);
      show();
      return {
        identity: this,
        async loadPhoto(id) {
          calls.push(id);
          if (calls.length < 3) return false;
          await new Promise(resolve => { release = resolve; });
          show(samplePhoto);
          return true;
        },
        async send(text) { sent.push(text); },
        async close() {},
      };
    },
  };
  const { stdin, waitFor } = terminal(t, [tab]);
  await waitFor(frame => frame.includes('› Rae'));
  stdin.write('\r');
  await waitFor(frame => calls.length && frame.includes('[Photo]') && frame.includes('2 messages'));
  stdin.write('keep this draft');
  await waitFor(frame => frame.includes('keep this draft'));
  assert.deepEqual(calls, [24]);
  stdin.write('\t');
  await waitFor(frame => calls.length === 2 && frame.includes('2/2') && frame.includes('r retry'));
  stdin.write('r');
  await waitFor(frame => release && frame.includes('Loading photo'));
  stdin.write('\r');
  release();
  await waitFor(frame => frame.includes('2/2') && !frame.includes('Loading') && !frame.includes('retry'));
  stdin.write('\x1b[D');
  await waitFor(frame => frame.includes('1/2'));
  stdin.write('\x1b');
  await waitFor(frame => frame.includes('keep this draft') && !frame.includes('[Photo]'));
  assert.deepEqual(calls, [24, 24, 24]);
  assert.deepEqual(sent, []);
});
