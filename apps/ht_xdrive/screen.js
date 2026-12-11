'use strict';
/**
 * HT xDrive screen: the X5 line drawing in the middle, the front axle's live split and steering on the left, the rear axle's on the right,
 * and the chassis tiles (pitch, roll, yaw) under the car. A blue ring on the front wheel and an orange one on the rear wheel show which axle is driving.
 * The big car is the owner's own line sketch (carsketch.js); the tilt gauges use the owner's side and rear drawings (tilticons.js).
 */
const zlib = require('zlib');
const { withAlpha } = require('./kit/canvas');
const G = require('./kit/gauges');
const SK = require('./carsketch');
const TI = require('./tilticons');

const FRONT = '#46aaff', REAR = '#ff9640';
const LINE = [208, 218, 238, 255];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const shapes = new Map();
function load(sk) {
    sk = sk || SK;
    if (!shapes.has(sk)) shapes.set(sk, JSON.parse(zlib.inflateSync(Buffer.from(sk.data, 'base64')).toString()));
    return shapes.get(sk);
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
/**
 * The same car, turned by `deg` (+ = nose up; the nose is at the left) and scaled by `s`, centred on (cx, cy).
 * Cached as one layer per whole degree. Returns the mapping from sketch points to page points (for the wheel rings).
 */
function drawCarTilted(cv, t, cx, cy, deg, s, sk, name) {
    sk = sk || SK;
    const d0 = Math.round(deg || 0), a = d0 * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
    const w = sk.w * s, h = sk.h * s;
    const LW = Math.ceil(Math.abs(w * co) + Math.abs(h * si)) + 10, LH = Math.ceil(Math.abs(w * si) + Math.abs(h * co)) + 10;
    const f = (x, y) => { const px = (x - sk.w / 2) * s, py = (y - sk.h / 2) * s; return [LW / 2 + px * co - py * si, LH / 2 + px * si + py * co]; };
    const L = G.layer('xdrive-car-tilt|' + (name || 'side') + '|' + t.name + '|' + d0 + '|' + s, LW, LH, (c) => {
        const d = load(sk), n = sk.h;
        d.spans.forEach(([row, x0, x1]) => {
            const g = 1 - row / n;
            c.fill([f(x0, row), f(x1, row), f(x1, row + 1.6), f(x0, row + 1.6)], [Math.round(15 + 17 * g), Math.round(20 + 22 * g), Math.round(36 + 40 * g), 255]);
        });
        d.paths.forEach((p) => {
            const pts = [];
            for (let i = 0; i < p.length; i += 2) pts.push(f(p[i], p[i + 1]));
            c.stroke(pts, 2.1 * Math.max(0.8, s), LINE);
        });
    }, 1);
    const ox = Math.round(cx - LW / 2), oy = Math.round(cy - LH / 2);
    cv.blit(L, ox, oy);
    return (x, y) => { const q = f(x, y); return [q[0] + ox, q[1] + oy]; };
}
/** A wheel ring on the tilted car (map from drawCarTilted). */
function ringAt(cv, wh, map, s, color, level) {
    const pts = (k, n) => ellipse(wh, 0, 0, k, n).map(([x, y]) => map(x, y));
    const edge = pts(1.05), glow = pts(1.17), core = pts(0.2, 24);
    cv.fill(edge, withAlpha(color, 0.14 + 0.16 * level));
    cv.stroke(glow.concat([glow[0]]), 1.5, withAlpha(color, 0.14 + 0.2 * level));
    cv.stroke(edge.concat([edge[0]]), 3, withAlpha(color, 0.6 + 0.4 * level));
    cv.fill(core, withAlpha(color, 0.5 + 0.5 * level));
    void s;
}

function pair(cv, x, y, num, unit, sizeN, sizeU, colN, colU, right) {
    const wn = cv.textWidth(num, sizeN, { font: 'num', literal: true }), wu = unit ? cv.textWidth(unit, sizeU, { literal: true }) + sizeU * 0.3 : 0;
    const x0 = right ? x - wn - wu : x;
    cv.text(num, x0, y, sizeN, colN, { font: 'num', literal: true });
    if (unit) cv.text(unit, x0 + wn + sizeU * 0.3, y, sizeU, colU, { literal: true });
}

const WARN = '#ffb43a';
const signed = (v) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v).toFixed(1) : '--');
const leftRight = (v, dead) => (v > dead ? 'left' : v < -dead ? 'right' : '');
const rot = (x, y, cx, cy, a) => { const c = Math.cos(a), s = Math.sin(a); return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]; };

