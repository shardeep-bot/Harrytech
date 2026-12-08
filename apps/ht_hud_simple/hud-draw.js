'use strict';
/**
 * hud-draw.js - HT HUD Pro's picture: a thin angled rev bar, two round dials (torque and power, each with its figure held at
 * the peak for 5 s), a thin regen / drive strip on top, the gear and programme, warm-up, drive source, hybrid battery and 12 V.
 *
 * Nothing is filled behind it: every pixel the picture does not draw stays transparent (clear glass).
 * Own code (GPL-3.0-or-later, like the rest of this repo's apps); the look follows the M-car HUD in the owner's photos.
 *
 *   IW x IH               the picture's size (the app scales it with the Size setting)
 *   drawHud(cv, d, o)     cv: a Canvas IW x IH cleared to transparent (or a shifted() target: line, quad, stroke, text)
 *   d = { rpm, gear, stage, program ('D' | 'S' | 'M'), torqueNm, torquePct, torqueMax (held peak, %), driveNm (highest of the drive),
 *         hp, powerPct, powerMax, driveHp, evDrive, evRegen (0..100, the cluster's eDRIVE needle), src ('ENGINE' | 'ELECTRIC' | 'HYBRID' | ''),
 *         warm ('WARM' | 'WARMING' | 'COLD' | ''), warmLate ([{ name, v (C), cold }]: the parts still behind their warm temperature), soc (%), kwh, volts12 }
 *   o = { redline, show: { strip, warm, battery, volts, source } }
 */
const { withAlpha } = require('./kit/canvas');

const IW = 560, IH = 196;
// bright, saturated colours: the glass takes a lot of brightness off a picture, so nothing here is a soft shade
// colour themes (the "Colours" setting): WHITE text, CELL lit cells and ticks, RED the rev limit, AMBER the held peak,
// HOLD the held peak, GREEN regen / warm, BLUE cold, MSTRIPE the three M stripes (M theme only)
const THEMES = {
    classic: { RPM: '#F6FFD0', RPMRED: '#FF4B3B', WHITE: '#FFFFFF', CELL: '#F6FFD0', RED: '#FF4B3B', AMBER: '#FFD12E', HOLD: '#FFD12E', GREEN: '#3DFF93', BLUE: '#7FC2FF' },
    m: { RPM: '#4DB9FF', RPMRED: '#FF2D3C', WHITE: '#FFFFFF', CELL: '#4DB9FF', RED: '#FF2D3C', AMBER: '#FFD12E', HOLD: '#FFFFFF', GREEN: '#3DFF93', BLUE: '#4DB9FF', MSTRIPE: ['#4DB9FF', '#2F6BFF', '#FF2D3C'] },
    night: { RPM: '#FFB43A', RPMRED: '#FF4B3B', WHITE: '#FFF1D6', CELL: '#FFB43A', RED: '#FF4B3B', AMBER: '#FFD12E', HOLD: '#FFFFFF', GREEN: '#8CFF6A', BLUE: '#7FC2FF' },
    ice: { RPM: '#8FF0FF', RPMRED: '#FF4B6B', WHITE: '#FFFFFF', CELL: '#8FF0FF', RED: '#FF4B6B', AMBER: '#FFD12E', HOLD: '#FFD12E', GREEN: '#3DFF93', BLUE: '#B7C8FF' },
    // all white: everything white, only the revs in colour
    white: { RPM: '#4DB9FF', RPMRED: '#FF2D3C', WHITE: '#FFFFFF', CELL: '#FFFFFF', RED: '#FFFFFF', AMBER: '#FFFFFF', HOLD: '#FFFFFF', GREEN: '#FFFFFF', BLUE: '#FFFFFF', PLAIN: true },
};
let RPM, RPMRED, PLAIN = false, WHITE, CELL, RED, AMBER, HOLD, GREEN, BLUE, MSTRIPE = null;
function useTheme(name) {
    const t = THEMES[name] || THEMES.classic;
    RPM = t.RPM; RPMRED = t.RPMRED; PLAIN = !!t.PLAIN; WHITE = t.WHITE; CELL = t.CELL; RED = t.RED; AMBER = t.AMBER; HOLD = t.HOLD; GREEN = t.GREEN; BLUE = t.BLUE; MSTRIPE = t.MSTRIPE || null;
}
useTheme('classic');
const SCALE_MAX = 8000, CELLS = 46, RED_FROM = 0.85;
const isNum = (v) => typeof v === 'number' && isFinite(v);

