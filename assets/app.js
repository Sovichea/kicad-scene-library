import {openCompressedCatalog, createHttpSource} from './compressed-catalog.js';
import {createSearch} from './catalog-search.js';
import {renderLibraryObject} from './renderer.js';
import {createBrowserBrotli} from './decoder.js';

const $ = selector => document.querySelector(selector);
const state = {kind: 'symbol', query: '', library: '', minPins: 0, footprint: '', page: 0, pageSize: 50, catalog: null, search: null, current: null, timer: null};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
}

function setStatus(text, kind = '') {
  const node = $('#status');
  node.textContent = text;
  node.className = kind;
}

function copyText(value) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const area = document.createElement('textarea');
  area.value = value;
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  area.remove();
  return Promise.resolve();
}

function downloadText(name, text) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function nativeFile(object, symbolTexts = []) {
  const base = object.id.replace(/[^A-Za-z0-9_.+-]+/g, '_');
  if (object.kind === 'footprint') return {name: base + '.kicad_mod', text: object.native.text};
  const header = (object.native.header || []).join(' ');
  const definitions = symbolTexts.length ? symbolTexts : [object.native.text];
  return {name: base + '.kicad_sym', text: `(kicad_symbol_lib ${header}\n${definitions.join('\n')}\n)\n`};
}

function resultHtml(result) {
  const kind = result.kind === 'footprint' ? 'Footprint' : 'Symbol';
  return `<button class="result" data-id="${escapeHtml(result.id)}" data-kind="${escapeHtml(result.kind)}">
    <div class="id">${escapeHtml(result.id)}</div>
    <div class="meta">${kind} | ${escapeHtml(result.library)} | ${result.pin_count} ${result.kind === 'footprint' ? 'pads' : 'pins'}${result.footprint ? ' | ' + escapeHtml(result.footprint) : ''}</div>
    <div class="desc">${escapeHtml(result.description || '')}</div>
  </button>`;
}

function currentFilters() {
  return {
    kind: state.kind,
    library: state.library,
    minPins: Number($('#min-pins').value) || 0,
    footprint: $('#footprint').value.trim(),
    limit: state.pageSize,
    offset: state.page * state.pageSize,
  };
}

function pagerHtml(pageData) {
  const pages = Math.max(1, Math.ceil(pageData.total / pageData.limit));
  const current = Math.min(state.page, pages - 1) + 1;
  const first = pageData.total ? pageData.offset + 1 : 0;
  const last = Math.min(pageData.offset + pageData.results.length, pageData.total);
  return `<div class="pager">
    <button id="prev-page" ${current <= 1 ? 'disabled' : ''}>Previous</button>
    <span class="muted small">Page ${current} of ${pages} | ${first}-${last} of ${pageData.total.toLocaleString()}</span>
    <button id="next-page" ${current >= pages ? 'disabled' : ''}>Next</button>
  </div>`;
}

function renderResults() {
  const filters = currentFilters();
  const started = performance.now();
  let pageData = state.search.page(state.query, filters);
  if (!pageData.results.length && pageData.total && filters.offset > 0) {
    state.page = Math.max(0, Math.ceil(pageData.total / pageData.limit) - 1);
    pageData = state.search.page(state.query, currentFilters());
  }
  const elapsed = (performance.now() - started).toFixed(1);
  const results = pageData.results;
  $('#results').innerHTML = results.length
    ? results.map(resultHtml).join('') + pagerHtml(pageData)
    : '<p class="empty">No matching components.</p>';
  for (const button of document.querySelectorAll('.result')) {
    button.addEventListener('click', () => {
      document.querySelectorAll('.result').forEach(item => item.classList.remove('active'));
      button.classList.add('active');
      selectComponent(button.dataset.kind, button.dataset.id);
    });
  }
  $('#prev-page')?.addEventListener('click', () => { state.page = Math.max(0, state.page - 1); renderResults(); });
  $('#next-page')?.addEventListener('click', () => { state.page += 1; renderResults(); });
  const range = results.length ? `${pageData.offset + 1}-${pageData.offset + results.length} of ` : '';
  setStatus(`${range}${pageData.total.toLocaleString()} result${pageData.total === 1 ? '' : 's'} for "${state.query}" | ${elapsed} ms | search index only`);
}

