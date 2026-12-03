// Public client for immutable compressed KiCad catalog packages.
import {CompressedCatalog, CatalogError, createHttpSource} from './compressed-catalog.js';
import {createSearch} from './catalog-search.js';
import {createBrowserBrotli} from './decoder.js';

export const DEFAULT_CATALOG_URL = 'https://sovichea.github.io/kicad-scene-library/';
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const safeRelative = value => typeof value === 'string' && !!value &&
  !/[\\:%?#\u0000-\u001f\u007f]/.test(value) && !value.startsWith('/') &&
  !value.split('/').some(part => !part || part === '.' || part === '..');

export class CatalogClient {
  constructor(reader) { this.reader = reader; this.searchPromise = null; }
  get manifest() { return this.reader.manifest; }
  object(kind, id) { return this.reader.object(kind, id); }
  symbol(id) { return this.reader.symbol(id); }
  footprint(id) { return this.reader.footprint(id); }
  pair(symbolId, footprintId) { return this.reader.pair(symbolId, footprintId); }
  libraries(kind) { return this.reader.libraries(kind); }
  searchIndex() { return this.reader.searchIndex(); }
  async _search() {
    if (!this.searchPromise) this.searchPromise = this.searchIndex().then(createSearch).catch(error => {
      this.searchPromise = null; throw error;
    });
    return this.searchPromise;
  }
  async search(query, options = {}) { return (await this._search()).search(query, options); }
  async page(query, options = {}) { return (await this._search()).page(query, options); }
}

export async function openRemoteCatalog(url = DEFAULT_CATALOG_URL, options = {}) {
  const fetcher = options.fetch ?? globalThis.fetch;
  if (typeof fetcher !== 'function') throw new CatalogError('fetch is unavailable');
  let entry = new URL(url, globalThis.location?.href ?? DEFAULT_CATALOG_URL);
  if (!['http:', 'https:'].includes(entry.protocol) || entry.username || entry.password) throw new CatalogError('invalid catalog HTTP URL');
  entry.hash = ''; entry.search = '';
  const fetchChecked = (u, init = {}) => fetcher(u, {
    ...init, signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 30000),
    redirect: 'error'
  });
  let latest = null;
  if (!entry.pathname.endsWith('/manifest.json')) {
    if (!entry.pathname.endsWith('/latest.json')) {
      if (!entry.pathname.endsWith('/')) entry.pathname += '/';
      entry = new URL('catalog/latest.json', entry);
    }
    const response = await fetchChecked(entry.href, {cache:'no-cache'});
    if (!response.ok) throw new CatalogError('catalog discovery failed: ' + response.status);
    latest = await response.json();
    if (latest?.schema !== 'kicad-scene-library-latest/1' || !safeRelative(latest.catalog) ||
        !latest.catalog.endsWith('/manifest.json') || !hex(latest.catalog_id) || !hex(latest.package_id))
      throw new CatalogError('invalid catalog discovery document');
    entry = new URL(latest.catalog, entry);
  }
  const reader = await CompressedCatalog.open(createHttpSource(new URL('./', entry), fetchChecked), {
    ...options, decompress: options.decompress ?? await createBrowserBrotli()
  });
  for (const [field, expected] of [
    ['catalog_id', latest?.catalog_id], ['package_id', latest?.package_id],
    ['catalog_id', options.expectedCatalogId], ['package_id', options.expectedPackageId]
  ]) if (expected !== undefined && reader.manifest[field] !== expected)
    throw new CatalogError('catalog identity mismatch: ' + field);
  return new CatalogClient(reader);
}
