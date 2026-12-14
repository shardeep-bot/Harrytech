'use strict';
/**
 * hud-draw-pro.js - HT HUD Pro's picture (0.10.0): the 0.9.16 look (thin angled rev bar of cells, two tick dials for torque and
 * power, the cell strip on top, the gear with RPM, E red / E green for the engine / electric motor) in the full visible HUD box
 * (560 x 280), every element its own part (moved, zoomed and coloured in the Configurator), plus HT HUD Max's ETA card with a
 * route progress line, its sign-style directions (hud-nav2.js) and alerts, torque / power as text, and the twin RPM + torque
 * meters (arc and bars). Nothing is filled behind it: black stays clear glass.
 */
const { withAlpha } = require('./kit/canvas');
const Bs = require('./blindspot');
const Cam = require('./cameras');   // 0.7.16 / 0.11.16: the TCA element (speed cameras ahead)   // 0.7.15 / 0.11.15: the blind spot arcs

const IW = 560, IH = 280;
const OY = 6;                                   // the 0.9.16 picture sits this much lower (the very top rows of the glass can be cut off)
const F15 = 15, F24 = 24;
const TX = (align) => ({ align, font: 'bsc', literal: true });
const TL = TX('left'), TC = TX('center'), TR = TX('right');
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
useTheme('classic');
const SCALE_MAX = 8000, CELLS = 46, RED_FROM = 0.85;
const isNum = (v) => typeof v === 'number' && isFinite(v);
const DIMA = '#C8CCD2';
const OUTW = 1.3;

/**
 * The journey line under the ETA card, as Google Maps draws it: the part driven in grey, a red arrow where the car is now, the part still
 * to go in blue with the traffic on it (e.traffic: [{ at, len, jam }] as fractions of the whole route; orange slow, red jam). Without
 * located traffic but with a delay from the car, the part still to go turns amber (red from 10 min). The plain (all-white) theme: white only.
 */
function journeyLine(cv, x0, y, w, e, dly) {
    const f = Math.max(0, Math.min(1, e.done)), xf = x0 + w * f, h = 4, ty = y - h / 2;
    const GREY = PLAIN ? withAlpha(WHITE, 0.4) : '#7C828A', AHEAD = PLAIN ? WHITE : '#3E8BFF', SLOW = PLAIN ? WHITE : '#FF9F1A', JAM = PLAIN ? WHITE : '#FF3B30';
    const traffic = Array.isArray(e.traffic) ? e.traffic : [];
    const ahead = !traffic.length && dly ? (e.delay >= 10 ? JAM : SLOW) : AHEAD;
    if (f > 0.003) cv.roundRect(x0, ty, Math.max(h, xf - x0), h, h / 2, GREY);
    if (f < 0.997) cv.roundRect(xf, ty, Math.max(h, x0 + w - xf), h, h / 2, ahead);
    traffic.forEach((t) => {                                                     // each slow / jam piece ahead of the car
        const a = Math.max(f, Math.min(1, t.at)), b = Math.max(a, Math.min(1, t.at + Math.max(0.025, t.len || 0)));
        if (b - a > 0.002) cv.roundRect(x0 + w * a, ty, Math.max(3, w * (b - a)), h, h / 2, PLAIN ? WHITE : t.jam ? JAM : SLOW);
        if (PLAIN) cv.fillRect(x0 + w * a, ty - 3, 2, h + 6, WHITE);              // white only: a tick marks where it starts
    });
    // the car: a red arrow pointing along the route, with a thin dark edge so it stands out on the line
    const pts = [[xf + 8, y], [xf - 6, y - 7], [xf - 2.5, y], [xf - 6, y + 7]];
    cv.fill(pts.map(([px, py]) => [px + (px > xf ? 1.5 : -1.5), py + (py < y ? -1.5 : py > y ? 1.5 : 0)]), [0, 0, 0, 255]);
    cv.fill(pts, PLAIN ? WHITE : '#FF3B30');
}

function outlineRect(cv, x, y, w, h, col, t) { t = t || OUTW; cv.fillRect(x, y, w, t, col); cv.fillRect(x, y + h - t, w, t, col); cv.fillRect(x, y, t, h, col); cv.fillRect(x + w - t, y, t, h, col); }
function outlineArc(cv, cx, cy, r0, r1, a0, a1, col, t) {
    t = t || OUTW;
    cv.arc(cx, cy, r0, r0 + t, a0, a1, col); cv.arc(cx, cy, r1 - t, r1, a0, a1, col);
    [a0, a1].forEach((a) => { const s = Math.sin(a * Math.PI / 180), c = Math.cos(a * Math.PI / 180); cv.line(cx + r0 * s, cy - r0 * c, cx + r1 * s, cy - r1 * c, t, col); });
}

