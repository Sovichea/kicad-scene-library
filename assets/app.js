import {openCompressedCatalog, createHttpSource} from './compressed-catalog.js';
import {createSearch} from './catalog-search.js';
import {renderLibraryObject} from './renderer.js';
import {createBrowserBrotli} from './decoder.js';

const $ = selector => document.querySelector(selector);
const state = {kind: 'symbol', query: '', library: '', minPins: 0, footprint: '', page: 0, pageSize: 50, catalog: null, search: null, current: null, timer: null, request: 0, libraries: new Map(), visible: [], selected: null};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
}

function setStatus(text, kind = '') {
  const node = $('#status');
  node.textContent = text;
  node.className = kind;
}

function copyText(value) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value).catch(() => fallbackCopy(value));
  return fallbackCopy(value);
}

function fallbackCopy(value) {
  const area = document.createElement('textarea');
  area.value = value;
  document.body.appendChild(area);
  area.select();
  try {
    if (!document.execCommand('copy')) throw new Error('Clipboard is unavailable');
    return Promise.resolve();
  } finally { area.remove(); }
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


const fmt = n => Number(n || 0).toLocaleString();
const selectedKey = (kind, id) => kind + ':' + id;
function resultHtml(r) {
  const active = state.selected === selectedKey(r.kind, r.id);
  return `<button class="result${active ? ' active' : ''}" data-id="${escapeHtml(r.id)}" data-kind="${escapeHtml(r.kind)}" aria-pressed="${active}">
    <span class="id">${escapeHtml(r.name || r.id.split(':').slice(1).join(':'))}</span>
    <span class="meta">${escapeHtml(r.library)} <span class="tag">${fmt(r.pin_count)} ${r.kind === 'footprint' ? 'pads' : 'pins'}</span>${state.kind ? '' : '<span class="tag">' + escapeHtml(r.kind) + '</span>'}</span>
    ${r.description ? '<span class="desc">' + escapeHtml(r.description) + '</span>' : ''}
  </button>`;
}
function currentFilters() {
  return {kind: state.kind, library: state.library, minPins: Math.max(0, Number($('#min-pins').value) || 0), maxPins: Math.max(0, Number($('#max-pins').value) || 0), footprint: state.kind === 'footprint' ? '' : $('#footprint').value.trim(), limit: state.pageSize, offset: state.page * state.pageSize};
}
function populateLibraries() {
  const names = state.kind ? state.libraries.get(state.kind) : new Set([...state.libraries.values()].flatMap(set => [...set]));
  $('#library').innerHTML = '<option value="">All libraries</option>' + [...(names || [])].sort((a,b)=>a.localeCompare(b)).map(name => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  $('#library').value = state.library;
}
function setKind(kind) {
  state.kind = kind;
  state.library = '';
  for (const tab of document.querySelectorAll('.tab')) {
    const active = tab.dataset.kind === kind;
    tab.classList.toggle('active', active); tab.setAttribute('aria-pressed', String(active));
  }
  $('#footprint-field').hidden = kind === 'footprint';
  if (kind === 'footprint') $('#footprint').value = '';
  populateLibraries();
}
function pagerHtml(p) {
  const pages = Math.max(1, Math.ceil(p.total / p.limit)), current = state.page + 1;
  return `<div class="pager"><button id="prev-page" ${current <= 1 ? 'disabled' : ''}>Previous</button><span class="muted">Page ${current} of ${fmt(pages)}<br>${p.total ? fmt(p.offset + 1) : '0'}–${fmt(p.offset + p.results.length)} of ${fmt(p.total)}</span><button id="next-page" ${current >= pages ? 'disabled' : ''}>Next</button></div>`;
}
function renderResults({scroll = true} = {}) {
  if (!state.search) return;
  const filters = currentFilters(), started = performance.now();
  let pageData = state.search.page(state.query, filters);
  if (!pageData.results.length && pageData.total && filters.offset > 0) {
    state.page = Math.max(0, Math.ceil(pageData.total / pageData.limit) - 1);
    pageData = state.search.page(state.query, currentFilters());
  }
  state.visible = pageData.results;
  const results = $('#results');
  results.innerHTML = state.visible.length ? state.visible.map(resultHtml).join('') : '<p class="empty">No matching components. Try a different term or clear the filters.</p>';
  results.setAttribute('aria-busy','false');
  if (scroll) results.scrollTop = 0;
  $('#pagination').innerHTML = pagerHtml(pageData);
  $('#result-count').textContent = fmt(pageData.total) + (pageData.total === 1 ? ' component' : ' components');
  $('#filter-count').textContent = [filters.minPins,filters.maxPins,filters.footprint].filter(Boolean).length ? '(' + [filters.minPins,filters.maxPins,filters.footprint].filter(Boolean).length + ')' : '';
  $('#prev-page').addEventListener('click', () => { state.page = Math.max(0,state.page-1); renderResults(); });
  $('#next-page').addEventListener('click', () => { state.page++; renderResults(); });
  setStatus(fmt(pageData.total) + ' results · ' + (performance.now()-started).toFixed(1) + ' ms · metadata only');
}
function refreshSelection() {
  for (const button of document.querySelectorAll('.result')) {
    const active = selectedKey(button.dataset.kind,button.dataset.id) === state.selected;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  }
}
function formatPin(p) {
  const alt = (p.alternates || []).map(a=>typeof a==='string'?a:a.name || '').filter(Boolean);
  return `<tr><td class="mono">${escapeHtml(p.number)}</td><td>${escapeHtml(p.name)}${alt.length ? '<details class="small muted"><summary>'+alt.length+' alternate functions</summary>'+escapeHtml(alt.join(', '))+'</details>' : ''}</td><td>${escapeHtml(p.electrical_type)}</td><td class="mono">${escapeHtml((p.at || []).join(', '))}</td><td>${escapeHtml(p.style)}</td></tr>`;
}
function formatPad(p) {
  return `<tr><td class="mono">${escapeHtml(p.number || '(mechanical)')}</td><td>${escapeHtml(p.type)}</td><td>${escapeHtml(p.shape)}</td><td class="mono">${escapeHtml((p.at || []).join(', '))}</td><td class="mono">${escapeHtml((p.size_mm || []).join(' × '))}</td><td>${escapeHtml((p.layers || []).join(', '))}</td><td class="mono">${escapeHtml(Array.isArray(p.drill)?p.drill.join(' '):p.drill || '')}</td></tr>`;
}
function matchingPins(object, unit, style) {
  return (object.geometry.groups || []).filter(g=>(g.unit===0 || g.unit===unit) && (g.style===0 || g.style===style)).flatMap(g=>g.pins || []);
}
function backButton() { return '<button class="control back-mobile" id="back-results">← Results</button>'; }
function bindBack() { $('#back-results')?.addEventListener('click',closeDetail); }
function closeDetail() { document.body.classList.remove('show-detail'); if (matchMedia('(max-width: 900px)').matches) { const active=$('.result.active'); if(active) active.focus({preventScroll:true}); else $('#search').focus({preventScroll:true}); } }
function setLink(kind,id) {
  const url=new URL(location.href);
  url.searchParams.set('kind',kind); url.searchParams.set('id',id);
  history.replaceState(null,'',url);
}
function detailShell(object) {
  const fp = object.kind === 'footprint', meta = object.metadata || {};
  const units = Math.max(1,Number(meta.unit_count)||1), styles = meta.body_styles?.length ? meta.body_styles : [1];
  const unitOptions=Array.from({length:units},(_,i)=>`<option value="${i+1}">Unit ${i+1}</option>`).join('');
  const styleOptions=styles.map(s=>`<option value="${s}">Style ${s}</option>`).join('');
  const count=fp ? meta.electrical_pad_count ?? object.geometry.pad_numbers?.length ?? 0 : meta.pin_count ?? 0;
  return `${backButton()}
    <div class="eyebrow">${fp?'Footprint':'Symbol'} / ${escapeHtml(object.library)}</div>
    <h2>${escapeHtml(object.name || object.id)}</h2>
    <div class="canonical mono">${escapeHtml(object.id)}</div>
    <div class="facts"><span>${fmt(count)} ${fp?'numbered pads':'pins'}</span>${!fp && units>1?'<span>'+units+' units</span>':''}${meta.extends?'<span>Derived symbol</span>':''}</div>
    ${meta.description?'<p class="subtitle">'+escapeHtml(meta.description)+'</p>':''}
    <div class="actions"><button id="export-native" class="control primary">Download ${fp?'.kicad_mod':'.kicad_sym'}</button><button id="copy-id" class="control">Copy ID</button><button id="copy-link" class="control">Copy link</button></div>
    ${!fp && meta.footprint ? `<div class="association"><strong>Associated footprint</strong><button class="text-button mono" id="open-footprint">${escapeHtml(meta.footprint)} →</button></div>`:''}
    <div class="preview-card">
      <div class="preview-toolbar">
        <div class="row">${fp?'<strong>Footprint preview</strong>':`<label class="small">Unit <select id="unit-select" class="unit">${unitOptions}</select></label><label class="small">Style <select id="style-select" class="unit">${styleOptions}</select></label>`}</div>
        <div class="row"><label class="small"><input id="show-fields" type="checkbox" checked> Fields</label><button class="control" id="zoom-out" aria-label="Zoom out">−</button><button class="control" id="zoom-fit">Fit</button><button class="control" id="zoom-in" aria-label="Zoom in">+</button><button class="control" id="save-svg">SVG</button></div>
      </div>
      <div id="preview" class="preview">Rendering…</div>
      <div id="preview-warnings" class="preview-warnings"></div>
    </div>
    <h3 id="table-title">${fp?'Pads':'Pins in selected view'}</h3>
    <div class="table-wrap"><table><thead><tr>${(fp?['Pad','Type','Shape','At (mm)','Size (mm)','Layers','Drill']:['Pin','Name','Type','At (mm, °)','Style']).map(t=>'<th scope="col">'+t+'</th>').join('')}</tr></thead><tbody id="pin-rows"></tbody></table></div>`;
}
async function showObject(kind,id) {
  if (!state.catalog) return;
  const ticket=++state.request;
  state.selected=selectedKey(kind,id);
  refreshSelection();
  document.body.classList.add('show-detail');
  $('#detail').innerHTML=backButton()+'<p class="empty" role="status">Loading '+escapeHtml(id)+'…</p>';
  $('#detail').scrollTop=0;
  bindBack();
  setStatus('Retrieving '+id+'…');
  try {
    let object, symbolTexts=[];
    if (kind==='footprint') object=await state.catalog.footprint(id);
    else { const resolved=await state.catalog.symbol(id); object=resolved.object; symbolTexts=resolved.chain.map(e=>e.text); }
    if (ticket!==state.request) return;
    state.current={kind,id,object}; setLink(kind,id);
    $('#detail').innerHTML=detailShell(object); bindBack();
    let zoom=100, svg='';
    const render=()=>{
      const unit=Number($('#unit-select')?.value || 1), style=Number($('#style-select')?.value || 1);
      try {
        const result=renderLibraryObject(object,{unit,style,showFields:$('#show-fields').checked,showPadNumbers:true});
        svg=result.svg; $('#preview').innerHTML=svg; $('#preview-warnings').textContent=result.warnings?.length?'Preview limitations: '+[...new Set(result.warnings)].join('; '):'';
        $('#save-svg').disabled=false;
      } catch(error) { svg=''; $('#preview').innerHTML='<p class="error">Preview failed: '+escapeHtml(error.message)+'</p>'; $('#preview-warnings').textContent=''; $('#save-svg').disabled=true; }
      const rows=kind==='footprint'?(object.geometry.pads || []):matchingPins(object,unit,style);
      $('#pin-rows').innerHTML=rows.map(kind==='footprint'?formatPad:formatPin).join('');
      $('#table-title').textContent=(kind==='footprint'?'Pads':'Pins in selected view')+' ('+fmt(rows.length)+')';
    };
    const setZoom=n=>{zoom=Math.max(100,Math.min(400,n)); $('#preview').style.setProperty('--zoom',zoom+'%'); $('#zoom-fit').textContent=zoom===100?'Fit':zoom+'%'; $('#zoom-out').disabled=zoom===100; $('#zoom-in').disabled=zoom===400;};
    render(); setZoom(100);
    for(const selector of ['#unit-select','#style-select','#show-fields']) $(selector)?.addEventListener('change',render);
    $('#zoom-out').addEventListener('click',()=>setZoom(zoom-50));
    $('#zoom-in').addEventListener('click',()=>setZoom(zoom+50));
    $('#zoom-fit').addEventListener('click',()=>{setZoom(100);$('#preview').scrollTop=0;$('#preview').scrollLeft=0;});
    $('#save-svg').addEventListener('click',()=>{if(svg)downloadText(object.id.replace(/[^A-Za-z0-9_.+-]+/g,'_')+'.svg',svg);});
    const copy=async(value,message)=>{try{await copyText(value);if(ticket===state.request)setStatus(message);}catch(e){if(ticket===state.request)setStatus('Copy failed: '+e.message,'error');}};
    $('#copy-id').addEventListener('click',()=>copy(object.id,'Copied '+object.id));
    $('#copy-link').addEventListener('click',()=>copy(location.href,'Copied component link'));
    $('#export-native').addEventListener('click',()=>{const file=nativeFile(object,symbolTexts);downloadText(file.name,file.text);});
    $('#open-footprint')?.addEventListener('click',()=>showObject('footprint',object.metadata.footprint));
    setStatus('Loaded '+id+' · verified library data');
    if(matchMedia('(max-width: 900px)').matches && document.body.classList.contains('show-detail')) $('#detail').scrollIntoView({block:'start'});
  } catch(error) {
    if(ticket!==state.request)return;
    $('#detail').innerHTML=backButton()+'<p class="empty error">'+escapeHtml(error.message)+'</p><button class="control" id="retry-component">Retry</button>';
    bindBack(); $('#retry-component').addEventListener('click',()=>showObject(kind,id));
    setStatus('Retrieval failed','error');
  }
}
function resetPage() { state.page=0; clearTimeout(state.timer); renderResults(); }
function queryInput() { if (matchMedia('(max-width: 900px)').matches) document.body.classList.remove('show-detail'); state.query=$('#search').value; state.page=0; clearTimeout(state.timer); state.timer=setTimeout(renderResults,100); }
function bindUI() {
  $('#search').addEventListener('input',queryInput);
  $('#search').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();clearTimeout(state.timer);renderResults();if(state.visible[0])showObject(state.visible[0].kind,state.visible[0].id);}});
  for(const tab of document.querySelectorAll('.tab')) tab.addEventListener('click',()=>{setKind(tab.dataset.kind);resetPage();});
  $('#library').addEventListener('change',e=>{state.library=e.target.value;resetPage();});
  for(const id of ['#min-pins','#max-pins','#footprint']) $(id).addEventListener('input',resetPage);
  $('#limit').addEventListener('change',e=>{state.pageSize=Number(e.target.value)||50;resetPage();});
  $('#clear-filters').addEventListener('click',()=>{state.library='';$('#library').value='';for(const id of ['#min-pins','#max-pins','#footprint'])$(id).value='';resetPage();});
  $('#results').addEventListener('click',e=>{const button=e.target.closest('.result');if(button)showObject(button.dataset.kind,button.dataset.id);});
  for(const button of document.querySelectorAll('[data-example]')) button.addEventListener('click',()=>{setKind(button.dataset.exampleKind);$('#search').value=button.dataset.example;state.query=button.dataset.example;resetPage();$('#search').focus();});
  document.addEventListener('keydown',e=>{if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)){e.preventDefault();$('#search').focus();}if(e.key==='Escape'&&document.body.classList.contains('show-detail'))closeDetail();});
}
async function main() {
  try {
    const latestUrl=new URL('catalog/latest.json',location.href);
    const response=await fetch(latestUrl,{cache:'no-cache'});
    if(!response.ok)throw new Error('Catalog entry point is unavailable');
    const latest=await response.json();
    const manifestUrl=new URL(latest.catalog,latestUrl);
    const catalog=await openCompressedCatalog(createHttpSource(new URL('./',manifestUrl)),{decompress:await createBrowserBrotli(),libraryCacheSize:4});
    if(catalog.manifest.catalog_id!==latest.catalog_id || catalog.manifest.package_id!==latest.package_id)throw new Error('Catalog version does not match the published manifest');
    const payload=await catalog.searchIndex();
    state.catalog=catalog;state.search=createSearch(payload);
    const counts=catalog.manifest.counts;
    $('#catalog-version').textContent='KiCad '+catalog.manifest.source_version.replace(/^kicad-/i,'').replace(/-installed$/,'')+' · '+fmt(counts.symbols)+' symbols · '+fmt(counts.footprints)+' footprints';
    $('#symbol-count').textContent=fmt(counts.symbols);
    $('#footprint-count').textContent=fmt(counts.footprints);
    $('#footer-id').textContent='Package '+catalog.manifest.package_id.slice(0,12);
    const k=payload.fields.indexOf('kind'),l=payload.fields.indexOf('library');
    for(const row of payload.records){if(!state.libraries.has(row[k]))state.libraries.set(row[k],new Set());state.libraries.get(row[k]).add(row[l]);}
    bindUI();
    const params=new URL(location.href).searchParams,kind=params.get('kind'),id=params.get('id');
    setKind(['symbol','footprint'].includes(kind)?kind:'symbol');
    if(id&&['symbol','footprint'].includes(kind)){state.query=id;$('#search').value=id;}
    else state.query=$('#search').value;
    renderResults();
    if(id&&['symbol','footprint'].includes(kind))showObject(kind,id);
  } catch(error) {
    setStatus('Catalog failed to load','error');
    $('#results').setAttribute('aria-busy','false');
    $('#results').innerHTML='<p class="empty error">'+escapeHtml(error.message)+'</p><button class="control" id="retry-index">Retry</button>';
    $('#retry-index').addEventListener('click',()=>location.reload());
  }
}
main();
