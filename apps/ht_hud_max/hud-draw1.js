'use strict';
/**
 * hud-draw.js - HT HUD Max's picture: a thin angled rev bar, two round dials (torque and power, each with its figure held at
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
const Bs = require('./blindspot');
const Cam = require('./cameras');   // 0.7.16 / 0.11.16: the TCA element (speed cameras ahead)   // 0.7.15 / 0.11.15: the blind spot arcs

const IW = 560, IH = 280;                      // the visible HUD box (x 120..680, y 100..380 of the 800x480 scene), 2:1
const SH = 18;                                 // the left block sits this far lower than in the old 560 x 196 picture; its bottom stays above BMW's speed (picture y 220..268, x < 232)
const XO = 40;                                 // the left block sits this far to the right: BMW's own speed-limit / traffic signs stack in the left column (picture x 30..90, y 185..292) and its speed under the middle (x 105..231, y 238..292)
const SY = 42;                                 // the slip alert, centred in the taller picture
// bright, saturated colours: the glass takes a lot of brightness off a picture, so nothing here is a soft shade
// colour themes (the "Colours" setting): WHITE text, CELL lit cells and ticks, RED the rev limit, AMBER the held peak,
// HOLD the held peak, GREEN regen / warm, BLUE cold, MSTRIPE the three M stripes (M theme only)
const THEMES = {
    classic: { RPM: '#F6FFD0', RPMRED: '#FF4B3B', WHITE: '#FFFFFF', CELL: '#F6FFD0', RED: '#FF4B3B', AMBER: '#FFD12E', HOLD: '#FFD12E', GREEN: '#3DFF93', BLUE: '#7FC2FF' },
    m: { RPM: '#4DB9FF', RPMRED: '#FF2D3C', WHITE: '#FFFFFF', CELL: '#4DB9FF', RED: '#FF2D3C', AMBER: '#FFD12E', HOLD: '#FFFFFF', GREEN: '#3DFF93', BLUE: '#4DB9FF', MSTRIPE: ['#4DB9FF', '#2F6BFF', '#FF2D3C'] },
    night: { RPM: '#FFB43A', RPMRED: '#FF4B3B', WHITE: '#FFF1D6', CELL: '#FFB43A', RED: '#FF4B3B', AMBER: '#FFD12E', HOLD: '#FFFFFF', GREEN: '#8CFF6A', BLUE: '#7FC2FF' },
    ice: { RPM: '#8FF0FF', RPMRED: '#FF4B6B', WHITE: '#FFFFFF', CELL: '#8FF0FF', RED: '#FF4B6B', AMBER: '#FFD12E', HOLD: '#FFD12E', GREEN: '#3DFF93', BLUE: '#B7C8FF' },
    // all white: everything white, only the revs in colour
    // day: only white, red and green (they stay legible in bright sun); warnings are red, nothing is dimmed or tinted
    day: { RPM: '#FFFFFF', RPMRED: '#FF2D3C', WHITE: '#FFFFFF', CELL: '#FFFFFF', RED: '#FF2D3C', AMBER: '#FFFFFF', HOLD: '#FFFFFF', GREEN: '#3DFF93', BLUE: '#FFFFFF', WARN: '#FF2D3C', DAY: true },
    white: { RPM: '#4DB9FF', RPMRED: '#FF2D3C', WHITE: '#FFFFFF', CELL: '#FFFFFF', RED: '#FFFFFF', AMBER: '#FFFFFF', HOLD: '#FFFFFF', GREEN: '#FFFFFF', BLUE: '#FFFFFF', PLAIN: true },
};
let WARN, DAY = false, RPM, RPMRED, PLAIN = false, WHITE, CELL, RED, AMBER, HOLD, GREEN, BLUE, MSTRIPE = null;
function useTheme(name) {
    const t = THEMES[name] || THEMES.classic;
    RPM = t.RPM; RPMRED = t.RPMRED; PLAIN = !!t.PLAIN; WHITE = t.WHITE; CELL = t.CELL; RED = t.RED; AMBER = t.AMBER; HOLD = t.HOLD; GREEN = t.GREEN; BLUE = t.BLUE; MSTRIPE = THEMES.m.MSTRIPE        /* the M stripes in M's own colours, whatever the theme */;
    DAY = !!t.DAY; WARN = t.WARN || t.AMBER;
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
    const x0 = 14 + XO, x1 = 200 + XO, y = 58 + SH, h = 6, W = x1 - x0, px = (r) => x0 + W * posOf(Math.max(0, Math.min(SCALE_MAX, r)));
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
function dial(cv, cx, cy, pct, held, value, unit, title, max, showMax, s, redFrom, maxRpm) {
    s = s || 1;
    const N = 30, r0 = 37 * s, r1 = 46 * s, live = isNum(pct) ? pct / 100 : 0, pk = isNum(held) ? held / 100 : live;
    const hold = pk > live + 0.01, holdTick = Math.min(N - 1, Math.floor(pk * N));
    for (let k = 0; k < N; k++) {
        const m = (k + 0.5) / N, a = (135 + 270 * m) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
        const on = m <= live || (hold && k === holdTick), half = (on ? 1.4 : 0.8) * s;
        const q = [[cx + r0 * c - sn * half, cy + r0 * sn + c * half], [cx + r1 * c - sn * half, cy + r1 * sn + c * half],
            [cx + r1 * c + sn * half, cy + r1 * sn - c * half], [cx + r0 * c + sn * half, cy + r0 * sn - c * half]];
        const col = hold && k === holdTick ? HOLD : m >= (redFrom === undefined ? RED_FROM : redFrom) ? RED : CELL;
        cv.quad(q, on ? col : withAlpha(col, 0.4));
    }
    cv.text(isNum(value) ? String(Math.round(value)) : '--', cx, cy + 10 * s, 34, WHITE, { align: 'center', font: 'num', literal: true });
    cv.text(unit, cx, cy + 32 * s, 15, hold ? HOLD : WHITE, { align: 'center', font: 'bold', literal: true });
    cv.text(title, cx, cy + 53 * s, 14, WHITE, { align: 'center', font: 'bold', literal: true });
    if (showMax) cv.text(isNum(max) && max > 0 ? 'MAX ' + Math.round(max) : 'MAX --', cx, cy + 70 * s, 14, WHITE, { align: 'center', font: 'bold', literal: true });
    if (showMax && (unit === 'NM' || unit === 'HP') && isNum(max) && max > 0 && isNum(maxRpm)) cv.text(String(Math.round(maxRpm)), cx, cy + 86 * s, 14, WHITE, { align: 'center', font: 'bold', literal: true });   // 1.0.1: the revs of the torque peak
}

