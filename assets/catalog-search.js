// Dependency-light search over the package discovery index. No geometry is
// loaded; only the prebuilt metadata rows are scanned.

function normalize(value) {
  return String(value ?? '').toLowerCase();
}

function tokens(value) {
  return normalize(value).match(/[\p{L}\p{N}.+]+/gu) || [];
}

function packageSizeScore(name, token) {
  if (!/^\d{3,4}$/.test(token)) return 0;
  const parts = normalize(name).split(/[_-]/).filter(Boolean);
  const numeric = parts.map((part, index) => ({part, index})).filter(item => /^\d{3,4}$/.test(item.part));
  if (!numeric.length) return 0;
  const first = numeric[0];
  if (first.part === token) return 5000;
  const index = parts.findIndex(part => part === token || part.startsWith(token + 'metric'));
  if (index === -1) return 0;
  if (index > first.index) return 400;
  return 1000;
}

export function createSearchIndex(payload) {
  if (!payload || !Array.isArray(payload.records) || !Array.isArray(payload.fields)) throw new Error('invalid search index');
  const fields = new Map(payload.fields.map((field, index) => [field, index]));
  for (const field of ['id', 'kind', 'description', 'keywords', 'pin_count', 'library', 'locator', 'name']) {
    if (!fields.has(field)) throw new Error('search index missing field ' + field);
  }
  const rows = payload.records.map(row => {
    if (!Array.isArray(row) || row.length !== payload.fields.length) throw new Error('invalid search record');
    const value = {row};
    for (const [field, index] of fields) value[field] = row[index];
    value.searchId = normalize(value.id);
    value.searchName = normalize(value.name);
    value.searchKeywords = normalize(value.keywords);
    value.searchDescription = normalize(value.description);
    value.searchLibrary = normalize(value.library);
    value.searchFootprint = normalize(value.footprint);
    value.nameTokens = tokens(value.name);
    value.nameTokenSet = new Set(value.nameTokens);
    return value;
  });
  return {payload, fields, rows, catalogId: payload.catalog_id};
}

export function searchPage(index, query, options = {}) {
  const needle = normalize(query).trim();
  const queryTokens = tokens(needle);
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 50));
  const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
  const kind = normalize(options.kind).replace(/s$/, '');
  const library = normalize(options.library);
  const footprint = normalize(options.footprint);
  const minPins = Number(options.minPins) || 0;
  const maxPins = Number(options.maxPins) || 0;
  const scored = [];
  for (const item of index.rows) {
    if (kind && normalize(item.kind) !== kind) continue;
    if (library && item.searchLibrary !== library) continue;
    if (footprint && !item.searchFootprint.includes(footprint)) continue;
    const pins = Number(item.pin_count) || 0;
    if (minPins && pins < minPins) continue;
    if (maxPins && pins > maxPins) continue;
    let score = 0;
    if (needle) {
      const name = item.searchName;
      const id = item.searchId;
      if (needle === id) score = 100000;
      else if (needle === name) score = 90000;
      else if (id.endsWith(':' + needle)) score = 85000;
      else if (name.startsWith(needle)) score = 80000;
      else {
        const nameTokens = item.nameTokens;
        const allName = queryTokens.length > 0 && queryTokens.every(token => item.nameTokenSet.has(token) || (token.length > 2 && name.includes(token)));
        const allKeywords = queryTokens.length > 0 && queryTokens.every(token => item.searchKeywords.includes(token));
        const allDescription = queryTokens.length > 0 && queryTokens.every(token => item.searchDescription.includes(token));
        if (allName) score = 70000;
        else if (item.searchKeywords.startsWith(needle)) score = 65000;
        else if (item.searchKeywords.includes(needle)) score = 60000;
        else if (allKeywords) score = 50000;
        else if (item.searchDescription.startsWith(needle)) score = 45000;
        else if (item.searchDescription.includes(needle)) score = 40000;
        else if (allDescription) score = 30000;
        else {
          const haystack = `${id} ${name} ${item.searchKeywords} ${item.searchDescription}`;
          if (queryTokens.length && queryTokens.every(token => haystack.includes(token))) score = 10000;
        }
        for (const token of queryTokens) score += packageSizeScore(name, token);
      }
      if (!score) continue;
    }
    scored.push({score, item});
  }
  scored.sort((first, second) => second.score - first.score || first.item.searchId.localeCompare(second.item.searchId));
  return {
    total: scored.length,
    offset,
    limit,
    results: scored.slice(offset, offset + limit).map(({score, item}) => ({
      id: item.id,
      kind: item.kind,
      name: item.name,
      description: item.description,
      keywords: item.keywords,
      pin_count: item.pin_count,
      footprint: item.footprint,
      library: item.library,
      locator: item.locator,
      score,
    })),
  };
}

export function searchCatalog(index, query, options = {}) {
  return searchPage(index, query, options).results;
}

export function createSearch(payload) {
  const index = createSearchIndex(payload);
  return {
    catalogId: index.catalogId,
    rows: index.rows.length,
    page(query, options) {
      return searchPage(index, query, options);
    },
    search(query, options) {
      return searchCatalog(index, query, options);
    },
  };
}