// the rev bar: climbs from the bottom left, then runs flat to the right (picture pixels)
const RAIL = [[14, 112], [52, 66], [68, 54], [88, 50], [546, 50]];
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

/** The gear with its programme: D4, S4, M4; P, R, N alone. */
function gearText(d) {
    if (d.stage === 'P') return 'P';
    if (d.stage === 'R' || d.gear === -1) return 'R';
    if (d.stage === 'N' || d.gear === 0) return 'N';
    if (!isNum(d.gear) || d.gear < 1) return '-';
    return (d.program === 'S' || d.program === 'M' ? d.program : 'D') + d.gear;
}

/** A lit cell is solid, an unlit one a thin outline (nothing solid where nothing is lit). */
function cell(cv, q, col, lit) {
    if (lit) { cv.quad(q, col); return; }
    cv.stroke(q.concat([q[0]]), 2, withAlpha(col, 0.9));
}

/** Revs: the thin angled bar. 0 to 3000 rpm (where the car is mostly driven) takes 70 % of its length, 3000 to 8000 the last 30 %. */
const KNEE_RPM = 3000, KNEE_POS = 0.7;
const posOf = (rpm) => (rpm <= KNEE_RPM ? KNEE_POS * rpm / KNEE_RPM : KNEE_POS + (1 - KNEE_POS) * (Math.min(rpm, SCALE_MAX) - KNEE_RPM) / (SCALE_MAX - KNEE_RPM));
const rpmOf = (t) => (t <= KNEE_POS ? t / KNEE_POS * KNEE_RPM : KNEE_RPM + (t - KNEE_POS) / (1 - KNEE_POS) * (SCALE_MAX - KNEE_RPM));
function revBar(cv, d, o) {
    // a straight progress line, no numbers: a dim track, the revs filled in over it, red from the rev limit, a bright tip
    const rpm = isNum(d.rpm) ? d.rpm : 0, redline = o.redline || 6500;
    const x0 = 14, x1 = 200, y = 58, h = 6, W = x1 - x0, px = (r) => x0 + W * posOf(Math.max(0, Math.min(SCALE_MAX, r)));
    const rx = px(redline - 300);
    cv.roundRect(x0, y - h / 2, W, h, h / 2, withAlpha(RPM, 0.22));
    cv.roundRect(rx, y - h / 2, x1 - rx, h, h / 2, withAlpha(RPMRED, 0.45));
    const fx = px(rpm);
    if (fx - x0 > 1) {
        const bw = Math.min(fx, rx) - x0;
        if (bw > 1) cv.roundRect(x0, y - h / 2 - 1, bw, h + 2, (h + 2) / 2, RPM);
        if (fx > rx) cv.roundRect(rx, y - h / 2 - 1, fx - rx, h + 2, (h + 2) / 2, RPMRED);
        cv.circle(fx, y, 7, withAlpha(WHITE, 0.25));
        cv.circle(fx, y, 4, WHITE);
    }
    // the number at the end of the bar
    cv.text(isNum(d.rpm) ? String(Math.round(d.rpm)) : '--', x1 + 56, y + 6, 18, WHITE, { align: 'right', font: 'bold', literal: true });
    cv.text('rpm', x1 + 61, y + 6, 13, WHITE, { align: 'left', font: 'bold', literal: true });
}

