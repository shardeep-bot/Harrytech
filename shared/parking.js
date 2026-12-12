'use strict';
/**
 * parking.js - the park distance sensors on the HUD, Tesla style (0.7.5 / 0.11.5).
 *
 * Reading: the 12 ultrasonic sensors from the parking unit (PMA, 0x2C), read-only UDS 22 reads, the DIDs as
 * alexp50's Parking & Clearance app reads them (20..249 = centimetres, anything else = nothing seen). The X5 answers one
 * byte per sensor (62 D6 4B 57 = 87 cm, 0.7.11 / 0.11.11), others two; sensors it lacks answer NRC 31 and are left out. Reversing: only the rear and side sensors, so the picture refreshes faster. Not yet seen on this car: the
 * Configurator's top line shows the raw values, so one test drive tells whether they arrive and are centimetres.
 *
 * Drawing: the owner's own top view of the car, and for the front and the rear one smooth line around the car. The
 * line bends in where something is close and stays out where it is far: grey where nothing is near, yellow from
 * 65 cm, through orange to red. Under 45 cm the nearest distance appears beyond the line ("33 cm"), at 25 cm or
 * less a red STOP. A side with nothing under 65 cm draws no line. It comes up when reverse is selected and goes when
 * the car passes 15 km/h (or P). A part of the picture: moved and zoomed in the Configurator. Never throws.
 */
const CarTop = require('./car_top');

const PMA = 0x2C;
const DIDS = {
    frontOuterLeft: 'D645', frontInnerLeft: 'D646', frontInnerRight: 'D648', frontOuterRight: 'D647',
    rearSideLeft: 'D64A', rearOuterLeft: 'D64B', rearInnerLeft: 'D64C', rearInnerRight: 'D64E', rearOuterRight: 'D64D', rearSideRight: 'D64F',
    sideLeft: 'D65C', sideRight: 'D65E',
};
const SHORT = { frontOuterLeft: 'FL', frontInnerLeft: 'FIL', frontInnerRight: 'FIR', frontOuterRight: 'FR', sideLeft: 'SL', sideRight: 'SR',
    rearSideLeft: 'RSL', rearOuterLeft: 'RL', rearInnerLeft: 'RIL', rearInnerRight: 'RIR', rearOuterRight: 'RR', rearSideRight: 'RSR' };
const REAR = ['rearInnerLeft', 'rearInnerRight', 'rearOuterLeft', 'rearOuterRight', 'rearSideLeft', 'rearSideRight', 'sideLeft', 'sideRight'];
const ALL = ['frontInnerLeft', 'frontInnerRight', 'frontOuterLeft', 'frontOuterRight', 'sideLeft', 'sideRight',
    'rearInnerLeft', 'rearInnerRight', 'rearOuterLeft', 'rearOuterRight', 'rearSideLeft', 'rearSideRight'];
const FRESH_MS = 4000;
const NONE = 255, FAR_CM = 95;          // a reading of nothing seen; where the eased line goes to when nothing is seen               // 0.7.12 / 0.11.12: a reading is kept 4 s (was 2.5), so the line no longer drops out between reads
const FRONT = ['frontInnerLeft', 'frontInnerRight', 'frontOuterLeft', 'frontOuterRight', 'sideLeft', 'sideRight'];
const SCAN_FROM = 0xD500, SCAN_TO = 0xD7FF;
const LIGHT_CM = 65, NUMBER_CM = 45, STOP_CM = 25;

const isN = (v) => typeof v === 'number' && isFinite(v);

