'use strict';
/**
 * Average-speed zones (trajectcontroles) for the HUD (HT HUD Max 0.7.0 / Pro 0.11.0). Read-only, nothing leaves the car.
 *
 * The zones come from OpenStreetMap (relations type=enforcement, enforcement=average_speed in the Netherlands and Belgium,
 * data (c) OpenStreetMap contributors, ODbL), turned by kit/tools/make_avg_zones.py into avgzones.js:
 *   { n: name, l: limit km/h, c: 'maxspeed:conditional' or '', p: [[lat, lon], ...] from the start to the end along the road, len: m }
 *
 * tracker.update(fix, now) with fix = { lat, lon, heading, kmh } -> what the HUD card shows, or null:
 *   { state: 'ahead', limit, m }                       up to 1 km before a zone's start, driving towards it in its direction
 *   { state: 'in', limit, avg, maxRest, kmLeft, kmh }   limit 0: not mapped; then maxRest is undefined (not shown)   inside: the average so far, the highest speed for the rest that keeps the
 *                                                     average at the limit (null when already over), the km left
 *   { state: 'done', limit, avg }                      8 s after the end
 * A zone counts only when the car is on its line (within 35 m) and heading its way (within 40 degrees): the other direction and
 * parallel roads are separate zones or none.
 */

const ON_M = 35, OFF_M = 90, AHEAD_M = 1000, HEAD_DEG = 40, DONE_MS = 8000;

/** Local metres around a latitude. */
function projector(lat0) {
    const ky = 111320, kx = 111320 * Math.cos(lat0 * Math.PI / 180);
    return (p) => [p[1] * kx, p[0] * ky];
}

function angDiff(a, b) { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; }

/** The zone's limit now: maxspeed:conditional like '130 @ (19:00-06:00)' or '100 @ Mo-Fr 06:00-10:00,15:00-19:00'. */
function limitNow(z, date) {
    const c = String(z.c || '');
    if (!c || /"/.test(c)) return z.l;                               // situational ("bij grote verkeersdrukte"): the signs decide
    const d = date || new Date(), mins = d.getHours() * 60 + d.getMinutes(), dow = (d.getDay() + 6) % 7;   // Mo = 0
    const DAYS = { Mo: 0, Tu: 1, We: 2, Th: 3, Fr: 4, Sa: 5, Su: 6 };
    for (const part of c.split(';')) {
        const m = part.match(/^\s*(\d+)\s*@\s*\(?\s*(.*?)\)?\s*$/);
        if (!m) continue;
        let rule = m[2], dayOk = true;
        const dm = rule.match(/^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?\s+/);
        if (dm) {
            const a = DAYS[dm[1]], b = dm[2] ? DAYS[dm[2]] : a;
            dayOk = a <= b ? dow >= a && dow <= b : dow >= a || dow <= b;
            rule = rule.slice(dm[0].length);
        }
        if (!dayOk) continue;
        for (const r of rule.split(',')) {
            const t = r.trim().match(/^(\d\d):(\d\d)-(\d\d):(\d\d)$/);
            if (!t) continue;
            const a = Number(t[1]) * 60 + Number(t[2]), b = Number(t[3]) * 60 + Number(t[4]);
            if (a <= b ? mins >= a && mins < b : mins >= a || mins < b) return Number(m[1]);
        }
    }
    return z.l;
}

/** Where a point is on a zone's line: { off (m from the line), along (m from the start), bearing (deg of that piece) }. */
function onLine(z, pt) {
    const P = z._proj, q = P(pt);
    let best = null, run = 0;
    for (let i = 0; i < z._xy.length - 1; i++) {
        const a = z._xy[i], b = z._xy[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
        const t = L2 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2)) : 0;
        const off = Math.hypot(q[0] - (a[0] + t * dx), q[1] - (a[1] + t * dy));
        if (!best || off < best.off) best = { off, along: run + t * L, bearing: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, before: i === 0 && t === 0 };
        run += L;
    }
    return best;
}