/** The thin strip on top: regen (green) left of the middle, electric drive (cream) right of it, from the cluster's eDRIVE needle. */
function strip(cv, d) {
    // two solid lines from the middle outward: regen (green) to the left, electric drive to the right
    const c0 = 280, gap = 5, span = 257, y = 15, h = 9;      // 15 px in: the very top rows of the glass can be cut off
    const rg = isNum(d.evRegen) ? Math.max(0, Math.min(1, d.evRegen / 100)) : 0, dr = isNum(d.evDrive) ? Math.max(0, Math.min(1, d.evDrive / 100)) : 0;
    cv.roundRect(c0 - gap - span, y - h / 2, span, h, h / 2, withAlpha(GREEN, 0.35));
    cv.roundRect(c0 + gap, y - h / 2, span, h, h / 2, withAlpha(CELL, 0.35));
    if (rg * span > 1) cv.roundRect(c0 - gap - rg * span, y - h / 2, rg * span, h, h / 2, GREEN);
    if (dr * span > 1) cv.roundRect(c0 + gap, y - h / 2, dr * span, h, h / 2, CELL);
}

/** The slip alert: replaces the picture for a few seconds. A top view of the car with each wheel's speed; the wheels that differ in red. */
function drawSlip(cv, s) {
    const B = { align: 'left', font: 'bold', literal: true }, C = { align: 'center', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true };
    const RD = PLAIN ? WHITE : '#FF2D3C';
    cv.text(s.title, 14, 44 + SY, 28, RD, B);
    cv.text(s.sub, 14, 80 + SY, 20, WHITE, B);
    const secs = Math.max(0, Math.ceil((s.until - Date.now()) / 1000));
    cv.text(secs + ' s', 14, 176 + SY, 22, AMBER, B);
    const rect = (x, y, w, h, col, t) => { cv.line(x, y, x + w, y, t, col); cv.line(x + w, y, x + w, y + h, t, col); cv.line(x + w, y + h, x, y + h, t, col); cv.line(x, y + h, x, y, t, col); };
    rect(358, 18 + SY, 52, 160, WHITE, 2);                       // the car's body
    const pos = { FL: [270, 22 + SY], FR: [418, 22 + SY], RL: [270, 108 + SY], RR: [418, 108 + SY] };
    Object.keys(pos).forEach((k) => {
        const bad = s.bad.indexOf(k) >= 0, col = bad ? RD : WHITE, x = pos[k][0], y = pos[k][1];
        rect(x, y, 70, 66, col, bad ? 5 : 2);
        cv.text(String(s.wheels[k]), x + 35, y + 36, 32, col, C);
        cv.text(k, x + 35, y + 58, 15, col, C);
    });
    cv.text('CAR', 550, 60 + SY, 16, WHITE, R);
    cv.text(String(s.car), 550, 90 + SY, 28, WHITE, R);
    cv.text('km/h', 550, 112 + SY, 15, WHITE, R);
}


