'use strict';
/**
 * avgzones_build.js - the average-speed zones built in the car (HT HUD Max 0.7.24), the same way kit/tools/make_avg_zones.py
 * builds shared/avgzones.js: each OpenStreetMap relation type=enforcement, enforcement=average_speed (Overpass "out body geom")
 * becomes one zone in one direction, the road from its 'from' node to its 'to' node along the member ways, or through its
 * 'device' nodes in order. { n: name, l: limit (0 = not mapped), c: maxspeed:conditional, len: m, p: [[lat, lon], ...] }.
 * Node 8 friendly. Data (c) OpenStreetMap contributors, ODbL.
 */
function dist(a, b) {
    const ky = 111320, kx = 111320 * Math.cos((a[0] + b[0]) / 2 * Math.PI / 180);
    return Math.hypot((a[0] - b[0]) * ky, (a[1] - b[1]) * kx);
}

/** the way geometries joined end to end, from the end nearest start (or, with start null, from a loose end) */
function chain(waysIn, start, info) {
    const ways = waysIn.filter((w) => w.length >= 2).map((w) => w.slice());
    if (!ways.length) return [];
    let fwd = 0, rev = 0;
    if (!start) {
        let found = null;
        for (let k = 0; k < ways.length && !found; k++) {
            for (const e of [0, ways[k].length - 1]) {
                const p = ways[k][e];
                const touches = ways.some((w, j) => j !== k && (dist(p, w[0]) < 30 || dist(p, w[w.length - 1]) < 30));
                if (!touches) { found = p; break; }
            }
        }
        start = found || ways[0][0];
    }
    const near = (w, p) => Math.min(dist(w[0], p), dist(w[w.length - 1], p));
    let i = 0;
    for (let k = 1; k < ways.length; k++) if (near(ways[k], start) < near(ways[i], start)) i = k;
    let w = ways.splice(i, 1)[0], path;
    if (dist(w[0], start) <= dist(w[w.length - 1], start)) { path = w; fwd++; } else { path = w.reverse(); rev++; }
    while (ways.length) {
        const end = path[path.length - 1];
        let j = 0;
        for (let k = 1; k < ways.length; k++) if (near(ways[k], end) < near(ways[j], end)) j = k;
        w = ways[j];
        const d0 = dist(w[0], end), d1 = dist(w[w.length - 1], end);
        if (Math.min(d0, d1) > 60) break;                  // not connected: a stray member
        ways.splice(j, 1);
        if (d0 <= d1) fwd++; else rev++;
        path = path.concat((d0 <= d1 ? w : w.slice().reverse()).slice(1));
    }
    if (info) { info.fwd = fwd; info.rev = rev; }
    return path;
}

function cut(path, a, b) {
    let ia = 0, ib = 0;
    for (let k = 1; k < path.length; k++) { if (dist(path[k], a) < dist(path[ia], a)) ia = k; if (dist(path[k], b) < dist(path[ib], b)) ib = k; }
    if (ia > ib) return null;
    return [a].concat(path.slice(ia + 1, ib), [b]);
}

function simplify(path, tol) {
    tol = tol || 6;
    if (path.length <= 2) return path;
    const out = [path[0]];
    for (let k = 1; k < path.length - 1; k++) {
        const a = out[out.length - 1], p = path[k], b = path[k + 1], ab = dist(a, b);
        if (ab < 1) continue;
        const ky = 111320, kx = 111320 * Math.cos(p[0] * Math.PI / 180);
        const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky, px = p[1] * kx, py = p[0] * ky;
        const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / ab;
        if (d > tol || dist(a, p) > 800) out.push(p);
    }
    out.push(path[path.length - 1]);
    return out;
}

const num = (v) => { const n = parseInt(String(v == null ? '' : v).split(';')[0].trim(), 10); return isFinite(n) ? n : null; };

/** Overpass JSON -> zones, sorted by name */
function buildZones(j) {
    const zones = [];
    (j.elements || []).forEach((r) => {
        if (r.type !== 'relation') return;
        const t = r.tags || {}, mem = r.members || [];
        const limit = num(t.maxspeed) || num(t.average_speed) || 0;
        const name = t.name || ('average speed ' + r.id);
        const nodes = (role) => mem.filter((m) => m.type === 'node' && m.role === role && isFinite(m.lat)).map((m) => [m.lat, m.lon]);
        let frm = nodes('from'), to = nodes('to');
        const dev = nodes('device');
        const ways = mem.filter((m) => m.type === 'way' && m.geometry).map((m) => m.geometry.map((g) => [g.lat, g.lon]));
        let path = null;
        if (!frm.length) {
            const info = {};
            let whole = ways.length ? chain(ways, null, info) : [];
            if (whole.length < 2) return;
            if ((info.rev || 0) > (info.fwd || 0)) whole = whole.reverse();
            if (dev.length >= 2) {
                const along = (p) => { let b = 0; for (let k = 1; k < whole.length; k++) if (dist(whole[k], p) < dist(whole[b], p)) b = k; return b; };
                const ds = dev.slice().sort((x, y) => along(x) - along(y));
                path = cut(whole, ds[0], ds[ds.length - 1]) || whole;
            } else path = whole;
            frm = [path[0]]; to = [path[path.length - 1]];
        }
        if (!to.length && !dev.length) return;
        const a = frm[0];
        let b = to.length ? to[to.length - 1] : null;
        if (!b) { b = dev[0]; dev.forEach((p) => { if (dist(p, a) > dist(b, a)) b = p; }); }
        if (!path && ways.length) {
            const whole = chain(ways, a);
            if (whole.length && dist(whole[0], a) < 300 && Math.min.apply(null, whole.map((p) => dist(p, b))) < 300) path = cut(whole, a, b);
        }
        if (!path) path = [a].concat(dev.filter((p) => p !== b).sort((x, y) => dist(x, a) - dist(y, a)), [b]);
        path = simplify(path);
        let len = 0;
        for (let k = 0; k + 1 < path.length; k++) len += dist(path[k], path[k + 1]);
        if (len < 200) return;
        zones.push({ n: name, l: limit, c: t['maxspeed:conditional'] || '', len: Math.round(len),
            p: path.map((p) => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6]) });
    });
    zones.sort((x, y) => (x.n < y.n ? -1 : x.n > y.n ? 1 : 0));
    return zones;
}

module.exports = { buildZones };
