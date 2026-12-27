import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { JSDOM } from 'jsdom';
import { PNG } from 'pngjs';
import { connect, endpoint, openChat, threadId } from '../dist/brave.js';
import { inspectTab, observeChat } from '../dist/instagram.js';

const href = 'https://www.instagram.com/direct/t/123456789/';
const expected = { name: 'Rae', handle: 'rae.test' };

// Local DOM only. Match the shape of the Instagram web header, article and
// Lexical composer. jsdom does not implement layout or native text insertion.
function fixture(t) {
  const { window } = new JSDOM(`
    <main>
      <aside><h2>Inbox</h2><div role="article">Other chat preview</div></aside>
      <div data-pagelet="IGDInboxHeaderOffMsys"><a href="/rae.test/"><h2>Rae</h2></a></div>
      <div data-pagelet="IGDMessagesList"></div>
      <div data-pagelet="IGDComposerForCannes">
        <div role="textbox" contenteditable="true" data-lexical-editor="true"><p><br></p></div>
        <div role="button"><svg aria-label="Send"></svg></div>
      </div>
    </main>`, { url: href, runScripts: 'outside-only' });
  t.after(() => window.close());
  const { document } = window;
  const get = selector => document.querySelector(selector);
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; },
  });
  window.HTMLElement.prototype.getClientRects = function () { return this.hidden ? [] : [{}]; };

  const list = get('[data-pagelet=IGDMessagesList]');
  const editor = get('[role=textbox]');
  function append(text, mine = false) {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.innerHTML = `<div style="display:flex;flex-direction:${mine ? 'row-reverse' : 'row'}">
      <div role="article"><div role="presentation"></div></div><div role="button">Reply</div></div>`;
    group.querySelector('[role=presentation]').textContent = text;
    list.append(group);
    return group;
  }
  append('Morning 👋');
  append('Hey', true);
  document.execCommand = (command, _, text) => {
    assert.equal(command, 'insertText');
    assert.equal(document.activeElement, editor);
    editor.textContent = text;
    editor.dispatchEvent(new window.Event('input'));
    return true;
  };
  const sent = [];
  function send() {
    sent.push(editor.textContent);
    append(editor.textContent, true);
    editor.textContent = '';
  }
  get('[role=button] svg').parentElement.addEventListener('click', send);
  editor.addEventListener('keydown', event => { if (event.key === 'Enter') send(); });

  // Evaluate the compiled functions in an isolated realm, like Playwright.
  const evaluate = (fn, arg) => window.eval('(' + fn.toString() + ')')(arg);
  const tab = evaluate(inspectTab, href);
  const page = Object.assign(new EventEmitter(), {
    url: () => window.location.href,
    isClosed: () => false,
    mainFrame: () => window,
    async evaluateHandle(fn, arg) {
      const value = evaluate(fn, arg.value ?? arg);
      return { value, evaluate: async (cb, data) => cb(value, data), async dispose() {} };
    },
  });
  return { tab, page, editor, window, append, get, sent, watch: () => evaluate(observeChat, tab) };
}

test('discovery accepts only local Brave endpoint records and Instagram thread URLs', () => {
  assert.equal(endpoint('9222\r\n/devtools/browser/abc-123\n'), 'ws://127.0.0.1:9222/devtools/browser/abc-123');
  for (const bad of ['0\n/devtools/browser/a', '65536\n/devtools/browser/a', '9222\n//example.test',
    '9222\n/devtools/page/123', '9222\n/devtools/browser/a?x', '9222\n/devtools/browser/a\nthird']) {
    assert.throws(() => endpoint(bad));
  }
  assert.equal(threadId(href + '?source=dm#chat'), '123456789');
  assert.equal(threadId('https://instagram.com/direct/t/987'), '987');
  for (const bad of ['http://instagram.com/direct/t/1', 'https://instagram.com.evil.test/direct/t/1',
    'https://example.test/?https://instagram.com/direct/t/1', 'https://www.instagram.com/direct/inbox/',
    'https://www.instagram.com/direct/t/new/', href + 'details']) {
    assert.equal(threadId(bad), undefined);
  }
});

async function attached(t, pages) {
  const home = await mkdtemp(join(tmpdir(), 'dmtop-test-'));
  const original = process.env.HOME;
  process.env.HOME = home;
  t.after(async () => {
    process.env.HOME = original;
    await rm(home, { recursive: true, force: true });
  });
  const detach = t.mock.fn(async () => {});
  const attach = t.mock.method(chromium, 'connectOverCDP', async () => ({
    contexts: () => [{ pages: () => pages }],
    isConnected: () => true,
    close: detach,
  }));
  await assert.rejects(connect(), /brave:\/\/inspect/);
  assert.equal(attach.mock.callCount(), 0);
  const dir = join(home, 'Library/Application Support/BraveSoftware/Brave-Browser');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'DevToolsActivePort'), '9222\n/devtools/browser/abc');
  const source = await connect();
  assert.equal(attach.mock.calls[0].arguments[0], 'ws://127.0.0.1:9222/devtools/browser/abc');
  assert.equal(attach.mock.calls[0].arguments[1].noDefaults, true);
  t.after(() => source.disconnect());
  return { source, detach };
}

