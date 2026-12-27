import type { Source, Thread } from './brave.js';
import type { Message } from './instagram.js';
import type { Picture } from './photos.js';

// Two small landscapes so the viewer can be tried without any local photos.
function landscape(night: boolean): Picture {
  const width = night ? 144 : 256, height = 144;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = y / height, u = x / width;
      const sun = x - width * (night ? .32 : .68);
      let rgb = night ? [24 + t * 80, 31 + t * 190, 96 + t * 170] : [143 + t * 170, 91 + t * 135, 186 - t * 100];
      if (sun ** 2 + (y - 48) ** 2 < 15 ** 2) rgb = night ? [211, 251, 255] : [255, 243, 181];
      if (t > .51 + .1 * Math.sin(14 * u) + .05 * Math.sin(39 * u)) rgb = [82, 72, 131];
      if (t > .62 - .23 * Math.abs(2 * u - 1) + .04 * Math.sin(21 * u)) rgb = [29, 42, 74];
      if (t > .65) {
        rgb = [42, 115 - 60 * t, 153 - 50 * t];
        if (Math.abs(sun + 6 * Math.sin(3 * y)) < 9 + Math.sin(y) * 7 && y % 4) {
          rgb = night ? [115, 211, 245] : [247, 158, 114];
        }
      }
      data.set([...rgb, 255], 4 * (y * width + x));
    }
  }
  return { width, height, data };
}

// In-memory only. This path doesn't load Playwright or read any browser files.
export function demo(): Source {
  function sample(name: string, handle: string, id: string | undefined, lines: (string | Picture)[]): Thread {
    const messages: Message[] = [];
    function append(body: string | Picture, mine: boolean, minutesAgo = 0) {
      const time = new Date(Date.now() - minutesAgo * 60_000).toTimeString().slice(0, 5);
      const id = messages.length;
      const content = typeof body === 'string' ? { text: body } : { text: '', photos: [{ id, preview: body }] };
      messages.push({ id, mine, time, ...content });
    }
    lines.forEach((text, i) => append(text, i % 2 !== 0, lines.length - i));
    const lastReply = messages.filter(message => message.mine).at(-1);
    if (lastReply) lastReply.seen = true;
    return {
      name, handle, id, age: id ? undefined : '8m',
      async open(update) {
        let start = Math.max(0, messages.length - 12);
        update(messages.slice(start));
        return {
          identity: { name, handle },
          async older() {
            if (!start) return false;
            start = Math.max(0, start - 12);
            update(messages.slice(start));
            return true;
          },
          async send(text) {
            append(text, true);
            update(messages.slice(start));
            return undefined;
          },
          async close() {},
        };
      },
    };
  }
  const tabs = [
    sample('Mira', 'mira.olive', '201803', [
      'Have you looked outside?', 'Just the window behind my monitor.',
      'The first ferry just went by.', 'And I’m already on my second coffee.',
      'The light is excellent for photos today.', 'Did you get the film back?',
      'Yesterday! The bridge shot came out great.', 'Send me a print?',
      'I have a whole stack for you.', 'I’ll make space on the wall.',
      'There’s one of the dog too 🐕', 'The one from the bakery?',
      'Yes, with the blue collar.', 'That’s my favourite.',
      'We should go back.', 'I have the afternoon free.',
      'Walk later? ☀️', 'Yes! Wrapping up a few things.',
      'How’s the little terminal app?', 'It’s alive 🪴',
      'Can it do emoji yet?', '👩🏽‍💻  🌊  🫶', 'That answers that 😂',
      'Where should we meet?', 'The usual spot near the bookshop?',
      'Perfect. I’ll bring the camera.', 'There’s a new path along the river. We can take that all the way to the old ferry stop.',
      'Sounds good to me.', landscape(false), 'That light!', 'Coffee first though?', 'Always ☕',
      'See you in twenty!', 'Até já ✨',
    ]),
    sample('Noah', 'noah.loops', undefined, [
      'Did the prints arrive?', 'Just now!', 'Can I see them?', landscape(false),
      'And the other one?', landscape(true), 'Save me the blue one 🌊',
    ]),
  ];
  return { async list() { return tabs; }, async disconnect() {} };
}
