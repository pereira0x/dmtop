import type { Crop, Photo } from './photos.js';

// Playwright serializes these functions into the tab. Keep them self-contained
// and return handles instead of installing helpers on window.
export type Identity = { name: string; handle: string };
export type Message = {
  id: number;
  text: string;
  mine: boolean;
  time?: string;
  photos?: Photo[];
  seen?: boolean;
  arrived?: boolean; // Only on the first update for a new incoming message.
};

export function inspectTab(href: string) {
  function header() {
    if (location.href !== href) return;
    const heads = document.querySelectorAll<HTMLElement>('[data-pagelet^="IGDInboxHeader"] h2');
    if (heads.length !== 1) return;
    const heading = heads[0];
    const name = heading.innerText.trim();
    const profile = heading.closest<HTMLAnchorElement>('a[href]');
    const handle = profile?.pathname.match(/^\/([\w.]{1,30})\/?$/)?.[1] ?? '';
    if (name && heading.getClientRects().length) return { heading, name, handle, link: profile?.href };
  }

  const initial = header();
  const identity = initial && { name: initial.name, handle: initial.handle };
  const current = () => {
    const now = header();
    return !!now && now.heading === initial?.heading &&
      now.name === initial.name && now.link === initial.link;
  };

  // The sidebar uses buttons, not links. Remember the actual nodes in this
  // document so that reordering the inbox can't redirect a selection.
  function sidebar() {
    const area = document.querySelector('[data-pagelet="IGDInboxThreadListScrollableAreaPagelet"]');
    if (!area || location.href !== href) return [];
    return [...area.querySelectorAll<HTMLElement>('[role="button"]')].flatMap(button => {
      const title = button.querySelector<HTMLElement>('[dir="auto"] span[title]');
      const name = title?.innerText.trim();
      const age = button.querySelector('abbr')?.innerText.trim();
      if (!name || !title?.getClientRects().length || !age) return [];
      return [{ button, name, age, selected: button.getAttribute('aria-pressed') === 'true' }];
    });
  }
  let saved: ReturnType<typeof sidebar> = [];
  return {
    identity,
    heading: initial?.heading,
    current,
    recent() {
      saved = sidebar();
      return saved.map(({ name, age, selected }) => ({ name, age, selected }));
    },
    choose(index: number) {
      const item = saved[index];
      if (!item || (initial && !current())) return 'Inbox changed. Esc to refresh.';
      const matches = sidebar().filter(row => row.name === item.name);
      if (matches.length > 1) return 'Duplicate name. Open this chat in Brave.';
      if (matches[0]?.button !== item.button || matches[0].selected)
        return 'Inbox changed. Esc to refresh.';
      const composer = document.querySelector('[data-pagelet^="IGDComposer"]');
      if (composer?.querySelector('[contenteditable="true"]')?.textContent ||
          composer?.querySelector('img, video, [role="progressbar"]'))
        return 'Finish the existing draft in Brave first.';
      item.button.click();
    },
    selected(name: string) {
      if (!current() || identity?.name !== name) return false;
      const rows = sidebar();
      const active = rows.filter(row => row.selected);
      return active.length === 1 && active[0].name === name && rows.filter(row => row.name === name).length === 1;
    },
  };
}

