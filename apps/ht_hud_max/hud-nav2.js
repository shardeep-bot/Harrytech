'use strict';
/**
 * HT HUD Max, Max 2 / Max 3: the directions as a sign panel (like the road signs of Apple Maps): a green panel with the
 * arrow and the distance on top, the street (up to two lines) under them, and the lanes on a darker band at the bottom.
 * Same object as shared/hud_nav.js drawRich (nav.js's), same size (RW x RH), so it drops into the same layer.
 * Not drawn: an exit number or a road shield (I-97) - the car's data, as nav.js reads it, carries only the street or junction name.
 */
const N = require('./hud_nav');
const { withAlpha, mix } = require('./kit/canvas');

const RW = N.RW, RH = N.RH;
// black and white, like the ETA card (black is see-through on the glass); only the road markers carry colour (Europe: A red, N yellow, E green, S / M blue, B / D yellow)
const SHIELD = { A: ['#D3212D', '#FFFFFF'], N: ['#FFD100', '#000000'], E: ['#0A8F45', '#FFFFFF'], S: ['#1F5FBF', '#FFFFFF'], M: ['#1F5FBF', '#FFFFFF'], B: ['#FFD100', '#000000'], D: ['#FFD100', '#000000'] };
const CODE = /(?:^|[\s,;/(])([ANESMBD])\s?-?(\d{1,3})(?=$|[\s,;/)])/gi;
/** the road numbers in a street text (A2, N201, E35 ...) and the text without them */
function codesOf(t) {
    const codes = [];
    const rest = t.replace(CODE, (all, l, n) => { codes.push(l.toUpperCase() + n); return ' '; });
    return { codes: codes.slice(0, 3), rest: codes.length ? rest.replace(/[\s,;/-]+/g, ' ').trim() : t };
}
const B = { font: 'bsc', literal: true }, R = { font: 'bsc', literal: true };     // Barlow, as the rest of Max 2 / 3, at its baked sizes only (15, 24, 34)
const isNum = (x) => typeof x === 'number' && isFinite(x);

function drawSign(cv, m, opts) {
    cv.clear();
    if (!m) return null;
    const col = (opts && opts.color) || [255, 255, 255, 255];
    const dim = mix('#000000', col, 0.45), soft = withAlpha(col, 0.88);
    const unit = m.unit || '', hasL = !!(m.lanes && m.lanes.lanes && m.lanes.lanes.length);
    const H = hasL ? RH : 118;
    void H;                                             // no card behind it: on the glass a fill is haze over the road
    // arrow top left, the distance beside it
    N.drawArrow(cv, m, 38, 36, 0.78, col, dim);
    const x = 76;
    if (m.dist) {
        const dw = cv.text(String(m.dist), x, 46, 34, col, B);
        cv.text(unit, x + dw + 4, 46, 24, col, B);
    }
    // "then", the turn close behind this one
    const th = m.then || null;
    if (th) {
        const y = 68, tx = x + cv.text('then', x, y, 15, soft, R) + 6, gap = N.gapText(th.gap, unit, m.uk);
        N.drawArrow(cv, th, tx + 12, y - 6, 0.26, col, dim);
        if (gap) cv.text(gap, tx + 28, y, 15, soft, R);
    }
    // the street or junction name: road numbers as coloured markers, the rest bold beside them (one line); with no marker up to two lines
    const road = m.road ? N.foldText(m.road) : '';
    if (road) {
        const c = codesOf(road);
        if (c.codes.length) {
            let bx = 10;
            c.codes.forEach((code) => {
                const sh = SHIELD[code.charAt(0)] || SHIELD.N, tw = cv.textWidth(code, 15, B), w = Math.round(tw + 12);
                cv.roundRect(bx, 76, w, 22, 5, sh[0]);
                cv.text(code, bx + w / 2, 92, 15, sh[1], { font: 'bsc', literal: true, align: 'center' });
                bx += w + 5;
            });
            if (c.rest) { const t = N.wrap(cv, c.rest, 24, RW - bx - 6, B, 1)[0] || N.wrap(cv, c.rest, 15, RW - bx - 6, B, 1)[0]; if (t) cv.text(t, bx + 2, 95, cv.textWidth(t, 24, B) <= RW - bx - 6 ? 24 : 15, col, B); }
        } else {
            // one line at 24 when it fits, else up to two at 15
            const one = N.wrap(cv, road, 24, RW - 12, B, 1);
            if (one.length && one[0] === road) cv.text(road, 6, 96, 24, col, B);
            else N.wrap(cv, road, 15, RW - 12, B, 2).forEach((l, i) => cv.text(l, 6, 86 + i * 16, 15, col, B));
        }
    }
    // where the exit leads (the car's own towards / destination text, when it sends one), small under the road
    if (m.towards) { const t = N.wrap(cv, N.foldText(m.towards), 15, RW - 12, B, 1)[0]; if (t) cv.text(t, 6, hasL ? 108 : 112, 15, soft, R); }
    // the lanes on the band
    if (hasL) {
        const L = N.laneWindow(m.lanes), n = Math.min(L.lanes.length, 6), w = Math.min(32, (RW - 16) / n), k = Math.min(1.05, w / 22 * 1.05);
        const x0 = Math.round((RW - n * w) / 2), cy = 130, h = 28, y0 = cy - h / 2;
        for (let i = 0; i <= n; i++) {
            const mk = L.markers && L.markers[i], lx = x0 + i * w;
            if (mk === 'SOLID') cv.line(lx, y0, lx, y0 + h, 1.8, dim);
            else for (let j = 0; j < 3; j++) cv.line(lx, y0 + j * h / 3 + 2, lx, y0 + j * h / 3 + h / 6 + 2, 1.5, dim);
        }
        for (let i = 0; i < n; i++) N.drawLaneArrows(cv, L.lanes[i], x0 + (i + 0.5) * w, cy, k, col, dim);
    }
    return {};
}
function signKey(m, opts) { return m ? 's|' + N.navKey(m, opts) : ''; }

module.exports = { drawSign, signKey, RW, RH };