/** Torque / power as the same kind of line as the revs: fill, the held peak as an amber tick, the number at the end, the name and the drive's highest above. */
function lineBar(cv, y, pct, held, value, unit, title, max, showMax) {
    const x0 = 14, x1 = 200, h = 6, W = x1 - x0, live = isNum(pct) ? Math.max(0, Math.min(100, pct)) / 100 : 0, pk = isNum(held) ? Math.max(0, Math.min(100, held)) / 100 : live;
    const rx = x0 + W * RED_FROM, fx = x0 + W * live;
    cv.roundRect(x0, y - h / 2, W, h, h / 2, withAlpha(CELL, 0.22));
    cv.roundRect(rx, y - h / 2, x1 - rx, h, h / 2, withAlpha(RED, 0.45));
    if (fx - x0 > 1) {
        const bw = Math.min(fx, rx) - x0;
        if (bw > 1) cv.roundRect(x0, y - h / 2 - 1, bw, h + 2, (h + 2) / 2, CELL);
        if (fx > rx) cv.roundRect(rx, y - h / 2 - 1, fx - rx, h + 2, (h + 2) / 2, RED);
    }
    if (pk > live + 0.01) cv.roundRect(x0 + W * pk - 1.5, y - 7, 3, 14, 1.5, HOLD);
    cv.text(title, x0, y - 10, 12, WHITE, { align: 'left', font: 'bold', literal: true });
    if (showMax) cv.text(isNum(max) && max > 0 ? 'MAX ' + Math.round(max) : 'MAX --', x1, y - 10, 12, WHITE, { align: 'right', font: 'bold', literal: true });
    cv.text(isNum(value) ? String(Math.round(value)) : '--', x1 + 56, y + 6, 18, WHITE, { align: 'right', font: 'bold', literal: true });
    cv.text(unit, x1 + 61, y + 6, 13, WHITE, { align: 'left', font: 'bold', literal: true });
}

/** A round dial of thin ticks, 270 degrees from the bottom left round to the bottom right; the held peak is one amber tick. */
function dial(cv, cx, cy, pct, held, value, unit, title, max, showMax, s) {
    s = s || 1;
    const N = 30, r0 = 37 * s, r1 = 46 * s, live = isNum(pct) ? pct / 100 : 0, pk = isNum(held) ? held / 100 : live;
    const hold = pk > live + 0.01, holdTick = Math.min(N - 1, Math.floor(pk * N));
    for (let k = 0; k < N; k++) {
        const m = (k + 0.5) / N, a = (135 + 270 * m) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
        const on = m <= live || (hold && k === holdTick), half = (on ? 1.4 : 0.8) * s;
        const q = [[cx + r0 * c - sn * half, cy + r0 * sn + c * half], [cx + r1 * c - sn * half, cy + r1 * sn + c * half],
            [cx + r1 * c + sn * half, cy + r1 * sn - c * half], [cx + r0 * c + sn * half, cy + r0 * sn - c * half]];
        const col = hold && k === holdTick ? HOLD : m >= RED_FROM ? RED : CELL;
        cv.quad(q, on ? col : withAlpha(col, 0.4));
    }
    cv.text(isNum(value) ? String(Math.round(value)) : '--', cx, cy + 10 * s, 34, WHITE, { align: 'center', font: 'num', literal: true });
    cv.text(unit, cx, cy + 32 * s, 15, hold ? HOLD : WHITE, { align: 'center', font: 'bold', literal: true });
    cv.text(title, cx, cy + 53 * s, 14, WHITE, { align: 'center', font: 'bold', literal: true });
    if (showMax) cv.text(isNum(max) && max > 0 ? 'MAX ' + Math.round(max) : 'MAX --', cx, cy + 70 * s, 14, WHITE, { align: 'center', font: 'bold', literal: true });
}

/** The thin strip on top: regen (green) left of the middle, electric drive (cream) right of it, from the cluster's eDRIVE needle. */
function strip(cv, d) {
    // two solid lines from the middle outward: regen (green) to the left, electric drive to the right
    const c0 = 280, gap = 5, span = 257, y = 6, h = 6;
    const rg = isNum(d.evRegen) ? Math.max(0, Math.min(1, d.evRegen / 100)) : 0, dr = isNum(d.evDrive) ? Math.max(0, Math.min(1, d.evDrive / 100)) : 0;
    cv.roundRect(c0 - gap - span, y - h / 2, span, h, h / 2, withAlpha(GREEN, 0.22));
    cv.roundRect(c0 + gap, y - h / 2, span, h, h / 2, withAlpha(CELL, 0.22));
    if (rg * span > 1) cv.roundRect(c0 - gap - rg * span, y - h / 2, rg * span, h, h / 2, GREEN);
    if (dr * span > 1) cv.roundRect(c0 + gap, y - h / 2, dr * span, h, h / 2, CELL);
}