function createParking(rd, log) {
    const st = { cm: {}, raw: {}, at: {}, bad: {}, hist: {}, disp: {}, dispAt: 0, i: { rear: 0, front: 0, all: 0 }, miss: 0, lastOk: 0, quietUntil: 0,
        // 0.7.9 / 0.11.9: the X5 refuses those DIDs (NRC 31): its own are looked for, read-only (UDS 22 only), D500..D7FF, once
        scan: { next: SCAN_FROM, hits: {}, order: [], i: 0, id: null, at: 0 } };
    const hx = (n) => n.toString(16).toUpperCase().padStart(4, '0');
    const bytesOf = (did) => { const r = rd.raws && rd.raws['44:' + did]; return r ? { b: r.bytes, ok: r.ok || (r.bytes && r.bytes.indexOf('62') === 0), t: r.t, why: r.why } : null; };
    /** one step of the search: the next few DIDs, or (search done) a fresh read of the ones that answered */
    async function scanStep(n) {
        const sc = st.scan;
        if (sc.id === null) {                                                     // which variant of the unit this is (22 F150)
            sc.id = '';
            try { await rd.read({ ecu: PMA, did: 'F150', bytes: 1, timeoutMs: 1200 }); const r = bytesOf('F150'); sc.id = r ? (r.b || r.why || '') : ''; } catch (e) { sc.id = '?'; }
        }
        for (let j = 0; j < n; j++) {
            if (sc.next <= SCAN_TO) {
                const did = hx(sc.next++);
                try { await rd.read({ ecu: PMA, did, bytes: 1, timeoutMs: 500 }); } catch (e) { /* refused */ }
                const r = bytesOf(did);
                if (r && r.b && /^62 /.test(r.b)) { sc.hits[did] = { b: r.b, first: r.b, t: Date.now(), changed: 0 }; sc.order.push(did); if (sc.order.length <= 40) log.info('parking search: ' + did + ' answers ' + r.b.slice(0, 60)); }
                if (sc.next > SCAN_TO) log.info('parking search done: ' + sc.order.length + ' DIDs answer on PMA 0x2C');
            } else if (sc.order.length) {
                const did = sc.order[sc.i++ % Math.min(sc.order.length, 48)];
                try { await rd.read({ ecu: PMA, did, bytes: 1, timeoutMs: 700 }); } catch (e) { /* kept */ }
                const r = bytesOf(did), h = sc.hits[did];
                if (r && r.b && /^62 /.test(r.b) && h) { if (r.b !== h.b) h.changed++; h.b = r.b; h.t = Date.now(); }
            } else return;
        }
    }
    /** read the next few sensors ('rear' while reversing, else 'all'); resolves true when one answered */
    async function poll(focus, n) {
        const now = Date.now();
        if (now < st.quietUntil) { await scanStep(n || 3); return false; }
        // 0.7.11 / 0.11.11: the sensors this car does not have (NRC 31 three times, e.g. no side sensors) are left out
        const list = (focus === 'rear' ? REAR : focus === 'front' ? FRONT : ALL).filter((k) => !(st.bad[k] >= 3)), key = focus === 'rear' || focus === 'front' ? focus : 'all';
        if (!list.length) return false;
        let got = false;
        for (let j = 0; j < Math.min(n || 3, list.length); j++) {
            const k = list[st.i[key]++ % list.length];
            try { await rd.read({ ecu: PMA, did: DIDS[k], bytes: 1, at: 0, factor: 1, offset: 0, min: 0, max: 255, timeoutMs: 600 }); } catch (e) { /* below */ }   // 0.7.12: replies come in well under 100 ms; a sensor that stays silent no longer holds up the others
            // 0.7.11 / 0.11.11: the X5 answers ONE byte per sensor (62 D6 4B 57 = 87 cm); a unit that answers two is read as two
            const r = bytesOf(DIDS[k]), data = r && r.b && /^62 /.test(r.b) && r.t >= now - 50 ? r.b.split(' ').slice(3).map((x) => parseInt(x, 16)).filter((x) => isN(x)) : null;
            const v = data && data.length ? (data.length >= 2 ? data[0] * 256 + data[1] : data[0]) : null;
            if (isN(v)) {
                if (!st.lastOk) log.info('parking: the parking unit answers (' + k + ' ' + r.b + ' = ' + v + ')');
                st.raw[k] = v; st.cm[k] = v >= 20 && v < 250 ? v : null; st.at[k] = Date.now();
                { const h = st.hist[k] || (st.hist[k] = []); h.push(v >= 20 && v < 250 ? v : NONE); if (h.length > 3) h.shift(); }
                st.lastOk = Date.now(); st.miss = 0; st.bad[k] = 0; got = true;   // 0.7.13: this line had slipped into the comment above in 0.7.12 (so every answer was counted as a miss)
            } else {
                if (r && r.b && /^7F 22 31/.test(r.b) && r.t >= now - 50) { st.bad[k] = (st.bad[k] || 0) + 1; if (st.bad[k] === 3) log.info('parking: ' + k + ' (' + DIDS[k] + ') not on this car (NRC 31), left out'); }
                if (++st.miss >= 24) {
                    if (st.miss === 24) log.info('parking: no answer from the parking unit (PMA 0x2C): ' + lastWhy() + ', trying again every 4 s');
                    st.quietUntil = Date.now() + 4000; break;
                }
            }
        }
        return got;
    }
    /** the fresh readings: name -> centimetres, or null where the sensor sees nothing (no key = no fresh reading) */
    /* 0.7.12 / 0.11.12: steady lines. Ultrasonic readings flicker (46, 253, 44, 47...) while the car stands still, so each sensor's
     * distance is the median of its last three readings (one stray reading, or one 'nothing seen', no longer moves the line), then
     * eased towards that over about half a second, and the drawn value only moves when it changed by 2 cm or more. */
    function values() {
        const now = Date.now(), o = {}, dt = Math.min(1000, now - (st.dispAt || now)), a = 1 - Math.exp(-dt / 350);
        st.dispAt = now;
        Object.keys(DIDS).forEach((k) => {
            if (!(st.at[k] && now - st.at[k] < FRESH_MS) || !st.hist[k] || !st.hist[k].length) { delete st.disp[k]; return; }
            const h = st.hist[k].slice().sort((x, y) => x - y), med = h[Math.floor((h.length - 1) / 2)];   // with two readings: the nearer one (safer)
            const last = st.hist[k][st.hist[k].length - 1], m = Math.min(med, last);   // getting nearer is followed at once (safer); moving away needs the median
            const target = m >= NONE ? FAR_CM : m, d0 = st.disp[k], ak = d0 && target < d0.v ? 1 - Math.exp(-dt / 120) : a;
            let d = d0 === undefined ? target : d0.v + (target - d0.v) * ak;
            if (Math.abs(target - d) < 0.5) d = target;
            const shown = d0 === undefined || Math.abs(d - d0.shown) >= 2 || (target >= FAR_CM && d >= LIGHT_CM) ? Math.round(d) : d0.shown;
            st.disp[k] = { v: d, shown };
            o[k] = shown >= FAR_CM - 1 || shown > LIGHT_CM + 25 ? null : shown;
        });
        return o;
    }
    /** the parking unit's last reply or refusal, word for word (DidReader keeps it), for the Configurator */
    const lastWhy = () => {
        try {
            const ks = Object.keys(rd.raws || {}).filter((k) => /^44:D6/.test(k)).sort((a, b) => rd.raws[b].t - rd.raws[a].t);
            if (!ks.length) return 'nothing asked yet';
            const r = rd.raws[ks[0]];
            return ks[0].slice(3) + ': ' + (r.bytes ? 'reply ' + r.bytes.slice(0, 24) : 'no reply') + (r.why ? ' (' + r.why + ')' : '');
        } catch (e) { return '?'; }
    };
    const alive = () => !!st.lastOk && Date.now() - st.lastOk < FRESH_MS;
    /** the nearest fresh distance, or null */
    function nearest() { const v = values(); let m = null; Object.keys(v).forEach((k) => { if (isN(v[k]) && (m === null || v[k] < m)) m = v[k]; }); return m; }
    /** one line for the Configurator: raw values as they arrive */
    function info() {
        if (!st.lastOk) return 'PARKING (PMA 0x2C): ' + (st.miss ? 'no answer yet (' + st.miss + ' tries) - last: ' + lastWhy() : 'not asked yet (select reverse)');
        const now = Date.now();
        return 'PARKING raw (cm?): ' + ALL.map((k) => SHORT[k] + ' ' + (st.at[k] ? st.raw[k] + (now - st.at[k] > FRESH_MS ? '*' : '') : '-')).join('  ') + '   (* = old)';
    }
    /** the search's progress and what answered: changing values first (they are the ones that may be distances) */
    function scanInfo() {
        const sc = st.scan;
        if (sc.next === SCAN_FROM && !sc.order.length) return ['not started (it starts in reverse when the usual DIDs are refused)'];
        const prog = sc.next <= SCAN_TO ? 'searching D500..D7FF, at ' + hx(sc.next) + ' (' + Math.round((sc.next - SCAN_FROM) / (SCAN_TO - SCAN_FROM + 1) * 100) + ' %)' : 'search done';
        const ord = sc.order.slice().sort((a, b) => sc.hits[b].changed - sc.hits[a].changed);
        const rows = [prog + '  ·  unit id (22 F150): ' + (sc.id || '-') + '  ·  ' + sc.order.length + ' DIDs answer' + (sc.order.length ? ', changing ones first (* = changed):' : '')];
        let line = '';
        ord.forEach((d) => { const h = sc.hits[d], it = d + (h.changed ? '*' : '') + ' ' + h.b.slice(9, 9 + 3 * 8).trim() + '   '; if (line.length + it.length > 170) { rows.push(line); line = ''; } line += it; });
        if (line) rows.push(line);
        return rows.slice(0, 7);
    }
    return { poll, values, alive, nearest, info, lastWhy, scanInfo };
}