// the rev bar: climbs from the bottom left, then runs flat to the right (0.9.16's, OY lower)
const RAIL = [[14, 112 + OY], [52, 66 + OY], [68, 54 + OY], [88, 50 + OY], [546, 50 + OY]];
const SEG = [];
let TOTAL = 0;
for (let i = 0; i + 1 < RAIL.length; i++) { const l = Math.hypot(RAIL[i + 1][0] - RAIL[i][0], RAIL[i + 1][1] - RAIL[i][1]); SEG.push(l); TOTAL += l; }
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
/** A lit cell is solid, an unlit one a thin outline. */
function cell(cv, q, col, lit) {
    if (lit) { cv.quad(q, col); return; }
    cv.stroke(q.concat([q[0]]), 2, withAlpha(col, 0.9));
}
/** Revs (0.9.16): 0 to 4000 rpm takes 70 % of the bar, 4000 to 8000 the last 30 %. */
const KNEE_RPM = 4000, KNEE_POS = 0.7;
const posOf = (rpm) => (rpm <= KNEE_RPM ? KNEE_POS * rpm / KNEE_RPM : KNEE_POS + (1 - KNEE_POS) * (Math.min(rpm, SCALE_MAX) - KNEE_RPM) / (SCALE_MAX - KNEE_RPM));
const rpmOf = (t) => (t <= KNEE_POS ? t / KNEE_POS * KNEE_RPM : KNEE_RPM + (t - KNEE_POS) / (1 - KNEE_POS) * (SCALE_MAX - KNEE_RPM));
/** 0.11.4: the electric motor's drive and recuperation (0..1) while the engine is off, else null. */
function evOff(d) {
    if (isNum(d.rpm) && d.rpm >= 400) return null;
    const dr = isNum(d.evDriveShare) ? d.evDriveShare : null, rg = isNum(d.evRegenShare) ? d.evRegenShare : null;
    if (dr === null && rg === null) return null;
    return { drive: Math.max(0, Math.min(1, dr || 0)), regen: Math.max(0, Math.min(1, rg || 0)) };
}
function revBar(cv, d, o) {
    const rpm = isNum(d.rpm) ? d.rpm : 0, redline = o.redline || 6500;
    const ev = evOff(d);
    if (ev) {                     // engine off: the same bar shows the electric drive in blue, the recuperation on a green line under it
        for (let k = 0; k < CELLS; k++) cell(cv, quad(at(k / CELLS), at((k + 0.8) / CELLS), 5), BLUE, (k + 0.5) / CELLS <= ev.drive);
        const M = 120, OFF = 10;
        for (let i = 0; i < M; i++) {
            const a = at(i / M), b = at((i + 1) / M), on = (i + 0.5) / M <= ev.regen;
            cv.line(a.x + a.nx * OFF, a.y + a.ny * OFF, b.x + b.nx * OFF, b.y + b.ny * OFF, on ? 3.5 : 1, on ? GREEN : withAlpha(GREEN, 0.55));
        }
        const rg = ev.regen > 0.01;   // the start label: EV in blue, REGEN in green while it recuperates
        cv.text(rg ? 'REGEN' : 'EV', at(0).x + (rg ? 16 : 26), at(0).y + 4, 14, rg ? GREEN : BLUE, { align: rg ? 'left' : 'center', font: 'bold', literal: true });
        [25, 50, 75, 100].forEach((v) => { const p = at(v / 100); cv.text(String(v), Math.min(IW - 14, p.x), p.y + 27, 14, WHITE, { align: 'center', font: 'bold', literal: true }); });
        return;
    }
    for (let k = 0; k < CELLS; k++) {
        const mid = rpmOf((k + 0.5) / CELLS);
        cell(cv, quad(at(k / CELLS), at((k + 0.8) / CELLS), 5), mid >= redline - 300 ? RPMRED : RPM, mid <= rpm);
    }
    [1, 2, 3, 4, 6, 8].forEach((v) => {
        const p = at(posOf(v * 1000));
        cv.text(String(v), Math.min(IW - 8, p.x), p.y + 20, 14, WHITE, { align: 'center', font: 'bold', literal: true });
    });
}
/** A round dial of thin ticks (0.9.16), 270 degrees; the held peak is one amber tick. */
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
/** The cell strip on top (0.9.16): regen (green) left of the middle, electric drive right of it, from the cluster's eDRIVE needle. */
function strip(cv, d) {
    const c0 = 280, w = 7.5, step = 9.2, n = 28;
    const rg = isNum(d.evRegen) ? Math.round(d.evRegen / 100 * n) : 0, dr = isNum(d.evDrive) ? Math.round(d.evDrive / 100 * n) : 0;
    const box = (x0, lit, col) => {
        const q = [[x0, 3 + OY], [x0 + w, 3 + OY], [x0 + w, 9 + OY], [x0, 9 + OY]];
        if (lit) cv.quad(q, col); else cv.stroke(q.concat([q[0]]), 1.4, withAlpha(col, 0.5));
    };
    for (let i = 0; i < n; i++) { box(c0 - 5 - (i + 1) * step, i < rg, GREEN); box(c0 + 5 + i * step, i < dr, CELL); }
}
function drawSlip(cv, s) {
    const B = { align: 'left', font: 'bold', literal: true }, C = { align: 'center', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true };
    const RD = PLAIN ? WHITE : '#FF2D3C';
    cv.text(s.title, 14, 44 + 42, 28, RD, B);
    cv.text(s.sub, 14, 80 + 42, 20, WHITE, B);
    const secs = Math.max(0, Math.ceil((s.until - Date.now()) / 1000));
    cv.text(secs + ' s', 14, 176 + 42, 22, AMBER, B);
    const rect = (x, y, w, h, col, t) => { cv.line(x, y, x + w, y, t, col); cv.line(x + w, y, x + w, y + h, t, col); cv.line(x + w, y + h, x, y + h, t, col); cv.line(x, y + h, x, y, t, col); };
    rect(358, 18 + 42, 52, 160, WHITE, 2);                       // the car's body
    const pos = { FL: [270, 22 + 42], FR: [418, 22 + 42], RL: [270, 108 + 42], RR: [418, 108 + 42] };
    Object.keys(pos).forEach((k) => {
        const bad = s.bad.indexOf(k) >= 0, col = bad ? RD : WHITE, x = pos[k][0], y = pos[k][1];
        rect(x, y, 70, 66, col, bad ? 5 : 2);
        cv.text(String(s.wheels[k]), x + 35, y + 36, 32, col, C);
        cv.text(k, x + 35, y + 58, 15, col, C);
    });
    cv.text('CAR', 550, 60 + 42, 16, WHITE, R);
    cv.text(String(s.car), 550, 90 + 42, 28, WHITE, R);
    cv.text('km/h', 550, 112 + 42, 15, WHITE, R);
}