function createTracker(zones) {
    const list = (zones || []).filter((z) => z && Array.isArray(z.p) && z.p.length >= 2 && z.l >= 0).map((z) => {
        const proj = projector(z.p[0][0]), xy = z.p.map(proj);
        let len = 0;
        for (let i = 0; i < xy.length - 1; i++) len += Math.hypot(xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]);
        return Object.assign({}, z, { _proj: proj, _xy: xy, _len: Math.max(len, z.len || 0), _lat: z.p.map((p) => p[0]), _lon: z.p.map((p) => p[1]) });
    });
    let cur = null;                         // { z, t0, along0, lastAlong, lastAt, offSince }
    let done = null;                        // { limit, avg, until }
    const near = (z, f, pad) => {           // a cheap box test first (pad in degrees)
        const la = z._lat, lo = z._lon;
        return f.lat >= Math.min(...la) - pad && f.lat <= Math.max(...la) + pad && f.lon >= Math.min(...lo) - pad * 1.6 && f.lon <= Math.max(...lo) + pad * 1.6;
    };
    return {
        count: () => list.length,
        current: () => (cur ? cur.z.n : null),
        update(f, now) {
            now = now || Date.now();
            if (!f) return cur ? view() : done && now < done.until ? { state: 'done', limit: done.limit, avg: done.avg } : null;
            const heading = typeof f.heading === 'number' ? f.heading : null;
            if (cur) {
                const w = onLine(cur.z, [f.lat, f.lon]);
                if (w.off > OFF_M) {
                    if (!cur.offSince) cur.offSince = now;
                    if (now - cur.offSince > 10000) cur = null;         // left the road: no result
                } else cur.offSince = 0;
                if (cur && now - cur.t0 < 60000 && cur.lastAlong - cur.along0 < 800) {
                    // early in a zone another one can start that the car is clearly closer to: where the A12's parallel lanes split
                    // from the main carriageway, both lines run together first, then the car follows only one
                    for (const z of list) {
                        if (z === cur.z || !near(z, f, 0.012)) continue;
                        const o = onLine(z, [f.lat, f.lon]);
                        if (o.off <= ON_M && o.off < w.off - 6 && !o.before && o.along < 150 && (heading === null || angDiff(heading, o.bearing) <= HEAD_DEG)) {
                            cur = { z, t0: now, along0: o.along, lastAlong: o.along, lastAt: now, offSince: 0, kmh: f.kmh };
                            return view(now);
                        }
                    }
                }
                if (cur) {
                    if (w.along > cur.lastAlong) { cur.lastAlong = w.along; cur.lastAt = now; }
                    cur.kmh = f.kmh;
                    if (cur.lastAlong >= cur.z._len - 25) {              // at the end
                        const t = (cur.lastAt - cur.t0) / 1000, avg = t > 0 ? (cur.lastAlong - cur.along0) / t * 3.6 : null;
                        done = { limit: limitNow(cur.z), avg, until: now + DONE_MS };
                        cur = null;
                        return { state: 'done', limit: done.limit, avg };
                    }
                    return view(now);
                }
            }
            // not in a zone: the start of one under the car (also right after the end of the last: the A2 has sections back to back), or ahead of it
            let ahead = null, enter = null;
            for (const z of list) {
                if (!near(z, f, 0.012)) continue;
                const w = onLine(z, [f.lat, f.lon]);
                const headOk = heading === null || angDiff(heading, w.bearing) <= HEAD_DEG;
                // the closest line wins: the A12 at De Meern has its parallel lanes (80) right beside the main carriageway (100)
                if (w.off <= ON_M && headOk && !w.before && w.along < 150) { if (!enter || w.off < enter.w.off) enter = { z, w }; continue; }
                if (heading === null) continue;
                // ahead: the start point in front of the car, within 1 km, and the zone running the car's way
                const q = z._proj([f.lat, f.lon]), s = z._xy[0], d = Math.hypot(s[0] - q[0], s[1] - q[1]);
                const toStart = (Math.atan2(s[0] - q[0], s[1] - q[1]) * 180 / Math.PI + 360) % 360;
                const first = (Math.atan2(z._xy[1][0] - s[0], z._xy[1][1] - s[1]) * 180 / Math.PI + 360) % 360;
                if (d <= AHEAD_M && d > 20 && angDiff(heading, toStart) <= 25 && angDiff(heading, first) <= HEAD_DEG && (!ahead || d < ahead.m)) ahead = { state: 'ahead', limit: limitNow(z), m: Math.round(d) };
            }
            if (enter) {
                cur = { z: enter.z, t0: now, along0: enter.w.along, lastAlong: enter.w.along, lastAt: now, offSince: 0, kmh: f.kmh };
                done = null;
                return view(now);
            }
            if (done && now < done.until) return { state: 'done', limit: done.limit, avg: done.avg };
            return ahead;
        },
    };
    function view(now) {
        const z = cur.z, limit = limitNow(z), t = ((now || Date.now()) - cur.t0) / 1000, run = cur.lastAlong - cur.along0;
        const avg = t >= 3 && run > 30 ? run / t * 3.6 : null;
        const left = Math.max(0, z._len - cur.lastAlong);
        // the time the whole zone may take at the limit, minus the time used: the rest must be covered in what is left
        // limit 0: not mapped (some Belgian zones): the average and the km left only
        const budget = limit > 0 ? (z._len - cur.along0) / (limit / 3.6) - t : 0;
        const maxRest = limit > 0 ? (budget > 1 ? Math.min(250, left / budget * 3.6) : null) : undefined;
        return { state: 'in', name: z.n, limit, avg, maxRest, kmLeft: left / 1000, kmh: cur.kmh };
    }
}

module.exports = { createTracker, limitNow, onLine };
