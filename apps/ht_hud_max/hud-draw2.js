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
// glass rules (0.6.1): black is see-through, so an empty track is a thin outline, never a dim fill (a dim fill is haze over the road)
const OUTW = 1.3;
function outlineRect(cv, x, y, w, h, col, t) { t = t || OUTW; cv.fillRect(x, y, w, t, col); cv.fillRect(x, y + h - t, w, t, col); cv.fillRect(x, y, t, h, col); cv.fillRect(x + w - t, y, t, h, col); }
function outlineArc(cv, cx, cy, r0, r1, a0, a1, col, t) {
    t = t || OUTW;
    cv.arc(cx, cy, r0, r0 + t, a0, a1, col); cv.arc(cx, cy, r1 - t, r1, a0, a1, col);
    [a0, a1].forEach((a) => { const s = Math.sin(a * Math.PI / 180), c = Math.cos(a * Math.PI / 180); cv.line(cx + r0 * s, cy - r0 * c, cx + r1 * s, cy - r1 * c, t, col); });
}

const IW = 560, IH = 280;                      // the visible HUD box (x 120..680, y 100..380 of the 800x480 scene), 2:1
// the text is Barlow SemiCondensed at five sizes only (as HT HUD Widgets): 13 label, 15 small, 24 medium, 34 big, 96 the gear
const F13 = 13, F15 = 15, F19 = 19, F24 = 24, F34 = 34, F96 = 96;
const TX = (align) => ({ align, font: 'bsc', literal: true });
const TL = TX('left'), TC = TX('center'), TR = TX('right');
// BMW's own speed-limit / traffic signs stack in the left column (picture x 30..90, y 185..292) and its speed sits under the middle (x 105..231, y 238..292): the picture keeps clear of them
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

/** The gear with its programme: D4, S4, M4; P, R, N alone. */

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

function gearText(d) {
    if (d.stage === 'P') return 'P';
    if (d.stage === 'R' || d.gear === -1) return 'R';
    if (d.stage === 'N' || d.gear === 0) return 'N';
    if (!isNum(d.gear) || d.gear < 1) return '-';
    return (d.program === 'S' || d.program === 'M' ? d.program : 'D') + d.gear;
}

/** Revs: one line, 0 to 3000 rpm (where the car is mostly driven) takes 70 % of its length, 3000 to 8000 the last 30 %. */
const KNEE_RPM = 3000, KNEE_POS = 0.7;
const posOf = (rpm) => (rpm <= KNEE_RPM ? KNEE_POS * rpm / KNEE_RPM : KNEE_POS + (1 - KNEE_POS) * (Math.min(rpm, SCALE_MAX) - KNEE_RPM) / (SCALE_MAX - KNEE_RPM));
function revBar(cv, d, o) {
    // a straight progress line: a dim track, the revs filled in over it, red from the rev limit, a bright tip; the number at its end
    const rpm = isNum(d.rpm) ? d.rpm : 0, redline = o.redline || 6500;
    const x0 = 54, x1 = 250, y = 76, h = 8, W = x1 - x0, px = (r) => x0 + W * posOf(Math.max(0, Math.min(SCALE_MAX, r)));
    const rx = px(redline - 300);
    outlineRect(cv, x0, y - h / 2, W, h, RPM);
    cv.fillRect(rx, y - h / 2 - 3, OUTW, h + 6, WHITE);                  // where the rev limit starts (red only once reached)
    const fx = px(rpm);
    if (fx - x0 > 1) {
        const bw = Math.min(fx, rx) - x0;
        if (bw > 1) cv.roundRect(x0, y - h / 2, bw, h, h / 2, RPM);
        if (fx > rx) cv.roundRect(rx, y - h / 2, fx - rx, h, h / 2, RPMRED);
        cv.circle(fx, y, 4.5, WHITE);
    }
    cv.text(isNum(d.rpm) ? String(Math.round(d.rpm)) : '--', x1 + 56, y + 8, F24, WHITE, TR);
    cv.text('rpm', x1 + 62, y + 5, F15, WHITE, TL);
}


/**
 * The BMW M style rev counter: one line that climbs a short diagonal from the bottom left, bends, and runs on across the top,
 * the figures 0 2 4 6 8 (x1000 rpm) along it. The revs fill it from the start, the fill thick at the start and thin at the end,
 * red from the rev limit, a bright tip. About 290 x 66 picture pixels, its top left at (ox, oy).
 */
