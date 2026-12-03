// Lazy reader for kicad-scene-library-package/1. No Node or browser globals are
// required beyond the injected source, decompressor and Web Crypto SHA-256.
const PACKAGE_SCHEMA = 'kicad-scene-library-package/1';
const INDEX_SCHEMA = 'kicad-scene-library-package-index/1';
const SEARCH_SCHEMA = 'kicad-scene-library-package-search/1';
const OBJECT_LIBRARY_SCHEMA = 'kicad-scene-library-package-library/1';

export class CatalogError extends Error {}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const GEOM = new Set(['symbol', 'pin', 'arc', 'circle', 'curve', 'polyline', 'rectangle', 'text', 'text_box', 'line', 'polygon', 'bezier']);

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function sha256Hex(bytes, sha256) {
  if (sha256) return await sha256(bytes);
  if (!globalThis.crypto?.subtle) throw new CatalogError('Web Crypto SHA-256 is unavailable');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function safePath(path) {
  return typeof path === 'string' && !!path && !path.startsWith('/') &&
    !/[\\:%?#\u0000-\u001f\u007f]/.test(path) &&
    !path.split('/').some(part => !part || part === '.' || part === '..');
}

function topNodes(text) {
  let depth = 0, start = 0, quoted = false, escaped = false;
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '(') {
      depth++;
      if (depth === 2) start = i;
    } else if (char === ')') {
      if (depth === 2) out.push(text.slice(start, i + 1));
      depth--;
    }
  }
  if (depth || quoted) throw new CatalogError('unbalanced native S-expression');
  return out;
}

