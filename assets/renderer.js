const SCHEMA = 'kicad-scene-library-object/1';
const DEFAULT_LAYERS = ['F.Cu', 'F.SilkS', 'F.Fab', 'F.CrtYd', 'Edge.Cuts'];
const PALETTES = {
    light: { bg: '#ffffff', symbol: '#873c25', body: '#fff2cb', pin: '#315b46', text: '#243349', highlight: '#0076c8', copper: '#ba5d26', back: '#366ea5', silk: '#24715f', fab: '#65717e', courtyard: '#9665a8', mask: '#58a86c', paste: '#99a2aa', edge: '#9b7300', other: '#6f8190' },
    dark: { bg: '#17202b', symbol: '#f3b879', body: '#47382b', pin: '#87cda3', text: '#e4edf3', highlight: '#65c8ff', copper: '#f1a25e', back: '#71a7e1', silk: '#a0dbb5', fab: '#a4b1bf', courtyard: '#cc9ae8', mask: '#65af80', paste: '#bbc3cb', edge: '#e4d080', other: '#b0bcc6' }
};
const esc = (x) => String(x ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '\ufffd').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[s]));
const num = (v) => { if ((typeof v !== 'number' && typeof v !== 'string') || (typeof v === 'string' && !v.trim()))
    throw new Error('invalid numeric value'); const n = Number(v); if (!Number.isFinite(n) || Math.abs(n) > 1e7)
    throw new Error('nonfinite or excessive geometry'); return n; };
const f = (v) => String(Number(v.toFixed(5)));
const node = (n) => Array.isArray(n) && typeof n[0] === 'string';
const get = (n, k) => n?.find(x => node(x) && x[0] === k);
const val = (n, k, d = '') => get(n, k)?.[1] ?? d;
const flag = (n, k) => { const c = get(n, k); return !!c && !['no', 'false', '0'].includes(String(c[1])); };
const point = (v) => { if (!Array.isArray(v) || v.length < 2)
    throw new Error('missing coordinates'); return [num(v[0]), num(v[1])]; };
const xy = (n, k) => point(get(n, k)?.slice(1));
const rad = (a) => a * Math.PI / 180;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const rotate = (p, a) => [p[0] * Math.cos(rad(a)) - p[1] * Math.sin(rad(a)), p[0] * Math.sin(rad(a)) + p[1] * Math.cos(rad(a))];
const fmt = (p) => `${f(p[0])} ${f(p[1])}`;
const transform = (p, a) => (v) => add(p, rotate(v, a));
const identity = (p) => p;
const symbolPoint = (p) => [p[0], -p[1]];
const positive = (x) => { const n = num(x); if (n <= 0)
    throw new Error('nonpositive dimension'); return n; };
