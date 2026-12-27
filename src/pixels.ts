import chalk from 'chalk';
import type { Picture } from './photos.js';

// One terminal cell is roughly two pixels tall. The upper block carries
// the top pixel in its foreground and the lower one in its background.
const cache = new WeakMap<Picture, { key: string; lines: string[] }>();

function color(r: number, g: number, b: number, depth: number) {
  if (depth >= 3) return `2;${r};${g};${b}`;
  if (Math.max(r, g, b) - Math.min(r, g, b) < 14) {
    const gray = Math.round(((r + g + b) / 3 - 8) / 10);
    return '5;' + (gray < 0 ? 16 : gray > 23 ? 231 : 232 + gray);
  }
  const channel = (v: number) => v < 48 ? 0 : v < 115 ? 1 : Math.round((v - 55) / 40);
  return '5;' + (16 + 36 * channel(r) + 6 * channel(g) + channel(b));
}

export function pixels(image: Picture, maxColumns: number, maxRows: number, depth = chalk.level) {
  const { width, height, data } = image;
  const scale = Math.min(1, maxColumns / width, 2 * maxRows / height);
  const columns = Math.max(1, Math.round(width * scale));
  const rows = Math.max(1, Math.round(height * scale / 2));
  const key = `${columns}/${rows}/${depth}`;
  const cached = cache.get(image);
  if (cached?.key === key) return cached.lines;

  // Average the source area of each terminal pixel to retain small details.
  function sample(x: number, y: number) {
    const x0 = Math.floor(x * width / columns);
    const x1 = Math.floor((x + 1) * width / columns);
    const y0 = Math.floor(y * height / (2 * rows));
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / (2 * rows)));
    let red = 0, green = 0, blue = 0;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const i = (py * width + px) * 4;
        red += data[i];
        green += data[i + 1];
        blue += data[i + 2];
      }
    }
    const n = (x1 - x0) * (y1 - y0);
    return [Math.round(red / n), Math.round(green / n), Math.round(blue / n)] as const;
  }

  const lines = Array.from({ length: rows }, (_, y) => {
    let line = '', foreground = '', background = '';
    for (let x = 0; x < columns; x++) {
      const top = sample(x, 2 * y);
      const bottom = sample(x, 2 * y + 1);
      if (depth < 2) {
        const light = (rgb: typeof top) => (rgb[0] * 3 + rgb[1] * 6 + rgb[2]) / 10;
        line += ' ·:░▒▓█'[Math.round((light(top) + light(bottom)) * 3 / 255)];
        continue;
      }
      const fg = color(...top, depth), bg = color(...bottom, depth);
      if (fg !== foreground) line += '\x1b[38;' + fg + 'm';
      if (bg !== background) line += '\x1b[48;' + bg + 'm';
      line += '▀';
      foreground = fg;
      background = bg;
    }
    return depth >= 2 ? line + '\x1b[0m' : line;
  });
  cache.set(image, { key, lines });
  return lines;
}
