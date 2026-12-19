'use strict';
/**
 * cameras.js - fixed speed cameras ahead, from the car's own GPS: the TCA element (HT HUD Max 0.7.16 / Pro 0.11.16).
 *
 * The cameras are OpenStreetMap's highway=speed_camera and enforcement points of the Netherlands and Belgium
 * (shared/cameras_data.js, made by kit/tools/make_speed_cameras.py; data (c) OpenStreetMap contributors, ODbL), with the
 * speed they check where it is mapped. Only fixed and red-light cameras: mobile checks are not open data. Camera warnings
 * are allowed in the Netherlands and Belgium; the data covers only those two countries, so nothing is shown elsewhere
 * (in Germany such warnings are not allowed).
 *
 * update(fix) gives the nearest camera the car drives towards, within RANGE metres (900 since HUD Max 0.7.30) and inside a narrow band along the
 * heading: { m: metres (to 10 m), limit: km/h or null (kept for later; the element shows the camera mark and the distance) }. It goes once passed. Never throws.
 */
const CELL = 0.01, RANGE = 900, MIN_M = 10, BAND_M = 25, MAX_ANGLE = 30;   // HUD Max 0.7.30: RANGE 900 m (was 600), the owner's wish

/** "lat,lon,limit;..." base-36, lat / lon as deltas in 1e-5 degrees (the first absolute), limit empty when not known */
function decode(data) {
    const pts = [];
    if (typeof data !== 'string' || !data) return pts;
    let la = 0, lo = 0;
    data.split(';').forEach((p) => {
        const q = p.split(',');
        if (q.length < 2) return;
        la += parseInt(q[0], 36); lo += parseInt(q[1], 36);
        const lim = q[2] ? parseInt(q[2], 36) : null;
        if (isFinite(la) && isFinite(lo)) pts.push([la / 1e5, lo / 1e5, isFinite(lim) ? lim : null]);
    });
    return pts;
}

function createCameras(data) {
    const pts = Array.isArray(data) ? data : decode(data);
    const grid = new Map();
    pts.forEach((p, i) => { const k = Math.floor(p[0] / CELL) + ':' + Math.floor(p[1] / CELL); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); });
    let last = null, lastAt = 0, lock = null;
    /** 0.7.67: once a camera is shown it stays (its metres count down) until the car has passed it or drives away from it; a bend or a lost heading no longer drops it */
    function locked(fix, now) {
        const p = pts[lock.i], ky = 111320, kx = 111320 * Math.cos(fix.lat * Math.PI / 180), dy = (p[0] - fix.lat) * ky, dx = (p[1] - fix.lon) * kx, dist = Math.hypot(dx, dy);
        let along = dist;
        if (isFinite(fix.heading)) { const h = fix.heading * Math.PI / 180; along = dx * Math.sin(h) + dy * Math.cos(h); }
        if (dist < lock.min) lock.min = dist;
        if ((along < -10 && dist < 60) || dist > lock.min + 40 || dist > RANGE + 150) { lock = null; return false; }
        last = { m: Math.max(10, Math.round(dist / 10) * 10), limit: p[2] }; lastAt = now;
        return true;
    }
    function update(fix, now) {
        try {
            if (!fix || !isFinite(fix.lat) || !isFinite(fix.lon)) return null;
            if (isFinite(fix.kmh) && fix.kmh < 3) return last && (lock || now - lastAt < 3000) && now - lastAt < 120000 ? last : null;   // standing: a shown camera stays
            if (lock && locked(fix, now)) return last;
            if (!isFinite(fix.heading)) return null;
            const ky = 111320, kx = 111320 * Math.cos(fix.lat * Math.PI / 180), h = fix.heading * Math.PI / 180, fx = Math.sin(h), fy = Math.cos(h);
            const c0 = Math.floor(fix.lat / CELL), c1 = Math.floor(fix.lon / CELL);
            let best = null;
            for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {   // 0.7.30: two cells each way (a cell is about 0.7 km east-west), so 900 m is always covered
                const list = grid.get((c0 + a) + ':' + (c1 + b));
                if (!list) continue;
                for (let j = 0; j < list.length; j++) {
                    const p = pts[list[j]], dy = (p[0] - fix.lat) * ky, dx = (p[1] - fix.lon) * kx;
                    const along = dx * fx + dy * fy, side = Math.abs(dx * fy - dy * fx);
                    if (along < MIN_M || along > RANGE || side > BAND_M) continue;
                    if (Math.atan2(side, along) * 180 / Math.PI > MAX_ANGLE) continue;
                    if (!best || along < best.along) best = { along, p, i: list[j] };
                }
            }
            last = best ? { m: Math.max(10, Math.round(best.along / 10) * 10), limit: best.p[2] } : null;
            if (best) lock = { i: best.i, min: best.along };
            lastAt = now;
            return last;
        } catch (e) { return null; }
    }
    return { update, count: () => pts.length };
}

/**
 * The TCA element in box b (picture pixels): the CAM box's look, an amber rounded box with a black camera mark and the
 * distance, centred in the box. Nothing when t is null.
 */
function drawTca(cv, t, b, colour, size, font) {
    if (!t) return;
    size = size || 24;
    const O = Object.assign({}, font || { font: 'bold', literal: true }, { align: 'left' });
    const amber = colour || '#FFD12E', ink = '#000000', dist = t.m + ' m';
    const tw = cv.textWidth(dist, size, O), w = 32 + tw + 16, cx = b.x + b.w / 2, y = b.y + b.h / 2, x0 = cx - w / 2;
    cv.roundRect(x0, y - 17, w, 34, 8, amber);
    cv.roundRect(x0 + 8, y - 6, 18, 13, 3, ink);           // the camera: body, lens, viewfinder
    cv.circle(x0 + 17, y + 0.5, 3.6, amber);
    cv.circle(x0 + 17, y + 0.5, 2, ink);
    cv.roundRect(x0 + 11, y - 10, 7, 5, 1.5, ink);
    cv.text(dist, x0 + 32, y + (size <= 20 ? 7 : 8), size, ink, O);
}

/** the default places, per look */
const BOX = { max: { x: 426, y: 121, w: 130, h: 34 }, pro: { x: 196, y: 109, w: 150, h: 34 } };

/**
 * HT HUD Max 0.7.26: OpenStreetMap's cameras with the extra ones (Lufop, Belgium) added; an extra camera within 60 m of one
 * already there is the same camera and is left out. Both as decode() gives them ([lat, lon, limit]); returns one list.
 */
function withExtra(base, extra, nearM) {
    const near = nearM || 60, out = base.slice(), grid = new Map(), C = 0.01;
    const key = (la, lo) => Math.floor(la / C) + ':' + Math.floor(lo / C);
    base.forEach((p) => { const k = key(p[0], p[1]); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(p); });
    let added = 0;
    (extra || []).forEach((p) => {
        const kx = 111320 * Math.cos(p[0] * Math.PI / 180), a0 = Math.floor(p[0] / C), b0 = Math.floor(p[1] / C);
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
            const l = grid.get((a0 + i) + ':' + (b0 + j));
            if (l && l.some((q) => Math.hypot((q[0] - p[0]) * 111320, (q[1] - p[1]) * kx) < near)) return;
        }
        out.push(p); added++;
    });
    out.added = added;
    return out;
}

module.exports = { createCameras, decode, drawTca, BOX, withExtra };
