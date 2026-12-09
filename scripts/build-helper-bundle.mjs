// Embeds the Download Helper installer files (helper/) into
// assets/helper-bundle.json, which the extension zips on demand ("Get installer").
// The add-on itself therefore ships no .py/.ps1/.sh files.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['mp3ayri_helper.py', 'helper_formats.py', 'helper_updater.py', 'helper_setup.py', 'install.ps1', 'install.cmd', 'uninstall.ps1', 'uninstall.cmd', 'install.sh', 'uninstall.sh'];
const bundle = { version: 1, files: {} };
for (const f of FILES) {
  let text = readFileSync(join(root, 'helper', f), 'utf8');
  if ([...text].some((c) => c.charCodeAt(0) > 127)) {
    throw new Error(`helper/${f} must be plain ASCII (Windows PowerShell 5.1 misreads UTF-8 without a BOM)`);
  }
  // Windows scripts get CRLF line endings; shell scripts keep LF.
  if (/\.(cmd|ps1)$/.test(f)) text = text.replace(/\r?\n/g, '\r\n');
  else text = text.replace(/\r\n/g, '\n');
  bundle.files[f] = text;
}
writeFileSync(join(root, 'assets', 'helper-bundle.json'), JSON.stringify(bundle));
console.log(`assets/helper-bundle.json (${FILES.length} files)`);
