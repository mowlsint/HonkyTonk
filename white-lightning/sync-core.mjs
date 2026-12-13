import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { VERSION } = require('./wl-core.js');
const manifestName = 'core-manifest.json';
const files = [
  'package.json', 'sync-core.mjs', 'wl-core.js', 'wl-dates.js', 'wl-document.js', 'wl-evidence.js',
  'wl-mail.js', 'wl-msg.js', 'wl-ingest.js', 'wl-files.js', 'tests/core-regression.test.cjs',
  'vendor/PDFJS-LICENSE.txt', 'vendor/pdfjs.js', 'vendor/pdfjs-worker.js'
];

const manifestFor = async folder => ({
  core: 'mowlsint.white_lightning',
  version: VERSION,
  origin: 'https://github.com/mowlsint/toolz/tree/main/white-lightning',
  files: Object.fromEntries(await Promise.all(files.map(async file => [
    file, createHash('sha256').update(await readFile(join(folder, file))).digest('hex')
  ])))
});
const serialized = manifest => JSON.stringify(manifest, null, 2) + '\n';
const [command, ...targets] = process.argv.slice(2);
if (command === 'stamp') {
  await writeFile(join(root, manifestName), serialized(await manifestFor(root)));
} else if (command === 'check' || command === 'sync') {
  const declaration = await readFile(join(root, manifestName), 'utf8');
  if (serialized(await manifestFor(root)) !== declaration) throw Error('White Lightning Core und Manifest stimmen nicht überein.');
  for (const target of targets) {
    const folder = resolve(target);
    if (command === 'sync') {
      for (const file of [...files, manifestName]) {
        const destination = join(folder, file);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(join(root, file), destination);
      }
    }
    const match = serialized(await manifestFor(folder)) === declaration
      && await readFile(join(folder, manifestName), 'utf8') === declaration;
    if (!match) throw Error('Abweichender White Lightning Core in ' + relative(process.cwd(), folder));
  }
  console.log('White Lightning Core ' + VERSION + ' · SHA-256-Prüfung erfolgreich (' + (targets.length + 1) + ' Kopien).');
} else {
  throw Error('Verwendung: node white-lightning/sync-core.mjs stamp|check [Ordner ...]|sync Ordner ...');
}