const tag = node => node.match(/^\(\s*([^\s()]+)/)?.[1];
const parseName = node => {
  const match = node.match(/^\(symbol\s+("(?:\\.|[^"\\])*"|[^\s()]+)/);
  if (!match) throw new CatalogError('invalid native symbol definition');
  return match[1][0] === '"' ? JSON.parse(match[1]) : match[1];
};
const propertyName = node => JSON.parse(node.match(/^\(property\s+("(?:\\.|[^"\\])*")/)[1]);
const rename = (node, name) => node.replace(/^\(symbol\s+("(?:\\.|[^"\\])*"|[^\s()]+)/, '(symbol ' + JSON.stringify(name));

export class CompressedCatalog {
  constructor(manifest, source, options = {}) {
    if (!manifest || manifest.schema !== PACKAGE_SCHEMA) throw new CatalogError('unsupported package schema');
    this.manifest = manifest;
    this.source = source;
    this.decompress = options.decompress;
    this.sha256 = options.sha256;
    this.maxObjectBytes = options.maxObjectBytes ?? 64 * 1024 * 1024;
    this.libraryCacheSize = options.libraryCacheSize ?? 8;
    this.cache = new Map();
    this.inflight = new Map();
    this.indexes = new Map();
    this.locations = new Map();
    this.descriptors = new Map();
    this.search = null;
  }

  static async open(source, options = {}) {
    if (!source || typeof source.bytes !== 'function') throw new CatalogError('catalog source must provide bytes(path)');
    if (typeof options.decompress !== 'function') throw new CatalogError('catalog requires a Brotli decompressor');
    const manifestBytes = await source.bytes('manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(decoder.decode(manifestBytes));
    } catch (error) {
      throw new CatalogError('invalid package manifest: ' + error.message);
    }
    if (manifest.schema !== PACKAGE_SCHEMA) throw new CatalogError('unsupported package schema ' + manifest.schema);
    const claimed = manifest.package_id;
    const copy = {...manifest};
    delete copy.package_id;
    const actual = await sha256Hex(encoder.encode(canonical(copy)), options.sha256);
    if (claimed !== actual) throw new CatalogError('package_id integrity mismatch');
    return new CompressedCatalog(manifest, source, options);
  }

  async _verify(desc, compressed) {
    if (!desc || !safePath(desc.path)) throw new CatalogError('invalid descriptor path');
    if (!Number.isSafeInteger(desc.uncompressed_bytes) || desc.uncompressed_bytes < 0 || desc.uncompressed_bytes > this.maxObjectBytes) throw new CatalogError('declared payload exceeds size limit');
    if (!Number.isSafeInteger(desc.compressed_bytes) || desc.compressed_bytes < 0 || desc.compressed_bytes > this.maxObjectBytes) throw new CatalogError('invalid compressed size');
    if (compressed.byteLength !== desc.compressed_bytes) throw new CatalogError('compressed size mismatch: ' + desc.path);
    if (await sha256Hex(compressed, this.sha256) !== desc.compressed_sha256) throw new CatalogError('compressed hash mismatch: ' + desc.path);
    let raw;
    try {
      raw = await this.decompress(compressed);
    } catch (error) {
      throw new CatalogError('Brotli decompression failed: ' + desc.path + ': ' + error.message);
    }
    if (raw.byteLength !== desc.uncompressed_bytes) throw new CatalogError('uncompressed size mismatch: ' + desc.path);
    if (await sha256Hex(raw, this.sha256) !== desc.uncompressed_sha256) throw new CatalogError('uncompressed hash mismatch: ' + desc.path);
    return raw;
  }

  async _read(desc) {
    if (!desc || !safePath(desc.path)) throw new CatalogError('invalid descriptor path');
    const key = this.manifest.package_id + '|' + desc.path + '|' + desc.compressed_sha256;
    if (this.cache.has(key)) {
      const cached = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    if (this.inflight.has(key)) return this.inflight.get(key);
    const task = (async () => {
      const compressed = await this.source.bytes(desc.path);
      return await this._verify(desc, compressed);
    })();
    this.inflight.set(key, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(key);
    }
  }

  async _cachePut(key, value) {
    this.cache.set(key, value);
    while (this.cache.size > this.libraryCacheSize) this.cache.delete(this.cache.keys().next().value);
  }

  async _index(kind) {
    kind = kind === 'symbol' ? 'symbols' : kind === 'footprint' ? 'footprints' : kind;
    if (!['symbols', 'footprints'].includes(kind)) throw new CatalogError('invalid component kind');
    if (this.indexes.has(kind)) return this.indexes.get(kind);
    const desc = this.manifest.indexes?.[kind];
    const raw = await this._read(desc);
    let index;
    try {
      index = JSON.parse(decoder.decode(raw));
    } catch (error) {
      throw new CatalogError('invalid library index: ' + error.message);
    }
    if (index.schema !== INDEX_SCHEMA || index.kind !== kind || index.catalog_id !== this.manifest.catalog_id) throw new CatalogError('invalid library index contract');
    const locations = new Map();
    for (const library of index.libraries) {
      const descriptors = library.shards || [library];
      for (const item of descriptors) {
        if (!safePath(item.path)) throw new CatalogError('invalid library path');
        this.descriptors.set(item.path, item);
      }
      for (const [id, path] of Object.entries(library.objects || {})) locations.set(id, path);
    }
    const value = {index, locations};
    this.indexes.set(kind, value);
    this.locations.set(kind, locations);
    return value;
  }

  async libraries(kind) {
    const loaded = await this._index(kind);
    return loaded.index.libraries.map(({objects, ...rest}) => rest);
  }

  async _object(kind, id) {
    if (typeof id !== 'string' || !id.includes(':')) throw new CatalogError('invalid canonical component id');
    kind = kind === 'symbol' ? 'symbols' : kind === 'footprint' ? 'footprints' : kind;
    if (!['symbols', 'footprints'].includes(kind)) throw new CatalogError('invalid component kind');
    const loaded = await this._index(kind);
    const locator = loaded.locations.get(id);
    if (!locator) throw new CatalogError('component not found: ' + id);
    const descriptor = this.descriptors.get(locator);
    if (!descriptor) throw new CatalogError('missing descriptor: ' + locator);
    const key = this.manifest.package_id + '|' + locator;
    if (this.cache.has(key)) {
      const cached = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, cached);
      const object = cached.get(id);
      if (!object) throw new CatalogError('component missing from library: ' + id);
      return object;
    }
    const raw = await this._read(descriptor);
    let payload;
    try {
      payload = JSON.parse(decoder.decode(raw));
    } catch (error) {
      throw new CatalogError('invalid library payload: ' + error.message);
    }
    if (payload.schema !== OBJECT_LIBRARY_SCHEMA || payload.library !== id.split(':', 1)[0] || payload.kind !== kind) throw new CatalogError('invalid library payload contract');
    const objects = new Map(payload.objects.map(object => [object.id, object]));
    await this._cachePut(key, objects);
    const object = objects.get(id);
    if (!object) throw new CatalogError('component missing from library: ' + id);
    if (object.native?.text && await sha256Hex(encoder.encode(object.native.text), this.sha256) !== object.native.sha256) throw new CatalogError('native definition hash mismatch: ' + id);
    return object;
  }

  async object(kind, id) {
    return this._object(kind, id);
  }

  async footprint(id) {
    return this._object('footprints', id);
  }

  async symbol(id) {
    const object = await this._object('symbols', id);
    let item = object;
    const chain = [];
    const seen = new Set();
    while (item) {
      if (seen.has(item.id)) throw new CatalogError('symbol inheritance cycle');
      seen.add(item.id);
      chain.unshift(item);
      item = item.metadata?.extends ? await this._object('symbols', item.metadata.extends) : null;
    }
    const properties = new Map();
    const attributes = new Map();
    let body = [];
    for (const entry of chain) {
      const nodes = topNodes(entry.native.text);
      for (const node of nodes) {
        const kind = tag(node);
        if (kind === 'property') properties.set(propertyName(node), node);
        else if (kind === 'extends') continue;
        else if (GEOM.has(kind)) {
          if (entry !== chain[0]) throw new CatalogError('derived geometry override is unsupported');
          body.push(node);
        }
      }
      for (const kind of new Set(nodes.map(tag).filter(kind => !GEOM.has(kind) && kind !== 'property' && kind !== 'extends'))) {
        attributes.set(kind, nodes.filter(node => tag(node) === kind));
      }
    }
    const name = object.name;
    body = body.map(node => {
      if (tag(node) !== 'symbol') return node;
      const suffix = parseName(node).match(/_(\d+)_(\d+)$/);
      if (!suffix) throw new CatalogError('invalid unit name');
      return rename(node, name + suffix[0]);
    });
    return {
      object,
      definition: `(symbol ${JSON.stringify(object.id)} ${[...attributes.values()].flat().concat([...properties.values()], body).join('\n')})`,
      chain: chain.map(entry => ({id: entry.id, text: entry.native.text})),
    };
  }

  async pair(symbolId, footprintId) {
    const symbol = await this.symbol(symbolId);
    const footprint = await this.footprint(footprintId);
    const pins = new Set(symbol.object.geometry.pin_numbers.filter(Boolean));
    const pads = new Set(footprint.geometry.pads.filter(pad => pad.number && pad.type !== 'np_thru_hole' && pad.layers.some(layer => layer === '*.Cu' || layer.endsWith('.Cu'))).map(pad => pad.number));
    return {...symbol, footprint, parity: {missing: [...pins].filter(pin => !pads.has(pin)).sort(), extra: [...pads].filter(pad => !pins.has(pad)).sort()}};
  }

  async searchIndex() {
    if (this.search) return this.search;
    const raw = await this._read(this.manifest.search);
    let payload;
    try {
      payload = JSON.parse(decoder.decode(raw));
    } catch (error) {
      throw new CatalogError('invalid search index: ' + error.message);
    }
    if (payload.schema !== SEARCH_SCHEMA || payload.catalog_id !== this.manifest.catalog_id) throw new CatalogError('invalid search index contract');
    this.search = payload;
    return payload;
  }
}

export async function openCompressedCatalog(source, options = {}) {
  return CompressedCatalog.open(source, options);
}

export function createHttpSource(baseUrl, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new CatalogError('fetch is unavailable');
  const base = new URL(baseUrl, globalThis.location?.href || 'http://localhost/');
  return {
    url(path) {
      if (!safePath(path)) throw new CatalogError('unsafe catalog path');
      return new URL(path, base).toString();
    },
    async bytes(path) {
      const url = this.url(path);
      const response = await fetchImpl(url, {cache: 'force-cache'});
      if (!response.ok) throw new CatalogError(`catalog request failed: ${response.status} ${url}`);
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