/* ---------- the picture ---------- */
const CAR_W = 56, CAR_H = 104;                 // the car on the HUD, picture pixels
// each sensor's direction round the car, degrees clockwise from straight ahead
const CEN = { frontOuterLeft: -35, frontInnerLeft: -11, frontInnerRight: 11, frontOuterRight: 35, sideLeft: -68, sideRight: 68,
    rearSideRight: 112, rearOuterRight: 147, rearInnerRight: 169, rearInnerLeft: 191, rearOuterLeft: 213, rearSideLeft: 248 };
const ZONES = [
    { a0: -78, a1: 78, keys: ['sideLeft', 'frontOuterLeft', 'frontInnerLeft', 'frontInnerRight', 'frontOuterRight', 'sideRight'] },
    { a0: 102, a1: 258, keys: ['rearSideRight', 'rearOuterRight', 'rearInnerRight', 'rearInnerLeft', 'rearOuterLeft', 'rearSideLeft'] },
];
const FAR = 90;
const offOf = (d) => 4 + (Math.max(20, Math.min(d, FAR)) - 20) / 70 * 24;     // how far out the line sits for a distance
function colourOf(d) {
    if (d > LIGHT_CM) return [158, 163, 173, 115];
    const t = Math.max(0, Math.min(1, (LIGHT_CM - d) / 40));
    return [255, Math.round(214 - 158 * t), Math.round(26 + 15 * t), 255];
}

