import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Frame, type Page } from 'playwright-core';
import { inspectTab, observeChat, type Identity, type Message } from './instagram.js';
import { capturePhoto, historyPhoto, type Picture } from './photos.js';

export type Update = (messages: Message[] | null) => void;

export interface Chat {
  identity: Identity;
  older(): Promise<boolean>;
  loadPhoto?(id: number): Promise<boolean>;
  send(text: string): Promise<string | undefined>;
  close(): Promise<void>;
}

export interface Thread extends Identity {
  id?: string;
  age?: string;
  open(update: Update): Promise<Chat>;
}

export interface Source {
  list(): Promise<Thread[]>;
  disconnect(): Promise<void>;
}

export function endpoint(file: string) {
  const match = /^(\d{1,5})\r?\n(\/devtools\/browser\/[a-z0-9-]+)$/i.exec(file.trim());
  if (!match || +match[1] < 1 || +match[1] > 65535)
    throw Error('Invalid debugging address. Toggle remote debugging in Brave and retry.');
  return 'ws://127.0.0.1:' + match[1] + match[2];
}

export function threadId(url: string) {
  return /^https:\/\/(?:www\.)?instagram\.com\/direct\/t\/(\d+)\/?(?:[?#].*)?$/.exec(url)?.[1];
}

export async function connect(): Promise<Source> {
  const path = join(homedir(), 'Library/Application Support/BraveSoftware/Brave-Browser/DevToolsActivePort');
  const port = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw Error(error.code === 'ENOENT'
      ? 'Enable remote debugging at brave://inspect/#remote-debugging and retry.'
      : 'Cannot read Brave’s DevToolsActivePort. Check your terminal’s file permissions.');
  });
  const url = endpoint(port);
  const browser = await chromium.connectOverCDP(url, { noDefaults: true, timeout: 90_000 })
    .catch(() => { throw Error('Couldn’t attach. Check remote debugging and approve the prompt in Brave.'); });

  let active: Chat | undefined;
  let release: (() => Promise<void>) | undefined;
  let revision = 0;
  return {
    async list() {
      if (!browser.isConnected()) throw Error('Brave disconnected. Restart dmtop to reconnect.');
      const version = ++revision;
      await release?.();
      release = undefined;
      const threads: Thread[] = [];
      const recent: Thread[] = [];
      let dmTabs = 0;
      for (const page of browser.contexts().flatMap(c => c.pages())) {
        const href = page.url();
        const id = threadId(href);
        if (!id && !/^https:\/\/(?:www\.)?instagram\.com\/direct\/inbox\/?(?:[?#].*)?$/.test(href)) continue;
        dmTabs++;
        const tab = await page.evaluateHandle(inspectTab, href).catch(() => null);
        if (!tab) continue;
        const identity = await tab.evaluate(t => t.identity).catch(() => null);
        if (identity && id) {
          threads.push({
            id, ...identity,
            async open(update) {
              await active?.close();
              return active = await openChat(page, href, identity, update);
            },
          });
        }
        // Use one sidebar, preferring the first DM tab that has rendered rows.
        // Never open chats to populate the picker or read their preview text.
        const items = release ? [] : await tab.evaluate(t => t.recent()).catch(() => []);
        const dispose = () => tab.dispose().catch(() => {});
        if (!items.length) {
          await dispose();
          continue;
        }
        release = dispose;
        items.forEach(({ name, age, selected }, index) => {
          if (selected) return;
          recent.push({
            name, age, handle: '',
            async open(update) {
              await active?.close();
              if (version !== revision) throw Error('Inbox changed');
              const warning = await tab.evaluate((t, i) => t.choose(i), index);
              if (warning) throw new SelectionError(warning);
              return active = await openRecent(page, id, name, update, () => version === revision);
            },
          });
        });
      }
      const options = [...threads, ...recent.filter(row => !threads.some(t => t.name === row.name))];
      if (dmTabs && !options.length)
        throw Error('Couldn’t read the inbox. Wait for Instagram to load, then retry.');
      return options;
    },
    async disconnect() {
      revision++;
      await active?.close();
      await release?.();
      // For connectOverCDP, this closes Playwright's transport, not Brave.
      await browser.close();
    },
  };
}

class SelectionError extends Error {
  override name = 'SelectionError';
}

// A sidebar click updates the route, header and composer independently. Wait
// for the new URL and pressed sidebar row to agree with the selected name.
async function openRecent(page: Page, previous: string | undefined, name: string, update: Update, valid: () => boolean) {
  const deadline = Date.now() + 7000;
  while (valid() && Date.now() < deadline && !page.isClosed()) {
    await delay(120);
    const href = page.url();
    const id = threadId(href);
    if (!id || id === previous || !valid()) continue;
    const tab = await page.evaluateHandle(inspectTab, href).catch(() => null);
    if (!tab) continue;
    const identity = await tab.evaluate((t, name) => t.selected(name) ? t.identity : null, name)
      .catch(() => null);
    await tab.dispose().catch(() => {});
    if (!identity || !valid()) continue;
    const chat = await openChat(page, href, identity, update).catch(() => null);
    if (chat) return chat;
  }
  throw new SelectionError('Couldn’t verify this chat. Esc to refresh.');
}

async function watch(page: Page, href: string, expected: Identity) {
  if (!threadId(href) || page.url() !== href) throw Error('Thread changed');
  const tab = await page.evaluateHandle(inspectTab, href);
  try {
    const identity = await tab.evaluate(t => t.identity);
    if (!identity || expected.name !== identity.name || expected.handle !== identity.handle)
      throw Error('Conversation changed');
    return await page.evaluateHandle(observeChat, tab);
  } finally {
    await tab.dispose();
  }
}

export async function openChat(page: Page, href: string, expected: Identity, update: Update): Promise<Chat> {
  const stream = await watch(page, href, expected);
  const previews = new Map<number, Picture>();
  let closing: Promise<void> | undefined;
  let sending = false;
  let loading = false;
  function close() {
    previews.clear();
    page.off('framenavigated', navigate);
    page.off('close', lost);
    page.off('crash', lost);
    return closing ??= stream.evaluate(s => s.stop()).catch(() => {})
      .then(() => stream.dispose()).catch(() => {});
  }
  function lost() {
    if (closing) return;
    void close();
    update(null);
  }
  function navigate(frame: Frame) {
    if (frame === page.mainFrame()) lost();
  }
  page.on('framenavigated', navigate);
  page.on('close', lost);
  page.on('crash', lost);

  // Keep a small, per-chat cache across Instagram's placeholder renders.
  // A missing image must never interrupt text updates or the composer.
  function remember(id: number, picture: Picture) {
    if (previews.size >= 24) previews.delete(previews.keys().next().value!);
    previews.set(id, picture);
  }

  async function loadPhotos() {
    const ids = await stream.evaluate(s => s.visiblePhotos());
    for (const id of ids) {
      if (closing || sending || loading) break;
      if (previews.has(id)) continue;
      const picture = await capturePhoto(page, () =>
        stream.evaluate((s, id) => s.crop(id), id)).catch(() => undefined);
      if (!picture || closing) continue;
      remember(id, picture);
    }
  }

  async function listen() {
    while (!closing) {
      // next() sleeps inside the tab until its MutationObserver fires.
      const messages = await stream.evaluate(s => s.next());
      if (!messages) return lost();
      if (!loading && messages.some(m => m.photos?.some(p => !previews.has(p.id)))) await loadPhotos();
      for (const message of messages) {
        for (const photo of message.photos ?? []) photo.preview = previews.get(photo.id);
      }
      if (!closing) update(messages);
      await delay(60);
    }
  }
  void listen().catch(lost);

  return {
    identity: expected,
    close,
    async loadPhoto(id) {
      if (closing || loading || sending) return false;
      if (previews.has(id)) return true;
      loading = true;
      try {
        if (!await stream.evaluate((s, id) => s.beginPhoto(id), id)) return false;
        const picture = await historyPhoto(page, (offset, position) =>
          stream.evaluate((s, p) => s.crop(p.id, p.offset, p.position), { id, offset, position }),
        () => !closing && !sending && page.url() === href);
        if (!picture || closing) return false;
        remember(id, picture);
        return true;
      } catch {
        return false;
      } finally {
        if (!closing) await stream.evaluate(s => s.restore()).catch(lost);
        loading = false;
      }
    },
    async older() {
      if (closing || loading || sending) return false;
      loading = true;
      try {
        if (!await stream.evaluate(s => s.older())) return false;
        // Brave may throttle page timers in the background. Wait in Node and
        // stop as soon as the older bubbles have rendered.
        for (const ms of [90, 150, 300, 500, 700]) {
          await delay(ms);
          if (closing || sending) break;
          if (await stream.evaluate(s => s.captured())) return true;
        }
        return false;
      } catch {
        lost();
        return false;
      } finally {
        if (!closing) await stream.evaluate(s => s.restore()).catch(lost);
        loading = false;
      }
    },
    async send(text) {
      if (!text.trim() || sending || closing) return 'Cannot send right now.';
      sending = true;
      try {
        const error = await stream.evaluate((s, value) => s.prepare(value), text);
        if (error) return error;
        await delay(100); // Let the editor render its Send control.
        if (closing) return 'Chat closed. Check Brave.';
        const refused = await stream.evaluate((s, value) => s.submit(value), text);
        if (refused) return refused;
        for (let i = 0; i < 10 && !closing; i++) {
          await delay(100);
          if (await stream.evaluate(s => s.cleared())) return;
        }
      } catch {
        lost();
      } finally {
        sending = false;
      }
      return 'Send unconfirmed. Check Brave before retrying.';
    },
  };
}
