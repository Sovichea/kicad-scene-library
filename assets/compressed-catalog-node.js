import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {CompressedCatalog} from './compressed-catalog.js';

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
