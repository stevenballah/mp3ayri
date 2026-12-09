// Builds dist/MP3ayri-Helper-Setup.exe (Windows) with PyInstaller.
//
//   python -m pip install pyinstaller pillow
//   node scripts/build-helper-exe.mjs            (MP3AYRI_BUILD_PYTHON=path\to\python.exe to choose Python)
//
// The exe is both the installer (double-click) and the native-messaging host
// (when Firefox starts it). It contains no yt-dlp/ffmpeg binaries: the setup
// downloads the official ones and verifies their SHA-256 checksums.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.MP3AYRI_BUILD_PYTHON || 'python';
const work = join(root, 'build', 'helper');
mkdirSync(work, { recursive: true });

const helperSrc = readFileSync(join(root, 'helper', 'mp3ayri_helper.py'), 'utf8');
const version = (/^VERSION = "([\d.]+)"/m.exec(helperSrc) || [])[1] || '1.0.0';
const [a, b, c] = version.split('.').map(Number);

// 1. Icon (multi-size .ico from the extension's PNG icons).
const ico = join(work, 'mp3ayri.ico');
execFileSync(python, ['-c', [
  'import sys',
  'from PIL import Image',
  'src = Image.open(sys.argv[1]).convert("RGBA")',
  'src.save(sys.argv[2], sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128)])',
].join('\n'), join(root, 'assets', 'icons', 'icon-128.png'), ico], { stdio: 'inherit' });

// 2. Windows version resource.
const versionFile = join(work, 'version.txt');
writeFileSync(versionFile, `VSVersionInfo(
  ffi=FixedFileInfo(filevers=(${a}, ${b}, ${c}, 0), prodvers=(${a}, ${b}, ${c}, 0), mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', 'MP3ayri'),
      StringStruct('FileDescription', 'MP3ayri Download Helper Setup'),
      StringStruct('FileVersion', '${version}'),
      StringStruct('InternalName', 'MP3ayri-Helper-Setup'),
      StringStruct('OriginalFilename', 'MP3ayri-Helper-Setup.exe'),
      StringStruct('ProductName', 'MP3ayri Download Helper'),
      StringStruct('ProductVersion', '${version}')])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
`);

// 3. PyInstaller: one file, console (setup shows progress; Firefox hides the console for the helper).
execFileSync(python, [
  '-m', 'PyInstaller',
  '--noconfirm', '--clean', '--onefile', '--console',
  '--name', 'MP3ayri-Helper-Setup',
  '--icon', ico,
  '--version-file', versionFile,
  '--paths', join(root, 'helper'),
  '--hidden-import', 'helper_setup',
  '--hidden-import', 'helper_formats',
  '--hidden-import', 'helper_updater',
  '--exclude-module', 'tkinter',
  '--exclude-module', 'unittest',
  '--exclude-module', 'pydoc',
  '--distpath', join(root, 'dist'),
  '--workpath', join(work, 'pyinstaller'),
  '--specpath', work,
  join(root, 'helper', 'mp3ayri_helper.py'),
], { stdio: 'inherit' });

const out = join(root, 'dist', 'MP3ayri-Helper-Setup.exe');
console.log(`\n${out}  ${(statSync(out).size / 1048576).toFixed(1)} MB  (version ${version})`);