/** paint a box solid black (opaque): on the HUD black shows as nothing, and it covers what lies under it, BMW's own content included */
function blackOut(base, x0, y0, x1, y1) {
    if (x1 <= x0 || y1 <= y0) return;
    const d = base.d;
    for (let y = y0; y < y1; y++) for (let i = (y * base.w + x0) * 4, e = (y * base.w + x1) * 4; i < e; i += 4) { d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 255; }
}

let carCache = null;
/** the car mask resampled to the canvas' own pixels (area average), kept until the size changes */
function carPixels(w, h) {
    if (carCache && carCache.w === w && carCache.h === h) return carCache;
    const one = CarTop.get(false);
    if (w === one.w && h === one.h) { carCache = { w, h, a: one.a }; return carCache; }   // the HUD at zoom 1: the drawing as made for it
    const m = CarTop.get(true), a = new Uint8Array(w * h), fx = m.w / w, fy = m.h / h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx0 = x * fx, sx1 = (x + 1) * fx, sy0 = y * fy, sy1 = (y + 1) * fy;
        let s = 0, n = 0;
        for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy++) for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx++) {
            const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0), wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0), ww = wx * wy;
            s += m.a[Math.min(m.h - 1, sy) * m.w + Math.min(m.w - 1, sx)] * ww; n += ww;
        }
        a[y * w + x] = n ? Math.min(255, Math.round(s / n * (fx > 1.5 ? 1.4 : 1))) : 0;
    }
    carCache = { w, h, a };
    return carCache;
}