/**
 * Average-speed zone (trajectcontrole) card, in the alerts' place: the zone's limit as a round sign and
 *   ahead  'AVG ZONE 400 m'
 *   in     the average so far (white up to the limit, amber up to 3 over, red above), the highest speed for the rest that keeps the
 *          average at the limit ('max 104') and the km left; 'OVER' in red when the rest can no longer bring it under
 *   done   the final average for 8 s
 * d.zone from shared/avgzone.js.
 */
function drawAvgZone(cv, d, cx, y) {
    const z = d.zone;
    if (!z) return;
    const BIG = 22, SMALL = 15, L = { align: 'left', font: 'bold', literal: true }, C = { align: 'center', font: 'bold', literal: true }, num = (v) => (isNum(v) ? String(Math.round(v)) : '--');
    cv.circle(cx - 78, y, 21, RED); cv.circle(cx - 78, y, 16, '#FFFFFF');
    cv.text(z.limit > 0 ? String(z.limit) : '?', cx - 78, y + 7, z.limit > 99 ? SMALL : BIG, '#000000', C);   // ?: the zone's limit is not mapped
    const x0 = cx - 50, colOf = (v) => (!isNum(v) || !(z.limit > 0) ? WHITE : v <= z.limit ? WHITE : v <= z.limit + 3 ? AMBER : RED);
    if (z.state === 'ahead') {
        const dist = z.m >= 1000 ? (z.m / 1000).toFixed(1) + ' km' : Math.round(z.m / 10) * 10 + ' m';
        cv.text('AVG ZONE AHEAD', x0, y - 3, SMALL, WHITE, L);   // 0.7.44: white, not dim
        cv.text(dist, x0, y + 20, BIG, WHITE, L);
        return;
    }
    const w = cv.text(num(z.avg), x0, y + 9, BIG, colOf(z.avg), L);
    cv.text('avg', x0 + (isNum(w) && w > 0 ? w : cv.textWidth(num(z.avg), BIG, L)) + 5, y + 9, SMALL, DAY ? WHITE : DIMA, L);
    const rx = cx + 34;
    if (z.state === 'done') { cv.text('zone end', rx, y + 9, SMALL, DAY ? WHITE : DIMA, L); return; }
    // 0.7.44: no max for the rest any more: the km left only
    cv.text(isNum(z.kmLeft) ? z.kmLeft.toFixed(1) + ' km' : '', rx, y + 9, SMALL, DAY ? WHITE : DIMA, L);
}

/**
 * Alerts ahead (speed camera, speed limit, traffic, hazard): the nearest of each kind, one at a time (changing every 3 s when
 * there are more), in the bottom right under the directions.
 */
