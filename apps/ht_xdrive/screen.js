'use strict';
/**
 * HT xDrive screen: the X5 line drawing in the middle, the front axle's numbers on the left, the rear axle's on the right.
 * A blue ring on the front wheel and an orange one on the rear wheel show which axle is driving.
 * The picture is the owner's own line sketch (carsketch.js, made by kit/tools/make_carsketch.py).
 */
const zlib = require('zlib');
const { withAlpha } = require('./kit/canvas');
const G = require('./kit/gauges');
const SK = require('./carsketch');

const FRONT = '#46aaff', REAR = '#ff9640';
const LINE = [208, 218, 238, 255];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

let shape = null;
function load() {
    if (!shape) shape = JSON.parse(zlib.inflateSync(Buffer.from(SK.data, 'base64')).toString());
    return shape;
}

/** The car as vectors (sapphire paint as runs, the sketch's lines as strokes), cached as one layer per theme. */
function drawCarPicture(cv, t, x, y) {
    const L = G.layer('xdrive-car|' + t.name, SK.w, SK.h, (c) => {
        const d = load(), n = SK.h;
        d.spans.forEach(([row, x0, x1]) => {
            const g = 1 - row / n;                                                // a little lighter towards the roof
            c.fillRect(x0, row, x1 - x0, 1.02, [Math.round(15 + 17 * g), Math.round(20 + 22 * g), Math.round(36 + 40 * g), 255]);
        });
        d.paths.forEach((p) => {
            const pts = [];
            for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
            c.stroke(pts, 2.1, LINE);
        });
    }, 1);
    cv.blit(L, x, y);
}

/** Points of a wheel's rim ellipse, scaled by s about its centre. */
function ellipse(wh, ox, oy, s, n) {
    const a = wh.a * s, b = wh.b * s, r = wh.ang * Math.PI / 180, cr = Math.cos(r), sr = Math.sin(r), pts = [];
    for (let i = 0; i < (n || 72); i++) {
        const th = i / (n || 72) * 2 * Math.PI, ex = a * Math.cos(th), ey = b * Math.sin(th);
        pts.push([ox + wh.x + ex * cr - ey * sr, oy + wh.y + ex * sr + ey * cr]);
    }
    return pts;
}
function ring(cv, wh, ox, oy, color, level) {
    const edge = ellipse(wh, ox, oy, 1.05), glow = ellipse(wh, ox, oy, 1.17), core = ellipse(wh, ox, oy, 0.2, 24);
    cv.fill(edge, withAlpha(color, 0.14 + 0.16 * level));
    cv.stroke(glow.concat([glow[0]]), 1.5, withAlpha(color, 0.14 + 0.2 * level));
    cv.stroke(edge.concat([edge[0]]), 3, withAlpha(color, 0.6 + 0.4 * level));
    cv.fill(core, withAlpha(color, 0.5 + 0.5 * level));
}

function pair(cv, x, y, num, unit, sizeN, sizeU, colN, colU, right) {
    const wn = cv.textWidth(num, sizeN, { font: 'num', literal: true }), wu = unit ? cv.textWidth(unit, sizeU, { literal: true }) + sizeU * 0.3 : 0;
    const x0 = right ? x - wn - wu : x;
    cv.text(num, x0, y, sizeN, colN, { font: 'num', literal: true });
    if (unit) cv.text(unit, x0 + wn + sizeU * 0.3, y, sizeU, colU, { literal: true });
}

/**
 * o = { a (axle values now), P (peaks and averages), unit ('kW' | 'hp' | 'both'), since (Date), status, note, demo }
 */