/*
 * The owner's own line drawings for the steering wheel and the tilt dials (tilticons.js, made by kit/tools/make_tilt_icons.py):
 * the steering wheel, the side view with the nose at the left (as the big car), the rear view seen from behind (the car's left side at the left).
 */
let icons = null;
const loadIcons = () => icons || (icons = JSON.parse(zlib.inflateSync(Buffer.from(TI.data, 'base64')).toString()));

/** The owner's steering wheel drawing (tilticons.js 'wheel'), R wide each side of (cx, cy), turned by `deg` (+ = left, turned anticlockwise). */
function steeringWheel(cv, t, cx, cy, R, deg) {
    const ic = loadIcons().wheel, k = 2 * R / ic.w, hx = ic.w / 2, hy = ic.h * 0.52;
    const a = (isNum(deg) ? -deg : 0) * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
    const f = (x, y) => { const px = (x - hx) * k, py = (y - hy) * k; return [cx + px * co - py * si, cy + px * si + py * co]; };
    const lc = isNum(deg) ? LINE : withAlpha(LINE, 0.4);
    ic.paths.forEach((p) => {
        const pts = [];
        for (let i = 0; i < p.length; i += 2) pts.push(f(p[i], p[i + 1]));
        cv.stroke(pts, 1.5, lc);
    });
    const top = f(hx, 3);
    cv.circle(top[0], top[1], 3.5, '#ff4b3b');                                                    // the 12 o'clock mark
}

/** A round tilt gauge at (cx, cy): ticks every 10 degrees, the level line, the ground and the car turned by `deg` (+ = left end up). */
function tiltGauge(cv, t, cx, cy, R, deg, view, col) {
    cv.arc(cx, cy, R - 1.5, R, 0, 360, withAlpha(t.text, 0.4));
    for (let m = -40; m <= 40; m += 10) {                                                      // ticks both sides, every 10 degrees
        if (!m) continue;
        for (const base of [0, 180]) {
            const a = (base + m) * Math.PI / 180, k = m % 20 ? 6 : 10;
            cv.line(cx + Math.cos(a) * (R - k), cy + Math.sin(a) * (R - k), cx + Math.cos(a) * (R - 1), cy + Math.sin(a) * (R - 1), 1.4, withAlpha(t.text, 0.55));
        }
    }
    const ic = loadIcons()[view], width = view === 'side' ? 1.72 * R : 1.3 * R, k = width / ic.w;
    const gy = (view === 'side' ? 0.28 : 0.48) * R;                                                                        // the ground, below the centre
    cv.line(cx - R + 2, cy + gy, cx + R - 2, cy + gy, 1, withAlpha(t.text, 0.3));              // level
    const d0 = isNum(deg) ? Math.round(Math.max(-40, Math.min(40, deg))) : 0, a = d0 * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
    const S = Math.ceil(2 * R);
    // (x, y) of the drawing -> layer point: the ground under the middle of the car sits at gy below the centre, turned about the centre
    const f = (x, y) => { const px = (x - ic.w / 2) * k, py = (y - ic.ground) * k + gy; return [S / 2 + px * co - py * si, S / 2 + px * si + py * co]; };
    const half = Math.sqrt(R * R - gy * gy) - 4, gp = (u) => [cx + u * co - gy * si, cy + u * si + gy * co];
    const g0 = gp(-half), g1 = gp(half);
    cv.line(g0[0], g0[1], g1[0], g1[1], 2.4, col);                                           // the ground, turned, inside the ring
    const L = G.layer('xdrive-tilt|' + view + '|' + t.name + '|' + d0 + '|' + R + '|' + (isNum(deg) ? 1 : 0), S, S, (c) => {
        ic.spans.forEach(([row, x0, x1]) => c.fill([f(x0, row), f(x1, row), f(x1, row + 1.6), f(x0, row + 1.6)], [22, 30, 56, 255]));
        const lc = isNum(deg) ? LINE : withAlpha(LINE, 0.4);
        ic.paths.forEach((p) => {
            const pts = [];
            for (let i = 0; i < p.length; i += 2) pts.push(f(p[i], p[i + 1]));
            c.stroke(pts, 1.3, lc);
        });
    }, 1);
    cv.blit(L, Math.round(cx - S / 2), Math.round(cy - S / 2));
}

