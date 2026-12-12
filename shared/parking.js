'use strict';
/**
 * parking.js - the park distance sensors on the HUD, Tesla style (0.7.5 / 0.11.5).
 *
 * Reading: the 12 ultrasonic sensors from the parking unit (PMA, 0x2C), read-only UDS 22 reads, the DIDs as
 * alexp50's Parking & Clearance app reads them (2 bytes, big-endian, 20..249 = centimetres, anything else = nothing
 * seen). Reversing: only the rear and side sensors, so the picture refreshes faster. Not yet seen on this car: the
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
const FRESH_MS = 2500;
const LIGHT_CM = 65, NUMBER_CM = 45, STOP_CM = 25;

const isN = (v) => typeof v === 'number' && isFinite(v);

function createParking(rd, log) {
    const st = { cm: {}, raw: {}, at: {}, i: { rear: 0, all: 0 }, miss: 0, lastOk: 0, quietUntil: 0 };
    /** read the next few sensors ('rear' while reversing, else 'all'); resolves true when one answered */
    async function poll(focus, n) {
        const now = Date.now();
        if (now < st.quietUntil) return false;
        const list = focus === 'rear' ? REAR : ALL, key = focus === 'rear' ? 'rear' : 'all';
        let got = false;
        for (let j = 0; j < (n || 3); j++) {
            const k = list[st.i[key]++ % list.length];
            let v = null;
            try { v = await rd.read({ ecu: PMA, did: DIDS[k], bytes: 2, at: 0, factor: 1, offset: 0, min: 0, max: 65535, timeoutMs: 700 }); } catch (e) { v = null; }
            if (isN(v)) {
                if (!st.lastOk) log.info('parking: the parking unit answers (' + k + ' raw ' + v + ')');
                st.raw[k] = v; st.cm[k] = v >= 20 && v < 250 ? v : null; st.at[k] = Date.now(); st.lastOk = Date.now(); st.miss = 0; got = true;
            } else if (++st.miss >= 24) {
                if (st.miss === 24) log.info('parking: no answer from the parking unit (PMA 0x2C), trying again every 15 s');
                st.quietUntil = Date.now() + 15000; break;
            }
        }
        return got;
    }
    /** the fresh readings: name -> centimetres, or null where the sensor sees nothing (no key = no fresh reading) */
    function values() {
        const now = Date.now(), o = {};
        Object.keys(DIDS).forEach((k) => { if (st.at[k] && now - st.at[k] < FRESH_MS) o[k] = st.cm[k]; });
        return o;
    }
    const alive = () => !!st.lastOk && Date.now() - st.lastOk < FRESH_MS;
    /** the nearest fresh distance, or null */
    function nearest() { const v = values(); let m = null; Object.keys(v).forEach((k) => { if (isN(v[k]) && (m === null || v[k] < m)) m = v[k]; }); return m; }
    /** one line for the Configurator: raw values as they arrive */
    function info() {
        if (!st.lastOk) return 'PARKING (PMA 0x2C): ' + (st.miss ? 'no answer yet (' + st.miss + ' tries)' : 'not asked yet (reverse, or slow with something close)');
        const now = Date.now();
        return 'PARKING raw (cm?): ' + ALL.map((k) => SHORT[k] + ' ' + (st.at[k] ? st.raw[k] + (now - st.at[k] > FRESH_MS ? '*' : '') : '-')).join('  ') + '   (* = old)';
    }
    return { poll, values, alive, nearest, info };
}

/* ---------- the picture ---------- */
const CAR_W = 46, CAR_H = 86;                 // the car on the HUD, picture pixels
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

let carCache = null;
/** the car mask resampled to the canvas' own pixels (area average), kept until the size changes */
function carPixels(w, h) {
    if (carCache && carCache.w === w && carCache.h === h) return carCache;
    const m = CarTop.get(), a = new Uint8Array(w * h), fx = m.w / w, fy = m.h / h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx0 = x * fx, sx1 = (x + 1) * fx, sy0 = y * fy, sy1 = (y + 1) * fy;
        let s = 0, n = 0;
        for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy++) for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx++) {
            const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0), wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0), ww = wx * wy;
            s += m.a[Math.min(m.h - 1, sy) * m.w + Math.min(m.w - 1, sx)] * ww; n += ww;
        }
        a[y * w + x] = n ? Math.min(255, Math.round(s / n * 1.25)) : 0;
    }
    carCache = { w, h, a };
    return carCache;
}