/**
 * RPM + torque bars (0.6.2): two straight bars, one over the other, each with its short name on the left and its value on the right.
 * RPM: thin outline, filled with the revs, ticks every 1000 rpm under it, amber from 1000 rpm before the limit and red from the limit
 * (only once reached; a white tick marks where they start). Torque: the same bar for the torque, the held peak as a short bar.
 * 250 x 40 picture pixels, its top left at (ox, oy).
 */
function mBar(cv, d, o, ox, oy) {
    const rpm = isNum(d.rpm) ? Math.max(0, Math.min(SCALE_MAX, d.rpm)) : 0, redline = o.redline || 6500;
    const LX = ox, BX = ox + 38, BW = 146, VX = ox + 250, H = 10;
    const yFrom = redline - 1000, rFrom = redline - 300, X = (r) => BX + BW * Math.max(0, Math.min(1, r / SCALE_MAX));
    const L = { align: 'left', font: 'bsc', literal: true }, R = { align: 'right', font: 'bsc', literal: true };
    // RPM
    let y = oy + 4;
    cv.text('RPM', LX, y + 9, 15, WHITE, L);
    outlineRect(cv, BX, y, BW, H, RPM);
    if (rpm > 20) cv.fillRect(BX, y, Math.min(X(rpm), X(yFrom)) - BX, H, RPM);
    if (rpm > yFrom) cv.fillRect(X(yFrom), y, Math.min(X(rpm), X(rFrom)) - X(yFrom), H, AMBER);
    if (rpm > rFrom) cv.fillRect(X(rFrom), y, X(rpm) - X(rFrom), H, RED);
    cv.fillRect(X(rFrom), y - 3, 1.5, H + 6, WHITE);
    for (let k = 1; k < 8; k++) cv.fillRect(X(k * 1000) - 0.75, y + H + 2, 1.5, k % 2 ? 3 : 5, WHITE);
    cv.text(isNum(d.rpm) ? String(Math.round(d.rpm / 10) * 10) : '--', VX, y + 12, 24, rpm > rFrom ? RED : WHITE, R);
    // torque
    y = oy + 25;
    const tq = isNum(d.torquePct) ? Math.max(0, Math.min(100, d.torquePct)) / 100 : 0, pk = isNum(d.torqueMax) ? Math.max(0, Math.min(100, d.torqueMax)) / 100 : 0;
    cv.text('NM', LX, y + 9, 15, WHITE, L);
    outlineRect(cv, BX, y, BW, H, WHITE);
    if (tq > 0.005) cv.fillRect(BX, y, BW * tq, H, WHITE);
    if (pk > tq + 0.01) cv.fillRect(BX + BW * pk - 1.5, y - 2, 3, H + 4, HOLD);
    cv.text(isNum(d.torqueNm) ? String(Math.round(d.torqueNm)) : '--', VX, y + 12, 24, WHITE, R);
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
    const BIG = F24, SMALL = F15, L = TL, C = TC, num = (v) => (isNum(v) ? String(Math.round(v)) : '--');
    cv.circle(cx - 78, y, 21, RED); cv.circle(cx - 78, y, 16, '#FFFFFF');
    cv.text(z.limit > 0 ? String(z.limit) : '?', cx - 78, y + 7, z.limit > 99 ? SMALL : BIG, '#000000', C);   // ?: the zone's limit is not mapped
    const x0 = cx - 50, colOf = (v) => (!isNum(v) || !(z.limit > 0) ? WHITE : v <= z.limit ? WHITE : v <= z.limit + 3 ? AMBER : RED);
    if (z.state === 'ahead') {
        const dist = z.m >= 1000 ? (z.m / 1000).toFixed(1) + ' km' : Math.round(z.m / 10) * 10 + ' m';
        cv.text('AVG ZONE', x0, y - 3, SMALL, DAY ? WHITE : DIMA, L);
        cv.text(dist, x0, y + 17, SMALL, WHITE, L);
        return;
    }
    const w = cv.text(num(z.avg), x0, y + 9, BIG, colOf(z.avg), L);
    cv.text('avg', x0 + (isNum(w) && w > 0 ? w : cv.textWidth(num(z.avg), BIG, L)) + 5, y + 9, SMALL, DAY ? WHITE : DIMA, L);
    const rx = cx + 34;
    if (z.state === 'done') { cv.text('zone end', rx, y + 9, SMALL, DAY ? WHITE : DIMA, L); return; }
    if (z.maxRest === undefined) { cv.text(isNum(z.kmLeft) ? z.kmLeft.toFixed(1) + ' km' : '', rx, y + 9, SMALL, DAY ? WHITE : DIMA, L); return; }   // no limit: km left only
    const over = z.maxRest === null || (isNum(z.maxRest) && z.maxRest < 40);
    const fast = !over && isNum(z.kmh) && z.kmh > z.maxRest + 1;                 // driving faster than the rest allows: amber
    cv.text(over ? 'OVER' : 'max ' + num(z.maxRest), rx, y - 3, SMALL, over ? RED : fast ? AMBER : WHITE, L);
    cv.text(isNum(z.kmLeft) ? z.kmLeft.toFixed(1) + ' km' : '', rx, y + 17, SMALL, DAY ? WHITE : DIMA, L);
}