test('attach reads only open chat headers until selection and disconnects without closing tabs', async t => {
  const selected = fixture(t);
  const other = fixture(t);
  other.window.history.replaceState({}, '', '/direct/t/888/');
  other.get('a h2').textContent = 'Other';
  const untouched = { url: () => 'https://example.test/', evaluateHandle: () => assert.fail('unrelated tab') };
  const probe = t.mock.method(other.page, 'evaluateHandle');
  const { source, detach } = await attached(t, [untouched, selected.page, other.page]);
  const tabs = await source.list();
  assert.deepEqual(tabs.map(tab => tab.name), ['Rae', 'Other']);
  const events = new EventEmitter();
  const first = once(events, 'messages');
  await tabs[0].open(m => events.emit('messages', m));
  assert.equal((await first)[0].length, 2);
  assert.equal(probe.mock.callCount(), 1);
  assert.equal(probe.mock.calls[0].arguments[0], inspectTab);
  await source.disconnect();
  assert.equal(detach.mock.callCount(), 1);
  assert.equal(selected.page.listenerCount('close'), 0);
});

test('the observer sees only the selected timeline and stops without leaving a pending read', async t => {
  const { tab, watch, get, append } = fixture(t);
  assert.deepEqual({ ...tab.identity }, expected);
  const stream = watch();
  const initial = await stream.next();
  assert.ok(initial.every(m => !m.arrived));
  assert.deepEqual(Array.from(initial, m => [m.text, m.mine, m.time]), [
    ['Morning 👋', false, undefined], ['Hey', true, undefined],
  ]);
  const pending = stream.next();
  append('Hey'); // Equal text is still a new message.
  const next = await pending;
  assert.equal(next.length, 3);
  assert.notEqual(next[2].id, next[1].id);
  assert.deepEqual(Array.from(next.filter(m => m.arrived), m => m.id), [next[2].id]);
  assert.match(next[2].time, /^~\d\d:\d\d$/);
  const edited = stream.next();
  get('[role=presentation]').firstChild.data = 'Edited';
  const updated = await edited;
  assert.equal(updated[0].text, 'Edited');
  assert.ok(updated.every(m => !m.arrived));
  const end = stream.next();
  stream.stop();
  assert.equal(await end, null);
  assert.ok(stream.prepare('blocked'));
});

test('reads displayed times, preserves identical messages and bounds scrollback', async t => {
  const { watch, append } = fixture(t);
  for (let i = 0; i < 510; i++) append('same');
  append('last').insertAdjacentHTML('beforeend', '<time datetime="2026-01-03T11:24:00Z">11:24</time>');
  const stream = watch();
  const entries = await stream.next();
  assert.equal(entries.length, 500);
  assert.equal(entries.at(-1).time, '2026-01-03T11:24:00Z');
  stream.stop();
});

test('a replaced editor pauses the observer even without navigation', async t => {
  const { editor, watch } = fixture(t);
  const stream = watch();
  await stream.next();
  const pending = stream.next();
  editor.replaceWith(editor.cloneNode(true));
  assert.equal(await pending, null);
  stream.stop();
});

test('validates the picker identity before opening a chat', async t => {
  const { page, editor, sent } = fixture(t);
  await assert.rejects(openChat(page, href, { ...expected, handle: 'different' }, () => {}), /changed/);
  assert.equal(editor.textContent, '');
  assert.equal(sent.length, 0);
});

test('enter submits once through the local composer, including while a read is pending', async t => {
  const { page, sent } = fixture(t);
  const events = new EventEmitter();
  const first = once(events, 'messages');
  const chat = await openChat(page, href, expected, m => events.emit('messages', m));
  await first;
  const update = once(events, 'messages');
  const result = chat.send('hi 🐚');
  assert.ok(await chat.send('duplicate'));
  assert.equal(await result, undefined);
  assert.equal((await update)[0].at(-1).text, 'hi 🐚');
  assert.deepEqual(sent, ['hi 🐚']);
  await chat.close();
  assert.ok(await chat.send('closed'));
  assert.equal(page.listenerCount('framenavigated'), 0);
  assert.deepEqual(sent, ['hi 🐚']);
});