function lRevPath() {
    const STEP = 74, S = [4, 48], u = [0.8, -0.6];
    const C = [S[0] + u[0] * STEP, S[1] + u[1] * STEP], E = [C[0] + STEP * 3, C[1] - 1.5];
    const pts = [S], R = 9;
    pts.push([C[0] - u[0] * R, C[1] - u[1] * R]);
    for (let i = 1; i <= 5; i++) {                                  // the bend: a quadratic curve through the corner
        const t = i / 6, a = [C[0] - u[0] * R, C[1] - u[1] * R], b = [C[0] + R, C[1]];
        pts.push([(1 - t) * (1 - t) * a[0] + 2 * t * (1 - t) * C[0] + t * t * b[0], (1 - t) * (1 - t) * a[1] + 2 * t * (1 - t) * C[1] + t * t * b[1]]);
    }
    pts.push([C[0] + R, C[1]], E);
    const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, cum, total: cum[cum.length - 1] };
}
const L_PATH = lRevPath();
const lAt = (t) => {                                                 // the point at t (0..1) along the line
    const P = L_PATH, l = Math.max(0, Math.min(1, t)) * P.total;
    let i = 1; while (i < P.pts.length - 1 && P.cum[i] < l) i++;
    const f = (l - P.cum[i - 1]) / Math.max(1e-6, P.cum[i] - P.cum[i - 1]), a = P.pts[i - 1], b = P.pts[i];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
};
/** 0.7.4: the electric motor's drive and recuperation (0..1) while the engine is off, else null. */
function evOff(d) {
    if (isNum(d.rpm) && d.rpm >= 400) return null;
    const dr = isNum(d.evDriveShare) ? d.evDriveShare : null, rg = isNum(d.evRegenShare) ? d.evRegenShare : null;
    if (dr === null && rg === null) return null;
    return { drive: Math.max(0, Math.min(1, dr || 0)), regen: Math.max(0, Math.min(1, rg || 0)) };
}
function lRev(cv, d, o, ox, oy) {
    // as the original (BMW M HUD): a thin bright rail along the top of the whole line, a band under it (10 px on the diagonal, 7 px along the top)
    // that the revs fill, small ticks every 1000 rpm (longer at the figures), the figures 0 1 2 3 6 8, a small red square at the end of the fill.
    // The scale (0.6.4): 0 to 3000 rpm take 75 % of the line (where the car mostly is), 3000 to 8000 rpm the last 25 %.
    const L_KNEE = 3000, L_POS = 0.75;
    const pos = (r) => (r <= L_KNEE ? L_POS * r / L_KNEE : L_POS + (1 - L_POS) * (Math.min(r, SCALE_MAX) - L_KNEE) / (SCALE_MAX - L_KNEE));
    const rpm = isNum(d.rpm) ? Math.max(0, Math.min(SCALE_MAX, d.rpm)) : 0, redline = o.redline || 6500;
    // 0.7.4: engine off (ELECTRIC, or the engine stopped while driving): the same L shows the electric motor - its drive fills the band
    // in blue, the recuperation fills a green line along the band's lower edge; figures in % of the motor's most
    const ev = evOff(d);
    const f = ev ? ev.drive : pos(rpm), fr = ev ? 2 : Math.min(1, pos(redline - 300));
    const N = 160, bw = (t) => 10 - 3 * Math.min(1, t / 0.3);
    const Q = [];
    for (let i = 0; i <= N; i++) {
        const t = i / N, p0 = lAt(Math.max(0, t - 0.004)), p1 = lAt(Math.min(1, t + 0.004)), p = lAt(t);
        let dx = p1[0] - p0[0], dy = p1[1] - p0[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const nx = -dy, ny = dx, w = bw(t);
        Q.push({ t, x: ox + p[0], y: oy + p[1], nx, ny, w, cx: ox + p[0] + nx * (1.75 + w / 2), cy: oy + p[1] + ny * (1.75 + w / 2) });
    }
    for (let i = 0; i < N; i++) {                                    // the empty band, faint
        const a = Q[i], b = Q[i + 1];
        const e0 = a.w / 2 - 0.6;
        cv.line(a.cx + a.nx * e0, a.cy + a.ny * e0, b.cx + b.nx * e0, b.cy + b.ny * e0, 1.1, WHITE);
    }
    for (let i = 0; i < N; i++) {                                    // the fill
        const a = Q[i]; if (a.t >= f) break;
        const b = Q[i + 1], k = b.t <= f ? 1 : (f - a.t) / (b.t - a.t);
        cv.line(a.cx, a.cy, a.cx + (b.cx - a.cx) * k, a.cy + (b.cy - a.cy) * k, a.w, ev ? BLUE : a.t >= fr ? RPMRED : WHITE);
    }
    if (ev) {                                                        // the regen line just under the band: faint, filled green with the recuperation
        for (let i = 0; i < N; i++) {
            const a = Q[i], b = Q[i + 1], oa = a.w + 4.5, ob = b.w + 4.5, on = a.t < ev.regen;
            const k = on && b.t > ev.regen ? (ev.regen - a.t) / (b.t - a.t) : 1;
            cv.line(a.x + a.nx * oa, a.y + a.ny * oa, b.x + b.nx * ob, b.y + b.ny * ob, 1, withAlpha(GREEN, 0.55));
            if (on) cv.line(a.x + a.nx * oa, a.y + a.ny * oa, a.x + a.nx * oa + (b.x + b.nx * ob - a.x - a.nx * oa) * k, a.y + a.ny * oa + (b.y + b.ny * ob - a.y - a.ny * oa) * k, 3.5, GREEN);
        }
    }
    for (let i = 0; i < N; i++) { const a = Q[i], b = Q[i + 1]; cv.line(a.x, a.y, b.x, b.y, 3.5, WHITE); }       // the rail
    if (ev) {                                                        // the electric figures instead of the revs
        if (ev.drive > 0.01) { const q = Q[Math.min(N, Math.round(ev.drive * N))]; cv.fillRect(q.x + q.nx * (q.w - 1) - 2.5, q.y + q.ny * (q.w - 1) - 2.5, 5, 5, RED); }
        const q0 = Q[0];
        cv.text(ev.regen > 0.01 ? 'REGEN' : 'EV', q0.x + (ev.regen > 0.01 ? 30 : 17), q0.y + 26, F15, ev.regen > 0.01 ? GREEN : BLUE, TC);   // EV in blue, REGEN in green while it recuperates
        [25, 50, 75, 100].forEach((v) => { const q = Q[Math.round(v / 100 * N)]; cv.text(String(v), Math.min(q.x, Q[N].x - 10), Q[N].y + 31, F15, WHITE, TC); });
        return;
    }
    const FIG = [0, 1, 2, 3, 6, 8];
    for (let k = 1; k <= 8; k++) {                                   // ticks every 1000 rpm, longer at the figures
        const q = Q[Math.round(pos(k * 1000) * N)], len = FIG.indexOf(k) >= 0 ? 5 : 3, y0 = q.w + 3;
        cv.line(q.x + q.nx * y0, q.y + q.ny * y0, q.x + q.nx * (y0 + len), q.y + q.ny * (y0 + len), 2, WHITE);
    }
    if (f > 0.01) { const q = Q[Math.min(N, Math.round(f * N))]; cv.fillRect(q.x + q.nx * (q.w - 1) - 2.5, q.y + q.ny * (q.w - 1) - 2.5, 5, 5, RED); }   // the red square at the end of the fill
    FIG.forEach((v) => {                                             // the figures
        const q = Q[Math.round(pos(v * 1000) * N)];
        if (v === 0) cv.text('0', q.x + 17, q.y + 26, F15, WHITE, TC);
        else cv.text(String(v), q.x + (v === 1 ? 6 : 0), Q[N].y + 29, F15, WHITE, TC);
    });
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

/** A round dial: a thin solid ring, 270 degrees from the bottom left round to the bottom right, the number inside, two label rows under it; the held peak is one short bright tick on the ring. */
const RING_A0 = 225, RING_A1 = 495;
const HI_NM = 860, HI_BG = '#FFD12E';   // 0.7.68: from 860 Nm (the owner's wish); 0.7.34: the torque peak's yellow box; 0.7.35: from 960 Nm; 0.7.36: from 900 Nm, the owner's wish
function dial(cv, cx, cy, pct, held, value, unit, title, max, showMax, s, redFrom, maxRpm) {
    s = s || 1;
    const r1 = 38 * s, r0 = r1 - 7 * Math.max(0.85, s), rf = redFrom === undefined ? RED_FROM : redFrom;
    const live = isNum(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0, pk = isNum(held) ? Math.max(0, Math.min(1, held / 100)) : live;
    const ang = (p) => RING_A0 + (RING_A1 - RING_A0) * p;
    outlineArc(cv, cx, cy, r0, r1, RING_A0, RING_A1, CELL);
    { const a = ang(rf) * Math.PI / 180; cv.line(cx + (r0 - 3) * Math.sin(a), cy - (r0 - 3) * Math.cos(a), cx + (r1 + 3) * Math.sin(a), cy - (r1 + 3) * Math.cos(a), OUTW, WHITE); }
    if (live > 0.004) {
        cv.arc(cx, cy, r0, r1, RING_A0, ang(Math.min(live, rf)), CELL);
        if (live > rf) cv.arc(cx, cy, r0, r1, ang(rf), ang(live), RED);
    }
    if (pk > live + 0.01) cv.arc(cx, cy, r0 - 3, r1 + 3, ang(pk) - 2.4, ang(pk) + 2.4, HOLD);
    cv.text(isNum(value) ? String(Math.round(value)) : '--', cx, cy + 12 * s, F34, WHITE, TC);
    // 0.7.34: the unit alone (NM / HP), in the gap at the bottom of the ring; the title (TORQUE / POWER) is gone and MAX is larger, right under the ring
    cv.text(unit, cx, cy + 33 * s, F15, WHITE, TC);
    if (showMax) {
        const txt = isNum(max) && max > 0 ? 'MAX ' + Math.round(max) : 'MAX --', y = cy + r1 + 20;
        // 0.7.34: a torque peak of 960 Nm (0.7.35, was above 950) gets a yellow box, the figure in black on it
        if (unit === 'Nm' && isNum(max) && max >= HI_NM) {
            const w = (cv.textWidth ? cv.textWidth(txt, F19, TC) : 80) + 12;
            cv.roundRect(cx - w / 2, y - 17, w, 22, 5, HI_BG);
            cv.text(txt, cx, y, F19, '#000000', TC);
        } else cv.text(txt, cx, y, F19, hold(pk, live) ? HOLD : WHITE, TC);
        // 1.0.1: the torque dial also gives the revs the drive's peak came at, under the MAX figure ("3100 rpm", no "@")
        if ((unit === 'Nm' || unit === 'HP') && isNum(max) && max > 0 && isNum(maxRpm)) {
            const rn = String(Math.round(maxRpm)), y2 = y + 22;   // the same size as the unit (Nm)
            cv.text(rn, cx, y2, F15, WHITE, TC);
        }
    }
}
const hold = (pk, live) => pk > live + 0.01;

/** The top bar, 14 px thick: regen (green) to the left of the middle, electric drive to the right of it, from the cluster's eDRIVE needle; REGEN and DRIVE at its ends. */
function strip(cv, d) {
    const c0 = 280, gap = 4, y = 14, h = 14, x0 = 62, span = c0 - gap - x0;      // 14 px in: the very top rows of the glass can be cut off
    const rg = isNum(d.evRegen) ? Math.max(0, Math.min(1, d.evRegen / 100)) : 0, dr = isNum(d.evDrive) ? Math.max(0, Math.min(1, d.evDrive / 100)) : 0;
    outlineRect(cv, c0 - gap - span, y, span, h, WHITE);
    outlineRect(cv, c0 + gap, y, span, h, CELL);
    if (rg * span > 1) cv.roundRect(c0 - gap - rg * span, y, rg * span, h, 3, WHITE);
    if (dr * span > 1) cv.roundRect(c0 + gap, y, dr * span, h, 3, CELL);
    cv.text('REGEN', 10, y + 12, F15, WHITE, TL);
    cv.text('DRIVE', 550, y + 12, F15, CELL, TR);
}

/** The slip alert: replaces the picture for a few seconds. A top view of the car with each wheel's speed; the wheels that differ in red. */
function drawSlip(cv, s) {
    const RD = PLAIN ? WHITE : '#FF2D3C';
    cv.text(s.title, 14, 44 + SY, F34, RD, TL);
    cv.text(s.sub, 14, 80 + SY, F24, WHITE, TL);
    const secs = Math.max(0, Math.ceil((s.until - Date.now()) / 1000));
    cv.text(secs + ' s', 14, 176 + SY, F24, AMBER, TL);
    const rect = (x, y, w, h, col, t) => { cv.line(x, y, x + w, y, t, col); cv.line(x + w, y, x + w, y + h, t, col); cv.line(x + w, y + h, x, y + h, t, col); cv.line(x, y + h, x, y, t, col); };
    rect(358, 18 + SY, 52, 160, WHITE, 2);                       // the car's body
    const pos = { FL: [270, 22 + SY], FR: [418, 22 + SY], RL: [270, 108 + SY], RR: [418, 108 + SY] };
    Object.keys(pos).forEach((k) => {
        const bad = s.bad.indexOf(k) >= 0, col = bad ? RD : WHITE, x = pos[k][0], y = pos[k][1];
        rect(x, y, 70, 66, col, bad ? 5 : 2);
        cv.text(String(s.wheels[k]), x + 35, y + 36, F34, col, TC);
        cv.text(k, x + 35, y + 58, F15, col, TC);
    });
    cv.text('CAR', 550, 60 + SY, F15, WHITE, TR);
    cv.text(String(s.car), 550, 94 + SY, F34, WHITE, TR);
    cv.text('km/h', 550, 112 + SY, F15, WHITE, TR);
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
    // 0.7.36: one horizontal pill (the owner's reference picture laid on its side): MAX for the rest on the left, the limit sign at the
    // pill's start, the average so far and the km left, each a number over a small label
    const z = d.zone;
    if (!z) return;
    const NUM = F24, LAB = F13, num = (v) => (isNum(v) ? String(Math.round(v)) : '--'), lab = '#1A1A1A';
    // 0.7.44: a yellow pill like the camera boxes, black numbers (dark orange up to 3 over the limit, dark red above)
    const BK = '#000000', colOf = (v) => (!isNum(v) || !(z.limit > 0) ? BK : v <= z.limit ? BK : v <= z.limit + 3 ? '#B34700' : '#C8001A');
    const sx = cx - 112, R = 22, px = sx, pw = 196, ph = 46;
    cv.roundRect(px, y - ph / 2, pw, ph, ph / 2, '#FFD12E');                 // the pill, starting under the sign
    cv.circle(sx, y, R + 2, '#FFD12E'); cv.circle(sx, y, R, RED); cv.circle(sx, y, R - 5, '#FFFFFF');
    cv.text(z.limit > 0 ? String(z.limit) : '?', sx, y + 7, z.limit > 99 ? F19 : NUM, '#000000', TC);   // ?: the zone's limit is not mapped
    const cell = (x, v, label, col) => { cv.text(v, x, y + 5, NUM, col, TC); cv.text(label, x, y + 19, LAB, lab, TC); };
    const c1 = sx + 62, c2 = sx + 140;
    if (z.state === 'ahead') {   // 0.7.44: easier to read: the distance big, "ZONE AHEAD" in white at the bigger label size
        const dd = z.m >= 1000 ? (z.m / 1000).toFixed(1) + ' km' : Math.round(z.m / 10) * 10 + ' m';
        cv.text(dd, c1 + 36, y + 5, NUM, BK, TC); cv.text('ZONE AHEAD', c1 + 36, y + 20, F15, BK, TC); return;
    }
    cell(c1, num(z.avg), z.state === 'done' ? 'final' : 'Average', colOf(z.avg));
    if (z.state === 'done') { cell(c2, 'END', 'zone', BK); return; }
    cell(c2, isNum(z.kmLeft) ? (z.kmLeft >= 10 ? Math.round(z.kmLeft) : z.kmLeft.toFixed(1)) : '--', 'km left', BK);
    // 0.7.44: no MAX for the rest any more (the limit sign, the average and the km left stay)
}

/**
 * Alerts ahead (speed camera, speed limit, traffic, hazard): the nearest of each kind, one at a time (changing every 3 s when
 * there are more), in the bottom right under the directions.
 */
// 0.7.14 / 0.11.14: the alerts (CAM, JAM, traffic light...) sit in the top status row, after 12 V, clear of BMW's own warnings lower down
const ALERT_AT = { cx: 362, y: 47 };
function drawAlerts(cv, d) {
    const list = Array.isArray(d.alerts) ? d.alerts : [];
    if (!list.length) return;
    const near = {};
    list.forEach((x) => { const o = near[x.kind]; if (!o || (x.m !== null && (o.m === null || x.m < o.m))) near[x.kind] = x; });
    const shown = ['camera', 'light', 'limit', 'traffic', 'hazard'].filter((k) => near[k]).map((k) => near[k]);
    const x = near.go || shown[Math.floor(Date.now() / 3000) % shown.length];   // 0.7.26: GO comes first
    if (!x) return;
    const dist = x.m === null ? '' : x.m >= 1000 ? (x.m / 1000).toFixed(1) + ' km' : Math.round(x.m / 10) * 10 + ' m';
    const cx = ALERT_AT.cx, y = ALERT_AT.y;
    if (x.kind === 'limit') {                                        // the limit as a round sign
        cv.circle(cx - 50, y, 21, RED); cv.circle(cx - 50, y, 16, '#FFFFFF');
        cv.text(x.limit ? String(x.limit) : '!', cx - 50, y + 8, x.limit && x.limit > 99 ? F15 : F24, '#000000', TC);
        if (dist) cv.text(dist, cx - 22, y + 8, F24, DAY ? WHITE : DIMA, TL);
        return;
    }
    if (x.kind === 'go') {                                           // 0.7.26: the light turned green while standing (front camera)
        const w = 92, x0 = cx - w / 2;
        cv.roundRect(x0, y - 17, w, 34, 8, '#34C759');
        cv.roundRect(x0 + 8, y - 13, 12, 26, 4, '#000000');
        cv.circle(x0 + 14, y - 7, 3, '#3A1010'); cv.circle(x0 + 14, y, 3, '#3A2A08'); cv.circle(x0 + 14, y + 7, 4, '#7CFF9A');
        cv.text('GO', x0 + 26 + 30, y + 8, F24, '#000000', TC);
        return;
    }
    if (x.kind === 'light') {
        if (x.flash && Math.floor(Date.now() / 250) % 2) return;       // 0.7.38: a red turning green blinks, 0.25 s on / 0.25 s off
        const dd = x.stop ? 'STOP' : dist;                             // 0.7.38: green turning amber / red on the way: STOP instead of the metres                                        // 0.7.14: a traffic light ahead (OpenStreetMap); 0.7.26: in the colour the front camera sees
        const tw = dd ? cv.textWidth(dd, F24, TL) : 0, w = 26 + Math.max(tw, x.colour && !dd ? 0 : tw) + 18, x0 = cx - w / 2;
        const box = x.colour === 'red' ? '#FF3B30' : x.colour === 'green' ? '#34C759' : AMBER;
        cv.roundRect(x0, y - 17, w, 34, 8, box);
        cv.roundRect(x0 + 8, y - 13, 12, 26, 4, '#000000');
        const lit = (c, on) => (x.colour ? (on ? c : '#2A2A2A') : c);
        cv.circle(x0 + 14, y - 7, x.colour === 'red' ? 4 : 3, lit('#FF3B30', x.colour === 'red'));
        cv.circle(x0 + 14, y, x.colour === 'amber' ? 4 : 3, lit('#FFB000', x.colour === 'amber'));
        cv.circle(x0 + 14, y + 7, x.colour === 'green' ? 4 : 3, lit('#34C759', x.colour === 'green'));
        if (dd) cv.text(dd, x0 + 26 + tw / 2, y + 8, F24, '#000000', TC);
        return;
    }
    const word = x.kind === 'camera' ? 'CAM' : x.kind === 'traffic' ? 'JAM' : 'CAUTION', col = x.kind === 'traffic' ? RED : AMBER;
    const tx = word + (dist ? ' ' + dist : ''), w = Math.min(190, cv.textWidth(tx, F24, TL) + 24);
    cv.roundRect(cx - w / 2, y - 17, w, 34, 8, col);
    cv.text(tx, cx, y + 8, F24, '#000000', TC);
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
const PART_NAMES = { tank: 'Fuel left', ethanol: 'Ethanol blend', fuelQ: 'Fuel health', warmGbx: 'Gearbox temp (warming)', warmOil: 'Oil temp (warming)', warmClt: 'Coolant temp (warming)', tca: 'TCA (speed camera)', bsLeft: 'Blind spot left', bsRight: 'Blind spot right', parking: 'Parking view', outside: 'Outside temperature', mBar: 'RPM + torque bars', rpmL: 'M rev counter (L)', avgCons1: 'Avg consumption 1', avgCons2: 'Avg consumption 2', avgSpeed1: 'Avg speed', tripTime: 'Trip time', tripDist: 'Trip distance', tank: 'Fuel tank', range: 'Range', coolant: 'Coolant', oil: 'Oil', torqueLine: 'Torque line', powerLine: 'Power line', torqueText: 'Torque (text only)', powerText: 'Power (text only)', strip: 'Top bar', warm: 'Warm-up', battery: 'Battery', volts: '12 V', eta: 'Route', rev: 'Rev line', torque: 'Torque', power: 'Power', gear: 'Gear', mstripes: 'M stripes', source: 'Drive dots', warmTemps: 'Warm-up temp', rear: 'Rear angle', alerts: 'Alerts', avgZone: 'Average speed zone', nav: 'Directions' };
const PART_ORDER = ['strip', 'warm', 'battery', 'volts', 'eta', 'rev', 'torque', 'power', 'gear', 'mstripes', 'source', 'warmGbx', 'warmOil', 'warmClt', 'rear', 'alerts', 'avgZone', 'nav', 'parking', 'outside', 'bsLeft', 'bsRight', 'tca', 'tank', 'ethanol', 'fuelQ'];
// Max 3: four more parts, all off until switched on (Settings or the Layout editor)
const STATS = ['avgCons1', 'avgCons2', 'avgSpeed1', 'tripTime', 'tripDist', 'tank', 'range', 'coolant', 'oil'];     // small value + label parts, in the right zone's slots
const PART_ORDER_3 = PART_ORDER.concat(['torqueLine', 'powerLine', 'torqueText', 'powerText', 'rpmL', 'mBar'], STATS.filter((id) => id !== 'tank'));
const NAV_BOX = { x: 350, y: 80, w: 206, h: 148 };
function dialMetrics(o) {
    const ds = Math.max(0.7, Math.min(1.1, (o && o.dialScale) || 1));
    return { ds, dcy: 98 + 38 * ds };
}
const CX_T = 114, CX_G = 214, CX_P = 312;      // the torque ring, the gear and the power ring
/** Where part id sits with no layout (picture pixels); ax / ay: the point it is zoomed about (the middle, or the edge its text is set against). */
function baseBox(id, o) {
    const m = dialMetrics(o), ds = m.ds, dcy = m.dcy;
    const c = (b) => Object.assign({ ax: b.x + b.w / 2, ay: b.y + b.h / 2 }, b);
    switch (id) {
        case 'parking': return c({ x: 208, y: 72, w: 144, h: 176 });   // the parking view (drawn by the app, shared/parking.js): the middle of the picture
        case 'strip': return c({ x: 0, y: 10, w: 560, h: 22 });
        case 'warm': return c({ x: 10, y: 38, w: 92, h: 18, ax: 10 });
        case 'battery': return c({ x: 106, y: 38, w: 144, h: 18, ax: 106 });
        case 'volts': return c({ x: 244, y: 38, w: 78, h: 18, ax: 244 });
        case 'outside': return c({ x: 236, y: 232, w: 88, h: 20, ax: 280 });   // 0.7.10 / 0.11.10: the middle of the picture, under the dials (move it in the Configurator)
        case 'eta': return c({ x: 350, y: 26, w: 200, h: 50, ax: 550 });
        case 'rev': return c({ x: 50, y: 62, w: 290, h: 28, ax: 50 });
        case 'torque': return c({ x: CX_T - 46 * ds, y: dcy - 40 * ds, w: 92 * ds, h: 38 * ds + 38 * ds + 40 });
        case 'power': return c({ x: CX_P - 46 * ds, y: dcy - 40 * ds, w: 92 * ds, h: 38 * ds + 38 * ds + 40 });
        case 'gear': return c({ x: CX_G - 54, y: dcy - 38, w: 108, h: 76 });
        case 'mstripes': return c({ x: CX_G - 31, y: dcy + 40, w: 62, h: 8 });
        case 'source': return c({ x: CX_G - 20, y: dcy + 52, w: 40, h: 16 });
        case 'warmGbx': return c({ x: 332, y: 214, w: 140, h: 22, ax: 332 });   // 0.7.41: the three warm-up temperatures, one under the other
        case 'warmOil': return c({ x: 332, y: 236, w: 140, h: 22, ax: 332 });
        case 'warmClt': return c({ x: 332, y: 258, w: 140, h: 22, ax: 332 });
        case 'rear': return c({ x: CX_G - 52, y: dcy + 78, w: 104, h: 16 });
        case 'mBar': return c({ x: 50, y: 58, w: 250, h: 40 });
        case 'rpmL': return c({ x: 50, y: 56, w: 290, h: 66, ax: 50, ay: 56 });
        case 'torqueLine': return c({ x: 244, y: 234, w: 104, h: 22, ax: 244 });
        case 'powerLine': return c({ x: 244, y: 257, w: 104, h: 22, ax: 244 });
        case 'torqueText': { const m = dialMetrics(o); return c({ x: CX_T - 45, y: m.dcy - 28, w: 90, h: 50 }); }
        case 'powerText': { const m = dialMetrics(o); return c({ x: CX_P - 45, y: m.dcy - 28, w: 90, h: 110 }); }
        case 'avgCons1': case 'avgCons2': case 'avgSpeed1': case 'tripTime': case 'tripDist': case 'range': case 'coolant': case 'oil': {
            const n = STATS.indexOf(id);
            return c({ x: 350 + (n % 2) * 104, y: 74 + Math.floor(n / 2) * 36, w: 100, h: 34, ax: 350 + (n % 2) * 104 });
        }
        case 'tca': return c(Object.assign({}, Cam.BOX.max));   // 0.7.16 / 0.11.16: speed cameras ahead (GPS, OpenStreetMap)
        case 'bsLeft': return c(Object.assign({}, Bs.BOX.left));     // 0.7.15 / 0.11.15: the blind spot arcs at the picture's edges
        case 'bsRight': return c(Object.assign({}, Bs.BOX.right, { ax: Bs.BOX.right.x + Bs.BOX.right.w }));
        case 'alerts': return c({ x: 262, y: 30, w: 200, h: 34 });   // 0.7.14 / 0.11.14: the top status row (was bottom right, under BMW's own warnings)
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
    return (o && o.look === 'max3' ? PART_ORDER_3 : PART_ORDER).map((id) => Object.assign({ id, name: PART_NAMES[id] }, boxWith(baseBox(id, o), lay[id])));
}
/** The drawing target for part id: cv itself with no layout, else cv moved and zoomed about the part's anchor. */
function partTarget(cv, id, o) {
    const L = o && o.layout && o.layout[id];
    if (!L || (!L.dx && !L.dy && (!L.k || L.k === 1))) return cv;
    const b = baseBox(id, o), k = L.k || 1;
    return affine(cv, k, b.ax - b.ax * k + (L.dx || 0), b.ay - b.ay * k + (L.dy || 0));
}

/** Torque / power as a thin line like the revs: the name at the left, the number and unit at the right, the line under them, the held peak as a bright tick. */
function miniLine(cv, b, pct, held, title, value, unit) {
    const live = isNum(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0, pk = isNum(held) ? Math.max(0, Math.min(1, held / 100)) : live;
    const x = b.x, w = b.w, y = b.y + 18, h = 5, rx = x + w * RED_FROM, fx = x + w * live;
    cv.text(title, x, b.y + 11, F15, WHITE, TL);
    cv.text((isNum(value) ? String(Math.round(value)) : '--') + ' ' + unit, x + w, b.y + 11, F15, WHITE, TR);
    outlineRect(cv, x, y - h / 2, w, h, CELL, 1);
    cv.fillRect(rx, y - h / 2 - 2, 1, h + 4, WHITE);
    if (fx - x > 1) {
        const bw = Math.min(fx, rx) - x;
        if (bw > 1) cv.roundRect(x, y - h / 2, bw, h, h / 2, CELL);
        if (fx > rx) cv.roundRect(rx, y - h / 2, fx - rx, h, h / 2, RED);
    }
    if (pk > live + 0.01) cv.roundRect(x + w * pk - 1.5, y - 6, 3, 12, 1.5, HOLD);
}

/** The trip / engine figures: a number over its label, from d.trip (the car's on-board computer, KombiIF); '--' while the car has not sent it. */
function statText(id, d) {
    const t = d.trip || {}, f = (x, n) => (isNum(x) ? x.toFixed(n === undefined ? 0 : n) : '--');
    const u = (x, dflt) => String((x && x.u) || dflt).toUpperCase();
    switch (id) {
        case 'avgCons1': return [f(t.cons1 && t.cons1.v, 1), 'AVG 1 ' + u(t.cons1, 'L/100KM')];
        case 'avgCons2': return [f(t.cons2 && t.cons2.v, 1), 'AVG 2 ' + u(t.cons2, 'L/100KM')];
        case 'avgSpeed1': return [f(t.speed1 && t.speed1.v, 0), 'AVG ' + u(t.speed1, 'KM/H')];
        case 'tripTime': return [t.time || '--', 'TRIP TIME'];
        case 'tripDist': return [f(t.dist), 'TRIP KM'];
        case 'range': return [f(t.range), 'RANGE KM'];
        case 'coolant': return [f(t.coolant), 'COOLANT \u00B0C'];
        case 'outside': return [f(t.outside, 1), 'OUTSIDE \u00B0C'];     // 0.7.5
        default: return [f(t.oil), 'OIL \u00B0C'];
    }
}
/** Run fn with part id's own colour (layout[id].col) in place of the theme's main colours. */
function tint(o, id, fn) {
    const col = o.layout && o.layout[id] && o.layout[id].col;
    if (!col) return fn();
    const sv = [WHITE, CELL, RPM, HOLD, GREEN];
    WHITE = CELL = RPM = HOLD = col;
    try { return fn(); } finally { WHITE = sv[0]; CELL = sv[1]; RPM = sv[2]; HOLD = sv[3]; GREEN = sv[4]; }
}

function drawHud(cv, d, o) {
    o = o || {};
    useTheme(o.theme);
    const show = o.show || {};
    if (show.slip !== false && d.slip) { drawSlip(cv, d.slip); return; }
    // a part shows only in the modes picked for it in the Configurator (SPORT / ELECTRIC / OTHER; d.mode is the car's now, none in the preview)
    const P = (id, fn) => { const L = o.layout && o.layout[id]; if (d.mode && L && Array.isArray(L.modes) && L.modes.indexOf(d.mode) < 0) return; tint(o, id, () => fn(partTarget(cv, id, o))); };
    P('strip', (cv) => { if (show.strip !== false) strip(cv, d); });
    // the status row: a dot for the warm-up state, the hybrid battery with its charge, 12 V; the route on the right
    const T = 52, DIM = DAY ? WHITE : withAlpha(WHITE, 0.7);
    P('warm', (cv) => {
        if (show.warm !== false && d.warm) {
            cv.circle(16, T - 5, 4.5, PLAIN ? WHITE : d.warm === 'WARM' ? WHITE : d.warm === 'WARMING' ? AMBER : BLUE);
            cv.text(d.warm, 27, T, F15, WHITE, TL);
        }
    });
    P('battery', (cv) => {
        if (show.battery !== false && isNum(d.soc)) {
            const bx = 108, soc = Math.max(0, Math.min(100, d.soc));
            outlineRect(cv, bx, T - 12, 28, 14, WHITE);
            if (soc > 1) cv.roundRect(bx + 1.5, T - 10.5, Math.max(3, 25 * soc / 100), 11, 3, soc < 20 ? AMBER : PLAIN ? WHITE : CELL);
            cv.text(Math.round(soc) + '%' + (isNum(d.kwh) ? '  ' + d.kwh.toFixed(1) + ' kWh' : ''), bx + 36, T, F15, soc < 20 ? AMBER : WHITE, TL);
        }
    });
    P('volts', (cv) => { if (show.volts !== false && isNum(d.volts12)) { const low = d.volts12 < 12.5; cv.text('12 V ' + d.volts12.toFixed(1), 246, T, F15, low ? RED : DIM, low ? { align: 'left', font: 'bold', literal: true } : TL); } });
    // the route as a small card: arrival time, minutes left (green, amber when the car reports a delay) and kilometres left, each with its name under it (a ~ marks an estimate)
    P('eta', (cv) => {
        if (show.eta === false || !d.eta) return;
        const e = d.eta, w = e.est ? '~' : '', cols = [];
        if (e.arrive) cols.push([w + e.arrive, 'arrival', WHITE]);
        const dly = show.delay !== false && isNum(e.delay) && e.delay >= 1;
        if (isNum(e.min)) cols.push(e.min >= 60 ? [w + Math.floor(e.min / 60) + ':' + ('0' + (e.min % 60)).slice(-2), 'h:min' + (dly ? ' +' + e.delay : ''), dly ? WARN : GREEN] : [w + e.min, 'min' + (dly ? ' +' + e.delay : ''), dly ? WARN : GREEN]);
        if (e.km !== undefined) cols.push([String(e.km), 'km', WHITE]);
        if (!cols.length) return;
        // as HT HUD Pro's: minutes left green (amber with a delay), the names in light grey, and under the card the route so far
        const X0 = 350, CW = 200, Y0 = 26;
        const cw = CW / cols.length;
        cols.forEach((c, i) => {
            const cx = X0 + cw * (i + 0.5);
            cv.text(c[0], cx, Y0 + 22, F24, c[2], TC);
            cv.text(c[1], cx, Y0 + 38, F15, DAY ? WHITE : '#C8CCD2', TC);
        });
        // the route so far: driven grey, the car's arrow, still to go blue with the traffic on it
        if (isNum(e.done)) journeyLine(cv, X0, Y0 + 44 + 3, CW, e, dly);
    });
    const zoneOn = !(o.show && o.show.avgZone === false) && !!d.zone, zoneMoved = !!(o.layout && ((o.layout.avgZone && (o.layout.avgZone.dx || o.layout.avgZone.dy)) || (o.layout.alerts && (o.layout.alerts.dx || o.layout.alerts.dy))));
    P('avgZone', (cv) => { if (zoneOn) drawAvgZone(cv, d, 450, 252); });
    P('alerts', (cv) => drawAlerts(cv, d));
    // 0.7.16 / 0.11.16: TCA, the next fixed speed camera ahead: its speed sign (or a camera mark) and the distance
    P('tca', (cv) => { if (d.tca) Cam.drawTca(cv, d.tca, Cam.BOX.max, AMBER, F24, TL); });
    // 0.7.15 / 0.11.15: a car in the blind spot (the mirror's lane change lamp): an arc at that side, steady or blinking like the lamp
    { const bs = d.bs, now = Date.now();
        P('bsLeft', (cv) => { if (bs && bs.showL && Bs.lit(bs.left, bs.lsince, now)) Bs.drawArc(cv, 'left', Bs.BOX.left, PLAIN, bs.left === 2); });
        P('bsRight', (cv) => { if (bs && bs.showR && Bs.lit(bs.right, bs.rsince, now)) Bs.drawArc(cv, 'right', Bs.BOX.right, PLAIN, bs.right === 2); }); }   // 0.7.14: in the top row now, so no longer hidden under the average-speed card
    // the revs as a line, then the torque ring, the big gear and the power ring under it; the right side is kept for the rich navigation
    P('rev', (cv) => { if (show.rpm !== false) revBar(cv, d, o); });
    const ds = dialMetrics(o).ds, dcy = dialMetrics(o).dcy;
    P('torque', (cv) => { if (show.torque !== false) dial(cv, CX_T, dcy, d.torquePct, d.torqueMax, d.torqueNm, 'Nm', 'TORQUE', d.driveNm, show.max !== false, ds, undefined, d.driveNmRpm); });
    P('power', (cv) => { if (show.power !== false) dial(cv, CX_P, dcy, d.powerPct, d.powerMax, d.hp, 'HP', 'POWER', d.driveHp, show.max !== false, ds, undefined, d.driveHpRpm); });
    // between the two rings: the gear (the hero), the M stripes, then only dots for what drives the car (red = the engine, green = the electric
    // motor, both = hybrid; the all-white theme has no colours: E, EV or E EV), and while warming the part furthest from its warm temperature
    P('gear', (cv) => { if (show.gear !== false) cv.text(gearText(d), CX_G, dcy + 34, F96, WHITE, TC); });
    P('mstripes', (cv) => { if (MSTRIPE && show.mstripes !== false) MSTRIPE.forEach((c, i) => cv.quad([[CX_G - 31 + i * 22, dcy + 42], [CX_G - 31 + i * 22 + 18, dcy + 42], [CX_G - 31 + i * 22 + 18, dcy + 47], [CX_G - 31 + i * 22, dcy + 47]], c)); });
    P('source', (cv) => {
        if (show.source !== false && d.src) {
            if (PLAIN) cv.text(d.src === 'ENGINE' ? 'E' : d.src === 'ELECTRIC' ? 'EV' : 'E EV', CX_G, dcy + 66, F15, WHITE, TC);
            else {
                const dots = d.src === 'HYBRID' ? [WHITE, CELL] : [d.src === 'ENGINE' ? WHITE : CELL];
                dots.forEach((c, i) => cv.circle(CX_G + (i - (dots.length - 1) / 2) * 16, dcy + 59, 5.5, c));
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
        const aw = cv.textWidth(a, F15, TL), tw = t ? cv.textWidth(t, F15, TL) : 0;
        cv.fillRect(b.x - 2, b.y + 1, aw + tw + 10, 20, '#000000');              // drawn on black so nothing shows through
        cv.text(a, b.x, y, F15, it.cold ? BLUE : AMBER, TL);
        if (t) cv.text(t, b.x + aw + 4, y, F15, WHITE, TL);
    }));
    P('rear', (cv) => { if (show.rear !== false && isNum(d.rearDeg)) cv.text('REAR ' + (d.rearDeg > 0.05 ? '+' : d.rearDeg < -0.05 ? '-' : '') + Math.abs(d.rearDeg).toFixed(1) + '°', CX_G, dcy + 91, F15, WHITE, TC); });
    // Max 3's extra parts: each only when switched on
    if (o.look === 'max3') {
        const B = (id) => baseBox(id, o);
        P('mBar', (cv) => { if (show.mBar === true) { const b = B('mBar'); mBar(cv, d, o, b.x, b.y); } });
        P('rpmL', (cv) => { if (show.rpmL === true) { const b = B('rpmL'); lRev(cv, d, o, b.x, b.y); } });
        P('torqueLine', (cv) => { if (show.torqueLine === true) miniLine(cv, B('torqueLine'), d.torquePct, d.torqueMax, 'TORQUE', d.torqueNm, 'NM'); });
        P('powerLine', (cv) => { if (show.powerLine === true) miniLine(cv, B('powerLine'), d.powerPct, d.powerMax, 'POWER', d.hp, 'HP'); });
        // torque / power as text only (in the dial's place; switching one on switches its dial off): the value big, MAX of the drive under it
        const txt = (id, v, unit, max, maxRpm, name) => P(id, (cv) => {   // 0.7.66: label, the live number big with its unit, a thin accent line, the drive's peak in amber and the revs it came at
            if (show[id] !== true) return;
            const b = baseBox(id, o), cx = b.x + b.w / 2, n = isNum(v) ? String(Math.round(v)) : '--', nw = cv.textWidth(n, F34, TL), uw = cv.textWidth(unit, F15, TL), x0 = cx - (nw + 4 + uw) / 2;
            const has = isNum(max) && max > 0;
            cv.text(name, cx, b.y + 11, F13, DAY ? WHITE : withAlpha(WHITE, 0.7), TC);
            cv.text(n, x0, b.y + 44, F34, WHITE, TL); cv.text(unit, x0 + nw + 4, b.y + 44, F15, DAY ? WHITE : withAlpha(WHITE, 0.75), TL);
            cv.fillRect(cx - 34, b.y + 51, 68, 2, CELL);
            cv.text('MAX ' + (has ? Math.round(max) : '--'), cx, b.y + 74, F24, AMBER, TC);
            const rn = has && isNum(maxRpm) ? String(Math.round(maxRpm)) : '--', rw = cv.textWidth(rn, F24, TL), uw2 = cv.textWidth('rpm', F15, TL), rx = cx - (rw + 4 + uw2) / 2, dim = DAY ? WHITE : withAlpha(WHITE, 0.85);   // the revs of the peak: number at the big size
            cv.text(rn, rx, b.y + 99, F24, WHITE, TL); cv.text('rpm', rx + rw + 4, b.y + 99, F15, dim, TL);
        });
        txt('torqueText', d.torqueNm, 'NM', d.driveNm, d.driveNmRpm, 'TORQUE');
        txt('powerText', d.hp, 'HP', d.driveHp, d.driveHpRpm, 'POWER');
    }
    // 0.7.10: the outside temperature, every Max look: "+5.5 °C" at the warm-up text's size, blue at 3 C or colder (the car's ice warning)
    P('outside', (cv) => {
        const v = (d.trip || {}).outside;
        if (show.outside === true && isNum(v)) cv.text((v > 0 ? '+' : '') + v.toFixed(1) + ' \u00B0C', 280, 248, F15, v <= 3 && !PLAIN ? '#5AB4FF' : WHITE, { align: 'center', font: 'bold', literal: true });
    });
    if (o.look === 'max3') {
        STATS.filter((id) => id !== 'tank').forEach((id) => P(id, (cv) => {
            if (show[id] !== true) return;
            const b = baseBox(id, o), v = statText(id, d);
            const ice = id === 'outside' && isNum((d.trip || {}).outside) && d.trip.outside <= 3;   // 3 C or colder: blue, as the car's own ice warning
            cv.text(v[0], b.x, b.y + 21, F24, ice && !PLAIN ? '#5AB4FF' : WHITE, TL);
            cv.text(v[1], b.x, b.y + 34, F15, DAY ? WHITE : withAlpha(WHITE, 0.75), TL);
        }));
    }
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
        cv.text(FUEL[id][0] + ' ' + (isNum(v) ? Math.round(v) + FUEL[id][2] : '--'), b.x + b.w, b.y + 16, F15, off ? AMBER : WHITE, TR);
    }));
    // an engine misfire (a cylinder's misfire count went up): always red, whatever the theme
    if (show.misfire !== false && d.misfire) cv.text('MISFIRE' + (d.misfire.cyl ? '  CYL ' + d.misfire.cyl : ''), 244, 262, F24, '#FF2D3C', TL);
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

module.exports = { THEMES, IW, IH, SCENE, drawHud, drawTestPattern, gearText, affine, partBoxes, partTarget, baseBox, boxWith, PART_NAMES, PART_ORDER, PART_ORDER_3, STATS, NAV_BOX };