/**
 * The owner's rear steering icon (tilticons.js 'rearSteer': the car from above, front at the top), H tall, centred on (cx, cy).
 * The body is one cached layer; the two rear wheels are drawn on it turned by `deg` (+ = left: their front turns to the left),
 * five times larger than real (the real angle is a few degrees), up to 25 degrees.
 */
function rearSteerIcon(cv, t, cx, cy, H, deg, color) {
    const ic = loadIcons().rearSteer, k = H / ic.h, LW = Math.ceil(ic.w * k) + 4, LH = Math.ceil(H) + 4;
    const ox = Math.round(cx - LW / 2), oy = Math.round(cy - LH / 2), lw = Math.max(1.4, ic.line * k * 0.75);
    const L = G.layer('xdrive-rearsteer|' + t.name + '|' + H, LW, LH, (c) => {
        ic.spans.forEach(([row, x0, x1]) => c.fillRect(2 + x0 * k, 2 + row * k, (x1 - x0) * k, k + 0.4, [22, 30, 56, 255]));
        ic.paths.forEach((p) => {
            const pts = [];
            for (let i = 0; i < p.length; i += 2) pts.push([2 + p[i] * k, 2 + p[i + 1] * k]);
            c.stroke(pts, lw, LINE);
        });
    }, 1);
    cv.blit(L, ox, oy);
    const on = isNum(deg), col = on ? color : withAlpha(t.text, 0.4);
    const a = (on ? -Math.max(-25, Math.min(25, deg * 5)) : 0) * Math.PI / 180;
    ic.wheels.forEach(([x, y, w, l]) => {
        const wx = ox + 2 + x * k, wy = oy + 2 + y * k, hw = w * k / 2, hl = l * k / 2, r = Math.min(hw, 4);
        const pts = [];                                                                             // a rounded rectangle
        [[hw - r, -hl + r, -90], [hw - r, hl - r, 0], [-hw + r, hl - r, 90], [-hw + r, -hl + r, 180]].forEach(([qx, qy, a0]) => {
            for (let i = 0; i <= 4; i++) { const q = (a0 + i * 22.5) * Math.PI / 180; pts.push(rot(wx + qx + r * Math.cos(q), wy + qy + r * Math.sin(q), wx, wy, a)); }
        });
        cv.fill(pts, withAlpha(col, 0.3));
        cv.stroke(pts.concat([pts[0]]), lw + 0.4, col);
    });
}

/** The yaw dial: ring with ticks, an arc from 12 o'clock towards the turn (full scale 60 deg/s = half a turn), the rate in the middle. */
function yawDial(cv, t, cx, cy, R, yw) {
    cv.arc(cx, cy, R - 1.5, R, 0, 360, withAlpha(t.text, 0.4));
    for (let m = 0; m < 360; m += 30) {
        const a = m * Math.PI / 180, k = m % 90 ? 6 : 10;
        cv.line(cx + Math.cos(a) * (R - k), cy + Math.sin(a) * (R - k), cx + Math.cos(a) * (R - 1), cy + Math.sin(a) * (R - 1), 1.4, withAlpha(t.text, 0.55));
    }
    if (isNum(yw) && Math.abs(yw) >= 0.5) {
        const sweep = Math.max(-180, Math.min(180, yw / 60 * 180)), a0 = -90, a1 = -90 - sweep;     // + = left = anticlockwise
        cv.arc(cx, cy, R - 12, R - 5, Math.min(0, -sweep), Math.max(0, -sweep), FRONT);          // arc angles: 0 = 12 o'clock, clockwise
        const ae = a1 * Math.PI / 180, tip = [cx + Math.cos(ae) * (R - 8.5), cy + Math.sin(ae) * (R - 8.5)], dir = sweep > 0 ? -1 : 1;
        const tang = [-Math.sin(ae) * dir, Math.cos(ae) * dir], nrm = [Math.cos(ae), Math.sin(ae)];
        cv.fill([[tip[0] + tang[0] * 10, tip[1] + tang[1] * 10], [tip[0] + nrm[0] * 8, tip[1] + nrm[1] * 8], [tip[0] - nrm[0] * 8, tip[1] - nrm[1] * 8]], FRONT);
    }
    pair(cv, cx - (cv.textWidth(signed(yw), 34, { font: 'num', literal: true }) + 30) / 2, cy + 12, signed(yw), '°/s', 34, 18, isNum(yw) ? t.text : t.dim, t.dim, false);
}