// 0.7.14 / 0.11.14: the alerts (CAM, JAM, traffic light...) sit in the top status row, after 12 V, clear of BMW's own warnings lower down
const ALERT_AT = { cx: 458, y: 33 };
function drawAlerts(cv, d) {
    const list = Array.isArray(d.alerts) ? d.alerts : [];
    if (!list.length) return;
    const near = {};
    list.forEach((x) => { const o = near[x.kind]; if (!o || (x.m !== null && (o.m === null || x.m < o.m))) near[x.kind] = x; });
    const shown = ['camera', 'light', 'limit', 'traffic', 'hazard'].filter((k) => near[k]).map((k) => near[k]);
    const x = shown[Math.floor(Date.now() / 3000) % shown.length];
    const dist = x.m === null ? '' : x.m >= 1000 ? (x.m / 1000).toFixed(1) + ' km' : Math.round(x.m / 10) * 10 + ' m';
    const cx = ALERT_AT.cx, y = ALERT_AT.y;
    if (x.kind === 'limit') {                                        // the limit as a round sign
        cv.circle(cx - 50, y, 21, RED); cv.circle(cx - 50, y, 16, '#FFFFFF');
        cv.text(x.limit ? String(x.limit) : '!', cx - 50, y + 8, x.limit && x.limit > 99 ? F15 : F24, '#000000', TC);
        if (dist) cv.text(dist, cx - 22, y + 8, F24, DAY ? WHITE : DIMA, TL);
        return;
    }
    if (x.kind === 'light') {                                        // 0.7.14 / 0.11.14: a traffic light ahead (OpenStreetMap), an icon and the distance
        const tw = dist ? cv.textWidth(dist, F24, TL) : 0, w = 26 + tw + 18, x0 = cx - w / 2;
        cv.roundRect(x0, y - 17, w, 34, 8, AMBER);
        cv.roundRect(x0 + 8, y - 13, 12, 26, 4, '#000000');
        cv.circle(x0 + 14, y - 7, 3, '#FF3B30'); cv.circle(x0 + 14, y, 3, '#FFB000'); cv.circle(x0 + 14, y + 7, 3, '#34C759');
        if (dist) cv.text(dist, x0 + 26 + tw / 2, y + 8, F24, '#000000', TC);
        return;
    }
    const word = x.kind === 'camera' ? 'CAM' : x.kind === 'traffic' ? 'JAM' : 'CAUTION', col = x.kind === 'traffic' ? RED : AMBER;
    const tx = word + (dist ? ' ' + dist : ''), w = Math.min(190, cv.textWidth(tx, F24, TL) + 24);
    cv.roundRect(cx - w / 2, y - 17, w, 34, 8, col);
    cv.text(tx, cx, y + 8, F24, '#000000', TC);
}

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


