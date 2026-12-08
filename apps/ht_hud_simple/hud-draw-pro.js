'use strict';
/**
 * hud-draw-pro.js - HT HUD Pro's picture (0.10.0): the 0.9.16 look (thin angled rev bar of cells, two tick dials for torque and
 * power, the cell strip on top, the gear with RPM, E red / E green for the engine / electric motor) in the full visible HUD box
 * (560 x 280), every element its own part (moved, zoomed and coloured in the Configurator), plus HT HUD Max's ETA card with a
 * route progress line, its sign-style directions (hud-nav2.js) and alerts, torque / power as text, and the twin RPM + torque
 * meters (arc and bars). Nothing is filled behind it: black stays clear glass.
 */
const { withAlpha } = require('./kit/canvas');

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
    RPM = t.RPM; RPMRED = t.RPMRED; PLAIN = !!t.PLAIN; WHITE = t.WHITE; CELL = t.CELL; RED = t.RED; AMBER = t.AMBER; HOLD = t.HOLD; GREEN = t.GREEN; BLUE = t.BLUE; MSTRIPE = t.MSTRIPE || null;
    DAY = !!t.DAY; WARN = t.WARN || t.AMBER;
}
useTheme('classic');
useTheme('classic');
const SCALE_MAX = 8000, CELLS = 46, RED_FROM = 0.85;
const isNum = (v) => typeof v === 'number' && isFinite(v);
const DIMA = '#C8CCD2';
const OUTW = 1.3;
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
function revBar(cv, d, o) {
    const rpm = isNum(d.rpm) ? d.rpm : 0, redline = o.redline || 6500;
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

function mArc(cv, d, o, cx, cy) {
    const A0 = 360 - 32, A1 = 360 + 32, SP = A1 - A0, rail = 108;
    const pt = (r, a) => [cx + r * Math.sin(a * Math.PI / 180), cy - r * Math.cos(a * Math.PI / 180)];
    const rpm = isNum(d.rpm) ? Math.max(0, Math.min(SCALE_MAX, d.rpm)) : 0, redline = o.redline || 6500;
    const ang = (r) => A0 + SP * Math.max(0, Math.min(1, r / SCALE_MAX));
    const r0 = rail - 14, r1 = rail - 3;                              // the revs' band
    const yFrom = redline - 1000, rFrom = redline - 300;
    outlineArc(cv, cx, cy, r0, r1, A0, A1, RPM);
    const live = ang(rpm);
    if (rpm > 20) cv.arc(cx, cy, r0, r1, A0, Math.min(live, ang(yFrom)), RPM);
    if (rpm > yFrom) cv.arc(cx, cy, r0, r1, ang(yFrom), Math.min(live, ang(rFrom)), AMBER);
    if (rpm > rFrom) cv.arc(cx, cy, r0, r1, ang(rFrom), live, RED);
    [yFrom, rFrom].forEach((r) => { const a = ang(r), p = pt(r0 - 2, a), q = pt(r1 + 2, a); cv.line(p[0], p[1], q[0], q[1], OUTW, WHITE); });
    cv.arc(cx, cy, rail - 1.5, rail + 0.5, A0 - 1.5, A1 + 1.5, WHITE);                  // the rail
    for (let k = 0; k <= 8; k++) { const a = ang(k * 1000), p = pt(rail - 2, a), q = pt(rail - 7, a); cv.line(p[0], p[1], q[0], q[1], 1.6, withAlpha(WHITE, 0.85)); }
    // the torque cells
    const n = 8, gap = 2.6, cw = SP / n, ro0 = rail + 5, ro1 = rail + 17;
    const lit = isNum(d.torquePct) ? Math.round(Math.max(0, Math.min(100, d.torquePct)) / 100 * n) : 0;
    for (let i = 0; i < n; i++) {
        const a0 = A0 + i * cw + gap / 2, a1 = A0 + (i + 1) * cw - gap / 2, col = i >= 7 ? RED : i >= 6 ? AMBER : CELL;
        if (i < lit) cv.arc(cx, cy, ro0, ro1, a0, a1, col);
        else outlineArc(cv, cx, cy, ro0, ro1, a0, a1, WHITE);
    }
}

function mBar(cv, d, o, ox, oy) {
    const W = 250, rpm = isNum(d.rpm) ? Math.max(0, Math.min(SCALE_MAX, d.rpm)) : 0, redline = o.redline || 6500;
    const X = (r) => ox + W * Math.max(0, Math.min(1, r / SCALE_MAX));
    const n = 8, gap = 4, cw = (W - gap * (n - 1)) / n, ch = 13, t = 1.5;
    const lit = isNum(d.torquePct) ? Math.round(Math.max(0, Math.min(100, d.torquePct)) / 100 * n) : 0;
    for (let i = 0; i < n; i++) {
        const x = ox + i * (cw + gap), col = i >= 7 ? RED : i >= 6 ? AMBER : CELL;
        if (i < lit) cv.roundRect(x, oy, cw, ch, 2.5, col);
        else outlineRect(cv, x, oy, cw, ch, WHITE, t);
    }
    const ry = oy + ch + 4, by = ry + 3, bh = 13;                    // the rail and the revs' band under it
    const yFrom = redline - 1000, rFrom = redline - 300;
    outlineRect(cv, ox, by, W, bh, RPM);
    if (rpm > 20) cv.fillRect(ox, by, Math.min(X(rpm), X(yFrom)) - ox, bh, RPM);
    [yFrom, rFrom].forEach((r) => cv.fillRect(X(r), by - 2, OUTW, bh + 4, WHITE));
    if (rpm > yFrom) cv.fillRect(X(yFrom), by, Math.min(X(rpm), X(rFrom)) - X(yFrom), bh, AMBER);
    if (rpm > rFrom) cv.fillRect(X(rFrom), by, X(rpm) - X(rFrom), bh, RED);
    cv.fillRect(ox - 2, ry, W + 4, 2.5, WHITE);
    for (let k = 0; k <= 8; k++) cv.fillRect(X(k * 1000) - (k === 8 ? 1.6 : k === 0 ? 0 : 0.8), by, 1.6, 6, withAlpha(WHITE, 0.85));
}

function drawAlerts(cv, d) {
    const list = Array.isArray(d.alerts) ? d.alerts : [];
    if (!list.length) return;
    const near = {};
    list.forEach((x) => { const o = near[x.kind]; if (!o || (x.m !== null && (o.m === null || x.m < o.m))) near[x.kind] = x; });
    const shown = ['camera', 'limit', 'traffic', 'hazard'].filter((k) => near[k]).map((k) => near[k]);
    const x = shown[Math.floor(Date.now() / 3000) % shown.length];
    const dist = x.m === null ? '' : x.m >= 1000 ? (x.m / 1000).toFixed(1) + ' km' : Math.round(x.m / 10) * 10 + ' m';
    const cx = 450, y = 226;
    if (x.kind === 'limit') {                                        // the limit as a round sign
        cv.circle(cx - 50, y, 21, RED); cv.circle(cx - 50, y, 16, '#FFFFFF');
        cv.text(x.limit ? String(x.limit) : '!', cx - 50, y + 8, x.limit && x.limit > 99 ? F15 : F24, '#000000', TC);
        if (dist) cv.text(dist, cx - 22, y + 8, F24, DAY ? WHITE : DIMA, TL);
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
const PART_NAMES = { strip: 'Top strip', warm: 'Warm-up', battery: 'Battery', volts: '12 V', source: 'Engine / electric (E E)', rev: 'Rev bar', rpmText: 'RPM text',
    torque: 'Torque dial', power: 'Power dial', torqueText: 'Torque text', powerText: 'Power text', mArc: 'RPM + torque arc', mBar: 'RPM + torque bars',
    gear: 'Gear', mstripes: 'M stripes', warmTemps: 'Warm-up temps', rear: 'Rear angle', eta: 'ETA card', alerts: 'Alerts', nav: 'Directions' };
const PART_ORDER = ['strip', 'warm', 'battery', 'volts', 'source', 'rev', 'rpmText', 'torque', 'power', 'torqueText', 'powerText', 'mArc', 'mBar', 'gear', 'mstripes', 'warmTemps', 'rear', 'eta', 'alerts', 'nav'];
const NAV_BOX = { x: 118, y: 84, w: 206, h: 148 };
const dialMetrics = (o) => { const ds = Math.max(0.7, Math.min(1, (o && o.dialScale) || 0.9)); return { ds, dcy: 120 - 60 * (1 - ds) + OY }; };
const ARC_C = [221, 166];
function baseBox(id, o) {
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy;
    const c = (b) => Object.assign({ ax: b.x + b.w / 2, ay: b.y + b.h / 2 }, b);
    const dialBox = (cx) => c({ x: cx - 50 * ds, y: dcy - 48 * ds, w: 100 * ds, h: 124 * ds });
    switch (id) {
        case 'strip': return c({ x: 0, y: 6, w: 560, h: 12 });
        case 'warm': return c({ x: 10, y: 24, w: 80, h: 18, ax: 14 });
        case 'battery': return c({ x: 92, y: 24, w: 130, h: 18, ax: 96 });
        case 'volts': return c({ x: 222, y: 24, w: 80, h: 18, ax: 226 });
        case 'rpmText': return c({ x: 326, y: 22, w: 120, h: 20, ax: 330 });
        case 'source': return c({ x: 512, y: 22, w: 38, h: 20, ax: 548 });
        case 'rev': return c({ x: 8, y: 48, w: 546, h: 92 });
        case 'torque': return dialBox(395);
        case 'power': return dialBox(495);
        case 'gear': return c({ x: 12, y: 136, w: 76, h: 34, ax: 14 });
        case 'mstripes': return c({ x: 12, y: 178, w: 68, h: 10, ax: 14 });
        case 'rear': return c({ x: 12, y: 189, w: 100, h: 16, ax: 14 });
        case 'warmTemps': return c({ x: 118, y: 92, w: 176, h: 90 });
        case 'torqueText': return c({ x: 234, y: 236, w: 56, h: 40 });
        case 'powerText': return c({ x: 292, y: 236, w: 56, h: 40 });
        case 'mArc': return c({ x: ARC_C[0] - 68, y: 38, w: 136, h: 50 });
        case 'mBar': return c({ x: 96, y: 44, w: 250, h: 42 });
        case 'eta': return c({ x: 350, y: 204, w: 200, h: 54, ax: 550 });
        case 'alerts': return c({ x: 350, y: 206, w: 200, h: 40 });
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
    const P = (id, fn) => tint(o, id, () => fn(partTarget(cv, id, o)));
    const T = 31 + OY, B = { align: 'left', font: 'bold', literal: true }, R = { align: 'right', font: 'bold', literal: true };
    P('strip', (cv) => { if (show.strip !== false) strip(cv, d); });
    P('rev', (cv) => { if (show.rpm !== false) revBar(cv, d, o); });
    P('warm', (cv) => { if (show.warm !== false && d.warm) cv.text(d.warm, 14, T, 14, d.warm === 'WARM' ? GREEN : d.warm === 'WARMING' ? AMBER : BLUE, B); });
    P('battery', (cv) => { if (show.battery !== false && isNum(d.soc)) cv.text('EV ' + Math.round(d.soc) + '%' + (isNum(d.kwh) ? ' ' + d.kwh.toFixed(1) + ' kWh' : ''), 96, T, 14, d.soc < 20 ? AMBER : WHITE, B); });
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
                cv.text(Math.round(x.v) + '°C', 290, y, 22, col, R);
            });
        }
    });
    P('gear', (cv) => { if (show.gear !== false) cv.text(gearText(d), 14, 166, 38, WHITE, { align: 'left', font: 'num', literal: true }); });
    P('mstripes', (cv) => { if (MSTRIPE && show.mstripes !== false) MSTRIPE.forEach((c, i) => cv.quad([[14 + i * 22, 180], [14 + i * 22 + 20, 180], [14 + i * 22 + 20, 186], [14 + i * 22, 186]], c)); });
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy;
    P('torque', (cv) => { if (show.torque !== false) dial(cv, 395, dcy, d.torquePct, d.torqueMax, d.torqueNm, 'NM', 'TORQUE', d.driveNm, show.max !== false, ds); });
    P('power', (cv) => { if (show.power !== false) dial(cv, 495, dcy, d.powerPct, d.powerMax, d.hp, 'HP', 'POWER', d.driveHp, show.max !== false, ds); });
    P('rear', (cv) => { if (show.rear !== false && isNum(d.rearDeg)) cv.text('REAR ' + (d.rearDeg > 0.05 ? '+' : d.rearDeg < -0.05 ? '-' : '') + Math.abs(d.rearDeg).toFixed(1) + '°', 14, 199, 15, WHITE, B); });
    // torque and power as text, the highest of the drive under each (off until switched on)
    const txt = (id, x, v, unit, max) => P(id, (cv) => {
        if (show[id] !== true) return;
        const b = baseBox(id, o);
        const n = isNum(v) ? String(Math.round(v)) : '--', nw = cv.textWidth(n, F24, TL), uw = cv.textWidth(unit, F15, TL), x0 = b.x + (b.w - nw - 3 - uw) / 2;
        cv.text(n, x0, b.y + 20, F24, WHITE, TL); cv.text(unit, x0 + nw + 3, b.y + 20, F15, WHITE, TL);
        cv.text('MAX ' + (isNum(max) && max > 0 ? Math.round(max) : '--'), b.x + b.w / 2, b.y + 37, F15, WHITE, TC);
    });
    txt('torqueText', 238, d.torqueNm, 'NM', d.driveNm);
    txt('powerText', 294, d.hp, 'HP', d.driveHp);
    // the twin RPM + torque meters (off until switched on; switching one on switches the rev bar off)
    P('mArc', (cv) => { if (show.mArc === true) mArc(cv, d, o, ARC_C[0], ARC_C[1]); });
    P('mBar', (cv) => { if (show.mBar === true) { const b = baseBox('mBar', o); mBar(cv, d, o, b.x, b.y); } });
    // alerts ahead; while one shows in its usual place the ETA card under it steps aside
    const alerting = show.alerts !== false && Array.isArray(d.alerts) && d.alerts.length > 0;
    P('alerts', (cv) => { if (show.alerts !== false) drawAlerts(cv, d); });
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
        // the route so far: covered filled, still to go as an outline
        if (isNum(e.done)) {
            const y = Y0 + 46, h = 5, f = Math.max(0, Math.min(1, e.done));
            outlineRect(cv, X0, y, CW, h, CELL);
            if (f > 0.005) cv.fillRect(X0, y, CW * f, h, CELL);
        }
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
