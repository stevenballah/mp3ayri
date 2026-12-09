// Builds dist/mp3ayri-<version>.zip containing only the extension's runtime
// files (no tests, scripts or node_modules). Uses forward-slash paths as AMO
// requires. No external dependencies: ZIP is written with node:zlib.
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const INCLUDE = ['manifest.json', 'background', 'content', 'popup', 'options', 'audio', 'utils', 'assets', 'vendor', 'LICENSE'];

function walk(p, out) {
  const st = statSync(p);
  if (st.isDirectory()) for (const name of readdirSync(p).sort()) walk(join(p, name), out);
  else out.push(p);
  return out;
}

const files = [];
for (const entry of INCLUDE) {
  const p = join(root, entry);
  if (existsSync(p)) walk(p, files);
}
if (!existsSync(join(root, 'vendor', 'ffmpeg', 'ffmpeg-core.wasm'))) {
  console.error('vendor/ffmpeg is missing. Run "npm run vendor" first.');
  process.exit(1);
}

// Fixed timestamp for reproducible archives (2026-01-01 00:00).
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const local = [];
const central = [];
let offset = 0;
for (const file of files) {
  const name = relative(root, file).split(sep).join('/');
  const data = readFileSync(file);
  const crc = crc32(data);
  const deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const body = useDeflate ? deflated : data;
  const nameBuf = Buffer.from(name, 'utf8');

  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0x0800, 6); // UTF-8 names
  lh.writeUInt16LE(useDeflate ? 8 : 0, 8);
  lh.writeUInt16LE(DOS_TIME, 10);
  lh.writeUInt16LE(DOS_DATE, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(body.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  lh.writeUInt16LE(0, 28);
  local.push(lh, nameBuf, body);

  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0x0800, 8);
  ch.writeUInt16LE(useDeflate ? 8 : 0, 10);
  ch.writeUInt16LE(DOS_TIME, 12);
  ch.writeUInt16LE(DOS_DATE, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(body.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28);
  ch.writeUInt32LE(offset, 42);
  central.push(ch, nameBuf);

  offset += 30 + nameBuf.length + body.length;
}
const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
mkdirSync(join(root, 'dist'), { recursive: true });
const out = join(root, 'dist', `mp3ayri-${manifest.version}.zip`);
writeFileSync(out, Buffer.concat([...local, centralBuf, end]));
console.log(`${relative(root, out)}  ${files.length} files  ${(statSync(out).size / 1048576).toFixed(1)} MB`);
