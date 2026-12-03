import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {CompressedCatalog} from './compressed-catalog.js';
import {CatalogClient, DEFAULT_CATALOG_URL, openRemoteCatalog as openRemote} from './remote-catalog.js';
import {createHash} from 'node:crypto';

export function createFileSource(directory) {
  const root = path.resolve(directory);
  return {
    url(rel) {
      return path.resolve(root, rel);
    },
    async bytes(rel) {
      const full = path.resolve(root, rel);
      if (!full.startsWith(root + path.sep)) throw new Error('catalog path escapes package');
      return new Uint8Array(await fs.readFile(full));
    },
  };
}

export async function openCompressedCatalogNode(directory, options = {}) {
  return CompressedCatalog.open(createFileSource(directory), {
    decompress: value => new Uint8Array(zlib.brotliDecompressSync(value, {maxOutputLength: options.maxObjectBytes ?? 64 * 1024 * 1024})),
    ...options,
  });
}

const nodeOptions = options => ({
  decompress: value => new Uint8Array(zlib.brotliDecompressSync(value, {maxOutputLength: options.maxObjectBytes ?? 64 * 1024 * 1024})),
  sha256: value => createHash('sha256').update(value).digest('hex'),
  ...options
});
export async function openRemoteCatalog(url = DEFAULT_CATALOG_URL, options = {}) {
  return openRemote(url, nodeOptions(options));
}
export async function openCatalog(source = DEFAULT_CATALOG_URL, options = {}) {
  if (/^https?:\/\//i.test(String(source))) return openRemoteCatalog(source, options);
  const reader = await openCompressedCatalogNode(source, nodeOptions(options));
  for (const [key, value] of [['catalog_id', options.expectedCatalogId], ['package_id', options.expectedPackageId]]) {
    if (value !== undefined && reader.manifest[key] !== value) throw new Error('catalog identity mismatch: ' + key);
  }
  return new CatalogClient(reader);
}