function drawScreen(cv, t, o, W) {
    const { a, P } = o, KW_HP = 1.341;
    const dim = t.dim, txt = t.text, Y0 = 112;
    const power = (kw) => {
        if (!isNum(kw)) return '--';
        const k = Math.round(kw) + ' kW', h = Math.round(kw * KW_HP) + ' HP';
        return o.unit === 'hp' ? h : o.unit === 'both' ? k + ' · ' + h : k;
    };
    const nm = (v) => (isNum(v) && v > 0 ? Math.round(v) + ' Nm' : '--');
    const pct = (v) => (isNum(v) ? Math.round(v) : null);

    // the car and the rings
    const cx = Math.round((W - SK.w) / 2), cy = 100 + Math.round((412 - SK.h) / 2);
    drawCarPicture(cv, t, cx, cy);
    const rp = a.rearPct, fp = isNum(rp) ? 100 - rp : null;
    const rwd = /^RWD/.test(a.mode || '');
    const frontOn = !rwd && ((isNum(fp) && fp >= 3) || (isNum(a.frontNm) && a.frontNm > 8));
    const rearOn = (isNum(rp) && rp >= 3) || (isNum(a.rearNm) && a.rearNm > 8);
    if (frontOn) ring(cv, SK.wheels.front, cx, cy, FRONT, Math.max(0.3, Math.min(1, isNum(fp) ? fp / 70 : 0.5)));
    if (rearOn) ring(cv, SK.wheels.rear, cx, cy, REAR, Math.max(0.3, Math.min(1, isNum(rp) ? rp / 70 : 0.5)));

    // status
    const pad = (n) => (n < 10 ? '0' : '') + n;
    cv.text('drive since ' + pad(o.since.getHours()) + ':' + pad(o.since.getMinutes()), W / 2, 66, 20, dim, { align: 'center', literal: true });
    cv.text(o.status, W / 2, 92, 20, dim, { align: 'center', literal: true });
    if (o.note) cv.text(o.note, W / 2, 112, 15, dim, { align: 'center', literal: true });

    // the two columns, mirrored: same rows, same sizes
    const colW = 270;
    const column = (x, right, title, color, share, nmNow, kwNow, pk, av) => {
        const opt = (extra) => Object.assign({ align: right ? 'right' : 'left', literal: true }, extra);
        cv.text(title, x, Y0 + 22, 22, dim, opt({ font: 'bold', spacing: 2 }));
        if (isNum(share)) pair(cv, x, Y0 + 92, String(Math.round(share)), '%', 66, 30, color, color, right);
        else cv.text('--', x, Y0 + 92, 66, dim, opt({ font: 'num' }));
        if (isNum(nmNow)) pair(cv, x, Y0 + 140, String(Math.round(Math.max(0, nmNow))), 'Nm', 36, 22, txt, dim, right);
        else cv.text('--', x, Y0 + 140, 36, dim, opt({ font: 'num' }));
        cv.text(power(kwNow), x, Y0 + 176, 26, isNum(kwNow) ? color : dim, opt());
        cv.fillRect(right ? x - colW : x, Y0 + 200, colW, 1, withAlpha(t.tick, 0.5));
        cv.text('PEAK', x, Y0 + 232, 16, dim, opt({ font: 'bold', spacing: 1.5 }));
        cv.text(nm(pk.nm) + (isNum(pk.kw) && pk.kw > 0 ? ' · ' + power(pk.kw) : ''), x, Y0 + 260, 24, txt, opt());
        cv.text('AVERAGE THIS DRIVE', x, Y0 + 296, 16, dim, opt({ font: 'bold', spacing: 1.5 }));
        cv.text(nm(av.nm) + (isNum(av.kw) && av.kw > 0 ? ' · ' + power(av.kw) : ''), x, Y0 + 324, 24, txt, opt());
        cv.text(isNum(av.pct) ? 'avg split ' + Math.round(av.pct) + ' %' : 'avg split --', x, Y0 + 358, 22, isNum(av.pct) ? color : dim, opt());
    };
    const avg = (s, n) => (n > 0 ? s / n : null);
    column(40, false, 'FRONT AXLE', FRONT, fp, a.frontNm, a.frontKw, { nm: P.fNm, kw: P.fKw },
        { nm: avg(P.sFn, P.nFn), kw: avg(P.sFk, P.nFk), pct: P.nPct ? 100 - P.sPct / P.nPct : null });
    column(W - 40, true, 'REAR AXLE', REAR, rp, a.rearNm, a.rearKw, { nm: P.rNm, kw: P.rKw },
        { nm: avg(P.sRn, P.nRn), kw: avg(P.sRk, P.nRk), pct: P.nPct ? P.sPct / P.nPct : null });
    void pct;
}

module.exports = { drawScreen, FRONT, REAR };
