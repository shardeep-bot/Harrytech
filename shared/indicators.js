'use strict';
/*
 * indicators.js - the turn signal, read from the car and drawn as two arrows on the HUD.
 *
 * Source (read only): de.bmw.body.Light StatusFunctionsIndicators (the direction, sent on change) and StatusFunctionsIndicators2 (the same, and
 * sent again at every flash start). controlIndicateDirection: 0 off, 1 / 3 left (tip / held), 2 / 4 right, 8 both (hazards); the car's own flashing
 * (hazards after emergency braking, driver assistance) comes in activeFunctionIndicateDirection. Confirmed on the X5 with the Diagnostic page
 * (19 Dec 2026): tip, held, hazards and off all arrive as named values. The decoding follows what another app reads from the same signals.
 */
const CTRL = { BLINKEN_AUS: 0, TIPP_BLINKEN_LINKS_EIN: 1, TIPP_BLINKEN_RECHTS_EIN: 2, DAUER_BLINKEN_LINKS_EIN: 3, DAUER_BLINKEN_RECHTS_EIN: 4, BEIDSEITIGES_BLINKEN_EIN: 8 };
const DIR = { 1: 'left', 2: 'right', 3: 'left', 4: 'right', 8: 'both' };
const ACT = { BLINKEN_AUS: 0, CRASH_BLINKEN: 1, WARNBLINKEN_MANUELL: 6, DAUERBLINKEN_LINKS: 7, DAUERBLINKEN_RECHTS: 8, TIPPBLINKEN_LINKS: 9, TIPPBLINKEN_RECHTS: 10,
    FAS_WARNBLINKEN_AUSPRAEGUNG_1: 12, AUFFAHRWARNBLINKEN: 13, WARNBLINKEN_NACH_GEFAHRENBREMSUNG: 16, WARNBLINKEN_VON_RCP: 17, FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 18,
    FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 19, FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 20, FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 21, FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 22,
    FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 23, FAS_WARNBLINKEN_AUSPRAEGUNG_2: 24, FAS_WARNBLINKEN_AUSPRAEGUNG_3: 25 };
const CAR = { 1: 'both', 12: 'both', 13: 'both', 16: 'both', 17: 'both', 18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right', 24: 'both', 25: 'both' };

/** 'none' | 'left' | 'right' | 'both', or null when the message says nothing; dark = the stalk still asks for it but the flash just ended (the dark half) */
function decodeFull(p) {
    const obj = p !== null && typeof p === 'object';
    let v = obj ? p.controlIndicateDirection : p;
    if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(CTRL, v)) v = CTRL[v];
    let a = obj ? p.activeFunctionIndicateDirection : undefined;
    if (typeof a === 'string' && Object.prototype.hasOwnProperty.call(ACT, a)) a = ACT[a];
    if (Number.isInteger(v) && DIR[v]) return a === 0 ? { dir: DIR[v], dark: true } : { dir: DIR[v], dark: false };   // the flasher stopped: the active function says off first
    if (Number.isInteger(a) && CAR[a]) return { dir: CAR[a], dark: false };
    return v === 0 ? { dir: 'none', dark: false } : null;
}
function decode(p) { const r = decodeFull(p); return r && (r.dark ? 'none' : r.dir); }

const PERIOD = 640;       // the car's flasher: 640 ms a flash (measured by another app on the same unit)
const STALE = 1600;       // no message for this long while flashing: the signal went off (a tipped indicator stops after three flashes)

function createIndicators() {
    const S = { dir: 'none', since: 0, flash: 0, at: 0, dark: false };
    return {
        /** one message from either signal; every second-signal message re-syncs the flash */
        onMsg(name, payload, now) {
            now = now || Date.now();
            const r = decodeFull(payload);
            if (r === null) return;
            if (r.dir === 'none') { S.dir = 'none'; S.at = now; return; }
            if (S.dir !== r.dir) { S.dir = r.dir; S.since = now; if (!r.dark) S.flash = now; }
            if (r.dark) S.dark = true;                                   // the dark half: keep the direction, no flash
            else { S.dark = false; if (name === 'StatusFunctionsIndicators2' || S.dark === undefined) S.flash = now; }
            S.at = now;
        },
        /** { left, right } lit right now (a flash is on for the first half of each 640 ms) */
        state(now) {
            now = now || Date.now();
            if (S.dir === 'none' || now - S.at > STALE) return { left: false, right: false, dir: 'none' };
            const on = !S.dark && ((now - S.flash) % PERIOD + PERIOD) % PERIOD < PERIOD / 2;
            return { left: on && (S.dir === 'left' || S.dir === 'both'), right: on && (S.dir === 'right' || S.dir === 'both'), dir: S.dir };
        },
        /** the direction while an indicator is flashing (also in its dark half), for later use; 'none' otherwise; hazards are 'both' */
        direction(now) { now = now || Date.now(); return S.dir === 'none' || now - S.at > STALE ? 'none' : S.dir; },
    };
}

const GREEN = [120, 255, 70];   // the lime green of a real cluster's indicator lamps
/** default places: a pair under the gear, above the car's own speed overlay */
const BOX = { left: { x: 166, y: 198, w: 40, h: 28 }, right: { x: 222, y: 198, w: 40, h: 28 } };

/** one arrow in box b (picture pixels): the classic solid indicator arrow, a broad head on a short thick tail, corners rounded, with a soft glow when lit;
 * unlit it stays as the same shape in a very dim green, so the pair is always findable (the look of a real cluster's two lamps) */
function drawArrow(cv, side, b, plain, on) {
    const dir = side === 'left' ? 1 : -1, r = 1.3;                      // r: the rounding, the outline is stroked this thick around a shape inset by r
    const tip = side === 'left' ? b.x + r : b.x + b.w - r, tail = side === 'left' ? b.x + b.w - r : b.x + r, cy = b.y + b.h / 2;
    const hh = b.h / 2 - r, sh = hh * 0.46, hx = tip + dir * (b.w - 2 * r) * 0.52;
    const pts = [[tip, cy], [hx, cy - hh], [hx, cy - sh], [tail, cy - sh], [tail, cy + sh], [hx, cy + sh], [hx, cy + hh]];
    const col = plain ? [255, 255, 255] : GREEN, ring = pts.concat([pts[0]]);
    if (on) {
        cv.stroke(ring, 2 * r + 7, [col[0], col[1], col[2], 45]);        // glow
        cv.stroke(ring, 2 * r + 3, [col[0], col[1], col[2], 70]);
        cv.fill(pts, [col[0], col[1], col[2], 255]); cv.stroke(ring, 2 * r, [col[0], col[1], col[2], 255]);
    } else {
        cv.fill(pts, [col[0], col[1], col[2], 38]); cv.stroke(ring, 2 * r, [col[0], col[1], col[2], 38]);
    }
}

module.exports = { createIndicators, decode, decodeFull, drawArrow, BOX, PERIOD };