const PREVIEW_ID = 0x50524B31;          // 'PRK1': the car drawing as a picture for recorded screens
let previewReady = false;
/** the car drawing registered as a pixel picture (white lines on black), for the Configurator's preview; false where not possible */
function previewImage() {
    if (previewReady) return true;
    try {
        const rec = require('./kit/record'), m = CarTop.get(true), d = new Uint8Array(m.w * m.h * 4);
        for (let i = 0; i < m.w * m.h; i++) { const a = m.a[i]; d[i * 4] = a; d[i * 4 + 1] = a; d[i * 4 + 2] = a; d[i * 4 + 3] = 255; }
        rec.setImage(PREVIEW_ID, m.w, m.h, d);
        previewReady = true;
    } catch (e) { previewReady = false; }
    return previewReady;
}

/**
 * Draw the parking view on cv (a Canvas, or a ScaledCanvas in picture pixels) centred on (at.cx, at.cy), at.s its zoom
 * (1 = the car 56 x 104). park = { cm: values() }. The area under it is painted solid black first (not with at.noClear),
 * so nothing behind shows through, BMW's own HUD content included.
 */
function drawParking(cv, park, at) {
    try {
        const base = cv.canvas || cv, k = cv.k || 1, cx = at.cx, cy = at.cy, s = at.s || 1, cm = (park && park.cm) || {};
        const CW = CAR_W * s, CH = CAR_H * s;
        const ar = (th, off) => { const a = CW / 2 + off, b = CH / 2 + off, t = th * Math.PI / 180, dx = Math.sin(t), dy = -Math.cos(t), n = 3.2;
            const q = 1 / Math.pow(Math.pow(Math.abs(dx / a), n) + Math.pow(Math.abs(dy / b), n), 1 / n); return [cx + dx * q, cy + dy * q]; };
        const off = (d) => offOf(d) * s;
        if (!at.noClear && base.d) {           // the box under the view: solid black, so nothing behind shows through
            const bx0 = Math.max(0, Math.floor((cx - 72 * s) * k)), bx1 = Math.min(base.w, Math.ceil((cx + 72 * s) * k));
            const by0 = Math.max(0, Math.floor((cy - 76 * s) * k)), by1 = Math.min(base.h, Math.ceil((cy + 96 * s) * k));
            blackOut(base, bx0, by0, bx1, by1);
        }
        // the car
        const w = Math.round(CW * k), h = Math.round(CH * k), px = Math.round((cx - CW / 2) * k), py = Math.round((cy - CH / 2) * k);
        const white = [255, 255, 255, 255];
        if (typeof base._blend === 'function') {
            const car = carPixels(w, h);
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = car.a[y * w + x]; if (a) base._blend(px + x, py + y, white, a / 255); }
        } else if (typeof cv.image === 'function' && previewImage()) {
            cv.image(PREVIEW_ID, cx - CW / 2, cy - CH / 2, CW, CH);   // a recorded screen (the Configurator's preview): the same drawing as a picture
        }
        if (park && park.noData) cv.text('NO SENSOR DATA', cx, cy + CH / 2 + 22 * s, 13 * s, [158, 163, 173, 255], { align: 'center', font: 'bsc', literal: true });
        // a line for the front and for the rear, where something is under 65 cm
        ZONES.forEach((z) => {
            const vals = z.keys.map((key) => [CEN[key], isN(cm[key]) ? cm[key] : FAR]);
            const near = Math.min.apply(null, vals.map((p) => p[1]));
            if (near > LIGHT_CM) return;
            const dist = (th) => {
                if (th <= vals[0][0]) return vals[0][1];
                if (th >= vals[vals.length - 1][0]) return vals[vals.length - 1][1];
                for (let i = 1; i < vals.length; i++) if (th <= vals[i][0]) {
                    const u0 = (th - vals[i - 1][0]) / (vals[i][0] - vals[i - 1][0]), u = (1 - Math.cos(Math.PI * u0)) / 2;
                    return vals[i - 1][1] + (vals[i][1] - vals[i - 1][1]) * u;
                }
                return FAR;
            };
            const N = 96, pts = [];
            for (let i = 0; i <= N; i++) { const th = z.a0 + (z.a1 - z.a0) * i / N, d = dist(th), p = ar(th, off(d)); pts.push([p[0], p[1], d]); }
            for (let i = 0; i < N; i++) {
                const d = (pts[i][2] + pts[i + 1][2]) / 2, c = colourOf(d).slice(), fade = Math.min(1, i / 10, (N - 1 - i) / 10);
                c[3] = Math.round(c[3] * Math.max(0, fade));
                if (c[3] < 4) continue;
                cv.line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], (d > LIGHT_CM ? 1.3 : 2.6) * s, c);
            }
            if (near <= NUMBER_CM) {
                const mid = (z.a0 + z.a1) / 2, lp = ar(mid, off(near) + 21 * s), y = lp[1] + 8 * s, F = { font: 'bsc', literal: true };
                if (near <= STOP_CM) cv.text('STOP', lp[0], y, 24 * s, [255, 69, 56, 255], Object.assign({ align: 'center' }, F));
                else {
                    const n = String(Math.round(near)), wn = cv.textWidth(n, 24 * s, F), wu = cv.textWidth('cm', 15 * s, F), x0 = lp[0] - (wn + 2 * s + wu) / 2;
                    cv.text(n, x0, y, 24 * s, white, Object.assign({ align: 'left' }, F));
                    cv.text('cm', x0 + wn + 2 * s, y, 15 * s, white, Object.assign({ align: 'left' }, F));
                }
            }
        });
    } catch (e) { /* the HUD keeps drawing */ }
}
/**
 * Before the view is drawn: clear every part of the picture that sits mostly under it (a quarter of the part or more),
 * so no half gear or half dial is left beside the car. boxes = the picture's part boxes (Draw.partBoxes).
 */
