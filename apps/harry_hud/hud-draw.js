'use strict';
/**
 * hud-draw.js - the Harry HUD's picture: an M-style rev rail, gear over speed, a few small readouts.
 *
 * Nothing is filled behind it: every pixel the picture does not draw stays transparent, which on a
 * head-up display is clear glass (a filled panel only adds haze between you and the road).
 * Own code (GPL-3.0-or-later, as the rest of this repo's apps); the look follows the M-car HUD in
 * the owner's photos, nothing is copied from another app's drawing code.
 *
 *   IW x IH         the picture's size (the app scales it with the Size setting)
 *   drawHud(cv, d, o)    cv: a Canvas IW x IH cleared to transparent
 *   d  = { rpm, speed (km/h), gear (-1 R, 0 N, 1..), stage, torque (Nm), fuel (L), battery (%) }
 *   o  = { redline, mph, show: { fuel, battery, power } }
 */
const { withAlpha } = require('./kit/canvas');

const IW = 400, IH = 150;
const CREAM = '#EEF4D2', CELL = '#DDEBA9', RED = '#E8473B', DIM = '#B9C4A0';
const SCALE_MAX = 8000, CELLS = 40;
// the rail: climbs from the bottom left, then runs flat to the right (picture pixels)
const RAIL = [[14, 92], [46, 54], [58, 44], [74, 40], [386, 40]];
const SEG = [];
let TOTAL = 0;
for (let i = 0; i + 1 < RAIL.length; i++) { const l = Math.hypot(RAIL[i + 1][0] - RAIL[i][0], RAIL[i + 1][1] - RAIL[i][1]); SEG.push(l); TOTAL += l; }

/** The point at fraction t (0..1) along the rail and the unit normal there. */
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

const isNum = (v) => typeof v === 'number' && isFinite(v);

function gearText(d) {
    if (d.stage === 'P') return 'P';
    if (d.stage === 'R' || d.gear === -1) return 'R';
    if (d.stage === 'N' || d.gear === 0) return 'N';
    return isNum(d.gear) && d.gear > 0 ? String(d.gear) : '-';
}

/** One cell's corners: from a to b, half wide each side (square ends, so cells stay apart). */
const quad = (a, b, h) => [[a.x + a.nx * h, a.y + a.ny * h], [b.x + b.nx * h, b.y + b.ny * h], [b.x - b.nx * h, b.y - b.ny * h], [a.x - a.nx * h, a.y - a.ny * h]];

/** The rail: lit cells filled, unlit ones as thin outlines (nothing solid where nothing is lit). */
function rail(cv, rpm, redline) {
    const half = 6;
    for (let k = 0; k < CELLS; k++) {
        const a = at(k / CELLS), b = at((k + 0.8) / CELLS);
        const mid = (k + 0.5) / CELLS * SCALE_MAX;
        const red = mid >= redline - 300;
        const col = red ? RED : CELL;
        if (isNum(rpm) && mid <= rpm) {
            cv.quad(quad(a, b, half), col);
        } else {
            const q = quad(a, b, half);
            q.push(q[0]);
            cv.stroke(q, 1.4, withAlpha(col, 0.55));
        }
    }
    // 0 2 4 6 8 under the rail
    [0, 2, 4, 6, 8].forEach((v) => {
        const p = at(v * 1000 / SCALE_MAX);
        const x = v === 0 ? p.x - 4 : Math.min(IW - 8, p.x), y = v === 0 ? p.y + 14 : p.y + 11;
        cv.text(String(v), x, y, 14, CREAM, { align: 'center', font: 'label', literal: true });
    });
}

function drawHud(cv, d, o) {
    o = o || {};
    const show = o.show || {};
    const redline = o.redline || 6500;
    rail(cv, d.rpm, redline);
    // gear over a line over the speed, centred under the rail
    const cx = 200;
    cv.text(gearText(d), cx, 98, 38, CREAM, { align: 'center', font: 'num', literal: true });
    cv.line(cx - 34, 106, cx + 34, 106, 2, withAlpha(CREAM, 0.75));
    const sp = isNum(d.speed) ? Math.round(o.mph ? d.speed / 1.609344 : d.speed) : '-';
    cv.text(String(sp), cx - 4, 142, 32, CREAM, { align: 'center', font: 'light', literal: true });
    cv.text(o.mph ? 'mph' : 'km/h', cx + 38, 142, 13, CREAM, { align: 'left', font: 'label', literal: true });
    // small readouts, lower right, one line each (only what is asked for and known)
    const lines = [];
    if (show.fuel && isNum(d.fuel)) lines.push(Math.round(d.fuel) + ' L fuel');
    if (show.battery && isNum(d.battery)) lines.push(Math.round(d.battery) + ' % EV');
    if (show.power && isNum(d.torque) && isNum(d.rpm)) {
        const hp = d.torque * d.rpm / 9549 * 1.3596;
        lines.push(Math.round(d.torque) + ' Nm  ' + Math.round(hp) + ' hp');
    }
    lines.forEach((s, i) => cv.text(s, IW - 8, 92 + i * 20, 15, DIM, { align: 'right', font: 'label', literal: true }));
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
    // BMW's own limit sign and speed (measured on a G21: this X5's may differ)
    cv.strokeRoundRect(116, 320, 236, 48, 4, 1.5, withAlpha(C, 0.9));
    cv.text('BMW speed (G21)', 122, 340, 12, C, { align: 'left', font: 'label', literal: true });
    cv.text('Find the lines you can see whole, then set Size and Position', 140, 400, 14, '#FFFFFF', { align: 'left', font: 'label', literal: true });
}

module.exports = { IW, IH, SCENE, drawHud, drawTestPattern, gearText };