/** The slip alert: replaces the picture for a few seconds. A top view of the car with each wheel's speed; the wheels that differ in red. */
function drawSlip(cv, s) {
    const B = { align: 'left', font: 'bold', literal: true }, C = { align: 'center', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true };
    const RD = PLAIN ? WHITE : '#FF2D3C';
    cv.text(s.title, 14, 44, 28, RD, B);
    cv.text(s.sub, 14, 80, 20, WHITE, B);
    const secs = Math.max(0, Math.ceil((s.until - Date.now()) / 1000));
    cv.text(secs + ' s', 14, 176, 22, AMBER, B);
    const rect = (x, y, w, h, col, t) => { cv.line(x, y, x + w, y, t, col); cv.line(x + w, y, x + w, y + h, t, col); cv.line(x + w, y + h, x, y + h, t, col); cv.line(x, y + h, x, y, t, col); };
    rect(358, 18, 52, 160, WHITE, 2);                       // the car's body
    const pos = { FL: [270, 22], FR: [418, 22], RL: [270, 108], RR: [418, 108] };
    Object.keys(pos).forEach((k) => {
        const bad = s.bad.indexOf(k) >= 0, col = bad ? RD : WHITE, x = pos[k][0], y = pos[k][1];
        rect(x, y, 70, 66, col, bad ? 5 : 2);
        cv.text(String(s.wheels[k]), x + 35, y + 36, 32, col, C);
        cv.text(k, x + 35, y + 58, 15, col, C);
    });
    cv.text('CAR', 550, 60, 16, WHITE, R);
    cv.text(String(s.car), 550, 90, 28, WHITE, R);
    cv.text('km/h', 550, 112, 15, WHITE, R);
}

function drawHud(cv, d, o) {
    o = o || {};
    useTheme(o.theme);
    const show = o.show || {};
    if (show.slip !== false && d.slip) { drawSlip(cv, d.slip); return; }
    if (show.strip !== false) strip(cv, d);
    if (show.rpm !== false) revBar(cv, d, o);
    // the top row: warm-up left, the hybrid battery and 12 V in the middle, what drives the car right
    const T = 31, B = { align: 'left', font: 'bold', literal: true };
    if (show.warm !== false && d.warm) cv.text(d.warm, 14, T, 14, d.warm === 'WARM' ? GREEN : d.warm === 'WARMING' ? AMBER : BLUE, B);
    if (show.battery !== false && isNum(d.soc)) cv.text('EV ' + Math.round(d.soc) + '%' + (isNum(d.kwh) ? ' ' + d.kwh.toFixed(1) + ' kWh' : ''), 96, T, 14, WHITE, B);
    if (show.volts !== false && isNum(d.volts12)) cv.text('12 V ' + d.volts12.toFixed(1), 226, T, 14, WHITE, B);
    // the route, where the 12 V used to be: arrival, time left, distance (a ~ marks an estimate)
    if (show.eta !== false && d.eta) {
        const e = d.eta, w = e.est ? '~' : '', parts = [];
        if (e.arrive) parts.push('ARR ' + w + e.arrive);
        if (isNum(e.min)) parts.push(w + (e.min >= 60 ? Math.floor(e.min / 60) + ' h ' + (e.min % 60) + ' min' : e.min + ' min'));
        if (e.km !== undefined) parts.push(e.km + ' km');
        if (parts.length) cv.text(parts.join('  '), 508, T, 18, WHITE, { align: 'right', font: 'bold', literal: true });
    }
    if (show.source !== false && d.src) {
        // what drives the car, one letter: E in red = the engine, E in green = the electric motor, both = two letters.
        // The all-white theme has no colour for it: E (engine), EV (electric), E EV (both)
        const R = { align: 'right', font: 'bold', literal: true };
        if (PLAIN) cv.text(d.src === 'ENGINE' ? 'E' : d.src === 'ELECTRIC' ? 'EV' : 'E EV', 546, T, 16, WHITE, R);
        else if (d.src === 'HYBRID') { cv.text('E', 546, T, 16, '#3DFF93', R); cv.text('E', 530, T, 16, '#FF3B2F', R); }
        else cv.text('E', 546, T, 16, d.src === 'ENGINE' ? '#FF3B2F' : '#3DFF93', R);
    }
    // while it is not warm: each part still behind its warm temperature, in the black space between the gear and the dials
    if (show.warmTemps !== false && d.warm && d.warm !== 'WARM' && d.warmLate && d.warmLate.length) {
        d.warmLate.slice(0, 3).forEach((x, i) => {
            const col = x.cold ? BLUE : AMBER, y = 104 + i * 30;
            cv.text(x.name, 370, y, 18, WHITE, { align: 'left', font: 'bold', literal: true });
            cv.text(Math.round(x.v) + '\u00B0C', 540, y, 22, col, { align: 'right', font: 'bold', literal: true });
        });
    }
    // the gear, big, at the foot of the bar
    if (show.gear !== false) cv.text(gearText(d), 14, 160, 38, WHITE, { align: 'left', font: 'num', literal: true });
    if (MSTRIPE) MSTRIPE.forEach((c, i) => cv.quad([[14 + i * 22, 174], [14 + i * 22 + 20, 174], [14 + i * 22 + 20, 180], [14 + i * 22, 180]], c));
    // torque and power: lines like the revs, one under the other, with the highest of this drive at the end of the name row
    if (show.torque !== false) lineBar(cv, 90, d.torquePct, d.torqueMax, d.torqueNm, 'Nm', 'TORQUE', d.driveNm, show.max !== false);
    if (show.power !== false) lineBar(cv, 119, d.powerPct, d.powerMax, d.hp, 'hp', 'POWER', d.driveHp, show.max !== false);
    // the rear axle's steering angle (Integral Active Steering), small, under the three stripes at the left
    if (show.rear !== false && isNum(d.rearDeg)) cv.text('REAR ' + (d.rearDeg > 0.05 ? '+' : d.rearDeg < -0.05 ? '-' : '') + Math.abs(d.rearDeg).toFixed(1) + '\u00B0', 14, 193, 15, WHITE, { align: 'left', font: 'bold', literal: true });
    // an engine misfire (a cylinder's misfire count went up): always red, whatever the theme
    if (show.misfire !== false && d.misfire) cv.text('MISFIRE' + (d.misfire.cyl ? '  CYL ' + d.misfire.cyl : ''), 120, 186, 24, '#FF2D3C', { align: 'left', font: 'bold', literal: true });
}