// 0.7.14 / 0.11.14: the alerts (CAM, JAM, traffic light...) sit in the top status row, after 12 V, clear of BMW's own warnings lower down
const ALERT_AT = { cx: 390, y: 38 };
function drawAlerts(cv, d) {
    const list = Array.isArray(d.alerts) ? d.alerts : [];
    if (!list.length) return;
    const near = {};
    list.forEach((x) => { const o = near[x.kind]; if (!o || (x.m !== null && (o.m === null || x.m < o.m))) near[x.kind] = x; });
    const shown = ['camera', 'light', 'limit', 'traffic', 'hazard'].filter((k) => near[k]).map((k) => near[k]);
    const x = near.go || shown[Math.floor(Date.now() / 3000) % shown.length];   // 0.7.26: GO comes first
    if (!x) return;
    const dist = x.m === null ? '' : x.m >= 1000 ? (x.m / 1000).toFixed(1) + ' km' : Math.round(x.m / 10) * 10 + ' m';
    const cx = ALERT_AT.cx, y = ALERT_AT.y, O = { align: 'left', font: 'bold', literal: true };
    if (x.kind === 'limit') {                                        // the limit as a round sign
        cv.circle(cx - 50, y, 21, RED); cv.circle(cx - 50, y, 16, '#FFFFFF');
        cv.text(x.limit ? String(x.limit) : '!', cx - 50, y + 7, x.limit && x.limit > 99 ? 17 : 22, '#000000', { align: 'center', font: 'bold', literal: true });
        if (dist) cv.text(dist, cx - 22, y + 8, 22, DAY ? WHITE : DIMA, O);
        return;
    }
    if (x.kind === 'go') {                                           // 0.7.26: the light turned green while standing (front camera)
        const w = 92, x0 = cx - w / 2;
        cv.roundRect(x0, y - 17, w, 34, 8, '#34C759');
        cv.roundRect(x0 + 8, y - 13, 12, 26, 4, '#000000');
        cv.circle(x0 + 14, y - 7, 3, '#3A1010'); cv.circle(x0 + 14, y, 3, '#3A2A08'); cv.circle(x0 + 14, y + 7, 4, '#7CFF9A');
        cv.text('GO', x0 + 26 + 30, y + 7, 20, '#000000', { align: 'center', font: 'bold', literal: true });
        return;
    }
    if (x.kind === 'light') {
        if (x.flash && Math.floor(Date.now() / 250) % 2) return;       // 0.7.38: a red turning green blinks, 0.25 s on / 0.25 s off
        const dd = x.stop ? 'STOP' : dist;                             // 0.7.38: green turning amber / red on the way: STOP instead of the metres                                        // 0.7.14: a traffic light ahead (OpenStreetMap); 0.7.26: in the colour the front camera sees
        const tw = dd ? cv.textWidth(dd, 20, O) : 0, w = 26 + Math.max(tw, x.colour && !dd ? 0 : tw) + 18, x0 = cx - w / 2;
        const box = x.colour === 'red' ? '#FF3B30' : x.colour === 'green' ? '#34C759' : AMBER;
        cv.roundRect(x0, y - 17, w, 34, 8, box);
        cv.roundRect(x0 + 8, y - 13, 12, 26, 4, '#000000');
        const lit = (c, on) => (x.colour ? (on ? c : '#2A2A2A') : c);
        cv.circle(x0 + 14, y - 7, x.colour === 'red' ? 4 : 3, lit('#FF3B30', x.colour === 'red'));
        cv.circle(x0 + 14, y, x.colour === 'amber' ? 4 : 3, lit('#FFB000', x.colour === 'amber'));
        cv.circle(x0 + 14, y + 7, x.colour === 'green' ? 4 : 3, lit('#34C759', x.colour === 'green'));
        if (dd) cv.text(dd, x0 + 26 + tw / 2, y + 7, 20, '#000000', { align: 'center', font: 'bold', literal: true });
        return;
    }
    const word = x.kind === 'camera' ? 'CAM' : x.kind === 'traffic' ? 'JAM' : 'CAUTION', col = x.kind === 'traffic' ? RED : AMBER;
    const tx = word + (dist ? ' ' + dist : ''), w = Math.min(190, cv.textWidth(tx, 20, O) + 24);
    cv.roundRect(cx - w / 2, y - 17, w, 34, 8, col);
    cv.text(tx, cx, y + 7, 20, '#000000', { align: 'center', font: 'bold', literal: true });
}
const DIMA = '#B8B8B8';

/**
 * A drawing target that moves and scales what is drawn on c: x -> ox + x * k, sizes times k. Used for a part of the picture
 * moved / zoomed on its own (the Layout editor) and for the app screen's preview. opts.noClear: clear() does nothing.
 */
function affine(c, k, ox, oy, opts) {
    const X = (x) => ox + x * k, Y = (y) => oy + y * k, P = (pts) => pts.map((q) => [X(q[0]), Y(q[1])]);
    const poly = (name, fb) => (pts, col, a) => { const f = c[name] || c[fb]; return f ? f.call(c, P(pts), col, a) : c.fill(P(pts), col); };
    return {
        k, ox, oy,
        get w() { return opts && opts.w ? opts.w : (c.w || 0) / k; }, get h() { return opts && opts.h ? opts.h : (c.h || 0) / k; },
        clear: (col) => { if (!(opts && opts.noClear) && c.clear) c.clear(col); },
        fillRect: (x, y, w, h, col) => c.fillRect(X(x), Y(y), w * k, h * k, col),
        roundRect: (x, y, w, h, r, col) => c.roundRect(X(x), Y(y), w * k, h * k, r * k, col),
        strokeRoundRect: (x, y, w, h, r, width, col) => c.strokeRoundRect(X(x), Y(y), w * k, h * k, r * k, width * k, col),
        circle: (x, y, r, col) => c.circle(X(x), Y(y), r * k, col),
        arc: (x, y, r0, r1, a0, a1, col, o) => c.arc(X(x), Y(y), r0 * k, r1 * k, a0, a1, col, o),
        line: (a, b, x, y, w, col) => c.line(X(a), Y(b), X(x), Y(y), w * k, col),
        polyline: (pts, w, col) => c.polyline(P(pts), w * k, col),
        stroke: (pts, w, col) => c.stroke(P(pts), w * k, col),
        quad: (pts, col) => c.quad(P(pts), col),
        convex: poly('convex', 'quad'),
        triangle: poly('triangle', 'convex'),
        fill: (pts, col, strip) => c.fill(P(pts), col, strip),
        text: (str, x, y, size, col, o) => c.text(str, X(x), Y(y), size * k, col, o) / k,
        textWidth: (str, size, o) => (c.textWidth ? c.textWidth(str, size * k, o) / k : 0),
    };
}

