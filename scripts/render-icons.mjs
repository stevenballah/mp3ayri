// Renders assets/icons/icon.svg to PNG at every manifest size using the
// locally installed Firefox (driven through WebDriver BiDi by puppeteer-core).
//   node scripts/render-icons.mjs            (FIREFOX_PATH overrides the binary)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findFirefox } from '../tests/e2e/firefox-path.mjs';

const icons = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icons');
const sizes = [16, 32, 48, 96, 128];
const svgUrl = 'data:image/svg+xml;base64,' + readFileSync(join(icons, 'icon.svg')).toString('base64');

const browser = await puppeteer.launch({ browser: 'firefox', executablePath: findFirefox(), headless: true });
try {
  const page = await browser.newPage();
  const out = await page.evaluate(async (src, sizes) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const result = {};
    for (const s of sizes) {
      const c = document.createElement('canvas');
      c.width = s;
      c.height = s;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, s, s);
      result[s] = c.toDataURL('image/png');
    }
    return result;
  }, svgUrl, sizes);
  for (const [size, dataUrl] of Object.entries(out)) {
    writeFileSync(join(icons, `icon-${size}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log(`assets/icons/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