test('the fallback Enter targets the verified editor only', t => {
  const { get, watch, sent } = fixture(t);
  get('[data-pagelet^=IGDComposer] [role=button]').remove();
  const stream = watch();
  assert.equal(stream.prepare('local'), undefined);
  assert.equal(stream.submit('local'), undefined);
  assert.deepEqual(sent, ['local']);
  stream.stop();
});

test('an ignored send click is reported once and never retried with Enter', async t => {
  const { get, editor, page, sent } = fixture(t);
  const button = get('svg').parentElement;
  const ignored = button.cloneNode(true);
  button.replaceWith(ignored);
  const clicked = t.mock.fn();
  ignored.addEventListener('click', clicked);
  const chat = await openChat(page, href, expected, () => {});
  assert.match(await chat.send('check first'), /unconfirmed/i);
  assert.equal(clicked.mock.callCount(), 1);
  assert.equal(editor.textContent, 'check first');
  assert.deepEqual(sent, []);
  await chat.close();
});

test('a browser draft, attachment or duplicate editor blocks insertion', t => {
  const { editor, watch, sent } = fixture(t);
  const stream = watch();
  editor.textContent = 'draft';
  assert.match(stream.prepare('no'), /draft/);
  assert.equal(editor.textContent, 'draft');
  editor.textContent = '';
  editor.insertAdjacentHTML('afterend', '<img alt="preview">');
  assert.ok(stream.prepare('no'));
  editor.nextElementSibling.remove();
  editor.after(editor.cloneNode());
  assert.ok(stream.prepare('no'));
  assert.deepEqual(sent, []);
  stream.stop();
});

for (const [reason, change] of Object.entries({
  'route changed': f => f.window.history.pushState({}, '', '/direct/t/987/'),
  'recipient changed': f => { f.get('a').href = '/someone.else/'; },
  'name changed': f => { f.get('a h2').textContent = 'Other'; },
  'composer replaced': f => f.editor.replaceWith(f.editor.cloneNode(true)),
  'draft edited': f => { f.editor.textContent += '!'; },
  'focus moved': f => f.editor.blur(),
  'button disabled': f => f.get('svg').parentElement.setAttribute('aria-disabled', 'true'),
})) {
  test('refuses submission after insertion if ' + reason, t => {
    const f = fixture(t);
    const stream = f.watch();
    assert.equal(stream.prepare('local only'), undefined);
    change(f);
    assert.ok(stream.submit('local only'));
    assert.equal(f.sent.length, 0);
    stream.stop();
  });
}

test('main frame navigation stops updates and cancels a send in progress', async t => {
  const { page, sent, window, editor } = fixture(t);
  const updates = [];
  const chat = await openChat(page, href, expected, m => updates.push(m));
  editor.addEventListener('input', () => page.emit('framenavigated', window));
  assert.ok(await chat.send('do not submit'));
  assert.equal(updates.at(-1), null);
  assert.equal(sent.length, 0);
  await chat.close();
});

function sidebar(f) {
  const box = f.window.document.createElement('div');
  box.setAttribute('data-pagelet', 'IGDInboxThreadListScrollableAreaPagelet');
  box.innerHTML = `
    <div role="button"><span dir="auto">Notes</span></div>
    <div role="button"><div style="height:72px"></div></div>
    ${['Rae', 'Nora', 'Alex'].map((name, i) => `
      <div role="button" ${i ? '' : 'aria-pressed="true"'}>
        <span dir="auto"><span><span title="${name}">${name}</span></span></span>
        <span dir="auto" class="preview">Private preview</span>
        <span dir="auto"><abbr>${i + 1}m</abbr></span>
      </div>`).join('')}`;
  for (const preview of box.querySelectorAll('.preview')) {
    Object.defineProperty(preview, 'innerText', { get() { assert.fail('Read an unselected preview'); } });
  }
  f.get('aside').append(box);
  const [rae, nora, alex] = [...box.querySelectorAll('abbr')].map(e => e.closest('[role=button]'));
  return { box, rae, nora, alex };
}