/* ---- the parts ---- */
const PART_NAMES = { tca: 'TCA (speed camera)', bsLeft: 'Blind spot left', bsRight: 'Blind spot right', parking: 'Parking view', outside: 'Outside temperature', strip: 'Top strip', warm: 'Warm-up', battery: 'Battery', volts: '12 V', source: 'Engine / electric (E E)', rev: 'Rev bar', rpmText: 'RPM text',
    torque: 'Torque dial', power: 'Power dial', torqueText: 'Torque (text only)', powerText: 'Power (text only)', mBar: 'RPM + torque bars',
    gear: 'Gear', mstripes: 'M stripes', warmTemps: 'Warm-up temps', rear: 'Rear angle', eta: 'ETA card', alerts: 'Alerts', avgZone: 'Average speed zone', nav: 'Directions' };
const PART_ORDER = ['strip', 'warm', 'battery', 'volts', 'outside', 'source', 'rev', 'rpmText', 'torque', 'power', 'torqueText', 'powerText', 'mBar', 'gear', 'mstripes', 'warmTemps', 'rear', 'eta', 'alerts', 'avgZone', 'nav', 'parking', 'bsLeft', 'bsRight', 'tca'];
const NAV_BOX = { x: 118, y: 84, w: 206, h: 148 };
const dialMetrics = (o) => { const ds = Math.max(0.7, Math.min(1, (o && o.dialScale) || 0.9)); return { ds, dcy: 120 - 60 * (1 - ds) + OY }; };
function baseBox(id, o) {
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy;
    const c = (b) => Object.assign({ ax: b.x + b.w / 2, ay: b.y + b.h / 2 }, b);
    const dialBox = (cx) => c({ x: cx - 50 * ds, y: dcy - 48 * ds, w: 100 * ds, h: 124 * ds });
    switch (id) {
        case 'parking': return c({ x: 208, y: 72, w: 144, h: 176 });   // the parking view (drawn by the app, shared/parking.js): the middle of the picture
        case 'strip': return c({ x: 0, y: 6, w: 560, h: 12 });
        case 'warm': return c({ x: 10, y: 24, w: 80, h: 18, ax: 14 });
        case 'battery': return c({ x: 92, y: 24, w: 130, h: 18, ax: 96 });
        case 'volts': return c({ x: 222, y: 24, w: 80, h: 18, ax: 226 });
        case 'outside': return c({ x: 236, y: 232, w: 88, h: 20, ax: 280 });   // 0.7.10 / 0.11.10: the middle of the picture, under the dials (move it in the Configurator)
        case 'rpmText': return c({ x: 326, y: 22, w: 120, h: 20, ax: 330 });
        case 'source': return c({ x: 512, y: 22, w: 38, h: 20, ax: 548 });
        case 'rev': return c({ x: 8, y: 48, w: 546, h: 92 });
        case 'torque': return dialBox(395);
        case 'power': return dialBox(495);
        case 'gear': return c({ x: 12, y: 136, w: 76, h: 34, ax: 14 });
        case 'mstripes': return c({ x: 12, y: 174, w: 68, h: 10, ax: 14 });
        case 'rear': return c({ x: 12, y: 189, w: 100, h: 16, ax: 14 });
        case 'warmTemps': return c({ x: 118, y: 92, w: 176, h: 90 });
        case 'torqueText': return c({ x: 395 - 45, y: dcy - 28, w: 90, h: 50 });
        case 'powerText': return c({ x: 495 - 45, y: dcy - 28, w: 90, h: 50 });
        case 'mBar': return c({ x: 96, y: 44, w: 250, h: 40 });
        case 'eta': return c({ x: 350, y: 204, w: 200, h: 54, ax: 550 });
        case 'tca': return c(Object.assign({}, Cam.BOX.pro));   // 0.7.16 / 0.11.16: speed cameras ahead (GPS, OpenStreetMap)
        case 'bsLeft': return c(Object.assign({}, Bs.BOX.left));     // 0.7.15 / 0.11.15: the blind spot arcs at the picture's edges
        case 'bsRight': return c(Object.assign({}, Bs.BOX.right, { ax: Bs.BOX.right.x + Bs.BOX.right.w }));
        case 'alerts': return c({ x: 358, y: 16, w: 200, h: 34 });   // 0.7.14 / 0.11.14: the top status row (was bottom right, under BMW's own warnings)
        case 'avgZone': return c({ x: 110, y: 206, w: 200, h: 40 });
        case 'nav': return c(NAV_BOX);
        default: return null;
    }
}
function boxWith(b, L) {
    L = L || {};
    const k = L.k || 1, dx = L.dx || 0, dy = L.dy || 0;
    return { x: b.ax + dx + (b.x - b.ax) * k, y: b.ay + dy + (b.y - b.ay) * k, w: b.w * k, h: b.h * k };
}
function partBoxes(o) {
    const lay = (o && o.layout) || {};
    return PART_ORDER.map((id) => Object.assign({ id, name: PART_NAMES[id] }, boxWith(baseBox(id, o), lay[id])));
}
function partTarget(cv, id, o) {
    const L = o && o.layout && o.layout[id];
    if (!L || (!L.dx && !L.dy && (!L.k || L.k === 1))) return cv;
    const b = baseBox(id, o), k = L.k || 1;
    return affine(cv, k, b.ax - b.ax * k + (L.dx || 0), b.ay - b.ay * k + (L.dy || 0));
}
function tint(o, id, fn) {
    const col = o.layout && o.layout[id] && o.layout[id].col;
    if (!col) return fn();
    const sv = [WHITE, CELL, RPM, HOLD];
    WHITE = CELL = RPM = HOLD = col;
    try { return fn(); } finally { WHITE = sv[0]; CELL = sv[1]; RPM = sv[2]; HOLD = sv[3]; }
}
const moved = (o, id) => { const L = o.layout && o.layout[id]; return !!(L && (L.dx || L.dy)); };

