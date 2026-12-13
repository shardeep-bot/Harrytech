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
const POLL_MS = 240, STALE_MS = 3000, FLASH_MS = 200;
const AMBER = [255, 176, 0];

const decode = (v) => (v === 1 ? 1 : v >= 2 && v <= 4 ? 2 : 0);

function createBlindSpot(rd, log) {
    const st = { l: 0, r: 0, rawL: null, rawR: null, at: 0, ask: 0, n: 0, miss: 0, why: '', lsince: 0, rsince: 0, logged: '' };
    /** one read, at most every 300 ms; never throws */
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
            const said = 'left ' + ['off', 'steady', 'flashing'][l] + ' (' + b[0] + '), right ' + ['off', 'steady', 'flashing'][rr] + ' (' + b[1] + ')';
            if (said !== st.logged) { st.logged = said; log.info('blind spot: mirror lamps ' + said); }
        } else {
            st.miss++;
            st.why = r ? (r.bytes ? r.bytes.slice(0, 20) : '') + (r.why ? ' ' + r.why : '') : 'no reply';
            if (st.miss === 25) log.info('blind spot: no answer from the body controller (BDC 0x40, 22 D347): ' + st.why);
        }
    }
    /** { left, right }: 0 off, 1 steady, 2 flashing; both 0 when the last answer is older than 3 s */
    function state() {
        if (!st.at || Date.now() - st.at > STALE_MS) return { left: 0, right: 0 };
        return { left: st.l, right: st.r, lsince: st.lsince, rsince: st.rsince };
    }
    function info() {
        if (!st.at) return 'mirror lamps (BDC 0x40, 22 D347): no answer yet' + (st.miss ? ' (' + st.miss + ' tries' + (st.why ? ', last: ' + st.why : '') + ')' : '');
        const s = state(), age = Math.round((Date.now() - st.at) / 100) / 10;
        return 'mirror lamps: left ' + ['off', 'steady', 'flashing'][s.left] + ' (' + st.rawL + '), right ' + ['off', 'steady', 'flashing'][s.right] + ' (' + st.rawR + ')  ·  ' + st.n + ' answers, last ' + age + ' s ago';
    }
    return { poll, state, info };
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
function drawArc(cv, side, b, plain) {
    const R = 112, half = 36, cy = b.y + b.h / 2;
    const col = plain ? [255, 255, 255] : AMBER;
    const left = side === 'left';
    const cx = left ? b.x + 6 + R : b.x + b.w - 6 - R;
    const a0 = left ? 270 - half : 90 - half, a1 = left ? 270 + half : 90 + half;
    cv.arc(cx, cy, R - 12, R + 4, a0, a1, [col[0], col[1], col[2], 60], { round: true });
    cv.arc(cx, cy, R - 8, R, a0, a1, [col[0], col[1], col[2], 110], { round: true });
    cv.arc(cx, cy, R - 6, R - 2, a0 + 2, a1 - 2, [col[0], col[1], col[2], 255], { round: true });
}

/** the default places: the picture's left and right edges, centred on the dials' height */
const BOX = { left: { x: 0, y: 70, w: 34, h: 140 }, right: { x: 526, y: 70, w: 34, h: 140 } };

module.exports = { createBlindSpot, lit, drawArc, BOX };
