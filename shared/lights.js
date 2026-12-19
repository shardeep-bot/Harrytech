'use strict';
/**
 * lights.js - traffic lights ahead, from the car's own GPS (HT HUD Max 0.7.14 / Pro 0.11.14). No navigation needed.
 *
 * The lights are OpenStreetMap's highway=traffic_signals of the Netherlands and Belgium (shared/lights_data.js, made by
 * kit/tools/make_traffic_lights.py; data (c) OpenStreetMap contributors, ODbL). The signals of one junction (each approach is
 * mapped on its own) are joined into one point when they are within 40 m of each other.
 *
 * update(fix) looks for the nearest light the car drives towards: within RANGE metres, inside a narrow band along the car's
 * heading (a light off to the side of a parallel road is not ahead), and gives it as an alert for the CAM element:
 * { kind: 'light', raw: 'trafficLight', m: metres }. It goes as soon as the car has passed it. Never throws.
 */
const CELL = 0.01;                         // grid cell, degrees (about 1.1 km north-south, 0.7 km east-west here)
const RANGE = 400, MIN_M = 12, BAND_M = 22, MAX_ANGLE = 30;

/** data: a string of base-36 deltas "lat,lon;lat,lon;..." in 1e-5 degrees, the first absolute (see the maker) */
function decode(data) {
    const pts = [];
    if (typeof data !== 'string' || !data) return pts;
    let la = 0, lo = 0;
    data.split(';').forEach((p) => {
        const q = p.split(',');
        if (q.length !== 2) return;
        la += parseInt(q[0], 36); lo += parseInt(q[1], 36);
        if (isFinite(la) && isFinite(lo)) pts.push([la / 1e5, lo / 1e5]);
    });
    return pts;
}

function createLights(data) {
    const pts = Array.isArray(data) ? data : decode(data);
    const grid = new Map();
    const key = (la, lo) => Math.floor(la / CELL) + ':' + Math.floor(lo / CELL);
    pts.forEach((p, i) => { const k = key(p[0], p[1]); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); });
    let last = null, lastAt = 0;

    let lock = null;
    /** 0.7.67: the light being approached stays (metres counting down) until the car has passed it or drives away from it; then the next one is looked for */
    function locked(fix, now) {
        const p = pts[lock.i], ky = 111320, kx = 111320 * Math.cos(fix.lat * Math.PI / 180), dy = (p[0] - fix.lat) * ky, dx = (p[1] - fix.lon) * kx, dist = Math.hypot(dx, dy);
        let along = dist;
        if (isFinite(fix.heading)) { const h = fix.heading * Math.PI / 180; along = dx * Math.sin(h) + dy * Math.cos(h); }
        if (dist < lock.min) lock.min = dist;
        if ((along < -8 && dist < 45) || dist > lock.min + 30 || dist > RANGE + 100) { lock = null; return false; }
        last = { kind: 'light', raw: 'trafficLight', m: Math.round(dist), limit: null, i: lock.i }; lastAt = now;
        return true;
    }
    function update(fix, now) {
        try {
            if (!fix || !isFinite(fix.lat) || !isFinite(fix.lon)) return null;
            if (isFinite(fix.kmh) && fix.kmh < 3) return last && lock && now - lastAt < 120000 ? last : (last && now - lastAt < 3000 ? last : null);   // standing: keep what was shown
            if (lock && locked(fix, now)) return last;
            if (!isFinite(fix.heading)) return null;
            const ky = 111320, kx = 111320 * Math.cos(fix.lat * Math.PI / 180), h = fix.heading * Math.PI / 180;
            const fx = Math.sin(h), fy = Math.cos(h);
            const c0 = Math.floor(fix.lat / CELL), c1 = Math.floor(fix.lon / CELL);
            let best = null;
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
                const list = grid.get((c0 + a) + ':' + (c1 + b));
                if (!list) continue;
                for (let j = 0; j < list.length; j++) {
                    const p = pts[list[j]], dy = (p[0] - fix.lat) * ky, dx = (p[1] - fix.lon) * kx;
                    const along = dx * fx + dy * fy, side = Math.abs(dx * fy - dy * fx);
                    if (along < MIN_M || along > RANGE || side > BAND_M) continue;
                    if (Math.atan2(side, along) * 180 / Math.PI > MAX_ANGLE) continue;
                    if (!best || along < best.m) best = { m: along, i: list[j] };
                }
            }
            last = best ? { kind: 'light', raw: 'trafficLight', m: Math.round(best.m), limit: null, i: best.i } : null;
            if (best) lock = { i: best.i, min: best.m };
            lastAt = now;
            return last;
        } catch (e) { return null; }
    }
    return { update, count: () => pts.length };
}

module.exports = { createLights, decode };