for (const inboxOnly of [false, true]) {
  test('selects a recent conversation from ' + (inboxOnly ? 'the inbox' : 'an open chat') +
    ' after rows reorder and waits for the matching header', async t => {
    const f = fixture(t);
    const { box, rae, nora, alex } = sidebar(f);
    const header = f.get('[data-pagelet^=IGDInboxHeader]');
    if (inboxOnly) {
      f.window.history.replaceState({}, '', '/direct/inbox/');
      header.remove();
      rae.removeAttribute('aria-pressed');
    }
    const { source } = await attached(t, [f.page]);
    const tabs = await source.list();
    assert.deepEqual(tabs.map(tab => tab.name), ['Rae', 'Nora', 'Alex']);
    assert.equal(tabs[1].age, '2m');
    assert.equal(tabs[1].id, undefined);
    box.prepend(alex);
    let clicked = 0;
    nora.addEventListener('click', () => {
      clicked++;
      rae.removeAttribute('aria-pressed');
      nora.setAttribute('aria-pressed', 'true');
      f.window.history.pushState({}, '', '/direct/t/987/');
      setTimeout(() => {
        header.querySelector('h2').textContent = 'Nora';
        header.querySelector('a').href = '/nora.test/';
        if (inboxOnly) f.get('main').append(header);
        f.get('[data-pagelet=IGDMessagesList]').replaceChildren();
        f.append('The right chat');
      }, 170);
    });
    const updates = new EventEmitter();
    const first = once(updates, 'messages');
    const chat = await tabs[1].open(m => updates.emit('messages', m));
    assert.equal(clicked, 1);
    assert.deepEqual({ ...chat.identity }, { name: 'Nora', handle: 'nora.test' });
    assert.deepEqual(Array.from((await first)[0], m => m.text), ['The right chat']);
    assert.equal(f.sent.length, 0);
    await chat.close();
  });
}

test('a stale row, ambiguous name, unrelated active row or existing draft cannot redirect a selection', t => {
  const f = fixture(t);
  const { box, rae, nora } = sidebar(f);
  const tab = f.tab;
  let clicks = 0;
  box.addEventListener('click', () => clicks++);
  assert.equal(tab.recent().length, 3);
  assert.equal(tab.selected('Rae'), true);
  assert.equal(tab.selected('Nora'), false);
  f.editor.textContent = 'Preserve this';
  assert.match(tab.choose(1), /draft/);
  f.editor.textContent = '';
  f.editor.insertAdjacentHTML('afterend', '<img alt="draft">');
  assert.match(tab.choose(1), /draft/);
  f.editor.nextElementSibling.remove();
  const secondRae = rae.cloneNode(true);
  secondRae.removeAttribute('aria-pressed');
  box.append(secondRae);
  assert.equal(tab.selected('Rae'), false);
  secondRae.remove();
  const duplicate = nora.cloneNode(true);
  box.append(duplicate);
  assert.match(tab.choose(1), /Duplicate/);
  nora.remove();
  assert.match(tab.choose(1), /changed/);
  rae.removeAttribute('aria-pressed');
  duplicate.setAttribute('aria-pressed', 'true');
  assert.equal(tab.selected('Rae'), false);
  assert.equal(clicks, 0);
});

function virtualList(f, total = 35, pageSize = 6) {
  const list = f.get('[data-pagelet=IGDMessagesList]');
  list.innerHTML = '<div style="display:flex;flex-direction:column-reverse;overflow-y:scroll"><div><div></div></div></div>';
  const viewport = list.firstElementChild;
  const track = viewport.firstElementChild.firstElementChild;
  const height = 40;
  const doc = f.window.document;
  let offset = 0;
  const slots = Array.from({ length: total }, (_, i) => {
    const slot = doc.createElement('div');
    slot.getBoundingClientRect = () => ({ top: (i - total + pageSize) * height - offset });
    track.append(slot);
    return slot;
  });
  function render() {
    const end = total + Math.round(offset / height);
    for (const [i, slot] of slots.entries()) {
      if (i >= end - pageSize && i < end) {
        slot.innerHTML = `<div role="group"><div style="flex-direction:${i % 2 ? 'row' : 'row-reverse'}">
          <div role="article"><span role="presentation">Item ${i}</span></div></div></div>`;
      } else {
        slot.innerHTML = '<div style="height:40px"></div>';
      }
    }
  }
  viewport.getBoundingClientRect = () => ({ top: 0 });
  Object.defineProperties(viewport, {
    scrollHeight: { value: total * height }, clientHeight: { value: pageSize * height },
    scrollTop: {
      get: () => offset,
      set: top => { offset = Math.max((pageSize - total) * height, Math.min(0, top)); render(); },
    },
  });
  render();
  return viewport;
}

// Instagram renders the read receipt after the entire message track, even
// when several incoming messages follow the last outgoing bubble.
function withReceipt(viewport, text = 'Seen') {
  const content = viewport.firstElementChild;
  content.insertAdjacentHTML('beforeend', '<div></div><div><span dir="auto"></span></div>');
  const label = content.lastElementChild.firstElementChild;
  label.textContent = text;
  return label;
}