/*
 * The parts of the picture, each moved and zoomed on its own (Layout editor): o.layout = { id: { dx, dy, k } }, dx / dy in picture
 * pixels, k the zoom, both about the part's centre. baseBox is where a part sits with no layout (picture pixels).
 */
const PART_NAMES = { tank: 'Fuel left', ethanol: 'Ethanol blend', fuelQ: 'Fuel health', warmGbx: 'Gearbox temp (warming)', warmOil: 'Oil temp (warming)', warmClt: 'Coolant temp (warming)', tca: 'TCA (speed camera)', bsLeft: 'Blind spot left', bsRight: 'Blind spot right', outside: 'Outside temp', parking: 'Parking view', strip: 'Top bar', warm: 'Warm-up', battery: 'Battery', volts: '12 V', eta: 'Route', rev: 'Rev line', torque: 'Torque', power: 'Power', gear: 'Gear', mstripes: 'M stripes', source: 'Drive dots', warmTemps: 'Warm-up temp', rear: 'Rear angle', alerts: 'Alerts', avgZone: 'Average speed zone', nav: 'Directions' };
const PART_ORDER = ['strip', 'warm', 'battery', 'volts', 'eta', 'rev', 'torque', 'power', 'gear', 'mstripes', 'source', 'warmGbx', 'warmOil', 'warmClt', 'rear', 'alerts', 'avgZone', 'nav', 'parking', 'outside', 'bsLeft', 'bsRight', 'tca', 'tank', 'ethanol', 'fuelQ'];
const NAV_BOX = { x: 350, y: 62, w: 206, h: 148 };
function dialMetrics(o) {
    const ds = Math.max(0.7, Math.min(1.1, (o && o.dialScale) || 1));
    return { ds, dcy: 73 + SH + 46 * ds };
}
/** Where part id sits with no layout (picture pixels); ax / ay: the point it is zoomed about (the middle, or the edge its text is set against). */
function baseBox(id, o) {
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy, cx = 170 + XO;
    const c = (b) => Object.assign({ ax: b.x + b.w / 2, ay: b.y + b.h / 2 }, b);
    switch (id) {
        case 'parking': return c({ x: 208, y: 72, w: 144, h: 176 });   // the parking view (drawn by the app, shared/parking.js): the middle of the picture
        case 'strip': return c({ x: 0, y: 7, w: 560, h: 16 });
        case 'warm': return c({ x: 10, y: 29, w: 92, h: 18, ax: 10 });
        case 'battery': return c({ x: 106, y: 29, w: 144, h: 18, ax: 106 });
        case 'volts': return c({ x: 244, y: 29, w: 78, h: 18, ax: 244 });
        case 'outside': return c({ x: 236, y: 232, w: 88, h: 20, ax: 280 });   // 0.7.10 / 0.11.10: the middle of the picture, under the dials (move it in the Configurator)
        case 'eta': return c({ x: 300, y: 27, w: 250, h: 20, ax: 550 });
        case 'rev': return c({ x: 50, y: 62, w: 250, h: 30, ax: 50 });
        case 'torque': return c({ x: 75 + XO - 52 * ds, y: dcy - 50 * ds, w: 104 * ds, h: 124 * ds });
        case 'power': return c({ x: 265 + XO - 52 * ds, y: dcy - 50 * ds, w: 104 * ds, h: 124 * ds });
        case 'gear': return c({ x: cx - 32, y: dcy - 20, w: 64, h: 38 });
        case 'mstripes': return c({ x: cx - 31, y: dcy + 16, w: 62, h: 12 });
        case 'source': return c({ x: cx - 20, y: dcy + 28, w: 40, h: 16 });
        case 'warmGbx': return c({ x: 332, y: 214, w: 140, h: 22, ax: 332 });   // 0.7.41: the three warm-up temperatures, one under the other
        case 'warmOil': return c({ x: 332, y: 236, w: 140, h: 22, ax: 332 });
        case 'warmClt': return c({ x: 332, y: 258, w: 140, h: 22, ax: 332 });
        case 'rear': return c({ x: cx - 52, y: dcy + 62, w: 104, h: 18 });
        case 'tca': return c(Object.assign({}, Cam.BOX.max));   // 0.7.16 / 0.11.16: speed cameras ahead (GPS, OpenStreetMap)
        case 'bsLeft': return c(Object.assign({}, Bs.BOX.left));     // 0.7.15 / 0.11.15: the blind spot arcs at the picture's edges
        case 'bsRight': return c(Object.assign({}, Bs.BOX.right, { ax: Bs.BOX.right.x + Bs.BOX.right.w }));
        case 'alerts': return c({ x: 290, y: 21, w: 200, h: 34 });   // 0.7.14 / 0.11.14: the top status row (was bottom right, under BMW's own warnings)
        case 'avgZone': return c({ x: 350, y: 232, w: 206, h: 40 });
        case 'nav': return c(NAV_BOX);
        // the fuel: litres left, ethanol share and fuel health, one under the other at the bottom right (clear of BMW's own speed and signs)
        case 'tank': return c({ x: 456, y: 225, w: 96, h: 17, ax: 552 });
        case 'ethanol': return c({ x: 456, y: 242, w: 96, h: 17, ax: 552 });
        case 'fuelQ': return c({ x: 456, y: 259, w: 96, h: 17, ax: 552 });
        default: return null;
    }
}
/** A box with a layout { dx, dy, k } applied (zoom about its anchor, then the move). */
function boxWith(b, L) {
    L = L || {};
    const k = L.k || 1, dx = L.dx || 0, dy = L.dy || 0;
    return { x: b.ax + dx + (b.x - b.ax) * k, y: b.ay + dy + (b.y - b.ay) * k, w: b.w * k, h: b.h * k };
}
/** Every part's box with its layout applied: [{ id, name, x, y, w, h }] (picture pixels). */
function partBoxes(o) {
    const lay = (o && o.layout) || {};
    return PART_ORDER.map((id) => Object.assign({ id, name: PART_NAMES[id] }, boxWith(baseBox(id, o), lay[id])));
}
/** The drawing target for part id: cv itself with no layout, else cv moved and zoomed about the part's anchor. */
function partTarget(cv, id, o) {
    const L = o && o.layout && o.layout[id];
    if (!L || (!L.dx && !L.dy && (!L.k || L.k === 1))) return cv;
    const b = baseBox(id, o), k = L.k || 1;
    return affine(cv, k, b.ax - b.ax * k + (L.dx || 0), b.ay - b.ay * k + (L.dy || 0));
}