const layerColor = (l, p) => l === 'B.Cu' ? p.back : l.endsWith('.Cu') ? p.copper : l.endsWith('.SilkS') ? p.silk : l.endsWith('.Fab') ? p.fab : l.endsWith('.CrtYd') ? p.courtyard : l.endsWith('.Mask') ? p.mask : l.endsWith('.Paste') ? p.paste : l === 'Edge.Cuts' ? p.edge : p.other;
const matchesLayer = (pattern, l) => pattern === l || (pattern === '*.Cu' && l.endsWith('.Cu')) || (pattern === '*.Mask' && l.endsWith('.Mask')) || (pattern === '*.Paste' && l.endsWith('.Paste')) || (pattern === 'F&B.Cu' && ['F.Cu', 'B.Cu'].includes(l));
const wrappedAngle = (a) => ((a + 180) % 360 + 360) % 360 - 180;
class Drawing {
    palette;
    parts = [];
    warnings = new Set();
    minX = Infinity;
    minY = Infinity;
    maxX = -Infinity;
    maxY = -Infinity;
    constructor(palette) {
        this.palette = palette;
    }
    bound(points, margin = 0) { for (const [x, y] of points) {
        this.minX = Math.min(this.minX, x - margin);
        this.maxX = Math.max(this.maxX, x + margin);
        this.minY = Math.min(this.minY, y - margin);
        this.maxY = Math.max(this.maxY, y + margin);
    } }
    warn(s) { this.warnings.add(s); }
    guard(label, fn) { try {
        fn();
    }
    catch (e) {
        this.warn(`${label}: ${e instanceof Error ? e.message : 'invalid geometry'}`);
    } }
    group(attrs, fn) { this.parts.push(`<g ${attrs}>`); try {
        fn();
    }
    finally {
        this.parts.push('</g>');
    } }
    line(a, b, c, w) { this.bound([a, b], w / 2); this.parts.push(`<path d="M ${fmt(a)} L ${fmt(b)}" fill="none" stroke="${c}" stroke-width="${f(w)}"/>`); }
    poly(ps, c, w, fill = 'none', closed = false, dash = false) { if (ps.length < 2)
        throw new Error('too few points'); this.bound(ps, w / 2); this.parts.push(`<path d="M ${ps.map(fmt).join(' L ')}${closed ? ' Z' : ''}" fill="${fill}" stroke="${c}" stroke-width="${f(w)}"${dash ? ' stroke-dasharray="0.35 0.25"' : ''}/>`); }
    circle(p, r, c, w, fill = 'none') { r = positive(r); this.bound([[p[0] - r, p[1] - r], [p[0] + r, p[1] + r]], w / 2); this.parts.push(`<circle cx="${f(p[0])}" cy="${f(p[1])}" r="${f(r)}" fill="${fill}" stroke="${c}" stroke-width="${f(w)}"/>`); }
    rect(p, w, h, r, a, fill, stroke = 'none', sw = 0) { w = positive(w); h = positive(h); r = Math.max(0, Math.min(r, w / 2, h / 2)); const t = transform(p, a); this.bound([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(v => t(v)), sw / 2); this.parts.push(`<rect x="${f(-w / 2)}" y="${f(-h / 2)}" width="${f(w)}" height="${f(h)}" rx="${f(r)}" transform="translate(${fmt(p)}) rotate(${f(a)})" fill="${fill}" stroke="${stroke}" stroke-width="${f(sw)}"/>`); }
    arc(a, b, c, color, w, fill = 'none') {
        // Circle through the three native points in SVG screen coordinates.
        const [x, y] = a, [u, v] = add(b, mul(a, -1)), [s, t] = add(c, mul(a, -1));
        const d = 2 * (u * t - v * s);
        if (Math.abs(d) < 1e-10) {
            this.warn('degenerate arc rendered as polyline');
            this.poly([a, b, c], color, w);
            return;
        }
        const U = u * u + v * v, S = s * s + t * t;
        const center = [x + (t * U - v * S) / d, y + (u * S - s * U) / d];
        const r = Math.hypot(x - center[0], y - center[1]);
        if (!Number.isFinite(r) || r > 1e7)
            throw new Error('excessive arc radius');
        const angle = (p) => Math.atan2(p[1] - center[1], p[0] - center[0]);
        const norm = (q) => (q % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const aa = angle(a), bb = norm(angle(b) - aa), cc = norm(angle(c) - aa);
        const sweep = bb <= cc + 1e-9 ? 1 : 0;
        const span = sweep ? cc : 2 * Math.PI - cc;
        const includes = (q) => (sweep ? norm(q - aa) : norm(aa - q)) <= span + 1e-9;
        this.bound([a, b, c, ...[0, Math.PI / 2, Math.PI, 3 * Math.PI / 2].filter(includes).map(q => add(center, [r * Math.cos(q), r * Math.sin(q)]))], w / 2);
        this.parts.push(`<path d="M ${fmt(a)} A ${f(r)} ${f(r)} 0 ${span > Math.PI ? 1 : 0} ${sweep} ${fmt(c)}${fill === 'none' ? '' : ' Z'}" stroke="${color}" stroke-width="${f(w)}" fill="${fill}"/>`);
    }
    bezier(ps, color, w, fill = 'none') { if (ps.length < 4 || (ps.length - 1) % 3)
        throw new Error('invalid cubic curve'); this.bound(ps, w / 2); let d = `M ${fmt(ps[0])}`; for (let i = 1; i < ps.length; i += 3)
        d += ` C ${ps.slice(i, i + 3).map(fmt).join(' ')}`; this.parts.push(`<path d="${d}${fill === 'none' ? '' : ' Z'}" fill="${fill}" stroke="${color}" stroke-width="${f(w)}"/>`); }
    text(value, p, size, a, color, anchor = 'middle', vertical = 'middle', bold = false, italic = false) {
        const s = String(value ?? '');
        if (!s)
            return;
        size = positive(size);
        const lines = s.split(/\r?\n/);
        const longest = Math.max(...lines.map(l => Array.from(l).length));
        const width = Math.max(size * .65, longest * size * 1.05), height = lines.length * size * 1.25;
        const x = anchor === 'start' ? 0 : anchor === 'end' ? -width : -width / 2;
        const y = vertical === 'top' ? 0 : vertical === 'bottom' ? -height : -height / 2;
        const t = transform(p, a);
        this.bound([[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(v => t(v)), size * .25);
        const first = y + size * .85;
        this.parts.push(`<text transform="translate(${fmt(p)}) rotate(${f(a)})" text-anchor="${anchor}" font-family="Arial, sans-serif" font-size="${f(size)}" fill="${color}"${bold ? ' font-weight="bold"' : ''}${italic ? ' font-style="italic"' : ''}>${lines.map((l, i) => `<tspan x="0" y="${f(first + i * size * 1.25)}">${esc(l)}</tspan>`).join('')}</text>`);
    }
    finish(id, padding) { const b = this.minX === Infinity ? [-1, -1, 1, 1] : [this.minX, this.minY, this.maxX, this.maxY]; const pad = Math.max(0.05, padding); const bounds = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]; const vb = [bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]].map(f).join(' '); return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" role="img" aria-label="${esc(id)}" preserveAspectRatio="xMidYMid meet"><title>${esc(id)}</title><rect x="${f(bounds[0])}" y="${f(bounds[1])}" width="${f(bounds[2] - bounds[0])}" height="${f(bounds[3] - bounds[1])}" fill="${this.palette.bg}"/><g stroke-linecap="round" stroke-linejoin="round">${this.parts.join('')}</g></svg>`, warnings: [...this.warnings], bounds }; }
}
function graphic(d, n, t, color, body, defaultWidth, angleOffset = 0, hide = false) {
    const type = n[0].replace(/^(fp_|gr_)/, '');
    const stroke = get(n, 'stroke');
    const rawWidth = num(val(stroke, 'width', val(n, 'width', defaultWidth)));
    const w = rawWidth === 0 && stroke ? defaultWidth : Math.max(0, rawWidth);
    const fillNode = get(n, 'fill');
    const ft = String(val(fillNode, 'type', fillNode?.[1] ?? 'none'));
    const fill = ['yes', 'solid', 'outline'].includes(ft) ? color : ft === 'background' ? body : 'none';
    const pts = (key = 'pts') => { const p = get(n, key); return (p?.slice(1).filter(node).filter(q => q[0] === 'xy') ?? []).map(q => t(point(q.slice(1)))); };
    switch (type) {
        case 'line':
            d.line(t(xy(n, 'start')), t(xy(n, 'end')), color, w);
            break;
        case 'rectangle':
        case 'rect': {
            const a = xy(n, 'start'), b = xy(n, 'end');
            d.poly([a, [b[0], a[1]], b, [a[0], b[1]]].map(v => t(v)), color, w, fill, true);
            break;
        }
        case 'circle': {
            const c = xy(n, 'center');
            const r = get(n, 'radius') ? num(val(n, 'radius')) : Math.hypot(...add(xy(n, 'end'), mul(c, -1)));
            d.circle(t(c), r, color, w, fill);
            break;
        }
        case 'arc':
            if (!get(n, 'mid'))
                throw new Error('legacy arc encoding unsupported');
            d.arc(t(xy(n, 'start')), t(xy(n, 'mid')), t(xy(n, 'end')), color, w, fill);
            break;
        case 'polyline':
        case 'poly':
        case 'polygon':
            d.poly(pts(), color, w, fill, type !== 'polyline' || fill !== 'none');
            break;
        case 'curve':
        case 'bezier':
            d.bezier(pts(), color, w, fill);
            break;
        case 'text':
        case 'property':
            drawField(d, n, t, color, angleOffset, hide);
            break;
        case 'text_box':
            d.warn('text box layout approximated');
            if (get(n, 'start') && get(n, 'end')) {
                const a = xy(n, 'start'), b = xy(n, 'end');
                d.poly([a, [b[0], a[1]], b, [a[0], b[1]]].map(v => t(v)), color, w, fill, true);
                const size = num(get(get(get(n, 'effects'), 'font'), 'size')?.[1] ?? 1);
                d.text(n[1], t(mul(add(a, b), .5)), size, angleOffset, color);
            }
            else
                d.warn('text box missing bounds');
            break;
        case 'zone': {
            const poly = get(n, 'polygon');
            const rings = poly ? [poly] : [];
            for (const p of rings) {
                const ps = get(p, 'pts')?.slice(1).filter(node).filter(x => x[0] === 'xy').map(x => t(point(x.slice(1)))) ?? [];
                if (ps.length >= 3)
                    d.poly(ps, color, Math.max(w, .08), 'none', true, true);
            }
            if (!rings.length)
                d.warn('zone outline missing');
            d.warn('zone shown as outline only');
            break;
        }
        default: d.warn(`unsupported graphic: ${n[0]}`);
    }
    if (stroke && !['default', 'solid', ''].includes(String(val(stroke, 'type'))))
        d.warn('non-solid graphic stroke rendered solid');
}
function drawField(d, n, t, color, angleOffset, showHidden) {
    const e = get(n, 'effects'), font = get(e, 'font');
    if ((flag(n, 'hide') || flag(e, 'hide')) && !showHidden)
        return;
    const a = get(n, 'at');
    if (!a)
        return;
    const isProperty = n[0] === 'property';
    const isFp = n[0] === 'fp_text';
    const text = isProperty || isFp ? n[2] : n[1];
    const size = num(get(font, 'size')?.[2] ?? get(font, 'size')?.[1] ?? 1);
    const j = get(e, 'justify') ?? [];
    const anchor = j.includes('left') ? 'start' : j.includes('right') ? 'end' : 'middle';
    const vertical = j.includes('top') ? 'top' : j.includes('bottom') ? 'bottom' : 'middle';
    if (j.includes('mirror'))
        d.warn('mirrored text displayed unmirrored');
    d.text(text, t(point(a.slice(1))), size, -num(a[3] ?? 0) + angleOffset, color, anchor, vertical, flag(font, 'bold'), flag(font, 'italic'));
}
function drawSymbol(d, o, opts) {
    const g = o.geometry;
    const groups = g.groups;
    if (!Array.isArray(groups))
        throw new Error('missing symbol groups');
    const units = [...new Set(groups.map(x => x.unit).filter(x => x > 0))].sort((a, b) => a - b);
    const styles = [...new Set(groups.map(x => x.style).filter(x => x > 0))].sort((a, b) => a - b);
    const unit = opts.unit ?? units[0] ?? 1, style = opts.style ?? styles[0] ?? 1;
    if (!Number.isInteger(unit) || unit < 1 || !Number.isInteger(style) || style < 1 || (units.length && !units.includes(unit)) || (styles.length && !styles.includes(style)))
        throw new Error('unknown symbol unit or body style');
    const selected = groups.filter(x => (x.unit === 0 || x.unit === unit) && (x.style === 0 || x.style === style));
    if (!selected.length)
        throw new Error('symbol unit/style has no geometry');
    if (!selected.some(x => x.unit === unit) && units.length)
        d.warn('selected unit has only shared geometry');
    for (const group of selected)
        for (const n of group.graphics)
            d.guard(n[0], () => graphic(d, n, symbolPoint, d.palette.symbol, d.palette.body, .1524, 0, opts.showHidden));
    const attr = g.attributes ?? [];
    const names = get(attr, 'pin_names'), numbers = get(attr, 'pin_numbers');
    const offset = num(val(names, 'offset', .508));
    for (const group of selected)
        for (const pin of group.pins)
            d.guard(`pin ${pin.number}`, () => {
                if (pin.hidden && !opts.showHidden)
                    return;
                const p = symbolPoint(point(pin.at)), a = -num(pin.at[2] ?? 0), u = rotate([1, 0], a), v = rotate([0, 1], a), len = Math.max(0, num(pin.length_mm));
                const b = add(p, mul(u, len));
                const c = opts.highlight?.includes(pin.number) ? d.palette.highlight : d.palette.pin;
                const at = (x, y) => add(b, add(mul(u, x), mul(v, y)));
                const r = Math.min(.27, len / 2);
                const inverted = ['inverted', 'inverted_clock'].includes(pin.style);
                d.group(`data-pin="${esc(pin.number)}"`, () => {
                    d.line(p, inverted ? at(-2 * r, 0) : b, c, .1524);
                    if (inverted && r > 0)
                        d.circle(at(-r, 0), r, c, .12, d.palette.bg);
                    if (['clock', 'inverted_clock', 'clock_low', 'edge_clock_high'].includes(pin.style))
                        d.poly([at(0, -.38), at(.45, 0), at(0, .38)], c, .12);
                    if (['input_low', 'clock_low'].includes(pin.style))
                        d.poly([at(-.55, 0), at(0, .4), at(0, 0)], c, .12);
                    if (pin.style === 'output_low')
                        d.poly([at(-.55, -.4), at(0, 0), at(-.55, 0)], c, .12);
                    if (pin.style === 'non_logic') {
                        d.line(at(-.22, -.22), at(.22, .22), c, .12);
                        d.line(at(-.22, .22), at(.22, -.22), c, .12);
                    }
                    if (!['line', 'inverted', 'clock', 'inverted_clock', 'input_low', 'clock_low', 'output_low', 'edge_clock_high', 'non_logic'].includes(pin.style))
                        d.warn(`unsupported pin decoration: ${pin.style}`);
                    const textSize = (k) => num(get(get(get(get(pin.attributes, k), 'effects'), 'font'), 'size')?.[1] ?? .8);
                    const ang = wrappedAngle(a) > 90 || wrappedAngle(a) < -90 ? a + 180 : a;
                    const right = Math.cos(rad(a - ang)) > 0;
                    if (opts.showPinNames !== false && !flag(names, 'hide') && pin.name && pin.name !== '~' && textSize('name') > 0) {
                        if (offset > 0)
                            d.text(pin.name, at(offset, 0), textSize('name'), ang, d.palette.text, right ? 'start' : 'end');
                        else
                            d.text(pin.name, add(mul(add(p, b), .5), mul(v, .6)), textSize('name'), ang, d.palette.text);
                    }
                    if (opts.showPinNumbers !== false && !flag(numbers, 'hide') && pin.number && textSize('number') > 0)
                        d.text(pin.number, add(mul(add(p, b), .5), mul(v, -.5)), textSize('number'), ang, c);
                    if (pin.hidden)
                        d.warn('hidden pin displayed');
                });
            });
    if (opts.showFields !== false)
        for (const n of g.properties ?? [])
            if (['Reference', 'Value'].includes(String(n[1])))
                d.guard('symbol field', () => drawField(d, n, symbolPoint, d.palette.text, 0, !!opts.showHidden));
}
function drawPad(d, p, layer, opts) {
    const center = point(p.at), a = -num(p.at[2] ?? 0), t = transform(center, a), [w, h] = point(p.size_mm).map(positive);
    const color = opts.highlight?.includes(p.number) ? d.palette.highlight : layerColor(layer, d.palette);
    const opt = p.geometry_options ?? [];
    const rect = (r = 0) => d.rect(center, w, h, r, a, color);
    d.group(`data-pad="${esc(p.number)}" data-layer="${esc(layer)}"`, () => {
        switch (p.shape) {
            case 'rect':
                rect();
                break;
            case 'circle':
                d.circle(center, w / 2, color, 0, color);
                if (Math.abs(w - h) > 1e-6)
                    d.warn('circular pad has unequal size');
                break;
            case 'oval':
                rect(Math.min(w, h) / 2);
                break;
            case 'roundrect':
            case 'chamfered_rect': {
                const r = Math.min(w, h) * Math.max(0, Math.min(.5, num(val(opt, 'roundrect_rratio', 0))));
                const ch = get(opt, 'chamfer');
                const q = Math.min(w, h) * Math.max(0, Math.min(.5, num(val(opt, 'chamfer_ratio', 0))));
                if (ch && q > 0) {
                    const corners = [['top_left', -w / 2, -h / 2], ['top_right', w / 2, -h / 2], ['bottom_right', w / 2, h / 2], ['bottom_left', -w / 2, h / 2]];
                    const ps = [];
                    for (let i = 0; i < 4; i++) {
                        const [k, x, y] = corners[i];
                        const delta = ch.includes(k) ? q : 0;
                        const prev = corners[(i + 3) % 4], next = corners[(i + 1) % 4];
                        ps.push([x + Math.sign(prev[1] - x) * delta, y + Math.sign(prev[2] - y) * delta], [x + Math.sign(next[1] - x) * delta, y + Math.sign(next[2] - y) * delta]);
                    }
                    d.poly(ps.map(t), color, 0, color, true);
                    if (r > 0)
                        d.warn('mixed chamfer and roundrect corners approximated');
                }
                else
                    rect(r);
                break;
            }
            case 'trapezoid': {
                const delta = get(opt, 'rect_delta');
                const [dx, dy] = delta ? point(delta.slice(1)) : [0, 0];
                d.poly([[-w / 2 - dy / 2, -h / 2 + dx / 2], [w / 2 + dy / 2, -h / 2 - dx / 2], [w / 2 - dy / 2, h / 2 + dx / 2], [-w / 2 + dy / 2, h / 2 - dx / 2]].map(t), color, 0, color, true);
                d.warn('trapezoid preview requires native fidelity check');
                break;
            }
            case 'custom': {
                const anchor = String(val(get(opt, 'options'), 'anchor', 'rect'));
                if (anchor === 'circle')
                    d.circle(center, w / 2, color, 0, color);
                else
                    rect();
                const prim = get(opt, 'primitives');
                if (!prim)
                    d.warn('custom pad missing primitives');
                for (const n of prim?.slice(1).filter(node) ?? [])
                    d.guard('custom pad primitive', () => graphic(d, n, t, color, color, .1, a));
                break;
            }
            default:
                d.warn(`unsupported pad shape: ${p.shape}`);
                d.rect(center, w, h, 0, a, 'none', color, .08);
                break;
        }
        if (get(opt, 'padstack') || get(opt, 'padstack_mode'))
            d.warn('per-layer padstack overrides not rendered');
        if (layer.endsWith('.Mask') || layer.endsWith('.Paste'))
            if (['solder_mask_margin', 'solder_paste_margin', 'solder_paste_margin_ratio'].some(k => get(opt, k)))
                d.warn('mask/paste margins not applied');
    });
}
function drill(d, p) {
    const raw = p.drill;
    if (!Array.isArray(raw) || !raw.length)
        return;
    const oval = raw[0] === 'oval';
    const vals = raw.filter(v => !Array.isArray(v) && v !== 'oval');
    const w = positive(vals[0]), h = vals.length > 1 ? positive(vals[1]) : w;
    const a = -num(p.at[2] ?? 0);
    const off = get(raw, 'offset');
    const c = add(point(p.at), rotate(off ? point(off.slice(1)) : [0, 0], a));
    d.group(`data-drill="${esc(p.number)}"`, () => d.rect(c, w, h, Math.min(w, h) / 2, a, d.palette.bg, d.palette.fab, .035));
    if (!oval && Math.abs(w - h) > 1e-6)
        d.warn('unequal non-oval drill rendered as slot');
}
function drawFootprint(d, o, opts) {
    const g = o.geometry;
    if (!Array.isArray(g.pads) || !Array.isArray(g.graphics))
        throw new Error('missing footprint geometry');
    const layers = [...new Set(opts.layers ?? DEFAULT_LAYERS)];
    const nodes = g.graphics;
    const pads = g.pads;
    const rank = (l) => l.endsWith('.Mask') ? 0 : l.endsWith('.Paste') ? 1 : l.endsWith('.Cu') ? 2 : l.endsWith('.Fab') ? 3 : l.endsWith('.CrtYd') ? 4 : l.endsWith('.SilkS') ? 5 : 6;
    for (const l of [...layers].sort((a, b) => rank(a) - rank(b))) {
        const color = layerColor(l, d.palette);
        for (const p of pads)
            if (p.type !== 'np_thru_hole' && p.layers.some(x => matchesLayer(x, l)))
                d.guard(`pad ${p.number}`, () => drawPad(d, p, l, opts));
        for (const n of nodes) {
            if (n[0] === 'fp_text' && opts.showFields === false)
                continue;
            const nl = String(val(n, 'layer'));
            const ls = get(n, 'layers')?.slice(1) ?? [];
            if (nl !== l && !ls.some(x => typeof x === 'string' && matchesLayer(x, l)))
                continue;
            d.guard(n[0], () => d.group(`data-layer="${esc(l)}"`, () => graphic(d, n, identity, color, d.palette.bg, .12, 0, opts.showHidden)));
        }
        if (opts.showFields !== false)
            for (const n of g.properties ?? [])
                if (val(n, 'layer') === l)
                    d.guard('footprint field', () => drawField(d, n, identity, color, 0, !!opts.showHidden));
    }
    if (opts.showDrills !== false)
        for (const p of pads)
            d.guard(`drill ${p.number}`, () => drill(d, p));
    if (opts.showPadNumbers !== false)
        for (const p of pads)
            if (p.number && p.type !== 'np_thru_hole' && layers.some(l => l.endsWith('.Cu') && p.layers.some(x => matchesLayer(x, l))))
                d.guard('pad number', () => {
                    const [w, h] = point(p.size_mm);
                    const c = opts.highlight?.includes(p.number) ? d.palette.highlight : d.palette.text;
                    const size = Math.max(.12, Math.min(.7, Math.min(w, h) * .55, w / (Math.max(1, p.number.length) * .9)));
                    const a = wrappedAngle(-num(p.at[2] ?? 0));
                    d.text(p.number, point(p.at), size, a > 90 || a < -90 ? a + 180 : a, c);
                });
    for (const n of nodes)
        if (!get(n, 'layer') && !get(n, 'layers'))
            d.warn(`graphic without layer not rendered: ${n[0]}`);
}
/** No DOM, network, external fonts, native parsing or dependencies. */
export function renderLibraryObject(object, options = {}) {
    if (!object || object.schema !== SCHEMA || !['symbol', 'footprint'].includes(object.kind) || !object.geometry)
        throw new Error('unsupported library object schema');
    const palette = options.theme === 'dark' ? PALETTES.dark : PALETTES.light;
    const d = new Drawing(palette);
    if (object.kind === 'symbol')
        drawSymbol(d, object, options);
    else
        drawFootprint(d, object, options);
    if (d.minX === Infinity)
        d.warn('no visible geometry');
    return d.finish(object.id, num(options.padding ?? (object.kind === 'symbol' ? 1 : .6)));
}
