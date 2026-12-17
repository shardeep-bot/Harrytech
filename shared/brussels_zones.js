'use strict';
/**
 * brussels_zones.js - HUD Max 0.7.37: the Brussels-Capital Region's own average-speed sections ("contrôles trajets",
 * Brussels Mobility, layer bm_security:controletrajet), fetched by REFRESH MAP DATA and added to OpenStreetMap's zones.
 * 14 sections on 16 Dec 2026 (7 places, 30 or 50 km/h), none of them in OpenStreetMap. Each line is taken in the order it is
 * drawn; where both directions of a place are drawn the same way round, one is kept (the other would be the same zone).
 * Only sections with trajectstatus 1 (active). Output as avgzones_build.js: { n, l, c, len, p: [[lat, lon], ...] }.
 */
const WFS = 'https://data.mobility.brussels/geoserver/bm_security/wfs?service=WFS&version=2.0.0&request=GetFeature'
    + '&typeName=bm_security:controletrajet&outputFormat=application/json&srsName=EPSG:4326';

const dist = (a, b) => Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));

function toZones(geojson) {
    const out = [];
    for (const f of (geojson && geojson.features) || []) {
        const pr = f.properties || {}, g = f.geometry || {};
        if (String(pr.trajectstatus) !== '1') continue;
        const lines = g.type === 'MultiLineString' ? g.coordinates : g.type === 'LineString' ? [g.coordinates] : [];
        const p = [];
        for (const line of lines) for (const c of line) {
            const q = [Math.round(c[1] * 1e6) / 1e6, Math.round(c[0] * 1e6) / 1e6];
            if (!p.length || dist(p[p.length - 1], q) > 3) p.push(q);
        }
        if (p.length < 2) continue;
        let len = 0; for (let i = 1; i < p.length; i++) len += dist(p[i - 1], p[i]);
        if (len < 200) continue;
        const z = { n: 'Brussels: ' + (pr.description || 'section'), l: Number(pr.speed) > 0 ? Number(pr.speed) : 0, c: '', len: Math.round(len), p, src: 'brussels' };
        // the same place drawn twice the same way round: keep one
        if (out.some((o) => dist(o.p[0], p[0]) < 60 && dist(o.p[o.p.length - 1], p[p.length - 1]) < 60)) continue;
        out.push(z);
    }
    return out;
}

module.exports = { WFS, toZones };
