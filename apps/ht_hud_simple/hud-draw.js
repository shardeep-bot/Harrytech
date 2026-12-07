'use strict';
/**
 * hud-draw.js - HT HUD Simple's picture: the M-style angled bar for torque, a round dial for power, a thin
 * regen / drive strip on top, the gear big on the left, and warm-up, battery and 12 V small on the right.
 *
 * Nothing is filled behind it: every pixel the picture does not draw stays transparent (clear glass).
 * Own code (GPL-3.0-or-later, like the rest of this repo's apps); the look follows the M-car HUD in the owner's photos.
 *
 *   IW x IH               the picture's size (the app scales it with the Size setting)
 *   drawHud(cv, d, o)     cv: a Canvas IW x IH cleared to transparent (or a shifted() target: line, quad, stroke, text)
 *   d = { gear, stage, torquePct, torqueNm, torqueMax (held peak, 0..100), powerPct, hp, powerMax (held peak, 0..100),
 *         evDrive, evRegen (0..100, the cluster's eDRIVE needle), warm ('WARM' | 'WARMING' | 'COLD' | ''),
 *         soc (%), kwh, volts12 }
 *   o = { show: { strip, warm, battery, volts } }
 */
const { withAlpha } = require('./kit/canvas');

const IW = 400, IH = 160;
const CREAM = '#EEF4D2', CELL = '#DDEBA9', RED = '#E8473B', DIM = '#C9D3B0', AMBER = '#FFC21A', GREEN = '#2FD27A', BLUE = '#5AA8FF';
const RED_FROM = 0.85;
const isNum = (v) => typeof v === 'number' && isFinite(v);
const cellColour = (m) => (m >= RED_FROM ? RED : CELL);

// the bar: climbs from the bottom left, then runs flat to the right (picture pixels)
const RAIL = [[14, 86], [46, 48], [58, 38], [74, 34], [386, 34]];
const SEG = [];
let TOTAL = 0;
for (let i = 0; i + 1 < RAIL.length; i++) { const l = Math.hypot(RAIL[i + 1][0] - RAIL[i][0], RAIL[i + 1][1] - RAIL[i][1]); SEG.push(l); TOTAL += l; }

/** The point at fraction t (0..1) along the bar and the unit normal there. */
function at(t) {
    let d = Math.max(0, Math.min(1, t)) * TOTAL;
    for (let i = 0; i < SEG.length; i++) {
        if (d <= SEG[i] || i === SEG.length - 1) {
            const f = Math.min(1, d / SEG[i]), a = RAIL[i], b = RAIL[i + 1];
            const dx = (b[0] - a[0]) / SEG[i], dy = (b[1] - a[1]) / SEG[i];
            return { x: a[0] + (b[0] - a[0]) * f, y: a[1] + (b[1] - a[1]) * f, nx: -dy, ny: dx };
        }
        d -= SEG[i];
    }
    return { x: RAIL[0][0], y: RAIL[0][1], nx: 0, ny: 1 };
}
const quad = (a, b, h) => [[a.x + a.nx * h, a.y + a.ny * h], [b.x + b.nx * h, b.y + b.ny * h], [b.x - b.nx * h, b.y - b.ny * h], [a.x - a.nx * h, a.y - a.ny * h]];

function gearText(d) {
    if (d.stage === 'P') return 'P';
    if (d.stage === 'R' || d.gear === -1) return 'R';
    if (d.stage === 'N' || d.gear === 0) return 'N';
    return isNum(d.gear) && d.gear > 0 ? String(d.gear) : '-';
}

/** A lit cell is solid, an unlit one a thin outline (nothing solid where nothing is lit). */
function cell(cv, q, col, lit) {
    if (lit) { cv.quad(q, col); return; }
    cv.stroke(q.concat([q[0]]), 1.2, withAlpha(col, 0.45));
}

/** Torque: the angled bar, filled to the live share, held at its peak by a bright cell. */
function torqueBar(cv, d) {
    const N = 36, live = isNum(d.torquePct) ? d.torquePct / 100 : 0, held = isNum(d.torqueMax) ? d.torqueMax / 100 : live;
    const holdCell = Math.min(N - 1, Math.floor(Math.max(live, held) * N));
    for (let k = 0; k < N; k++) {
        const m = (k + 0.5) / N, q = quad(at(k / N), at((k + 0.8) / N), 5);
        cell(cv, q, cellColour(m), m <= live);
        if (k === holdCell && held > live + 0.01) cv.quad(q, AMBER);      // the held peak, one amber cell
    }
}

/** Power: a round dial of ticks, 270 degrees from the bottom left round to the bottom right. */
function powerDial(cv, d, cx, cy) {
    const N = 30, r0 = 29, r1 = 40, live = isNum(d.powerPct) ? d.powerPct / 100 : 0, held = isNum(d.powerMax) ? d.powerMax / 100 : live;
    const holdTick = Math.min(N - 1, Math.floor(Math.max(live, held) * N));
    for (let k = 0; k < N; k++) {
        const m = (k + 0.5) / N, a = (135 + 270 * m) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        const lit = m <= live, half = lit ? 2.1 : 1;
        const q = [[cx + r0 * c - s * half, cy + r0 * s + c * half], [cx + r1 * c - s * half, cy + r1 * s + c * half],
            [cx + r1 * c + s * half, cy + r1 * s - c * half], [cx + r0 * c + s * half, cy + r0 * s - c * half]];
        const col = k === holdTick && held > live + 0.01 ? AMBER : cellColour(m);
        if (lit || (k === holdTick && held > live + 0.01)) cv.quad(q, col); else cv.quad(q, withAlpha(col, 0.3));
    }
}