export function observeChat(tab: ReturnType<typeof inspectTab>) {
  function unique(selector: string) {
    const matches = document.querySelectorAll<HTMLElement>(selector);
    return matches.length === 1 ? matches[0] : null;
  }

  const { heading } = tab;
  const listSelector = '[data-pagelet="IGDMessagesList"]';
  const composerSelector = '[data-pagelet^="IGDComposer"]';
  const list = unique(listSelector);
  const composer = unique(composerSelector);
  const editorSelector = composerSelector + ' [role="textbox"][contenteditable="true"]';
  const editor = unique(editorSelector);
  if (!list || !composer || !editor || !heading || !tab.current()) throw Error('Chat unavailable');

  const current = () => tab.current() && unique(listSelector) === list &&
    unique(composerSelector) === composer && composer.contains(editor) && unique(editorSelector) === editor;

  // Instagram keeps a box for each message but replaces offscreen bubbles
  // with empty placeholders. Cache by that stable box, never by message text.
  // The scrolling element can mount after the header when opening a recent chat.
  const scrollArea = () => [list, ...list.children].find((el): el is HTMLElement =>
    el instanceof HTMLElement && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY));
  const cache = new WeakMap<Element, Message>();
  let receipt: { label: HTMLElement; end: Element } | undefined;
  const photoIds = new WeakMap<Element, { id: number; source: string }[]>();
  const mounted = new Map<number, { image: HTMLImageElement; source: string }>();
  let serial = 0;
  let slots: Element[] = [];
  let first: Element | undefined;
  let last: Element | undefined;
  let scroll: {
    viewport: HTMLElement; top: number; before?: Element;
    photo?: { id: number; slot: Element; index: number; source: string };
  } | undefined;

  const imagesIn = (row: Element) => [...row.querySelectorAll('img')].filter(img =>
    img.width >= 56 && img.height >= 56 && !img.closest('a, [role="link"], [hidden], [aria-hidden="true"]'));

  // Photos can sit outside the message text. Keep the source in the tab
  // solely to notice replacements, and send only local IDs to the terminal.
  function photosIn(row: HTMLElement, slot: Element) {
    const images = imagesIn(row);
    if (!images.length) {
      photoIds.delete(slot);
      return;
    }
    const previous = photoIds.get(slot);
    const ids = images.map((image, i) => {
      const old = previous?.[i];
      // An unloaded <img> often has no currentSrc until its load event.
      const source = image.currentSrc || old?.source || '';
      const id = old && (!old.source || old.source === source) ? old.id : ++serial;
      mounted.set(id, { image, source });
      return { id, source };
    });
    photoIds.set(slot, ids);
    return ids.map(({ id }) => ({ id }));
  }

  // A requested photo may have been replaced by a placeholder since the
  // history read. Find the original slot, then let Instagram remount it.
  const beginPhoto = (id: number) => {
    if (stopped || scroll || !current()) return false;
    const viewport = scrollArea();
    const slot = slots.find(el => cache.get(el)?.photos?.some(p => p.id === id));
    if (!viewport?.clientHeight || !slot?.isConnected || !list.contains(slot)) return false;
    const ids = photoIds.get(slot);
    const index = ids?.findIndex(p => p.id === id) ?? -1;
    if (!ids || index < 0) return false;
    scroll = { viewport, top: viewport.scrollTop, photo: { id, slot, index, source: ids[index].source } };
    return true;
  };

  const crop = (id: number, offset?: number, position = false): Crop | undefined => {
    if (stopped || !current()) return;
    if (offset !== undefined) {
      const target = scroll?.photo;
      if (!scroll || !target || target.id !== id || !list.contains(target.slot)) return;
      const row = target.slot.matches('[role="article"]') ? target.slot : target.slot.querySelector('[role="article"]');
      const image = row && imagesIn(row)[target.index];
      const { viewport } = scroll;
      if (!image || !image.getClientRects().length || !image.getBoundingClientRect().width) {
        if (position) {
          const r = target.slot.getBoundingClientRect();
          const area = viewport.getBoundingClientRect();
          const distance = r.top + r.height / 2 - area.top - area.height / 2;
          if (Math.abs(distance) > 1) viewport.scrollTop += distance;
        }
        return;
      }
      if (target.source && image.currentSrc && target.source !== image.currentSrc) return;
      if (!target.source) target.source = image.currentSrc;
      if (position) mounted.set(id, { image, source: target.source });
      if (mounted.get(id)?.image !== image) return;
    }
    const entry = mounted.get(id);
    if (!entry) return;
    const { image, source } = entry;
    if (!list.contains(image) || image.closest('[hidden], [aria-hidden="true"]')) return;
    const r = image.getBoundingClientRect();
    const area = (scrollArea() ?? list).getBoundingClientRect();
    const top = Math.max(0, area.top), bottom = Math.min(innerHeight, area.bottom);
    if (r.width < 56 || r.height < 56 || r.left < Math.max(0, area.left) ||
        r.right > Math.min(innerWidth, area.right) || bottom - top < 32) return;
    const x = Math.ceil(r.left) + 2, y = Math.ceil(r.top) + 2 + (offset ?? 0);
    const width = Math.floor(r.right) - x - 2;
    // Keep a constant total height across fractional-pixel scroll positions.
    const fullHeight = Math.floor(r.height) - 5;
    const bands = Math.ceil(fullHeight / (Math.floor(bottom - top) - 8));
    const height = offset === undefined ? Math.floor(r.bottom) - y - 2 :
      Math.min(fullHeight - offset, Math.ceil(fullHeight / bands));
    if (height <= 0) return;
    if (y < top + 1 || y + height > bottom - 1) {
      if (position && scroll?.photo) scroll.viewport.scrollTop += y + height / 2 - (top + bottom) / 2;
      return;
    }
    if (!image.complete || !image.naturalWidth || !source || source !== image.currentSrc) return;
    for (let el: HTMLElement | null = image; el && el !== list; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible' || style.filter !== 'none' || style.opacity !== '1') return;
    }
    // A dialog, cover or another message over the photo must stay out of the crop.
    for (const [u, v] of [[.5, .5], [.12, .12], [.88, .12], [.88, .88], [.12, .88]]) {
      if (document.elementFromPoint(x + u * width, y + v * height) !== image) return;
    }
    return { x: x + scrollX, y: y + scrollY, width, height, ratio: devicePixelRatio,
      ...(offset === undefined ? {} : { fullHeight }) };
  };

  // Instagram puts "Seen" in a footer next to the message track. Never look
  // inside bubbles, where the same text could be a message or a quoted reply.
  function showsSeen(label: HTMLElement) {
    return label.getClientRects().length > 0 && !label.closest('[hidden], [aria-hidden="true"]') &&
      label.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false &&
      /^(seen|visto|visualizado)(\s+(just now|agora|(?:há\s+)?\d.*))?$/i.test(label.innerText.trim());
  }

  function readReceipt(track?: Element | null) {
    const footer = track?.parentElement?.lastElementChild;
    if (!footer || footer === track) return;
    const label = footer.querySelector<HTMLElement>(':scope > span[dir="auto"]');
    if (!label || label.closest('[role="article"], [role="group"]')) return;
    observer.observe(footer, { subtree: true, attributeFilter: ['hidden', 'aria-hidden', 'class', 'style'] });
    if (showsSeen(label)) return label;
  }

  const snapshot = () => {
    mounted.clear();
    const selector = '[role="article"]';
    const track = scrollArea()?.firstElementChild?.firstElementChild;
    const label = readReceipt(track);
    // Pin each receipt to the end of the track when it appeared. Instagram
    // can append a sent bubble before clearing the previous receipt.
    if (receipt?.label !== label)
      receipt = label && track?.lastElementChild ? { label, end: track.lastElementChild } : undefined;
    const article = list.querySelector(selector);
    // All bubbles can briefly be placeholders between two renders.
    const virtual = track && (!article || track.contains(article.parentElement));
    slots = [...(virtual ? track.children : list.querySelectorAll(selector))].slice(-500);
    const previousTail = last ? slots.indexOf(last) : -1;
    // On first load or a replaced track, even offscreen placeholders are
    // history. Only bubbles appended beyond this point can ring the bell.
    if (previousTail < 0 && !scroll) last = slots.at(-1);
    const messages: Message[] = [];
    let outgoing = -1;
    first = undefined;

    for (const [i, slot] of slots.entries()) {
      const arrived = !scroll && previousTail >= 0 && i > previousTail;
      const row = slot.matches(selector) ? slot as HTMLElement : slot.querySelector<HTMLElement>(selector);
      let message = cache.get(slot);
      if (row) {
        const time = row.closest('[role="group"]')?.querySelector('time');
        const body = row.querySelector<HTMLElement>('[role="presentation"]') ?? row;
        const photos = photosIn(row, slot);
        const text = body.innerText.trim() || (photos ? '' : body.querySelector('img')?.alt || '[Attachment]');
        const mine = getComputedStyle(row.parentElement!).flexDirection === 'row-reverse';
        message = {
          id: message?.id ?? ++serial, mine, text, photos,
          time: time?.dateTime || time?.innerText || message?.time ||
            (arrived ? '~' + new Date().toTimeString().slice(0, 5) : undefined),
        };
        cache.set(slot, message);
      }
      if (!message) continue;
      first ??= slot;
      if (arrived) {
        last = slot;
        // Keep the notification out of the cache so redraws stay quiet.
        if (!message.mine) message = { ...message, arrived: true };
      }
      if (message.mine) outgoing = messages.length;
      messages.push(message);
      if (outgoing >= 0 && receipt?.end.contains(slot))
        messages[outgoing] = { ...messages[outgoing], seen: true };
    }
    return messages;
  };

  function restore() {
    if (!scroll) return;
    if (current() && scroll.viewport.isConnected) scroll.viewport.scrollTop = scroll.top;
    scroll = undefined;
    notify();
  }

  // At most one snapshot is pending, even for rapid updates in a hidden tab.
  let changed = true;
  let stopped = false;
  let wake: (() => void) | undefined;
  function notify() {
    if (scroll) return;
    changed = true;
    wake?.();
    wake = undefined;
  }
  const observer = new MutationObserver(records => {
    // The same element can go from Seen to Sent and back between snapshots.
    const label = receipt?.label;
    if (label && (!label.isConnected ||
        (records.some(r => label.parentElement?.contains(r.target)) && !showsSeen(label)))) receipt = undefined;
    notify();
  });
  observer.observe(list, { childList: true, characterData: true, subtree: true, attributeFilter: ['src', 'srcset'] });
  list.addEventListener('load', notify, true);
  list.addEventListener('scroll', notify, true);
  // React can replace a whole panel without navigating the page.
  for (const element of [list, composer, editor]) {
    if (element.parentElement) observer.observe(element.parentElement, { childList: true });
  }
  observer.observe(heading.closest('a') ?? heading, {
    childList: true, characterData: true, subtree: true, attributeFilter: ['href'],
  });

  const ready = () => !stopped && current() && !!editor.getClientRects().length &&
    editor.getAttribute('aria-disabled') !== 'true' &&
    !composer.querySelector('img, video, [role="progressbar"]');

  return {
    crop,
    beginPhoto,
    visiblePhotos: () => [...mounted.keys()].filter(id => crop(id)),
    async next() {
      if (!changed && !stopped) await new Promise<void>(resolve => { wake = resolve; });
      changed = false;
      return stopped || !current() ? null : snapshot();
    },
    older() {
      const viewport = scrollArea();
      if (stopped || scroll || !current() || !viewport || !first?.isConnected ||
          !viewport.clientHeight || viewport.scrollHeight <= viewport.clientHeight) return false;
      const offset = first.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      // Relative coordinates work for both normal and column-reverse scroll.
      scroll = { viewport, top: viewport.scrollTop, before: first };
      viewport.scrollTop += offset - viewport.clientHeight * 0.8;
      return true;
    },
    captured() {
      if (!scroll?.before || !current() || stopped) return false;
      snapshot();
      return !!first && scroll.before.isConnected &&
        !!(first.compareDocumentPosition(scroll.before) & Node.DOCUMENT_POSITION_FOLLOWING);
    },
    restore,
    stop() {
      restore();
      stopped = true;
      observer.disconnect();
      list.removeEventListener('load', notify, true);
      list.removeEventListener('scroll', notify, true);
      mounted.clear();
      notify();
    },
    prepare(text: string) {
      restore();
      if (!ready() || !text.trim()) return 'Check the chat and composer in Brave.';
      if (editor.textContent) return 'There’s already a draft in Brave.';
      // Only focus the editor within this document, never activate the tab.
      editor.focus({ preventScroll: true });
      if (!ready() || document.activeElement !== editor || editor.textContent)
        return 'Couldn’t focus an empty composer.';
      if (!document.execCommand('insertText', false, text))
        return 'Instagram didn’t accept the text. Check Brave.';
    },
    submit(text: string) {
      // One synchronous check + action. A URL change, React remount, or user
      // editing the browser draft between prepare and submit must fail closed.
      if (!ready() || !text.trim() || editor.textContent !== text || document.activeElement !== editor)
        return 'Chat or draft changed. Check Brave.';
      const buttons = [...composer.querySelectorAll<HTMLElement>('button, [role="button"]')];
      const send = buttons.filter(button => {
        const label = button.getAttribute('aria-label') ||
          button.querySelector('svg[aria-label]')?.getAttribute('aria-label') || button.innerText || '';
        return /^(send|send message|enviar|enviar mensagem)$/i.test(label.trim());
      });
      if (send.length === 1 && send[0].getClientRects().length &&
          !send[0].matches(':disabled, [aria-disabled="true"]')) {
        send[0].click();
      } else if (send.length === 0) {
        // Some layouts use only the Lexical editor's Enter handler. Keep this
        // event targeted at that exact node, never an ambient keyboard target.
        editor.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
        }));
      } else return 'Send button unavailable. Check the draft in Brave.';
    },
    cleared() {
      return current() && !editor.textContent;
    },
  };
}
