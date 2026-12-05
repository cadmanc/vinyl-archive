import { Buffer } from 'node:buffer';
import console from 'node:console';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import sharp from 'sharp';

const { AbortSignal, fetch } = globalThis;
const catalogUrl = `https://raw.githubusercontent.com/cadmanc/vinyl-archive/missing-albums-data/catalog.json?t=${Date.now()}`;
const output = process.argv[2];
if (!output) throw new Error('Usage: node scripts/cover-art-refresh.mjs <data-directory>');

const coverDir = path.join(output, 'covers');
const indexPath = path.join(output, 'sources.json');
const maxBytes = 2 * 1024 * 1024;
const downloadOptions = () => ({ redirect: 'error', signal: AbortSignal.timeout(15_000) });

function isDiscogsImage(source) {
  if (typeof source !== 'string') return false;
  const url = URL.canParse(source) ? new URL(source) : null;
  return url?.origin === 'https://i.discogs.com' && !url.username && !url.password;
}

async function downloadCover(source) {
  const response = await fetch(source, downloadOptions());
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
    await response.body?.cancel();
    throw new Error(`Not an image (HTTP ${response.status})`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error('Image exceeds the download limit');
    chunks.push(chunk);
  }
  return sharp(Buffer.concat(chunks), { limitInputPixels: 4_000_000 })
    .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
}

const response = await fetch(catalogUrl, downloadOptions());
if (!response.ok) throw new Error(`Could not read the catalog (HTTP ${response.status})`);
const catalog = await response.json();
if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.releases) || !catalog.releases.length) {
  throw new Error('Expected a non-empty saved catalog; leaving artwork unchanged');
}
const sources = new Map(
  catalog.releases
    .filter(({ id }) => Number.isSafeInteger(id) && id > 0)
    .map(({ id, basicInfo }) => [
      String(id),
      [...new Set([basicInfo.coverImage, basicInfo.thumb].filter(isDiscogsImage))],
    ]),
);
if (![...sources.values()].some((urls) => urls.length)) {
  throw new Error('No Discogs cover sources in the saved catalog; leaving artwork unchanged');
}

const old = await readFile(indexPath, 'utf8').then(JSON.parse, (error) => {
  if (error.code === 'ENOENT') return {};
  throw error;
});
const saved = { ...old };
await mkdir(coverDir, { recursive: true });
const filename = (id) => path.join(coverDir, `${id}.webp`);
let downloaded = 0;
let unchanged = 0;
let failed = 0;
const pending = [...sources].filter(([, urls]) => urls.length);

async function syncCovers() {
  for (let entry; (entry = pending.shift()); ) {
    const [id, urls] = entry;
    if (
      JSON.stringify(urls) === JSON.stringify(old[id]) &&
      (await access(filename(id)).then(
        () => true,
        () => false,
      ))
    ) {
      unchanged++;
      continue;
    }

    let cover;
    for (const url of urls) {
      try {
        cover = await downloadCover(url);
        break;
      } catch (error) {
        console.warn(`Artwork for release ${id}: ${error.message}`);
      }
    }
    if (cover) {
      await writeFile(filename(id), cover);
      saved[id] = urls;
      downloaded++;
    } else {
      failed++;
    }
  }
}

await Promise.all(Array.from({ length: 3 }, syncCovers));
for (const id of Object.keys(old)) {
  if (!sources.has(id) && /^\d+$/.test(id)) {
    await rm(filename(id), { force: true });
    delete saved[id];
  }
}
await writeFile(indexPath, JSON.stringify(saved));
console.log(`Artwork: ${downloaded} saved, ${unchanged} unchanged, ${failed} to retry`);
if (!downloaded && failed && !unchanged) throw new Error('No cover downloads succeeded');