/** The thin strip on top: regen (green) left of the middle, electric drive (cream) right of it, from the cluster's eDRIVE needle. */
function strip(cv, d) {
    const c0 = 200, w = 6, step = 7.6, n = 24;
    const rg = isNum(d.evRegen) ? Math.round(d.evRegen / 100 * n) : 0, dr = isNum(d.evDrive) ? Math.round(d.evDrive / 100 * n) : 0;
    const box = (x0, lit, col) => {
        const q = [[x0, 3], [x0 + w, 3], [x0 + w, 7], [x0, 7]];
        if (lit) cv.quad(q, col); else cv.stroke(q.concat([q[0]]), 1, withAlpha(col, 0.35));
    };
    for (let i = 0; i < n; i++) { box(c0 - 5 - (i + 1) * step, i < rg, GREEN); box(c0 + 5 + i * step, i < dr, CELL); }
}

function drawHud(cv, d, o) {
    o = o || {};
    const show = o.show || {};
    if (show.strip !== false) strip(cv, d);
    torqueBar(cv, d);
    const nm = isNum(d.torqueNm) ? Math.round(d.torqueNm) : '--';
    const held = isNum(d.torqueMax) && isNum(d.torquePct) && d.torqueMax - d.torquePct > 0.5;
    cv.text('TORQUE', 84, 56, 12, DIM, { align: 'left', font: 'label', literal: true });
    if (held) cv.text('MAX', 152, 56, 12, AMBER, { align: 'left', font: 'label', literal: true });
    cv.text(nm + ' NM', 386, 58, 17, CREAM, { align: 'right', font: 'bold', literal: true });
    // power dial and its number
    const px = 250, py = 112;
    powerDial(cv, d, px, py);
    const heldP = isNum(d.powerMax) && isNum(d.powerPct) && d.powerMax - d.powerPct > 0.5;
    cv.text(isNum(d.hp) ? String(Math.round(d.hp)) : '--', px, py + 6, 24, CREAM, { align: 'center', font: 'num', literal: true });
    cv.text(heldP ? 'MAX HP' : 'HP', px, py + 21, 11, heldP ? AMBER : DIM, { align: 'center', font: 'label', literal: true });
    // the gear, big, bottom left
    cv.text(gearText(d), 100, 138, 56, CREAM, { align: 'center', font: 'num', literal: true });
    // right side, one line each (only what is asked for and known)
    if (show.warm !== false && d.warm) {
        const col = d.warm === 'WARM' ? GREEN : d.warm === 'WARMING' ? AMBER : BLUE;
        cv.text(d.warm, 386, 102, 16, col, { align: 'right', font: 'bold', literal: true });
    }
    if (show.battery !== false && isNum(d.soc)) {
        cv.text('EV ' + Math.round(d.soc) + '%' + (isNum(d.kwh) ? '  ' + d.kwh.toFixed(1) + ' kWh' : ''), 386, 122, 14, CREAM, { align: 'right', font: 'label', literal: true });
    }
    if (show.volts !== false && isNum(d.volts12)) {
        cv.text('12 V ' + d.volts12.toFixed(1), 386, 140, 14, CREAM, { align: 'right', font: 'label', literal: true });
    }
}

/** The scene's test pattern (800x480): border, rulers every 40 px, frames at 40/80/120, BMW's own speed zone. */
const SCENE = { w: 800, h: 480 };
function drawTestPattern(cv) {
    const G = '#39FF8C', Y = '#FFD23F', C = '#4FD6FF';
    cv.strokeRoundRect(0, 0, SCENE.w, SCENE.h, 0, 2, withAlpha('#FFFFFF', 0.9));
    for (let x = 0; x <= SCENE.w; x += 40) {
        cv.line(x, 0, x, x % 120 === 0 ? 18 : 10, 1.5, withAlpha(G, 0.9));
        if (x % 80 === 0) cv.text(String(x), x, 34, 13, G, { align: 'center', font: 'label', literal: true });
    }
    for (let y = 0; y <= SCENE.h; y += 40) {
        cv.line(0, y, y % 120 === 0 ? 18 : 10, y, 1.5, withAlpha(G, 0.9));
        if (y % 80 === 0) cv.text(String(y), 22, y + 5, 13, G, { align: 'left', font: 'label', literal: true });
    }
    [40, 80, 120].forEach((m, i) => {
        cv.strokeRoundRect(m, m, SCENE.w - 2 * m, SCENE.h - 2 * m, 0, 1.5, withAlpha(i === 2 ? Y : '#FFFFFF', i === 2 ? 0.9 : 0.5));
        cv.text(String(m), m + 6, m + 16, 12, i === 2 ? Y : '#FFFFFF', { align: 'left', font: 'label', literal: true });
    });
    cv.strokeRoundRect(116, 320, 236, 48, 4, 1.5, withAlpha(C, 0.9));
    cv.text('BMW speed (G21)', 122, 340, 12, C, { align: 'left', font: 'label', literal: true });
    cv.text('Find the lines you can see whole, then set Size and Position', 140, 400, 14, '#FFFFFF', { align: 'left', font: 'label', literal: true });
}

module.exports = { IW, IH, SCENE, drawHud, drawTestPattern, gearText };