/**
 * Draw the parking view on cv (a Canvas, or a ScaledCanvas in picture pixels) centred on (at.cx, at.cy), at.s its zoom
 * (1 = the car 46 x 86). park = { cm: values() }. The area under it is cleared first (not with at.noClear), so nothing
 * else shows through.
 */
function drawParking(cv, park, at) {
    try {
        const base = cv.canvas || cv, k = cv.k || 1, cx = at.cx, cy = at.cy, s = at.s || 1, cm = (park && park.cm) || {};
        const CW = CAR_W * s, CH = CAR_H * s;
        const ar = (th, off) => { const a = CW / 2 + off, b = CH / 2 + off, t = th * Math.PI / 180, dx = Math.sin(t), dy = -Math.cos(t), n = 3.2;
            const q = 1 / Math.pow(Math.pow(Math.abs(dx / a), n) + Math.pow(Math.abs(dy / b), n), 1 / n); return [cx + dx * q, cy + dy * q]; };
        const off = (d) => offOf(d) * s;
        if (!at.noClear && base.d) {           // clear the box under the view (transparent on the HUD)
            const bx0 = Math.max(0, Math.floor((cx - 66 * s) * k)), bx1 = Math.min(base.w, Math.ceil((cx + 66 * s) * k));
            const by0 = Math.max(0, Math.floor((cy - 74 * s) * k)), by1 = Math.min(base.h, Math.ceil((cy + 86 * s) * k));
            for (let y = by0; y < by1; y++) if (bx1 > bx0) base.d.fill(0, (y * base.w + bx0) * 4, (y * base.w + bx1) * 4);
        }
        // the car
        const w = Math.round(CW * k), h = Math.round(CH * k), px = Math.round((cx - CW / 2) * k), py = Math.round((cy - CH / 2) * k);
        const white = [255, 255, 255, 255];
        if (typeof base._blend === 'function') {
            const car = carPixels(w, h);
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = car.a[y * w + x]; if (a) base._blend(px + x, py + y, white, a / 255); }
        } else {                     // a recorded screen (the Configurator's preview) has no pixels: an outline of the car, only to place it
            const x0 = cx - CW / 2, y0 = cy - CH / 2;
            cv.strokeRoundRect(x0, y0, CW, CH, 12 * s, 1.6 * s, white);
            cv.strokeRoundRect(x0 + 6 * s, y0 + 20 * s, CW - 12 * s, CH - 38 * s, 6 * s, 1.2 * s, white);
            cv.line(x0 + 6 * s, y0 + 30 * s, x0 + CW - 6 * s, y0 + 30 * s, 1.2 * s, white);
        }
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
        const pb = { x: at.cx - 66 * s, y: at.cy - 74 * s, w: 132 * s, h: 160 * s };
        (boxes || []).forEach((b) => {
            if (b.id === 'parking' || b.id === 'nav' || !(b.w > 0 && b.h > 0)) return;
            const ix = Math.min(b.x + b.w, pb.x + pb.w) - Math.max(b.x, pb.x), iy = Math.min(b.y + b.h, pb.y + pb.h) - Math.max(b.y, pb.y);
            if (ix <= 0 || iy <= 0 || ix * iy < 0.25 * b.w * b.h) return;
            const x0 = Math.max(0, Math.floor(b.x * k)), x1 = Math.min(base.w, Math.ceil((b.x + b.w) * k));
            const y0 = Math.max(0, Math.floor(b.y * k)), y1 = Math.min(base.h, Math.ceil((b.y + b.h) * k));
            for (let y = y0; y < y1; y++) if (x1 > x0) base.d.fill(0, (y * base.w + x0) * 4, (y * base.w + x1) * 4);
        });
    } catch (e) { /* kept */ }
}
/** a short key of what the view shows, so the HUD redraws only when it changes */
function parkKey(park) {
    if (!park) return '';
    const cm = park.cm || {};
    return 'P' + ALL.map((k) => (isN(cm[k]) ? Math.round(cm[k] / 2) : '-')).join(',');
}

/** sample distances for the Configurator's preview */
const SAMPLE = { rearInnerRight: 33, rearOuterRight: 42, rearInnerLeft: 48, rearOuterLeft: 60 };
module.exports = { createParking, drawParking, clearUnder, parkKey, SAMPLE, LIGHT_CM, NUMBER_CM, STOP_CM };
