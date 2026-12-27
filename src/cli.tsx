#!/usr/bin/env node
import { render } from 'ink';
import { App } from './app.js';
import { graphics } from './graphics.js';
import type { Source } from './brave.js';

const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => !['--demo', '--help', '-h'].includes(arg))) {
  console.error('Usage: dmtop [--demo]');
  process.exit(1);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log('dmtop [--demo]\n\nEnable brave://inspect/#remote-debugging and open your Instagram inbox.\nTab previews photos. Arrows browse. Esc returns. Ctrl+C quits.\n--demo uses local sample conversations and photos.');
  process.exit(0);
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Run dmtop in an interactive terminal.');
  process.exit(1);
}

const demo = args.includes('--demo');
let source: Source | undefined;
async function list() {
  source ??= demo ? (await import('./demo.js')).demo() : await (await import('./brave.js')).connect();
  return source.list();
}

// Keep the chat off the normal scrollback and restore the shell on exit.
process.stdout.write('\x1b[?1049h\x1b[?2004h\x1b[?1006h\x1b[?1000h');
process.once('exit', () => process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?1049l\x1b[?25h'));
const display = graphics(process.stdout);
const app = render(<App list={list} demo={demo} display={display} />, { onRender: display?.repaint });
process.once('SIGTERM', () => app.unmount());
process.once('SIGINT', () => app.unmount());
try {
  await app.waitUntilExit();
} finally {
  // A pending Brave approval or a suspended tab must not trap Ctrl+C.
  setTimeout(() => process.exit(), 1200).unref();
  await source?.disconnect().catch(() => {});
  app.cleanup();
}
