'use strict';
/**
 * blindspot.js - the blind spot warning on the HUD (HT HUD Max 0.7.15 / Pro 0.11.15).
 *
 * BMW does not give the head unit's apps the blind spot signals (the LISTEN test on the Diagnostic page found none on this
 * car). What works, as mlurker's "HUD signals" found on a G05: the state of the lane change warning lamp in each exterior
 * mirror, asked from the body domain controller (BDC, 0x40) by a READ-ONLY diagnostic read, UDS 22 D347
 * ("AUSSENSPIEGEL_HC2"), every 300 ms. The answer is two bytes, left and right mirror: 0 off, 1 on steady (a vehicle in
 * the blind spot), 2..4 flashing (a warning: the indicator is on towards it), 0x0D display error, 0xFF invalid. The same
 * identifier also takes a write that drives the lamp: this code only ever reads (ReadOnlyDiag refuses anything else).
 *
 * Shown as glowing amber arcs at the left and right edge of the HUD picture: steady while the lamp is steady, blinking
 * (200 ms on, 200 ms off) while it flashes. Two parts, 'bsLeft' and 'bsRight', each switched and moved on its own.
 */
const BDC = 0x40, DID = 'D347';
const POLL_MS = 180, STALE_MS = 3000, FLASH_MS = 250, HOLD_MS = 2000;   // 0.7.23 / 0.11.23: blink 0.25 s on / 0.25 s off, nearer the mirror
// (0.4 s, in 0.7.22, was much slower than the mirror on the car; the red arc now shows plainly, where the 0.2 s amber blink of 0.7.21 did not)   // 0.7.21 / 0.11.21: read faster, own timer; a warning held 2 s
const { hhmmss } = require('./localtime');
const AMBER = [255, 176, 0];
const RED = [255, 40, 30];   // a blinking warning

const decode = (v) => (v === 1 ? 1 : v >= 2 && v <= 4 ? 2 : 0);

function createBlindSpot(rd, log) {
    const st = { l: 0, r: 0, rawL: null, rawR: null, at: 0, ask: 0, n: 0, miss: 0, why: '', lsince: 0, rsince: 0, logged: '', times: [] };
    // 0.7.21 / 0.11.21: what each mirror showed this drive, and a hold so a short warning stays on the HUD for HOLD_MS
    const side = () => ({ ev: 0, steady: 0, flash: 0, raws: {}, seq: [], lastAt: 0, lastMode: 0, heldMode: 0, heldUntil: 0, since: 0 });
    const S = { left: side(), right: side() };
    function note(k, mode, raw, t) {
        const m = S[k];
        if (m.seq.length === 0 || m.seq[m.seq.length - 1] !== raw) { m.seq.push(raw); if (m.seq.length > 12) m.seq.shift(); }
        if (mode) {
            if (!m.lastMode) { m.ev++; m.since = t; }                       // a new warning starts
            if (mode !== m.lastMode) { if (mode === 1) m.steady++; else m.flash++; }
            m.raws[raw] = (m.raws[raw] || 0) + 1; m.lastAt = t;
            if (mode >= m.heldMode || t > m.heldUntil) m.heldMode = mode;   // blinking outranks steady while held
            m.heldUntil = t + HOLD_MS;
        }
        m.lastMode = mode;
    }
    /** one read, at most every POLL_MS; never throws */
    async function poll() {
        const now = Date.now();
        if (now - st.ask < POLL_MS) return;
        st.ask = now;
        try { await rd.read({ ecu: BDC, did: DID, bytes: 2, at: 0, factor: 1, offset: 0, min: 0, max: 65535, timeoutMs: 400 }); } catch (e) { /* below */ }
        const r = rd.raws && rd.raws['64:' + DID];
        const b = r && r.t >= now && r.bytes && /^62 D3 47 /.test(r.bytes) ? r.bytes.split(' ').slice(3).map((x) => parseInt(x, 16)) : null;
        if (b && b.length >= 2 && isFinite(b[0]) && isFinite(b[1])) {
            const l = decode(b[0]), rr = decode(b[1]), t = Date.now();
            if (l !== st.l) st.lsince = t;
            if (rr !== st.r) st.rsince = t;
            st.l = l; st.r = rr; st.rawL = b[0]; st.rawR = b[1]; st.at = t; st.n++; st.miss = 0;
            st.times.push(t); while (st.times.length && t - st.times[0] > 10000) st.times.shift();
            note('left', l, b[0], t); note('right', rr, b[1], t);
            const said = 'left ' + ['off', 'steady', 'flashing'][l] + ' (' + b[0] + '), right ' + ['off', 'steady', 'flashing'][rr] + ' (' + b[1] + ')';
            if (said !== st.logged) { st.logged = said; log.info('blind spot: mirror lamps ' + said); }
        } else {
            st.miss++;
            st.why = r ? (r.bytes ? r.bytes.slice(0, 20) : '') + (r.why ? ' ' + r.why : '') : 'no reply';
            if (st.miss === 25) log.info('blind spot: no answer from the body controller (BDC 0x40, 22 D347): ' + st.why);
        }
    }
    /** { left, right }: 0 off, 1 steady, 2 flashing, as shown: a warning is held HOLD_MS after the lamp went off; 0 when the answers stopped */
    function state() {
        const now = Date.now();
        if (!st.at || now - st.at > STALE_MS) return { left: 0, right: 0 };
        const show = (k, cur, since) => { const m = S[k]; if (cur) return [Math.max(cur, now < m.heldUntil ? m.heldMode : 0), m.since || since]; return now < m.heldUntil ? [m.heldMode, m.since] : [0, since]; };
        const L = show('left', st.l, st.lsince), R = show('right', st.r, st.rsince);
        return { left: L[0], right: R[0], lsince: L[1], rsince: R[1] };
    }
    const rate = () => (st.times.length > 1 ? (st.times.length - 1) / ((st.times[st.times.length - 1] - st.times[0]) / 1000) : 0);
    function info() {
        if (!st.at) return 'mirror lamps (BDC 0x40, 22 D347): no answer yet' + (st.miss ? ' (' + st.miss + ' tries' + (st.why ? ', last: ' + st.why : '') + ')' : '');
        const age = Math.round((Date.now() - st.at) / 100) / 10;
        return 'mirror lamps now: left ' + ['off', 'steady', 'flashing'][st.l] + ' (' + st.rawL + '), right ' + ['off', 'steady', 'flashing'][st.r] + ' (' + st.rawR + ')  ·  ' + st.n + ' answers, ' + (Date.now() - st.at < 3000 ? rate().toFixed(1) + ' a second' : 'last ' + age + ' s ago (only read out of P)');
    }
    /** one line per mirror: what it showed this drive (since the app started) */
    function memory(k) {
        const m = S[k];
        if (!m.ev) return k + ': nothing lit this drive  ·  raw seen ' + (m.seq.join(' > ') || '-');
        const raws = Object.keys(m.raws).map((x) => x + ' x' + m.raws[x]).join(', ');
        return k + ': ' + m.ev + ' warning' + (m.ev > 1 ? 's' : '') + ' (steady ' + m.steady + ', blinking ' + m.flash + ')  ·  last ' + hhmmss(m.lastAt) + '  ·  raw ' + raws + '  ·  sequence ' + m.seq.join(' > ');
    }
    /** the HUD tells how many blinking frames it drew (on and off), so the Diagnostic page shows whether the HUD showed it */
    const hud = { on: 0, off: 0 };
    function drew(blinkOn) { if (blinkOn) hud.on++; else hud.off++; }
    /** a warning is on (or held): the mirrors get the diagnostic link first */
    const active = () => { const s2 = state(); return !!(s2.left || s2.right); };
    const hudLine = () => 'HUD drew blinking frames: ' + hud.on + ' on, ' + hud.off + ' off';
    return { poll, state, info, memory, drew, active, hudLine };
}