/** Run fn with part id's own colour (layout[id].col) in place of the theme's main colours. */
function tint(o, id, fn) {
    const col = o.layout && o.layout[id] && o.layout[id].col;
    if (!col) return fn();
    const sv = [WHITE, CELL, RPM, HOLD];
    WHITE = CELL = RPM = HOLD = col;
    try { return fn(); } finally { WHITE = sv[0]; CELL = sv[1]; RPM = sv[2]; HOLD = sv[3]; }
}

function drawHud(cv, d, o) {
    o = o || {};
    useTheme(o.theme);
    const show = o.show || {};
    if (show.slip !== false && d.slip) { drawSlip(cv, d.slip); return; }
    // a part shows only in the modes picked for it in the Configurator (SPORT / ELECTRIC / OTHER; d.mode is the car's now, none in the preview)
    const P = (id, fn) => { const L = o.layout && o.layout[id]; if (d.mode && L && Array.isArray(L.modes) && L.modes.indexOf(d.mode) < 0) return; tint(o, id, () => fn(partTarget(cv, id, o))); };
    P('strip', (cv) => { if (show.strip !== false) strip(cv, d); });
    // the status row: a dot for the warm-up state, the hybrid battery with its charge, 12 V (dimmed); the route on the right
    const T = 42, B = { align: 'left', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true }, DIM = DAY ? WHITE : withAlpha(WHITE, 0.62);
    P('warm', (cv) => {
        if (show.warm !== false && d.warm) {
            cv.circle(19, T - 5, 4.5, PLAIN ? WHITE : d.warm === 'WARM' ? GREEN : d.warm === 'WARMING' ? AMBER : BLUE);
            cv.text(d.warm, 30, T, 13, WHITE, B);
        }
    });
    P('battery', (cv) => {
        if (show.battery !== false && isNum(d.soc)) {
            const bx = 108, soc = Math.max(0, Math.min(100, d.soc));
            cv.roundRect(bx, T - 12, 28, 14, 4, withAlpha(WHITE, 0.25));
            if (soc > 1) cv.roundRect(bx + 1.5, T - 10.5, Math.max(3, 25 * soc / 100), 11, 3, soc < 20 ? WARN : PLAIN ? WHITE : GREEN);
            cv.text(Math.round(soc) + '%' + (isNum(d.kwh) ? '  ' + d.kwh.toFixed(1) + ' kWh' : ''), bx + 36, T, 13, soc < 20 ? WARN : WHITE, B);
        }
    });
    P('outside', (cv) => {     // 0.7.10: the outside temperature, "+5.5 °C" at the warm-up text's size, blue at 3 C or colder (the car's ice warning)
        const v = (d.trip || {}).outside;
        if (show.outside === true && isNum(v)) cv.text((v > 0 ? '+' : '') + v.toFixed(1) + ' \u00B0C', 280, 248, 13, v <= 3 && !PLAIN ? '#5AB4FF' : WHITE, { align: 'center', font: 'bold', literal: true });
    });
    P('volts', (cv) => { if (show.volts !== false && isNum(d.volts12)) cv.text('12 V ' + d.volts12.toFixed(1), 246, T, 13, d.volts12 < 12.5 ? RED : DIM, B); });
    // the route: arrival time in white, time left and distance dimmed (a ~ marks an estimate)
    P('eta', (cv) => {
        if (show.eta !== false && d.eta) {
            const e = d.eta, w = e.est ? '~' : '', rest = [];
            if (isNum(e.min)) rest.push(w + (e.min >= 60 ? Math.floor(e.min / 60) + ' h ' + (e.min % 60) + ' min' : e.min + ' min'));
            if (e.km !== undefined) rest.push(e.km + ' km');
            const t2 = rest.join('  \u00B7  ');
            // a delay the car reports, in the warning colour at the far right ("+5 min"), the rest moves left
            const dl = show.delay !== false && isNum(e.delay) && e.delay >= 1 ? '+' + (e.delay >= 60 ? Math.floor(e.delay / 60) + ' h ' + (e.delay % 60) + ' min' : e.delay + ' min') : '';
            let rx = 546;
            if (dl) { cv.text(dl, rx, T, 15, WARN, R); rx -= cv.textWidth(dl, 15, R) + 12; }
            if (t2) cv.text(t2, rx, T, 15, DIM, R);
            if (e.arrive) cv.text('ARR ' + w + e.arrive, rx - (t2 ? cv.textWidth(t2, 15, R) + 12 : 0), T, 15, WHITE, R);
        }
    });
    const zoneOn = !(o.show && o.show.avgZone === false) && !!d.zone, zoneMoved = !!(o.layout && ((o.layout.avgZone && (o.layout.avgZone.dx || o.layout.avgZone.dy)) || (o.layout.alerts && (o.layout.alerts.dx || o.layout.alerts.dy))));
    P('avgZone', (cv) => { if (zoneOn) drawAvgZone(cv, d, 450, 252); });
    P('alerts', (cv) => drawAlerts(cv, d));
    // 0.7.16 / 0.11.16: TCA, the next fixed speed camera ahead: its speed sign (or a camera mark) and the distance
    P('tca', (cv) => { if (d.tca) Cam.drawTca(cv, d.tca, Cam.BOX.max, AMBER, 20, { font: 'bold', literal: true }); });
    // 0.7.15 / 0.11.15: a car in the blind spot (the mirror's lane change lamp): an arc at that side, steady or blinking like the lamp
    { const bs = d.bs, now = Date.now();
        P('bsLeft', (cv) => { if (bs && bs.showL && Bs.lit(bs.left, bs.lsince, now)) Bs.drawArc(cv, 'left', Bs.BOX.left, PLAIN, bs.left === 2); });
        P('bsRight', (cv) => { if (bs && bs.showR && Bs.lit(bs.right, bs.rsince, now)) Bs.drawArc(cv, 'right', Bs.BOX.right, PLAIN, bs.right === 2); }); }   // 0.7.14: in the top row now, so no longer hidden under the average-speed card
    // the revs as a line on top, then the gear and the two dials (torque, power) under it; the right side is kept for the rich navigation
    P('rev', (cv) => { if (show.rpm !== false) revBar(cv, d, o); });
    const ds = dialMetrics(o).ds, dcy = dialMetrics(o).dcy;
    P('torque', (cv) => { if (show.torque !== false) dial(cv, 75 + XO, dcy, d.torquePct, d.torqueMax, d.torqueNm, 'NM', 'TORQUE', d.driveNm, show.max !== false, ds, undefined, d.driveNmRpm); });
    P('power', (cv) => { if (show.power !== false) dial(cv, 265 + XO, dcy, d.powerPct, d.powerMax, d.hp, 'HP', 'POWER', d.driveHp, show.max !== false, ds, undefined, d.driveHpRpm); });
    // between the two dials: the gear, the M stripes, then only dots for what drives the car (red = the engine, green = the electric
    // motor, both = hybrid; the all-white theme has no colours: E, EV or E EV), and while warming the part furthest from its warm temperature
    P('gear', (cv) => { if (show.gear !== false) cv.text(gearText(d), 170 + XO, dcy + 12, 38, WHITE, { align: 'center', font: 'num', literal: true }); });
    P('source', (cv) => {
        if (show.source !== false && d.src) {
            if (PLAIN) cv.text(d.src === 'ENGINE' ? 'E' : d.src === 'ELECTRIC' ? 'EV' : 'E EV', 170 + XO, dcy + 44, 14, WHITE, { align: 'center', font: 'bold', literal: true });
            else {
                const dots = d.src === 'HYBRID' ? ['#FF3B2F', '#3DFF93'] : [d.src === 'ENGINE' ? '#FF3B2F' : '#3DFF93'];
                dots.forEach((c, i) => cv.circle(170 + XO + (i - (dots.length - 1) / 2) * 16, dcy + 36, 5.5, c));
            }
        }
    });
    // while not warm: the temperature furthest from warm (OIL, CLT coolant, GBX gearbox; blue while cold, amber while warming) at the left edge,
    // and under it when it will be ready ("in 12 min", worked out from how fast it rises), "engine off" when only the engine warms it
    // 0.7.41: the warm-up temperatures are three parts of their own (gearbox oil, engine oil, coolant), each shown while it is not warm yet:
    // name and temperature (blue cold, amber warming), then when it will be ready ("12m", "off" with the engine off, "--" when it stalled).
    // Each one is placed, resized and switched on its own in the Configurator; the defaults stack them one under the other
    const WARM_PARTS = { warmGbx: ['GEARBOX', 'GBX'], warmOil: ['OIL', 'OIL'], warmClt: ['COOLANT', 'CLT'] };
    Object.keys(WARM_PARTS).forEach((id) => P(id, (cv) => {
        if (show[id] === false || !d.warm || d.warm === 'WARM' || !d.warmLate) return;
        const it = d.warmLate.find((x) => x.name === WARM_PARTS[id][0]);
        if (!it) return;
        const b = baseBox(id, o), y = b.y + 16, r = it.ready, a = WARM_PARTS[id][1] + ' ' + Math.round(it.v) + '\u00B0', t = r ? (r.off ? 'off' : r.stalled ? '--' : r.min + 'm') : '';
        const aw = cv.textWidth(a, 15, { align: 'left', font: 'bold', literal: true }), tw = t ? cv.textWidth(t, 15, { align: 'left', font: 'bold', literal: true }) : 0;
        cv.fillRect(b.x - 2, b.y + 1, aw + tw + 10, 20, '#000000');              // drawn on black so nothing shows through
        cv.text(a, b.x, y, 15, it.cold ? BLUE : AMBER, { align: 'left', font: 'bold', literal: true });
        if (t) cv.text(t, b.x + aw + 4, y, 15, WHITE, { align: 'left', font: 'bold', literal: true });
    }));
    P('rear', (cv) => { if (show.rear !== false && isNum(d.rearDeg)) cv.text('REAR ' + (d.rearDeg > 0.05 ? '+' : d.rearDeg < -0.05 ? '-' : '') + Math.abs(d.rearDeg).toFixed(1) + '\u00B0', 170 + XO, dcy + 76, 14, WHITE, { align: 'center', font: 'bold', literal: true }); });
    // the three M stripes, between the gear and what drives the car
    P('mstripes', (cv) => { if (MSTRIPE && show.mstripes !== false) MSTRIPE.forEach((c, i) => cv.quad([[141 + XO + i * 20, dcy + 19], [141 + XO + i * 20 + 18, dcy + 19], [141 + XO + i * 20 + 18, dcy + 24], [141 + XO + i * 20, dcy + 24]], c)); });
    // the fuel: litres in the tank (the car's signal), ethanol share and fuel quality (the engine unit, fuel.js); '--' until the car answers.
    // They give way to the average-speed card unless moved elsewhere
    const fu = d.fuel || {}, FUEL = { tank: ['FUEL', fu.litres, ' L'], ethanol: ['ETHANOL', fu.ethanol, '%'], fuelQ: ['HEALTH', fu.ron, ' RON'] };
    Object.keys(FUEL).forEach((id) => P(id, (cv) => {
        const L = o.layout && o.layout[id], moved = !!(L && (L.dx || L.dy));
        if (show[id] === false || (!moved && d.zone && !(o.show && o.show.avgZone === false))) return;
        const b = baseBox(id, o), v = FUEL[id][1];
        // a target band for the ethanol (Settings, e.g. "30-50"): amber outside it
        const band = id === 'ethanol' && isNum(v) ? String(fu.ethanolBand || '').split('-').map(Number) : [];
        const off = band.length === 2 && (v < band[0] || v > band[1]);
        cv.text(FUEL[id][0] + ' ' + (isNum(v) ? Math.round(v) + FUEL[id][2] : '--'), b.x + b.w, b.y + 16, 15, off ? AMBER : WHITE, { align: 'right', font: 'bold', literal: true });
    }));
    // an engine misfire (a cylinder's misfire count went up): always red, whatever the theme
    if (show.misfire !== false && d.misfire) cv.text('MISFIRE' + (d.misfire.cyl ? '  CYL ' + d.misfire.cyl : ''), 244, 262, 24, '#FF2D3C', { align: 'left', font: 'bold', literal: true });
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
    cv.text('Find the lines you can see whole, then set Zoom and Move', 140, 400, 14, '#FFFFFF', { align: 'left', font: 'bold', literal: true });
}

module.exports = { THEMES, IW, IH, SCENE, drawHud, drawTestPattern, gearText, affine, partBoxes, partTarget, baseBox, boxWith, PART_NAMES, PART_ORDER, NAV_BOX };
