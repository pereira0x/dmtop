import { PNG } from 'pngjs';
import type { Picture } from './photos.js';

// Use native images only in terminals that advertise a known protocol.
// A multiplexer can intercept image escapes, so use colored cells there.
export function graphics(out: NodeJS.WriteStream, env = process.env) {
  if (!out.isTTY || env.TMUX || env.STY || /^(screen|tmux)/.test(env.TERM ?? '') ||
      env.INK_SCREEN_READER === 'true') return;
  const kitty = env.TERM === 'xterm-kitty' || env.TERM === 'xterm-ghostty';
  if (!kitty && env.TERM_PROGRAM !== 'iTerm.app' && env.TERM_PROGRAM !== 'WezTerm') return;

  const id = process.pid;
  let overlay = '';
  return {
    show(image: Picture, w: number, h: number) {
      const scale = Math.min((w - 4) / image.width, 2 * (h - 2) / image.height);
      const cols = Math.max(1, Math.round(image.width * scale));
      const rows = Math.max(1, Math.round(image.height * scale / 2));
      const x = 1 + Math.floor((w - cols) / 2);
      const y = 1 + Math.floor((h - rows) / 2);
      const png = new PNG({ width: image.width, height: image.height });
      png.data.set(image.data);
      const payload = PNG.sync.write(png).toString('base64');
      let content = '';
      if (kitty) {
        const first = `a=T,f=100,i=${id},c=${cols},r=${rows},C=1,q=2,`;
        for (let i = 0; i < payload.length; i += 4096) {
          const more = i + 4096 < payload.length ? 1 : 0;
          content += `\x1b_G${i ? '' : first}m=${more};${payload.slice(i, i + 4096)}\x1b\\`;
        }
      } else {
        content = `\x1b]1337;File=inline=1;width=${cols};height=${rows};preserveAspectRatio=1:${payload}\x07`;
      }
      overlay = `\x1b7\x1b[${y};${x}H${content}\x1b8`;
      return () => {
        overlay = '';
        if (kitty) out.write(`\x1b_Ga=d,d=I,i=${id},q=2\x1b\\`);
      };
    },
    // Ink repaints the alternate screen on each full frame. Draw over the
    // reserved area after its write, preserving the cursor for the next frame.
    repaint() {
      queueMicrotask(() => { if (overlay) out.write(overlay); });
    },
  };
}

export type Graphics = ReturnType<typeof graphics>;