/** whether a side's mark is lit now: steady is lit, flashing blinks 200 ms on / 200 ms off from its start */
function lit(stateV, since, now) {
    if (stateV === 1) return true;
    if (stateV === 2) return Math.floor((now - (since || 0)) / FLASH_MS) % 2 === 0;
    return false;
}

/**
 * Draw one arc in box b (picture pixels): side 'left' draws "(" at the box's left edge, 'right' draws ")" at its right
 * edge, the curve bulging outwards. A soft glow under a solid band, in amber (white in the plain look).
 */
function drawArc(cv, side, b, plain, blinking) {
    // 0.7.22 / 0.11.22: a blinking warning (you indicate towards a car in the blind spot) is a bright red, thicker arc,
    // in every look, so it never looks like the steady amber one
    const R = 112, half = blinking ? 40 : 36, cy = b.y + b.h / 2, w = blinking ? 4 : 0;
    const col = blinking ? RED : plain ? [255, 255, 255] : AMBER;
    const left = side === 'left';
    const cx = left ? b.x + 6 + R : b.x + b.w - 6 - R;
    const a0 = left ? 270 - half : 90 - half, a1 = left ? 270 + half : 90 + half;
    cv.arc(cx, cy, R - 12 - w, R + 4 + w, a0, a1, [col[0], col[1], col[2], blinking ? 90 : 60], { round: true });
    cv.arc(cx, cy, R - 8 - w, R + w, a0, a1, [col[0], col[1], col[2], blinking ? 150 : 110], { round: true });
    cv.arc(cx, cy, R - 6 - w, R - 2 + w, a0 + 2, a1 - 2, [col[0], col[1], col[2], 255], { round: true });
}

/** the default places: the picture's left and right edges, centred on the dials' height */
const BOX = { left: { x: 0, y: 70, w: 34, h: 140 }, right: { x: 526, y: 70, w: 34, h: 140 } };

module.exports = { createBlindSpot, lit, drawArc, BOX };