function formatPin(pin) {
  const alternates = pin.alternates?.length ? ` (${pin.alternates.length} alternate${pin.alternates.length === 1 ? '' : 's'})` : '';
  return `<tr><td class="mono">${escapeHtml(pin.number)}</td><td>${escapeHtml(pin.name)}${alternates}</td><td>${escapeHtml(pin.electrical_type)}</td><td class="mono">${(pin.at || []).join(', ')}</td><td>${escapeHtml(pin.style)}</td></tr>`;
}

function formatPad(pad) {
  const drill = Array.isArray(pad.drill) && pad.drill.length ? pad.drill.join(' ') : '';
  return `<tr><td class="mono">${escapeHtml(pad.number || '(mechanical)')}</td><td>${escapeHtml(pad.type)}</td><td>${escapeHtml(pad.shape)}</td><td class="mono">${(pad.at || []).join(', ')}</td><td class="mono">${(pad.size_mm || []).join(' x ')}</td><td>${escapeHtml((pad.layers || []).join(','))}</td><td class="mono">${escapeHtml(drill)}</td></tr>`;
}

function detailShell(object, searchResult) {
  const isFootprint = object.kind === 'footprint';
  const units = object.metadata?.unit_count || 1;
  const styles = object.metadata?.body_styles || [1];
  const unitOptions = Array.from({length: units}, (_, index) => `<option value="${index + 1}">Unit ${index + 1}</option>`).join('');
  const styleOptions = styles.map(style => `<option value="${style}">Style ${style}</option>`).join('');
  const selector = isFootprint ? '' : `<div class="row"><label class="small">View <select id="unit-select" class="unit">${unitOptions}</select></label><label class="small">Body style <select id="style-select" class="unit">${styleOptions}</select></label></div>`;
  const table = isFootprint
    ? `<div class="table-wrap"><table><thead><tr><th>Pad</th><th>Type</th><th>Shape</th><th>At</th><th>Size</th><th>Layers</th><th>Drill</th></tr></thead><tbody>${(object.geometry.pads || []).map(formatPad).join('')}</tbody></table></div>`
    : `<div class="table-wrap"><table><thead><tr><th>Pin</th><th>Name</th><th>Type</th><th>At</th><th>Style</th></tr></thead><tbody>${(object.geometry.groups || []).flatMap(group => (group.pins || []).map(formatPin)).join('')}</tbody></table></div>`;
  return `<h2>${escapeHtml(object.id)}</h2>
    <div class="subtitle">${escapeHtml(object.metadata?.description || '')}</div>
    <div class="row muted small"><span>${isFootprint ? 'Footprint' : 'Symbol'}</span><span>Library ${escapeHtml(object.library)}</span><span>${isFootprint ? (object.metadata?.electrical_pad_count ?? object.geometry.pad_numbers?.length ?? 0) + ' pads' : (object.metadata?.pin_count ?? 0) + ' pins'}</span>${object.metadata?.footprint ? `<span>Footprint ${escapeHtml(object.metadata.footprint)}</span>` : ''}</div>
    <div class="actions">
      <button id="copy-id">Copy canonical ID</button>
      <button id="export-native">Export native definition</button>
      ${!isFootprint && object.metadata?.footprint ? '<button id="open-footprint">Open associated footprint</button>' : ''}
    </div>
    ${selector}
    <div id="preview" class="preview">Rendering...</div>
    <div id="preview-warnings" class="muted small"></div>
    ${table}`;
}

function renderPreview(object, unit, style, warningsNode) {
  try {
    const render = renderLibraryObject(object, {unit, style, showFields: true, showPadNumbers: true});
    $('#preview').innerHTML = render.svg;
    warningsNode.textContent = render.warnings?.length ? 'Preview warnings: ' + [...new Set(render.warnings)].join('; ') : '';
  } catch (error) {
    $('#preview').innerHTML = `<p class="error">Preview failed: ${escapeHtml(error.message)}</p>`;
  }
}

