import { appAssets } from '../automation/static-assets.mjs';
import { mkdir, copyFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const target = resolve('.cloudflare-worker-assets');
await rm(target, { recursive: true, force: true }); await mkdir(target, { recursive: true });
for (const file of appAssets.keys()) {
  const destination = resolve(target, file);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(resolve(file), destination);
}
console.log('Cloudflare renderer assets prepared from the HonkyTonk app.');