test('only new incoming bubbles trigger alerts, including messages received while loading history', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  const track = viewport.firstElementChild.firstElementChild;
  viewport.scrollTop = -400;
  const stream = f.watch();
  t.after(() => stream.stop());
  const arrivals = async () => Array.from(await stream.next()).filter(m => m.arrived).map(m => m.text);
  assert.deepEqual(await arrivals(), []);
  viewport.scrollTop = 0;
  assert.deepEqual(await arrivals(), []); // Previously hidden bubbles are already in the chat.
  track.append(f.append('Mine', true));
  assert.deepEqual(await arrivals(), []);
  const label = withReceipt(viewport);
  assert.deepEqual(await arrivals(), []);
  assert.equal(stream.older(), true);
  track.append(f.append('A reply'));
  assert.equal(stream.captured(), true);
  stream.restore();
  assert.deepEqual(await arrivals(), ['A reply']);
  label.remove();
  assert.deepEqual(await arrivals(), []);
  const placeholder = f.window.document.createElement('div');
  track.append(placeholder);
  assert.deepEqual(await arrivals(), []);
  placeholder.append(f.append('A reply'));
  assert.deepEqual(await arrivals(), ['A reply']);
  viewport.scrollTop = 0;
  assert.deepEqual(await arrivals(), []);
  const replacement = track.cloneNode(true);
  track.replaceWith(replacement);
  assert.deepEqual(await arrivals(), []);
  replacement.append(f.append('After remount'));
  assert.deepEqual(await arrivals(), ['After remount']);
});

test('a chat with only one message can alert on the next one', async t => {
  const f = fixture(t);
  const viewport = virtualList(f, 1, 1);
  const stream = f.watch();
  t.after(() => stream.stop());
  const [first] = await stream.next();
  viewport.firstElementChild.firstElementChild.append(f.append('Hello again'));
  const [original, next] = await stream.next();
  assert.equal(original.id, first.id);
  assert.ok(next.arrived);
});

const marked = rows => Array.from(rows).filter(m => m.seen).map(m => m.text);

test('only a rendered receipt marks the last outgoing message, even after incoming replies', async t => {
  const f = fixture(t);
  const viewport = virtualList(f, 12);
  const track = viewport.firstElementChild.firstElementChild;
  track.lastElementChild.querySelector('[role=presentation]').innerHTML = '<span dir="auto">Seen</span>';
  f.get('aside').insertAdjacentHTML('beforeend', '<span dir="auto">Seen</span>');
  const stream = f.watch();
  t.after(() => stream.stop());
  const initial = await stream.next();
  assert.deepEqual(marked(initial), []);
  const pending = stream.next();
  const label = withReceipt(viewport);
  const updated = await pending;
  assert.deepEqual(marked(updated), ['Item 10']);
  assert.deepEqual(updated.map(m => m.id), initial.map(m => m.id));
  assert.equal(updated.at(-1).text, 'Seen');
  label.firstChild.data = 'Sent';
  assert.deepEqual(marked(await stream.next()), []);
  label.firstChild.data = 'Seen 2m ago';
  assert.deepEqual(marked(await stream.next()), ['Item 10']);
  label.parentElement.hidden = true;
  assert.deepEqual(marked(await stream.next()), []);
  label.parentElement.hidden = false;
  assert.deepEqual(marked(await stream.next()), ['Item 10']);
  label.remove();
  assert.deepEqual(marked(await stream.next()), []);
  assert.deepEqual(f.sent, []);
});

test('a lingering receipt cannot mark a new outgoing message before the footer updates', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  const label = withReceipt(viewport);
  const stream = f.watch();
  t.after(() => stream.stop());
  assert.deepEqual(marked(await stream.next()), ['Item 34']);
  const track = viewport.firstElementChild.firstElementChild;
  track.append(f.append('New reply', true));
  assert.deepEqual(marked(await stream.next()), ['Item 34']);
  label.textContent = 'Delivered';
  assert.deepEqual(marked(await stream.next()), []);
  label.textContent = 'Seen';
  assert.deepEqual(marked(await stream.next()), ['New reply']);
});

test('a fast read can reuse the same footer between snapshots', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  const label = withReceipt(viewport);
  const stream = f.watch();
  t.after(() => stream.stop());
  assert.deepEqual(marked(await stream.next()), ['Item 34']);
  viewport.firstElementChild.firstElementChild.append(f.append('One more', true));
  label.firstChild.data = 'Sent';
  await Promise.resolve(); // Let the observer run while the terminal is still rendering.
  label.firstChild.data = 'Seen';
  await Promise.resolve();
  assert.deepEqual(marked(await stream.next()), ['One more']);
});

test('a footer over a partially mounted history never marks an older page as the latest', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  viewport.scrollTop = -400;
  withReceipt(viewport, 'Visto');
  const stream = f.watch();
  t.after(() => stream.stop());
  assert.deepEqual(marked(await stream.next()), []);
  viewport.scrollTop = 0;
  assert.deepEqual(marked(await stream.next()), ['Item 34']);
  assert.ok(stream.older());
  assert.ok(stream.captured());
  stream.restore();
  assert.deepEqual(marked(await stream.next()), ['Item 34']);
});

