import type { Page } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { PNG } from 'pngjs';

export type Picture = { width: number; height: number; data: Uint8Array };
export type Photo = { id: number; preview?: Picture };
export type Crop = { x: number; y: number; width: number; height: number; ratio: number; fullHeight?: number };

// Capture just the verified, visible image in the attached tab. An element
// screenshot can scroll its target into view, which would move the DM thread.
export async function capturePhoto(page: Page, measure: () => Promise<Crop | undefined>) {
  const session = await page.context().newCDPSession(page);
  try {
    const { cssVisualViewport } = await session.send('Page.getLayoutMetrics', {}, { timeout: 1000 });
    const { zoom, scale } = cssVisualViewport;
    if (!zoom || scale !== 1) return;
    const before = await measure();
    if (!before) return;
    const { x, y, width, height, ratio } = before;
    // The DOM uses CSS pixels. CDP clips in device-independent pixels, so
    // account for Brave page zoom separately from the Retina display scale.
    const size = Math.min(1, 384 / (Math.max(width, before.fullHeight ?? height) * ratio));
    const { data } = await session.send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: false,
      clip: { x: x * zoom, y: y * zoom, width: width * zoom, height: height * zoom, scale: size },
    }, { timeout: 1500 });
    const after = await measure();
    if (!after || after.x !== x || after.y !== y || after.width !== width ||
        after.height !== height || after.ratio !== ratio || after.fullHeight !== before.fullHeight) return;
    const image = PNG.sync.read(Buffer.from(data, 'base64'));
    if (Math.abs(image.width - width * ratio * size) > 1 ||
        Math.abs(image.height - height * ratio * size) > 1) return;
    return { width: image.width, height: image.height, data: image.data };
  } finally {
    await session.detach().catch(() => {});
  }
}

// Wait for lazy loading and fade-in. For photos taller than the viewport,
// verify each visible section separately and join the rows in memory.
export async function historyPhoto(
  page: Page, measure: (offset: number, position: boolean) => Promise<Crop | undefined>,
  active: () => boolean,
): Promise<Picture | undefined> {
  const parts: Picture[] = [];
  let offset = 0;
  let total = 0;
  do {
    let captured = false;
    for (const ms of [0, 70, 130, 220, 350, 500]) {
      if (ms) await delay(ms);
      if (!active()) return;
      const box = await measure(offset, true);
      if (!box?.fullHeight) continue;
      if (total && total !== box.fullHeight) return;
      const part = await capturePhoto(page, () => measure(offset, false));
      if (!part || !active()) continue;
      if (parts.length && parts[0].width !== part.width) return;
      parts.push(part);
      total = box.fullHeight;
      offset += box.height;
      captured = true;
      break;
    }
    if (!captured || parts.length > 8) return;
  } while (offset < total);
  if (parts.length === 1) return parts[0];
  const width = parts[0].width;
  const height = Math.min(384, parts.reduce((sum, p) => sum + p.height, 0));
  return { width, height, data: Buffer.concat(parts.map(p => p.data), width * height * 4) };
}
