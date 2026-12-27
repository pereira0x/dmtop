import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { graphics } from '../dist/graphics.js';

function output() {
  const calls = [];
  return { isTTY: true, calls, write: s => calls.push(s) };
}

const image = {
  width: 130, height: 65,
  data: Uint8Array.from({ length: 130 * 65 * 4 }, (_, n) => Math.round(Math.sin(n ** 2) * 127 + 127)),
};

test('uses color cells in Apple Terminal, Alacritty, multiplexers and unrecognized terminals', () => {
  for (const env of [
    {}, { TERM_PROGRAM: 'Apple_Terminal' }, { TERM_PROGRAM: 'Alacritty' },
    { TERM_PROGRAM: 'iTerm.app', TMUX: 'yes' }, { TERM_PROGRAM: 'WezTerm', TERM: 'screen' },
    { TERM: 'xterm-kitty', STY: 'screen' }, { TERM: 'xterm-ghostty', INK_SCREEN_READER: 'true' },
  ]) assert.equal(graphics(output(), env), undefined);
  assert.equal(graphics({ isTTY: false }, { TERM: 'xterm-kitty' }), undefined);
});

test('iTerm sends only an inline PNG and restores the cursor and redraw state', async () => {
  const out = output();
  const native = graphics(out, { TERM_PROGRAM: 'iTerm.app' });
  const clean = native.show(image, 80, 24);
  native.repaint();
  await Promise.resolve();
  const encoded = /^\x1b7\x1b\[3;3H\x1b\]1337;File=inline=1;width=76;height=19;preserveAspectRatio=1:([a-zA-Z0-9+/=]+)\x07\x1b8$/.exec(out.calls[0]);
  assert.ok(encoded);
  const png = PNG.sync.read(Buffer.from(encoded[1], 'base64'));
  assert.deepEqual(png.data, Buffer.from(image.data));
  native.repaint();
  clean();
  await Promise.resolve();
  assert.equal(out.calls.length, 1);
});

test('kitty chunks the PNG, suppresses terminal replies and deletes only its own graphic', async () => {
  const out = output();
  const native = graphics(out, { TERM: 'xterm-kitty' });
  const clean = native.show(image, 28, 10);
  native.repaint();
  await Promise.resolve();
  const chunks = [...out.calls[0].matchAll(/\x1b_G([^;]+);([^\x1b]+)\x1b\\/g)];
  assert.ok(chunks.length > 1);
  assert.ok(chunks[0][1].includes('a=T,f=100,i=' + process.pid + ',c=24,r=6,C=1,q=2'));
  assert.ok(chunks.slice(0, -1).every(c => c[2].length === 4096 && c[1].endsWith('m=1')));
  assert.equal(chunks.at(-1)[1], 'm=0');
  const png = PNG.sync.read(Buffer.from(chunks.map(c => c[2]).join(''), 'base64'));
  assert.deepEqual(png.data, Buffer.from(image.data));
  clean();
  assert.equal(out.calls.at(-1), '\x1b_Ga=d,d=I,i=' + process.pid + ',q=2\x1b\\');
});