function drawHud(cv, d, o) {
    o = o || {};
    useTheme(o.theme);
    const show = o.show || {};
    if (show.slip !== false && d.slip) { drawSlip(cv, d.slip); return; }
    // a part shows only in the modes picked for it in the Configurator (SPORT / ELECTRIC / OTHER; d.mode is the car's now, none in the preview)
    const P = (id, fn) => { const L = o.layout && o.layout[id]; if (d.mode && L && Array.isArray(L.modes) && L.modes.indexOf(d.mode) < 0) return; tint(o, id, () => fn(partTarget(cv, id, o))); };
    const T = 31 + OY, B = { align: 'left', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true };
    P('strip', (cv) => { if (show.strip !== false) strip(cv, d); });
    P('rev', (cv) => { if (show.rpm !== false) revBar(cv, d, o); });
    P('warm', (cv) => { if (show.warm !== false && d.warm) cv.text(d.warm, 14, T, 14, d.warm === 'WARM' ? GREEN : d.warm === 'WARMING' ? AMBER : BLUE, B); });
    P('battery', (cv) => { if (show.battery !== false && isNum(d.soc)) cv.text('EV ' + Math.round(d.soc) + '%' + (isNum(d.kwh) ? ' ' + d.kwh.toFixed(1) + ' kWh' : ''), 96, T, 14, d.soc < 20 ? AMBER : WHITE, B); });
    P('outside', (cv) => {     // 0.11.5: the outside temperature, blue at 3 C or colder (the car's own ice warning)
        const v = (d.trip || {}).outside;
        if (show.outside === true && isNum(v)) cv.text((v > 0 ? '+' : '') + v.toFixed(1) + ' \u00B0C', 280, 248, 14, v <= 3 && !PLAIN ? '#5AB4FF' : WHITE, { align: 'center', font: 'bold', literal: true });
    });
    P('volts', (cv) => { if (show.volts !== false && isNum(d.volts12)) cv.text('12 V ' + d.volts12.toFixed(1), 226, T, 14, d.volts12 < 12.5 ? RED : WHITE, B); });
    // the engine speed as text (0.9.16's label next to the gear, now on the status row)
    P('rpmText', (cv) => { if (show.rpmText !== false) cv.text('RPM ' + (isNum(d.rpm) ? Math.round(d.rpm) : '--'), 330, T, 16, WHITE, B); });
    // what drives the car: E in red = the engine, E in green = the electric motor, both when hybrid (all-white theme: E, EV, E EV)
    P('source', (cv) => {
        if (show.source === false || !d.src) return;
        if (PLAIN) cv.text(d.src === 'ENGINE' ? 'E' : d.src === 'ELECTRIC' ? 'EV' : 'E EV', 546, T, 16, WHITE, R);
        else if (d.src === 'HYBRID') { cv.text('E', 546, T, 16, '#3DFF93', R); cv.text('E', 530, T, 16, '#FF3B2F', R); }
        else cv.text('E', 546, T, 16, d.src === 'ENGINE' ? '#FF3B2F' : '#3DFF93', R);
    });
    P('warmTemps', (cv) => {
        if (show.warmTemps !== false && d.warm && d.warm !== 'WARM' && d.warmLate && d.warmLate.length) {
            d.warmLate.slice(0, 3).forEach((x, i) => {
                const col = x.cold ? BLUE : AMBER, y = 110 + i * 30;
                cv.text(x.name, 120, y, 18, WHITE, B);
                cv.text(Math.round(x.v) + '°C', 254, y, 22, col, R);
                const r = x.ready;                                             // 0.11.1: when it will be ready, as the Warm-Up app shows it
                cv.text(r ? (r.off ? 'engine off' : r.stalled ? 'not rising' : 'in ' + r.min + ' min') : '', 262, y, 15, WHITE, B);
            });
        }
    });
    P('gear', (cv) => { if (show.gear !== false) cv.text(gearText(d), 14, 166, 38, WHITE, { align: 'left', font: 'num', literal: true }); });
    P('mstripes', (cv) => { if (MSTRIPE && show.mstripes !== false) MSTRIPE.forEach((c, i) => cv.quad([[14 + i * 22, 176], [14 + i * 22 + 20, 176], [14 + i * 22 + 20, 182], [14 + i * 22, 182]], c)); });
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy;
    P('torque', (cv) => { if (show.torque !== false) dial(cv, 395, dcy, d.torquePct, d.torqueMax, d.torqueNm, 'NM', 'TORQUE', d.driveNm, show.max !== false, ds); });
    P('power', (cv) => { if (show.power !== false) dial(cv, 495, dcy, d.powerPct, d.powerMax, d.hp, 'HP', 'POWER', d.driveHp, show.max !== false, ds); });
    P('rear', (cv) => { if (show.rear !== false && isNum(d.rearDeg)) cv.text('REAR ' + (d.rearDeg > 0.05 ? '+' : d.rearDeg < -0.05 ? '-' : '') + Math.abs(d.rearDeg).toFixed(1) + '°', 14, 199, 15, WHITE, B); });
    // torque and power as text, the highest of the drive under each (off until switched on)
    const txt = (id, x, v, unit, max) => P(id, (cv) => {
        if (show[id] !== true) return;
        const b = baseBox(id, o);
        const n = isNum(v) ? String(Math.round(v)) : '--', nw = cv.textWidth(n, 34, TL), uw = cv.textWidth(unit, F15, TL), x0 = b.x + (b.w - nw - 4 - uw) / 2;
        cv.text(n, x0, b.y + 30, 34, WHITE, TL); cv.text(unit, x0 + nw + 4, b.y + 30, F15, WHITE, TL);
        cv.text('MAX ' + (isNum(max) && max > 0 ? Math.round(max) : '--'), b.x + b.w / 2, b.y + 48, F15, DIMA, TC);
    });
    txt('torqueText', 238, d.torqueNm, 'NM', d.driveNm);
    txt('powerText', 294, d.hp, 'HP', d.driveHp);
    // the twin RPM + torque meters (off until switched on; switching one on switches the rev bar off)
    P('mBar', (cv) => { if (show.mBar === true) { const b = baseBox('mBar', o); mBar(cv, d, o, b.x, b.y); } });
    // alerts ahead; while one shows in its usual place the ETA card under it steps aside
    const alerting = show.alerts !== false && Array.isArray(d.alerts) && d.alerts.length > 0;
    const zoneOn = show.avgZone !== false && !!d.zone;
    P('avgZone', (cv) => { if (zoneOn) drawAvgZone(cv, d, 210, 226); });            // bottom left, so the ETA card stays
    P('alerts', (cv) => { if (show.alerts !== false) drawAlerts(cv, d); });
    // 0.7.16 / 0.11.16: TCA, the next fixed speed camera ahead: its speed sign (or a camera mark) and the distance
    P('tca', (cv) => { if (d.tca) Cam.drawTca(cv, d.tca, Cam.BOX.pro, AMBER, F24, TL); });
    // 0.7.15 / 0.11.15: a car in the blind spot (the mirror's lane change lamp): an arc at that side, steady or blinking like the lamp
    { const bs = d.bs, now = Date.now();
        P('bsLeft', (cv) => { if (bs && bs.showL && Bs.lit(bs.left, bs.lsince, now)) Bs.drawArc(cv, 'left', Bs.BOX.left, PLAIN, bs.left === 2); });
        P('bsRight', (cv) => { if (bs && bs.showR && Bs.lit(bs.right, bs.rsince, now)) Bs.drawArc(cv, 'right', Bs.BOX.right, PLAIN, bs.right === 2); }); }
    P('eta', (cv) => {
        if (show.eta === false || !d.eta || (alerting && !moved(o, 'eta') && !moved(o, 'alerts'))) return;
        const e = d.eta, w = e.est ? '~' : '', cols = [];
        const dly = show.delay !== false && isNum(e.delay) && e.delay >= 1;
        if (e.arrive) cols.push([w + e.arrive, 'arrival', WHITE]);
        if (isNum(e.min)) cols.push(e.min >= 60 ? [w + Math.floor(e.min / 60) + ':' + ('0' + (e.min % 60)).slice(-2), 'h:min' + (dly ? ' +' + e.delay : ''), dly ? WARN : GREEN] : [w + e.min, 'min' + (dly ? ' +' + e.delay : ''), dly ? WARN : GREEN]);
        if (e.km !== undefined) cols.push([String(e.km), 'km', WHITE]);
        if (!cols.length) return;
        const X0 = 350, CW = 200, Y0 = 204, cw = CW / cols.length;
        cols.forEach((c, i) => {
            const cx = X0 + cw * (i + 0.5);
            cv.text(c[0], cx, Y0 + 22, F24, c[2], TC);
            cv.text(c[1], cx, Y0 + 38, F15, DIMA, TC);
        });
        // the route so far: driven grey, the car's arrow, still to go blue with the traffic on it
        if (isNum(e.done)) journeyLine(cv, X0, Y0 + 46 + 3, CW, e, dly);
    });
    if (show.misfire !== false && d.misfire) cv.text('MISFIRE' + (d.misfire.cyl ? '  CYL ' + d.misfire.cyl : ''), 120, 198, 24, '#FF2D3C', B);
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
