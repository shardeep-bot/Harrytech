'use strict';
/**
 * HT HUD Max, Max 2 / Max 3: the directions as a sign panel (like the road signs of Apple Maps): a green panel with the
 * arrow and the distance on top, the street (up to two lines) under them, and the lanes on a darker band at the bottom.
 * Same object as shared/hud_nav.js drawRich (nav.js's), same size (RW x RH), so it drops into the same layer.
 * An exit number on its own (phone maps) is drawn as the maps draw it, a blue-green box with an arrow, then the exit's name.
 */
const N = require('./hud_nav');
const { withAlpha, mix } = require('./kit/canvas');

const RW = N.RW, RH = N.RH;
// black and white, like the ETA card (black is see-through on the glass); only the road markers carry colour (Europe: A red, N yellow, E green, S / M blue, B / D yellow)
const SHIELD = { A: ['#D3212D', '#FFFFFF'], N: ['#FFD100', '#000000'], E: ['#0A8F45', '#FFFFFF'], S: ['#1F5FBF', '#FFFFFF'], M: ['#1F5FBF', '#FFFFFF'], B: ['#FFD100', '#000000'], D: ['#FFD100', '#000000'] };
const EXIT = ['#1F8A9E', '#FFFFFF'];
/** the exit's box at x, its text's baseline at y; returns its width */
function exitBadge(cv, no, x, y) {
    const w = Math.round(cv.textWidth(no, 24, B) + 34);
    cv.roundRect(x, y - 22, w, 29, 5, EXIT[0]);
    cv.text(no, x + 7, y, 24, EXIT[1], B);
    const ax = x + w - 21, ay = y - 2;                 // the arrow, up and to the right
    cv.line(ax, ay, ax + 13, ay - 13, 3, EXIT[1]); cv.line(ax + 4, ay - 13, ax + 14, ay - 13, 3, EXIT[1]); cv.line(ax + 13, ay - 14, ax + 13, ay - 4, 3, EXIT[1]);
    return w;
}
const CODE = /(?:^|[\s,;/(])([ANESMBD])\s?-?(\d{1,3})(?=$|[\s,;/)])/gi;
/** the words and road numbers (A2, N201, E35 ...) of a street text, in the order written (1.1.2: the numbers moved to the front) */
function partsOf(t) {
    return t.replace(CODE, (all, l, n) => ' \u0001' + l.toUpperCase() + n + ' ').split(/\s+/)
        .filter((w) => w && !/^[,;\/()-]+$/.test(w))
        .map((w) => (w.charAt(0) === '\u0001' ? { code: w.slice(1) } : { word: w }));
}
const B = { font: 'bsc', literal: true }, R = { font: 'bsc', literal: true };     // Barlow, as the rest of Max 2 / 3, at its baked sizes only (15, 24, 34)
const isNum = (x) => typeof x === 'number' && isFinite(x);

const shieldW = (cv, code) => Math.round(cv.textWidth(code, 15, B) + 12);
/** The parts over lines at most w wide, at this size; a part too wide for a line is shortened */
function flow(cv, parts, size, w) {
    const gap = size > 15 ? 7 : 5, lines = [];
    let line = [], used = 0;
    parts.forEach((p) => {
        let t = p.word, pw = p.code ? shieldW(cv, p.code) : cv.textWidth(t, size, B);
        while (!p.code && pw > w && t.length > 1) { t = t.slice(0, -1); pw = cv.textWidth(t + '...', size, B); if (pw <= w) t += '...'; }
        if (line.length && used + gap + pw > w) { lines.push(line); line = []; used = 0; }
        const x = line.length ? used + gap : 0;
        line.push({ code: p.code, word: t, x, w: pw }); used = x + pw;
    });
    if (line.length) lines.push(line);
    return lines;
}
function drawLine(cv, line, x, y, size, col) {
    line.forEach((p) => {
        if (!p.code) { cv.text(p.word, x + p.x, y, size, col, B); return; }
        const sh = SHIELD[p.code.charAt(0)] || SHIELD.N, up = size > 15 ? 3 : 0;
        cv.roundRect(x + p.x, y - 14 - up, p.w, 19, 5, sh[0]);
        cv.text(p.code, x + p.x + p.w / 2, y - up, 15, sh[1], { font: 'bsc', literal: true, align: 'center' });
    });
}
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
    // the street or junction name, road numbers as coloured markers where the text has them; one large line when it fits, else
    // wrapped small (1.1.2: it was cut at one line). With lanes there is room for two lines, without them for three or four
    const road = m.road ? N.foldText(m.road) : '';
    const low = hasL ? 113 : RH - 2;                    // the lowest text baseline
    let last = 74;
    if (m.exitNo) {
        const bw = exitBadge(cv, m.exitNo, 6, 100);
        last = 107;
        if (road) {
            const tx = 6 + bw + 8, room = RW - 6 - tx;
            if (cv.textWidth(road, 24, B) <= room) cv.text(road, tx, 100, 24, col, B);
            else if (cv.textWidth(road, 15, B) <= room) cv.text(road, tx, 98, 15, col, B);
            else { const t = N.wrap(cv, road, 15, RW - 12, B, 1)[0]; if (t) { cv.text(t, 6, 124, 15, col, B); last = 124; } }
        }
    } else if (road) {
        const parts = partsOf(road), marked = parts.some((p) => p.code), W = RW - 12;
        const one = flow(cv, parts, 24, W);
        if (one.length === 1 && !one[0].some((p) => !p.code && /\.\.\.$/.test(p.word))) { drawLine(cv, one[0], 6, 96, 24, col); last = 96; }
        else {
            const y0 = marked ? 92 : 86, step = marked ? 20 : 16, max = Math.floor((low - y0) / step) + 1;
            const lines = flow(cv, parts, 15, W);
            if (lines.length > max) {
                const l = lines[max - 1], room = W - cv.textWidth('...', 15, B);
                while (l.length > 1 && l[l.length - 1].x + l[l.length - 1].w > room) l.pop();
                const e = l[l.length - 1];
                l.push({ word: '...', x: e.x + e.w, w: 0 });
            }
            lines.slice(0, max).forEach((l, i) => { last = y0 + i * step; drawLine(cv, l, 6, last, 15, col); });
        }
    }
    // where the exit leads (the car's own towards / destination text, when it sends one), small under the road, if there is room
    if (m.towards) {
        const y = Math.max(hasL ? 108 : 112, last + 17);
        if (y <= low + 1) { const t = N.wrap(cv, N.foldText(m.towards), 15, RW - 12, B, 1)[0]; if (t) cv.text(t, 6, y, 15, soft, R); }
    }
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
function signKey(m, opts) { return m ? 's|' + (m.exitNo || '') + '|' + N.navKey(m, opts) : ''; }

module.exports = { drawSign, signKey, RW, RH };
