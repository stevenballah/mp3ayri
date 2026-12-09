// Copies the FFmpeg WebAssembly core from node_modules into vendor/ffmpeg so it
// ships inside the extension (no CDN requests at runtime).
import { mkdirSync, copyFileSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = join(root, 'node_modules', '@ffmpeg', 'core');
const src = join(pkgDir, 'dist', 'esm');
const dest = join(root, 'vendor', 'ffmpeg');
mkdirSync(dest, { recursive: true });

for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  copyFileSync(join(src, f), join(dest, f));
  console.log(`vendor/ffmpeg/${f}  ${(statSync(join(dest, f)).size / 1048576).toFixed(1)} MB`);
}

const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const notice = [
  `FFmpeg WebAssembly core: @ffmpeg/core ${pkg.version} (license: ${pkg.license}).`,
  'Unmodified build from https://www.npmjs.com/package/@ffmpeg/core',
  'Source code: https://github.com/ffmpegwasm/ffmpeg.wasm',
  'FFmpeg: https://ffmpeg.org  LAME MP3 encoder: https://lame.sourceforge.io',
  'This build includes GPL-licensed components; the corresponding source is available at the links above.',
  '',
];
writeFileSync(join(dest, 'NOTICE.txt'), notice.join('\n'));
console.log(`@ffmpeg/core ${pkg.version} (${pkg.license})`);