async function showObject(kind, id) {
  setStatus('Fetching and decompressing only the requested ' + (kind === 'footprint' ? 'footprint' : 'symbol') + ' library shard...');
  try {
    let object, symbolTexts = [];
    if (kind === 'footprint') {
      object = await state.catalog.footprint(id);
      symbolTexts = [object.native.text];
    } else {
      const resolved = await state.catalog.symbol(id);
      object = resolved.object;
      symbolTexts = resolved.chain.map(entry => entry.text);
    }
    state.current = {kind, id, object};
    const result = state.search.search(id, {kind, limit: 1})[0] || {kind, id, library: object.library, pin_count: object.metadata?.pin_count || 0};
    $('#detail').innerHTML = detailShell(object, result);
    const warnings = $('#preview-warnings');
    let unit = 1, style = 1;
    renderPreview(object, unit, style, warnings);
    const unitSelect = $('#unit-select');
    const styleSelect = $('#style-select');
    if (unitSelect) unitSelect.addEventListener('change', () => { unit = Number(unitSelect.value); renderPreview(object, unit, style, warnings); });
    if (styleSelect) styleSelect.addEventListener('change', () => { style = Number(styleSelect.value); renderPreview(object, unit, style, warnings); });
    $('#copy-id').addEventListener('click', async () => { await copyText(object.id); setStatus('Copied ' + object.id); });
    $('#export-native').addEventListener('click', () => { const file = nativeFile(object, symbolTexts); downloadText(file.name, file.text); });
    const open = $('#open-footprint');
    if (open) open.addEventListener('click', () => showObject('footprint', object.metadata.footprint));
    setStatus('Loaded ' + object.id + ' from its compressed library file');
  } catch (error) {
    $('#detail').innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
    setStatus('Retrieval failed', 'error');
  }
}

function selectComponent(kind, id) {
  showObject(kind, id);
}

async function main() {
  try {
    const latestUrl = new URL('catalog/latest.json', location.href);
    const latestResponse = await fetch(latestUrl, {cache: 'no-cache'});
    if (!latestResponse.ok) throw new Error('catalog/latest.json is unavailable');
    const latest = await latestResponse.json();
    const manifestUrl = new URL(latest.catalog, latestUrl);
    const source = createHttpSource(new URL('./', manifestUrl));
    const decompress = await createBrowserBrotli();
    const catalog = await openCompressedCatalog(source, {decompress});
    const searchPayload = await catalog.searchIndex();
    const search = createSearch(searchPayload);
    state.catalog = catalog;
    state.search = search;

    $('#catalog-version').textContent = `Catalog ${catalog.manifest.source_version} | ${catalog.manifest.counts.symbols.toLocaleString()} symbols | ${catalog.manifest.counts.footprints.toLocaleString()} footprints`;
    $('#footer-id').textContent = `package ${catalog.manifest.package_id.slice(0, 12)} | catalog ${catalog.manifest.catalog_id.slice(0, 12)}`;
    const fields = searchPayload.fields;
    const libraryIndex = fields.indexOf('library');
    const kindIndex = fields.indexOf('kind');
    const libraries = new Set();
    for (const row of searchPayload.records) if (row[kindIndex] === 'symbol') libraries.add(row[libraryIndex]);
    $('#library').insertAdjacentHTML('beforeend', [...libraries].sort().map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join(''));
    setStatus(`${search.rows.toLocaleString()} records loaded | ${(searchPayload.records.length).toLocaleString()} discovery rows`);

    const resetPage = () => { state.page = 0; renderResults(); };
    $('#search').addEventListener('input', event => {
      state.query = event.target.value;
      state.page = 0;
      clearTimeout(state.timer);
      state.timer = setTimeout(renderResults, 120);
    });
    for (const tab of document.querySelectorAll('.tab')) {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(item => { item.classList.remove('active'); item.setAttribute('aria-selected', 'false'); });
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');
        state.kind = tab.dataset.kind;
        state.library = '';
        $('#library').value = '';
        resetPage();
      });
    }
    $('#library').addEventListener('change', event => { state.library = event.target.value; resetPage(); });
    $('#min-pins').addEventListener('input', resetPage);
    $('#footprint').addEventListener('input', resetPage);
    $('#limit').addEventListener('change', event => { state.pageSize = Number(event.target.value) || 50; resetPage(); });
    renderResults();
  } catch (error) {
    setStatus('Catalog failed to load: ' + error.message, 'error');
    $('#detail').innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
}

main();