test('history retains stable bubbles when Instagram recycles its reversed viewport', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  const stream = f.watch();
  const tail = await stream.next();
  assert.equal(tail.length, 6);
  for (let i = 0; i < 4; i++) {
    assert.equal(stream.older(), true);
    assert.ok(viewport.scrollTop < 0);
    assert.equal(stream.captured(), true);
    stream.restore();
    assert.equal(viewport.scrollTop, 0);
    const rows = await stream.next();
    assert.equal(rows.length, 6 + (i + 1) * 5);
    assert.deepEqual(rows.slice(-6), tail);
    assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
    assert.equal(rows.every(r => !r.time), true);
    assert.equal(rows[0].text, 'Item ' + (35 - rows.length));
  }
  assert.equal(stream.older(), true);
  stream.stop();
  assert.equal(viewport.scrollTop, 0);
  assert.equal(await stream.next(), null);
});

test('older loads serialize, preserve the newest message and restore the viewport', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  const events = new EventEmitter();
  const first = once(events, 'messages');
  const chat = await openChat(f.page, href, expected, m => events.emit('messages', m));
  const tail = (await first)[0].at(-1);
  const next = once(events, 'messages');
  const pending = chat.older();
  assert.equal(await chat.older(), false);
  assert.equal(await pending, true);
  const messages = (await next)[0];
  assert.equal(messages.length, 11);
  assert.deepEqual(messages.at(-1), tail);
  assert.equal(viewport.scrollTop, 0);
  await chat.close();
  assert.equal(await chat.older(), false);
});

test('a placeholder-only render keeps history, and switching away restores the previous position', async t => {
  const f = fixture(t);
  const viewport = virtualList(f);
  viewport.scrollTop = -80;
  const stream = f.watch();
  const before = await stream.next();
  for (const article of viewport.querySelectorAll('[role=article]')) article.remove();
  assert.deepEqual(await stream.next(), before);
  assert.equal(stream.older(), true);
  assert.ok(viewport.scrollTop < -80);
  assert.equal(stream.captured(), true);
  stream.stop();
  assert.equal(viewport.scrollTop, -80);
});

test('history paging works when the scroll area mounts after the chat header', async t => {
  const f = fixture(t);
  f.get('[data-pagelet=IGDMessagesList]').replaceChildren();
  const stream = f.watch();
  assert.equal((await stream.next()).length, 0);
  const viewport = virtualList(f);
  const first = await stream.next();
  assert.equal(first.length, 6);
  assert.ok(first.every(m => !m.arrived && !m.time));
  assert.equal(stream.older(), true);
  assert.equal(stream.captured(), true);
  stream.restore();
  assert.equal(viewport.scrollTop, 0);
  assert.equal((await stream.next()).length, 11);
  stream.stop();
});

test('a refreshed picker invalidates previous recent choices before any click', async t => {
  const f = fixture(t);
  const { box } = sidebar(f);
  const clicked = t.mock.fn();
  box.addEventListener('click', clicked);
  const { source } = await attached(t, [f.page]);
  const choices = await source.list();
  await source.list();
  await assert.rejects(choices[1].open(() => {}), /changed/);
  assert.equal(clicked.mock.callCount(), 0);
});

// Instagram renders a regular photo as an image inside an article button,
// sometimes without a presentation element. Model the selected chat at 90% zoom.
function photoFixture(t) {
  const f = fixture(t);
  const list = f.get('[data-pagelet=IGDMessagesList]');
  const row = f.append('', true).querySelector('[role=article]');
  row.innerHTML = '<div role="button"><img width="204" height="104" alt="Photo"></div>';
  const image = row.querySelector('img');
  const { window } = f;
  let source = 'blob:local-sample';
  const bounds = { left: 20, top: 40, width: 204, height: 104, right: 224, bottom: 144 };
  image.getBoundingClientRect = () => bounds;
  list.getBoundingClientRect = () => ({ left: 10, top: 30, right: 380, bottom: 260 });
  window.document.elementFromPoint = () => image;
  window.devicePixelRatio = 1.8;
  Object.defineProperties(image, {
    complete: { writable: true, value: true },
    naturalWidth: { value: 408 },
    currentSrc: { get: () => source },
  });
  const css = window.getComputedStyle.bind(window);
  window.getComputedStyle = node => {
    const style = css(node);
    return {
      opacity: style.opacity || '1', visibility: style.visibility || 'visible', filter: style.filter || 'none',
      flexDirection: style.flexDirection, overflowY: style.overflowY,
    };
  };
  const detached = t.mock.fn(async () => {});
  const capture = t.mock.fn(async clip => {
    assert.equal(clip.x, 22 * .9);
    assert.equal(clip.y, 42 * .9);
    assert.equal(clip.width, 180);
    assert.equal(clip.height, 90);
    assert.equal(clip.scale, 1);
    const png = new PNG({ width: 360, height: 180 });
    png.data.fill(255);
    return { data: PNG.sync.write(png).toString('base64') };
  });
  f.page.context = () => ({
    async newCDPSession(page) {
      assert.equal(page, f.page);
      return {
        async send(method, params) {
          if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { zoom: .9, scale: 1 } };
          assert.equal(method, 'Page.captureScreenshot');
          assert.equal(params.captureBeyondViewport, false);
          return capture(params.clip);
        },
        detach: detached,
      };
    },
  });
  return { ...f, row, image, bounds, capture, detached, replace() { source = 'blob:replacement'; } };
}