function clearUnder(cv, boxes, at) {
    try {
        const base = cv.canvas || cv, k = cv.k || 1, s = at.s || 1;
        if (!base.d) return;
        const pb = { x: at.cx - 72 * s, y: at.cy - 80 * s, w: 144 * s, h: 176 * s };
        (boxes || []).forEach((b) => {
            if (b.id === 'parking' || b.id === 'nav' || !(b.w > 0 && b.h > 0)) return;
            const ix = Math.min(b.x + b.w, pb.x + pb.w) - Math.max(b.x, pb.x), iy = Math.min(b.y + b.h, pb.y + pb.h) - Math.max(b.y, pb.y);
            if (ix <= 0 || iy <= 0 || ix * iy < 0.25 * b.w * b.h) return;
            const x0 = Math.max(0, Math.floor(b.x * k)), x1 = Math.min(base.w, Math.ceil((b.x + b.w) * k));
            const y0 = Math.max(0, Math.floor(b.y * k)), y1 = Math.min(base.h, Math.ceil((b.y + b.h) * k));
            blackOut(base, x0, y0, x1, y1);
        });
    } catch (e) { /* kept */ }
}
/** a short key of what the view shows, so the HUD redraws only when it changes */
function parkKey(park) {
    if (!park) return '';
    const cm = park.cm || {};
    return 'P' + (park.noData ? 'n' : '') + ALL.map((k) => (isN(cm[k]) ? Math.round(cm[k] / 2) : '-')).join(',');
}

/** sample distances for the Configurator's preview */
const SAMPLE = { rearInnerRight: 33, rearOuterRight: 42, rearInnerLeft: 48, rearOuterLeft: 60 };
module.exports = { createParking, drawParking, clearUnder, parkKey, SAMPLE, LIGHT_CM, NUMBER_CM, STOP_CM };
