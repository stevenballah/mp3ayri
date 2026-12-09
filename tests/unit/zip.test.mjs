import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildZip, crc32 } from '../../utils/zip.js';
import { crc32 as nodeCrc } from 'node:zlib';

test('crc32 matches zlib', () => {
  const data = new TextEncoder().encode('MP3ayri helper');
  assert.equal(crc32(data), nodeCrc(data));
});

test('buildZip produces an archive that Python zipfile validates', () => {
  const enc = new TextEncoder();
  const zip = buildZip([
    { name: 'MP3ayri-helper/install.ps1', data: enc.encode('Write-Host hi\r\n') },
    { name: 'MP3ayri-helper/mp3ayri_helper.py', data: enc.encode('print("ok")\n') },
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'mp3ayri-zip-'));
  const file = join(dir, 'h.zip');
  writeFileSync(file, zip);
  const out = execFileSync('python', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip() or "OK", sorted(z.namelist()), z.read("MP3ayri-helper/mp3ayri_helper.py").decode())', file]).toString();
  assert.match(out, /^OK \['MP3ayri-helper\/install.ps1', 'MP3ayri-helper\/mp3ayri_helper.py'\] print\("ok"\)/);
});