test('photo discovery skips sidebar images, avatars and emojis and checks the rendered crop', async t => {
  const f = photoFixture(t);
  f.get('aside').append(f.image.cloneNode());
  f.row.insertAdjacentHTML('beforeend', '<a href="/profile/"><img width="96" height="96"></a><img width="22" height="22">');
  const stream = f.watch();
  const messages = await stream.next();
  assert.equal(messages.length, 3);
  assert.equal(messages.at(-1).photos.length, 1);
  assert.equal(messages.at(-1).mine, true);
  assert.doesNotMatch(JSON.stringify(messages), /blob:/);
  const { id } = messages.at(-1).photos[0];
  assert.deepEqual({ ...stream.crop(id) }, { x: 22, y: 42, width: 200, height: 100, ratio: 1.8 });
  f.image.parentElement.style.filter = 'blur(10px)';
  assert.equal(stream.crop(id), undefined);
  f.image.parentElement.style.filter = '';
  f.bounds.top = 20;
  assert.equal(stream.crop(id), undefined);
  f.bounds.top = 40;
  f.window.document.elementFromPoint = () => f.row;
  assert.equal(stream.crop(id), undefined);
  f.window.document.elementFromPoint = () => f.image;
  f.replace();
  assert.equal(stream.crop(id), undefined);
  f.image.dispatchEvent(new f.window.Event('load'));
  const next = await stream.next();
  const replacement = next.at(-1).photos[0].id;
  assert.notEqual(replacement, id);
  assert.ok(stream.crop(replacement));
  f.window.history.replaceState({}, '', '/direct/t/456/');
  assert.equal(stream.crop(replacement), undefined);
  stream.stop();
});

test('a late photo is clipped once, cached across messages and leaves the composer untouched', async t => {
  const f = photoFixture(t);
  f.image.complete = false;
  const events = new EventEmitter();
  const first = once(events, 'messages');
  const chat = await openChat(f.page, href, expected, m => events.emit('messages', m));
  const [unloaded] = await first;
  assert.equal(unloaded.at(-1).photos[0].preview, undefined);
  assert.equal(f.capture.mock.callCount(), 0);
  const second = once(events, 'messages');
  f.image.complete = true;
  f.image.dispatchEvent(new f.window.Event('load'));
  const [loaded] = await second;
  const picture = loaded.at(-1).photos[0].preview;
  assert.equal(picture.width, 360);
  assert.equal(picture.height, 180);
  assert.equal(picture.data.length, 360 * 180 * 4);
  const third = once(events, 'messages');
  f.append('unrelated update');
  const [updated] = await third;
  assert.equal(updated.at(-2).photos[0].preview, picture);
  assert.equal(f.capture.mock.callCount(), 1);
  assert.equal(f.detached.mock.callCount(), 1);
  assert.equal(f.editor.textContent, '');
  assert.deepEqual(f.sent, []);
  await chat.close();
});

for (const reason of ['photo moved', 'photo replaced', 'capture timed out']) {
  test('drops the preview and keeps the text stream alive if ' + reason, async t => {
    const f = photoFixture(t);
    f.capture.mock.mockImplementation(async () => {
      if (reason === 'capture timed out') throw Error('timeout');
      if (reason === 'photo moved') f.bounds.top += 1;
      else f.replace();
      // Same-sized screenshot. Only rechecking the rendered photo can detect the change.
      return { data: PNG.sync.write(new PNG({ width: 360, height: 180 })).toString('base64') };
    });
    const events = new EventEmitter();
    const first = once(events, 'messages');
    const chat = await openChat(f.page, href, expected, m => events.emit('messages', m));
    const [messages] = await first;
    assert.equal(messages.at(-1).photos[0].preview, undefined);
    assert.equal(f.detached.mock.callCount(), 1);
    f.row.remove();
    const next = once(events, 'messages');
    f.append('still connected');
    assert.equal((await next)[0].at(-1).text, 'still connected');
    assert.equal(f.sent.length, 0);
    await chat.close();
  });
}