/**
 * o = { a (axle values now), c (chassis: pitch, roll, rollRate, pitchRate, yawRate, steer, rear, rearNote, gradAlong, gradAcross, speed),
 *       unit ('kW' | 'hp' | 'both'), status, note }
 * Left half: the live torque split (front axle numbers at the left, rear at the right, the car with a ring on each driving wheel under them).
 * Right half: the steering on top (steering wheel and front wheels, rear axle steering), the PITCH, ROLL and YAW dials under it
 * (pitch and roll with the owner's side and rear drawings, turned by the angle).
 */
function drawScreen(cv, t, o, W) {
    const { a } = o, c = o.c || {}, KW_HP = 1.341;
    const dim = t.dim, txt = t.text, HALF = W / 2, LC = HALF / 2, Y0 = 112;
    const power = (kw) => {
        if (!isNum(kw)) return '--';
        const k = Math.round(kw) + ' kW', h = Math.round(kw * KW_HP) + ' HP';
        return o.unit === 'hp' ? h : o.unit === 'both' ? k + ' · ' + h : k;
    };
    cv.fillRect(HALF, 110, 1, 396, withAlpha(t.tick, 0.5));

    /* ----- left half: torque split ----- */
    cv.text(o.status, LC, 66, 20, dim, { align: 'center', literal: true });
    if (o.note) cv.text(o.note, LC, 90, 15, dim, { align: 'center', literal: true });
    const column = (x, right, title, color, share, nmNow, kwNow) => {
        const opt = (extra) => Object.assign({ align: right ? 'right' : 'left', literal: true }, extra);
        cv.text(title, x, Y0 + 22, 22, dim, opt({ font: 'bold', spacing: 2 }));
        if (isNum(share)) pair(cv, x, Y0 + 92, String(Math.round(share)), '%', 66, 30, color, color, right);
        else cv.text('--', x, Y0 + 92, 66, dim, opt({ font: 'num' }));
        if (isNum(nmNow)) pair(cv, x, Y0 + 140, String(Math.round(Math.max(0, nmNow))), 'Nm', 36, 22, txt, dim, right);
        else cv.text('--', x, Y0 + 140, 36, dim, opt({ font: 'num' }));
        cv.text(power(kwNow), x, Y0 + 176, 26, isNum(kwNow) ? color : dim, opt());
    };
    const rp = a.rearPct, fp = isNum(rp) ? 100 - rp : null;
    column(40, false, 'FRONT AXLE', FRONT, fp, a.frontNm, a.frontKw);
    column(HALF - 30, true, 'REAR AXLE', REAR, rp, a.rearNm, a.rearKw);
    const map = drawCarTilted(cv, t, LC, 398, 0, 0.56, SK, 'main');
    const rwd = /^RWD/.test(a.mode || '');
    const frontOn = !rwd && ((isNum(fp) && fp >= 3) || (isNum(a.frontNm) && a.frontNm > 8));
    const rearOn = (isNum(rp) && rp >= 3) || (isNum(a.rearNm) && a.rearNm > 8);
    if (frontOn) ringAt(cv, SK.wheels.front, map, 0.56, FRONT, Math.max(0.3, Math.min(1, isNum(fp) ? fp / 70 : 0.5)));
    if (rearOn) ringAt(cv, SK.wheels.rear, map, 0.56, REAR, Math.max(0.3, Math.min(1, isNum(rp) ? rp / 70 : 0.5)));

    /* ----- right half, top: steering ----- */
    const RX = HALF + 40, RC = HALF + HALF / 2;
    const moving = isNum(c.speed) && c.speed >= 10;
    cv.text(moving ? 'tilt pauses above 10 km/h' : 'tilt from the acceleration sensors (standing or under 10 km/h)', RC, 66, 18, dim, { align: 'center', literal: true });
    cv.text('road gradient (car, raw) ' + (isNum(c.gradAlong) ? c.gradAlong : '--') + ' · ' + (isNum(c.gradAcross) ? c.gradAcross : '--'), RC, 90, 15, dim, { align: 'center', literal: true });
    // 0.3.1: what the car sends, word for word (the steering and pitch-rate scalings are being checked): a photo of these lines decodes them
    if (c.raw) cv.text(c.raw, RC, 110, 15, dim, { align: 'center', literal: true });
    if (c.raw2) cv.text(c.raw2, RC, 124, 13, dim, { align: 'center', literal: true });
    const st = c.steer, ra = c.rear;
    const block = (x, title, icon, val, unit, color, words, wordsOn, words2, iw) => {
        icon(x + (iw || 48), Y0 + 88);
        const tx = x + 2 * (iw || 48) + 16;
        cv.text(title, tx, Y0 + 30, 16, dim, { font: 'bold', spacing: 1.5, literal: true });
        if (val !== null) pair(cv, tx, Y0 + 84, val, unit, 44, 24, color, color, false);
        else cv.text('--', tx, Y0 + 84, 44, dim, { font: 'num', literal: true });
        cv.text(words, tx, Y0 + 118, 18, wordsOn ? color : dim, { literal: true });
        if (words2) cv.text(words2, tx, Y0 + 144, 15, dim, { literal: true });
    };
    block(RX, 'STEERING WHEEL', (x, y) => steeringWheel(cv, t, x, y, 64, st),
        isNum(st) ? Math.abs(st).toFixed(0) : null, '° ' + (isNum(st) ? leftRight(st, 1) : ''), txt,
        isNum(st) ? 'front wheels about ' + Math.abs(st / 15).toFixed(1) + '°' : '', false, '', 64);
    let rw = isNum(ra) ? (Math.abs(ra) < 0.1 ? 'straight' : '') : '', rwOn = false, crab = false;
    if (isNum(ra) && isNum(st) && Math.abs(ra) >= 0.1 && Math.abs(st) > 3) {
        const same = (ra > 0) === (st > 0);
        crab = same && (c.crab === undefined || c.crab);                    // the same way: CRAB MODE, when main.js says it is real (speed, angle, a second)
        rwOn = !same; rw = same ? '' : 'opposite to front · tighter turn';  // the same way but not (yet) CRAB MODE: no label
    }
    block(RX + 380, 'REAR AXLE STEERING', (x, y) => rearSteerIcon(cv, t, x, y, 150, ra, REAR),
        isNum(ra) ? Math.abs(ra).toFixed(1) : null, '° ' + (isNum(ra) ? leftRight(ra, 0.05) : ''), REAR, rw, rwOn,
        crab ? '' : isNum(ra) ? 'from the rear steering unit' : (c.rearNote || 'rear steering unit: no answer yet'), 44);
    if (crab) cv.text('CRAB MODE', RX + 380 + 104, Y0 + 132, 36, '#ff3b30', { font: 'bold', spacing: 2, literal: true });
    cv.fillRect(RX, Y0 + 168, HALF - 70, 1, withAlpha(t.tick, 0.5));

    /* ----- right half, bottom: PITCH, ROLL, YAW dials ----- */
    const tcol = (v) => (!isNum(v) ? dim : Math.abs(v) >= 20 ? WARN : FRONT);
    const R = 74, DY = 412, step = (HALF - 60) / 3, dx = (i) => RX - 10 + step * (i + 0.5);
    const head = (i, title, value, col) => {
        const x = dx(i);
        cv.text(title, x - R, 320, 16, dim, { font: 'bold', spacing: 1.5, literal: true });
        cv.text(value, x + R, 322, 26, col, { align: 'right', font: 'num', literal: true });
    };
    const foot = (i, s) => cv.text(s, dx(i), 506, 17, dim, { align: 'center', literal: true });
    head(0, 'PITCH', isNum(c.pitch) ? Math.abs(c.pitch).toFixed(1) + '°' : '--', tcol(c.pitch));
    tiltGauge(cv, t, dx(0), DY, R, c.pitch, 'side', tcol(c.pitch));
    foot(0, (isNum(c.pitch) ? (c.pitch > 0.3 ? 'nose up' : c.pitch < -0.3 ? 'nose down' : 'level') : '--') + ' · ' + signed(c.pitchRate) + ' °/s');
    head(1, 'ROLL', isNum(c.roll) ? Math.abs(c.roll).toFixed(1) + '°' : '--', tcol(c.roll));
    tiltGauge(cv, t, dx(1), DY, R, c.roll, 'rear', tcol(c.roll));                                // seen from behind: left side up = the left end up
    foot(1, (isNum(c.roll) ? (c.roll > 0.3 ? 'left up' : c.roll < -0.3 ? 'right up' : 'level') : '--') + ' · ' + signed(c.rollRate) + ' °/s');
    const yw = c.yawRate;
    head(2, 'YAW', '', txt);
    yawDial(cv, t, dx(2), DY, R, yw);
    foot(2, isNum(yw) ? (Math.abs(yw) < 0.5 ? 'not turning' : 'turning ' + (yw > 0 ? 'left' : 'right')) : '--');
}

module.exports = { drawScreen, FRONT, REAR };
