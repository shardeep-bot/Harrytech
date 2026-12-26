'use strict';
/**
 * A motorway exit's name from its number: phone maps over CarPlay send the car only "28". The exit with that number that
 * is about as far away as the turn, and ahead, is looked up in OpenStreetMap's list (shared/exits_data.js).
 * Many motorways have an exit 28, so a name is given only when one exit clearly fits; otherwise ''.
 */
const UNIT_M = { km: 1000, m: 1, mi: 1609.344, yd: 0.9144, ft: 0.3048 };
const NUMBER = /^\s*(\d{1,3}\s?[A-Za-z]?)\s*$/;

/** the exit number when the text is nothing but one, else '' */
function exitNumber(text) {
    const m = NUMBER.exec(String(text || ''));
    return m ? m[1].replace(/\s+/g, '').toUpperCase() : '';
}

/** metres from the car's own text ('0,5' km); null if it can't be read */
function metres(dist, unit) {
    const t = String(dist || '').trim(), v = parseFloat(/^\d{1,3}([, ]\d{3})+$/.test(t) ? t.replace(/[, ]/g, '') : t.replace(',', '.'));
    return isFinite(v) && UNIT_M[unit] ? v * UNIT_M[unit] : null;
}

function createExits(data) {
    const byRef = {};
    String(data || '').split('\n').forEach((line) => {
        const p = line.split('|');
        if (p.length < 4) return;
        (byRef[p[2]] = byRef[p[2]] || []).push({ lat: +p[0], lon: +p[1], name: p[3] });
    });
    let kept = null;                                    // { ref, m, name }: the answer for the turn on screen

    function look(ref, m, fix) {
        const k = 111320, c = Math.cos(fix.lat * Math.PI / 180), best = {};
        (byRef[ref] || []).forEach((x) => {
            const dx = (x.lon - fix.lon) * k * c, dy = (x.lat - fix.lat) * k, d = Math.hypot(dx, dy);
            if (d > m * 1.08 + 700 || d < m * 0.6 - 700) return;           // the road is never shorter than the straight line
            let off = 0;
            if (typeof fix.heading === 'number' && d > 500) {
                off = Math.abs(((Math.atan2(dx, dy) * 180 / Math.PI - fix.heading) % 360 + 540) % 360 - 180);
                if (off > 80) return;
            }
            const score = Math.abs(m * 0.95 - d) + off / 90 * m * 0.25;
            if (best[x.name] === undefined || score < best[x.name]) best[x.name] = score;
        });
        const names = Object.keys(best).sort((a, b) => best[a] - best[b]);
        if (!names.length) return '';
        if (names.length === 1) return names[0];
        const a = best[names[0]], b = best[names[1]];
        return a < b * 0.5 && b - a > 500 ? names[0] : '';
    }

    return {
        count: Object.keys(byRef).reduce((n, r) => n + byRef[r].length, 0),
        /** ref: from exitNumber(); dist, unit: the turn's, as shown; fix: { lat, lon, heading } or null */
        name(ref, dist, unit, fix) {
            const m = metres(dist, unit);
            if (!ref || m === null) return '';
            if (kept && (kept.ref !== ref || m > kept.m + 1500)) kept = null;       // another turn
            const found = fix ? look(ref, m, fix) : '';
            if (found) kept = { ref, m, name: found };
            else if (kept) kept.m = Math.min(kept.m, m);                            // close by the exit's point can fall behind
            return kept ? kept.name : '';
        },
    };
}

module.exports = { createExits, exitNumber, metres };