/** The scene's test pattern (800x480): border, rulers every 40 px, frames at 40/80/120, BMW's own speed zone. */
const SCENE = { w: 800, h: 480 };
function drawTestPattern(cv) {
    const G = '#39FF8C', Y = '#FFD23F', C = '#4FD6FF';
    cv.strokeRoundRect(0, 0, SCENE.w, SCENE.h, 0, 2, withAlpha('#FFFFFF', 0.9));
    for (let x = 0; x <= SCENE.w; x += 40) {
        cv.line(x, 0, x, x % 120 === 0 ? 18 : 10, 1.5, withAlpha(G, 0.9));
        if (x % 80 === 0) cv.text(String(x), x, 34, 13, G, { align: 'center', font: 'bold', literal: true });
    }
    for (let y = 0; y <= SCENE.h; y += 40) {
        cv.line(0, y, y % 120 === 0 ? 18 : 10, y, 1.5, withAlpha(G, 0.9));
        if (y % 80 === 0) cv.text(String(y), 22, y + 5, 13, G, { align: 'left', font: 'bold', literal: true });
    }
    [40, 80, 120].forEach((m, i) => {
        cv.strokeRoundRect(m, m, SCENE.w - 2 * m, SCENE.h - 2 * m, 0, 1.5, withAlpha(i === 2 ? Y : '#FFFFFF', i === 2 ? 0.9 : 0.5));
        cv.text(String(m), m + 6, m + 16, 12, i === 2 ? Y : '#FFFFFF', { align: 'left', font: 'bold', literal: true });
    });
    cv.strokeRoundRect(116, 320, 236, 48, 4, 1.5, withAlpha(C, 0.9));
    cv.text('BMW speed (G21)', 122, 340, 12, C, { align: 'left', font: 'bold', literal: true });
    cv.text('Find the lines you can see whole, then set Size and Position', 140, 400, 14, '#FFFFFF', { align: 'left', font: 'bold', literal: true });
}

module.exports = { THEMES, IW, IH, SCENE, drawHud, drawTestPattern, gearText };