// A photo can exist in the virtual list before Brave gives it any layout.
// Moving the reversed viewport remounts it, then Instagram fades it in.
function historyFixture(t, height = 104) {
  const f = photoFixture(t);
  const { window, image, row } = f;
  const list = f.get('[data-pagelet=IGDMessagesList]');
  const slot = row.closest('[role=group]');
  const parent = row.parentElement;
  const doc = window.document;
  const track = doc.createElement('div');
  track.append(...list.children);
  list.innerHTML = '<div style="overflow-y:scroll;flex-direction:column-reverse"><div></div></div>';
  const viewport = list.firstElementChild;
  viewport.firstElementChild.append(track);
  viewport.getBoundingClientRect = () => ({ top: 30, left: 10, bottom: 260, right: 380, height: 230 });
  let position = -40;
  const rect = () => ({ left: 20, right: 224, top: -420 - position, bottom: -420 - position + height, width: 204, height });
  slot.getBoundingClientRect = rect;
  image.height = height;
  image.getBoundingClientRect = () => position === -40 ? new window.DOMRect() : rect();
  let ready = false;
  const moves = [];
  Object.defineProperties(viewport, {
    scrollHeight: { value: 1600 }, clientHeight: { value: 230 },
    scrollTop: {
      get: () => position,
      set: top => {
        position = Math.min(0, Math.max(-1370, top));
        moves.push(position);
        if (position === -40) {
          parent.replaceChildren();
          return;
        }
        if (!parent.contains(row)) parent.append(row);
        if (!ready) {
          image.style.opacity = '0';
          const timer = setTimeout(() => { ready = true; image.style.opacity = '1'; }, 125);
          t.after(() => clearTimeout(timer));
        }
      },
    },
  });
  const clips = [];
  f.capture.mock.mockImplementation(async clip => {
    clips.push(clip);
    const png = new PNG({
      width: Math.round(clip.width * 2 * clip.scale), height: Math.round(clip.height * 2 * clip.scale),
    });
    png.data.fill(clips.length * 40);
    return { data: PNG.sync.write(png).toString('base64') };
  });
  return { ...f, viewport, moves, clips, parent };
}

async function startHistory(t, f) {
  const events = new EventEmitter();
  const first = once(events, 'messages');
  const chat = await openChat(f.page, href, expected, m => events.emit('messages', m));
  const [unloaded] = await first;
  const photo = unloaded.at(-1).photos[0];
  assert.equal(photo.preview, undefined);
  assert.equal(f.clips.length, 0);
  return { chat, events, id: photo.id };
}

test('loads a zero-size history image after fade-in and keeps the preview when it unmounts', async t => {
  const f = historyFixture(t);
  const { chat, events, id } = await startHistory(t, f);
  const refresh = once(events, 'messages');
  const pending = chat.loadPhoto(id);
  assert.equal(await chat.older(), false);
  assert.equal(await chat.loadPhoto(id), false);
  assert.equal(await pending, true);
  const [messages] = await refresh;
  const photo = messages.at(-1).photos[0];
  assert.equal(photo.id, id);
  assert.equal(photo.preview.width, 360);
  assert.equal(f.viewport.scrollTop, -40);
  assert.equal(f.image.isConnected, false);
  assert.equal(await chat.loadPhoto(id), true);
  assert.equal(f.clips.length, 1);
  assert.equal(f.moves.length, 2);
  assert.equal(f.editor.textContent, '');
  assert.deepEqual(f.sent, []);
  await chat.close();
});

test('a tall photo in a recycled slot is assembled from visible, separately verified sections', async t => {
  const f = historyFixture(t, 354);
  const { chat, events, id } = await startHistory(t, f);
  const placeholder = once(events, 'messages');
  f.parent.replaceChildren();
  await placeholder;
  const refresh = once(events, 'messages');
  assert.equal(await chat.loadPhoto(id), true);
  const [messages] = await refresh;
  const preview = messages.at(-1).photos[0].preview;
  assert.equal(f.clips.length, 2);
  assert.ok(f.clips.every(c => c.y >= 30 * .9 && c.y + c.height <= 260 * .9));
  assert.equal(preview.height, 384);
  assert.equal(preview.data.length, preview.width * preview.height * 4);
  assert.equal(preview.data[0], 40);
  assert.equal(preview.data.at(-1), 80);
  assert.equal(f.viewport.scrollTop, -40);
  assert.equal(f.detached.mock.callCount(), 2);
  await chat.close();
});

test('closing a chat during a photo load restores the viewport and cancels capture', async t => {
  const f = historyFixture(t);
  const { chat, id } = await startHistory(t, f);
  const pending = chat.loadPhoto(id);
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(f.viewport.scrollTop, -40);
  await chat.close();
  assert.equal(await pending, false);
  assert.equal(f.viewport.scrollTop, -40);
  assert.equal(f.clips.length, 0);
  assert.deepEqual(f.sent, []);
});
