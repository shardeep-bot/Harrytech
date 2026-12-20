'use strict';
/**
 * cam_lights.js - the colour of the traffic light ahead, from the car's own front camera (HT HUD Max 0.7.26).
 *
 * The camera unit (KAFAS) broadcasts every traffic light it recognises on de.bmw.environmentalmodel.
 * TrafficLightRecognitionFrontCameraLegacy.RecognitionTrafficLightCamera: { trafficLightID, trafficLightColor,
 * trafficLightStatus, trafficLightArrow, trafficLightIndicateDirection, qualityRecognitionTrafficLight }, before BMW's
 * regional gate that keeps its own traffic-light display off in many countries (as alexp50's Green Light Alert reads it).
 * BMW never published the colour numbers: red 3 and green 2 on Hardeep's X5 (16 Dec 2026 test; Green Light Alert assumed red 1, green 3) (settings camRedCode / camGreenCode), 15 is
 * "none"; any other code is shown as amber. Every code seen is counted for the Diagnostic page, so the car shows its own.
 *
 * GO: a red light seen while the car stands (below 3 km/h) arms it; the same light (or, within 20 s, any light) turning
 * green while still standing gives one GO for 4 s, at most every 8 s. Moving faster than 5 km/h disarms it. Never throws.
 */
const { hhmmss } = require('./localtime');   // 0.7.62: Dutch time (the car's own clock is UTC), as in the log
const FRESH_MS = 2500, GROUP_MS = 3000, GO_MS = 4000, ARM_MS = 20000;

const num = (v) => {
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object' && 'value' in v) return num(v.value);
    const n = parseInt(v, 10);
    return isFinite(n) ? n : null;
};

function createCamLights(log, codes, dataDir) {
    const st = { lights: {}, seen: {}, n: 0, last: null, armedAt: 0, armedId: null, goAt: 0, goN: 0, speed: null, inDrive: false, lastCode: undefined, hist: [], odd: [], oddSig: '', ring: [], marks: [], flick: {}, unk: {}, sample: {}, lastReal: null, app: [], cur: null, zSince: 0, zLast: 0, redAt: 0, redL: null, greenAt: 0, greenL: null, turn: 'none' };
    const speedNow = () => st.speed;
    // 1.0.4: every non-standard light event goes to its own file (light_events.log, kept over updates, 300 KB then the older half is kept as .1) for later analysis: any code
    // that is not red 0 / green 2 / none 15, a status / arrow / direction set, a light flipping red <-> green twice within 4 s, and the flashing amber the app shows.
    // Reds and greens as such are not logged. Each entry has the last 12 camera messages (seconds before the event, code, quality, light id, position).
    const EVT_FILE = dataDir ? require('path').join(dataDir, 'light_events.log') : null;
    function evt(kind, extra) {
        if (!EVT_FILE) return;
        try {
            const fs = require('fs'), now = Date.now();
            try { if (fs.statSync(EVT_FILE).size > 300000) fs.renameSync(EVT_FILE, EVT_FILE + '.1'); } catch (e0) { /* none yet */ }
            const tail = st.ring.slice(-12).map((m) => '+' + ((m.t - now) / 1000).toFixed(1) + 's c' + m.c + ' q' + m.q + ' id' + m.id + ' x' + m.x + ' y' + m.y + (m.s ? ' s' + m.s : '')).join(' | ');
            fs.appendFileSync(EVT_FILE, new Date(now).toISOString() + ' (' + hhmmss(now) + ') ' + kind + '  speed ' + (st.speed === null ? '?' : Math.round(st.speed)) + ' km/h  ' + extra + '\n    last messages: ' + tail + '\n');
        } catch (e) { /* next */ }
    }
    // 0.7.45: red is code 0 (the car sent 0 while approaching and waiting at red lights), amber is 3 (to test), green 2
    const red = () => { const v = num(codes && codes.red && codes.red()); return v === null ? 0 : v; };
    const amber = () => { const v = num(codes && codes.amber && codes.amber()); return v === null ? 3 : v; };
    const green = () => num(codes && codes.green && codes.green()) || 2;

    // 0.7.47: code 0 is red (the camera sent 0 with quality 10 for the real red lights of 19 Dec: at 150, 100 and 50 m, green 2 at 20 m). While the car stands in D
    // (below 3 km/h) it counts at once (0.7.40 rule). While it moves it needs three things: D, a real light position (255,255 is the camera's 'empty'),
    // and the 0 coming again and again for 1 s (0.7.45 took every single 0 and showed random reds). No map light is needed.
    function colourOf(c, q, v) {
        if (c === null || c === 15) return null;
        if (c === green()) return 'green';
        if (c === amber()) return 'amber';
        if (c === red()) {
            if (c !== 0) return 'red';
            if (!st.inDrive) return null;
            if (st.speed === null || st.speed < 3) return 'red';
            const X = v ? num(v.trafficLightPositionX) : null, Y = v ? num(v.trafficLightPositionY) : null, t = Date.now();
            if (q !== null && q >= 15) return null;
            if (X === null || Y === null || (X === 255 && Y === 255)) return null;
            if (t - st.zLast > 1500) st.zSince = t;
            st.zLast = t;
            return t - st.zSince >= 1000 ? 'red' : null;
        }
        return c === 0 ? null : 'amber';
    }

    // 0.7.46: the approach log. Whenever the map knows a light within 150 m, every camera message is filed under how far the light is
    // (150 / 100 / 50 / 20 m, then 'stop' once the car stands) as code, quality and the light's position, so one photo of the Diagnostic page
    // shows what the camera sends while driving up to a real red. The last 4 approaches are kept.
    /** the indicator is flashing left or right (hazards and off do not count) */
    const turning = () => st.turn === 'left' || st.turn === 'right';
    /** 0.7.58: the turn signal's direction ('left' | 'right' | 'both' | 'none'): with a side set, the green arrow at a combi signal is the one for you */
    function turn(dir) { st.turn = dir === 'left' || dir === 'right' || dir === 'both' ? dir : 'none'; }
    function bucket(m) { return st.speed !== null && st.speed < 3 ? 'stop' : m > 100 ? '150' : m > 50 ? '100' : m > 20 ? '50' : '20'; }
    function record(c, q, v) {
        try {
            const A = st.cur; if (!A || st.mapM === null) return;
            const b = bucket(st.mapM), X = num(v.trafficLightPositionX), Y = num(v.trafficLightPositionY);
            const Ar = num(v.trafficLightArrow), Di = num(v.trafficLightIndicateDirection);
            const tok = c + 'q' + (q === null ? '-' : q) + (X !== null && (X || Y) ? 'x' + Math.round(X) + 'y' + Math.round(Y) : '') + (Ar ? 'a' + Ar : '') + (Di ? 'd' + Di : '') + (turning() ? 'i' + st.turn[0].toUpperCase() : '');
            const L = A.b[b] = A.b[b] || [];
            if (L.indexOf(tok) < 0 && L.length < 3) L.push(tok);
        } catch (e) { /* next */ }
    }
    /** the distance (m) to the nearest map light ahead, or null: starts and ends an approach */
    function map(m) {
        try {
            st.mapM = typeof m === 'number' && isFinite(m) && m <= 150 ? m : null;
            if (st.mapM === null) { st.cur = null; return; }
            if (st.cur && st.mapM > st.cur.lastM + 40) st.cur = null;              // the next light: a new approach
            if (!st.cur) {
                st.cur = { at: hhmmss(Date.now()).slice(0, 5), b: {}, lastM: st.mapM };
                st.app.push(st.cur); if (st.app.length > 4) st.app.shift();
            }
            st.cur.lastM = st.mapM;
        } catch (e) { /* next */ }
    }
    /** the last approaches, newest last, one string each, for the Diagnostic page */
    function approaches() {
        if (!st.app.length) return ['nothing yet (a map light must come within 150 m)'];
        return st.app.map((A) => A.at + '  ' + ['150', '100', '50', '20', 'stop'].filter((k) => A.b[k]).map((k) => k + (k === 'stop' ? '' : 'm') + ' ' + A.b[k].join(',')).join('  ·  ') || A.at + '  no camera message');
    }

    /** one broadcast from the camera */
    function onRaw(v) {
        try {
            if (!v) return;
            const id = num(v.trafficLightID), c = num(v.trafficLightColor), q = num(v.qualityRecognitionTrafficLight), now = Date.now();
            st.n++;
            st.ring.push({ t: now, c, id, x: num(v.trafficLightPositionX), y: num(v.trafficLightPositionY), q, s: num(v.trafficLightStatus) }); if (st.ring.length > 80) st.ring.shift();
            record(c, q, v);
            // 0.7.39: every change of the colour code, with the time and the raw message, for the Diagnostic page
            // 0.7.61: a separate list for anything that is not red 0 / green 2 / none 15, or has a status or arrow set: the amber (maybe not code 3) would show up here and
            // does not scroll off between the many 0 / 15 changes. Newest last, 14 kept, same light + same values in a row are logged once.
            try {
                const stt = num(v.trafficLightStatus), arw = num(v.trafficLightArrow), dr = num(v.trafficLightIndicateDirection);
                if (c !== null && (c !== 0 && c !== 2 && c !== 15 || stt || arw || dr)) {
                    const sig = id + '|' + c + '|' + stt + '|' + arw + '|' + dr;
                    if (sig !== st.oddSig) {
                        st.oddSig = sig;
                        evt('ODD', 'code ' + c + ' status ' + stt + ' arrow ' + arw + ' dir ' + dr + ' light ' + id + ' q ' + q + '  raw ' + JSON.stringify(v).slice(0, 220));
                        st.odd.push(hhmmss(Date.now()) + ' code ' + c + (q !== null ? ' q' + q : '') + (stt ? ' status ' + stt : '') + (arw ? ' arrow ' + arw : '') + (dr ? ' dir ' + dr : '') + ' light ' + id + ' x' + num(v.trafficLightPositionX) + ' y' + num(v.trafficLightPositionY) + (speedNow() !== null ? ' @' + Math.round(speedNow()) + 'km/h' : ''));
                        if (st.odd.length > 14) st.odd.shift();
                    }
                }
            } catch (e3) { /* next */ }
            if (c !== st.lastCode) {
                st.lastCode = c;
                st.hist.push(hhmmss(Date.now()) + ' code ' + c + (q !== null ? ' q' + q : '') + (speedNow() !== null ? ' @' + Math.round(speedNow()) + 'km/h' : ''));
                if (st.hist.length > 24) st.hist.shift();
                try { st.sample[String(c)] = JSON.stringify(v).slice(0, 170); if (c !== 15 && c !== 0 && c !== null) st.lastReal = String(c); } catch (e2) { /* next */ }
            }
            if (c !== null && c !== 0 && c !== 2 && c !== 15) {
                st.unknownAt = now;
                const U = st.unk[String(c)] = st.unk[String(c)] || { c, n: 0, at: 0, id: null, q: null, first: hhmmss(now) };   // 0.7.64: every unknown code is kept (count, last time), for the big light's list
                U.n++; U.at = now; U.id = id; U.q = q;
            }   // 0.7.64: for the big test light on the Diagnostic page
            if (c !== null) {
                const k = String(c);
                if (!st.seen[k]) log.info('traffic light camera: first colour code ' + c + ' (light ' + id + ', quality ' + q + ')');
                st.seen[k] = (st.seen[k] || 0) + 1;
            }
            const standing = st.speed === null || st.speed < 3;
            const col = colourOf(c, q, v);
            if (!col) return;
            const key = String(id), prev = st.lights[key];
            // 0.7.62: FLASHING AMBER. A flashing amber is sent as the same light alternating code 0 and code 2 about once a second (photo 12:53: 0 q10, 2 q6, 0 q10, 2 q6 ... while slowing
            // from 63 to 38 km/h; the arrow values seen on some reds are the light's own type, not amber). A light that changes between red and green 3 times within 4 s, the last
            // change less than 1.5 s ago, is shown as amber while it keeps doing that.
            const colE = col;   // 1.0.4: the flashing-amber rule is gone, the colour is what the camera sent
            try {
                const F = st.flick[key] = st.flick[key] || { c: null, ts: [] };
                if ((col === 'red' || col === 'green')) {
                    if (F.c !== null && F.c !== col) F.ts.push(now);
                    if (F.ts.length >= 2 && (!F.flipLogAt || now - F.flipLogAt > 5000)) { F.flipLogAt = now; evt('FLIP', 'light ' + key + ' changed red <-> green ' + F.ts.length + 'x in 4 s, now ' + col); }
                    F.c = col;
                    while (F.ts.length && now - F.ts[0] > 4000) F.ts.shift();
                }
            } catch (e4) { /* next */ }
            const px = num(v.trafficLightPositionX);
            st.lights[key] = { id, c, col: colE, q, at: now, x: px !== null && px > 0 && px < 255 ? px : null };   // 0.7.61: x = the light's distance ahead (252 = far, 255 = unknown)
            st.last = st.lights[key];
            if (col === 'red') { st.redAt = now; st.redL = st.lights[key]; }
            if (col === 'green') { st.greenAt = now; st.greenL = st.lights[key]; }
            if (col === 'red' && standing) { st.armedAt = now; st.armedId = key; }
            const wasRed = prev && prev.col === 'red';
            // 0.7.60: GO is only asked for here; it fires in checkGo() once the red has been quiet for a moment (at a combi signal the red keeps coming beside the green arrow,
            // and standing at the red with no indicator the right arrow turning green must not count as GO)
            if (col === 'green' && standing && (wasRed || (st.armedAt && now - st.armedAt < ARM_MS)) && now - st.goAt > 8000 && !st.goPend) {
                st.goPend = { at: now, key, c, pc: prev ? prev.c : '?' };
            }
        } catch (e) { /* next one */ }
    }

    /** the car's speed (km/h) and whether it stands in D, for arming and disarming GO and for code 0 */
    function speed(kmh, inDrive) {
        st.speed = isFinite(kmh) ? kmh : null;
        st.inDrive = inDrive === true;
        if (st.speed !== null && st.speed > 5) st.armedAt = 0;
    }

    /** the light the camera sees now: { col: 'red' | 'amber' | 'green', id, q } or null */
    // 0.7.60: the shown colour only changes when the new colour has held for a moment (a flicker to red or amber while driving at a steady green blinked the light and played
    // the STOP gong): to red or amber 0.9 s while moving, to green 0.3 s, anything 0.3 s while standing; a light that is gone clears at once, as before
    function now() {
        const raw = pick(), t = Date.now();
        if (!raw) { st.shown = null; st.cand = null; return null; }
        if (!st.shown) { st.shown = raw; st.cand = null; return raw; }
        if (raw.col === st.shown.col) { st.shown = raw; st.cand = null; return raw; }
        if (!st.cand || st.cand.col !== raw.col) st.cand = { col: raw.col, since: t };
        const moving = st.speed !== null && st.speed >= 3, hold = moving && raw.col !== 'green' ? HOLD_RED_MOVING_MS : HOLD_MS;   // 1.0.3: 0.3 s to red / amber while moving (was 0.9 s), 0.2 s otherwise (was 0.3 s)
        if (t - st.cand.since >= hold) { log.info('traffic light camera: shown ' + st.shown.col + ' -> ' + raw.col + ' after ' + (t - st.cand.since) + ' ms (code ' + raw.c + ', light ' + raw.id + ')'); st.shown = raw; st.cand = null; return raw; }
        return st.shown;
    }
    function pick() {
        const t = Date.now();
        let nearX = null;
        Object.keys(st.lights).forEach((k) => {
            const L = st.lights[k];
            if (t - L.at > GROUP_MS) { if (t - L.at > 60000) delete st.lights[k]; return; }
            if (L.x !== null && (nearX === null || L.x < nearX)) nearX = L.x;
        });
        // 0.7.61: the camera tracks several lights at once (a far green at x252 and a nearer red at x153 were mixed up and played STOP at 60 km/h). Only the nearest light counts
        // (and lights within 15 of its distance, for the left / straight / right lights of one signal).
        // 0.7.62: at a signal with several lights (photo 12:46: light 38 red x166 and light 40 green x173, messages alternating) the shown colour flipped red / green every few
        // seconds. Now: the lights of the group are remembered for 3 s with their LATEST colour; if any of them is red, red is shown (the safe side); green only shows when no light
        // of the group is red. A light that really turns green replaces its own red at once, so a real green still shows.
        // The indicator does NOT pick the light (0.7.60): the camera does not say which light is left, straight or right.
        let best = null, red = null;
        Object.keys(st.lights).forEach((k) => {
            const L = st.lights[k];
            if (t - L.at > GROUP_MS) return;
            if (nearX !== null && L.x !== null && L.x > nearX + 15) return;
            if ((L.col === 'red' || L.col === 'amber') && (!red || L.at >= red.at)) red = L;
            if (t - L.at <= FRESH_MS && (!best || L.at >= best.at)) best = L;
        });
        if (red && (!best || best.col === 'green')) {
            // 1.0.3: a red that has not been seen for RED_STALE_MS while a green is newer than it: the light turned green (from far, the camera may give the green
            // another id, and the old red stayed for the whole 3 s of the group). A red that keeps coming (a combi signal) is seen more often than that and still wins.
            if (best && best.col === 'green' && best.at > red.at && t - red.at > RED_STALE_MS) return best;
            return red;
        }
        // 0.7.47 / 0.7.60: one light that alternates red / green within seconds (combi signal on one id): red wins while its red keeps coming (quiet for 1.2 s)
        if (best && best.col === 'green' && st.redL && t - st.redAt < RED_QUIET_MS) return st.redL;
        return best;
    }

    /** true for GO_MS after a red light turned green while standing */
    const TURN_GREEN_MS = 6000, RED_QUIET_MS = 300, RED_STALE_MS = 1200, HOLD_RED_MOVING_MS = 300, HOLD_MS = 200   // 0.7.64: 0.3 s (was 1.2 s): GO / green after the red is quiet;
    function checkGo() {
        const p = st.goPend; if (!p) return;
        const t = Date.now();
        if (t - p.at > 5000) { st.goPend = null; return; }
        const sh = pick();
        if (sh && sh.col === 'green') {          // 0.7.62: GO only when no light of the group is red any more
            st.goPend = null; st.goAt = t; st.goN++; st.armedAt = 0;
            log.info('traffic light camera: GO (light ' + p.key + ' ' + p.pc + ' -> ' + p.c + (', no red in the group') + ')');
        }
    }
    const go = () => { checkGo(); return Date.now() - st.goAt < GO_MS; };

    function info() {
        const codesSeen = Object.keys(st.seen).map((k) => k + ' x' + st.seen[k]).join(', ');
        const L = now();
        return st.n
            ? 'camera sent ' + st.n + '  ·  colour codes seen: ' + codesSeen + ' (red ' + red() + ', amber ' + amber() + ', green ' + green() + ')  ·  now: ' + (L ? L.col + ' (code ' + L.c + ', light ' + L.id + ')' : 'none') + '  ·  indicator: ' + (turning() ? st.turn + ' (logged only, not used to pick; ' + (st.greenAt ? 'green last seen ' + Math.round((Date.now() - st.greenAt) / 100) / 10 + ' s ago' : 'no green seen yet') + ')' : st.turn === 'both' ? 'hazards' : 'off') + '  ·  GO ' + st.goN + 'x'
            : 'nothing from the front camera yet (stop at a traffic light)';
    }

    /** the last colour code changes, newest last: for the Diagnostic page */
    /** 0.7.61: the MARK AMBER button: the camera messages of the last 8 s, as code/light, so the amber on the road can be matched to a code. 3 marks are kept. */
    function mark() {
        try {
            const t = Date.now(), out = []; let last = '';
            st.ring.forEach((m) => {
                if (t - m.t > 8000) return;
                const tok = m.c + '/' + m.id + (m.x !== null && m.x < 255 ? ' x' + Math.round(m.x) : '') + (m.q !== null ? ' q' + m.q : '') + (m.s ? ' st' + m.s : '');
                if (tok === last) return; last = tok;
                out.push('-' + Math.round((t - m.t) / 100) / 10 + 's ' + tok);
            });
            st.marks.push(hhmmss(Date.now()) + (speedNow() !== null ? ' @' + Math.round(speedNow()) + 'km/h' : '') + ' pressed, camera before it: ' + (out.length ? out.slice(-16).join(' | ') : 'no camera message in 8 s'));
            if (st.marks.length > 3) st.marks.shift();
            log.info('traffic light camera: AMBER MARK pressed ' + (out.length ? out.slice(-6).join(' | ') : '(nothing in 8 s)'));
        } catch (e) { /* next */ }
    }
    const marksText = () => (st.marks.length ? st.marks.join('   ·····   ') : 'press MARK AMBER on this page when you see an amber light: it keeps the last 8 s of camera messages');
    /** 0.7.64: what the Diagnostic page's big traffic light shows: the shown colour, its light and distance, the last code, and whether an unknown code came in the last 3 s */
    function view() {
        try {
            const n = now(), L = n ? st.lights[String(n.id)] : null;
            return { col: n ? n.col : null, id: n ? n.id : null, x: L && L.x !== null ? L.x : null, code: st.lastCode === undefined ? null : st.lastCode, q: n ? n.q : null, unknown: Date.now() - (st.unknownAt || 0) < 3000, msgs: st.n, unk: Object.keys(st.unk).map((k) => st.unk[k]).sort((a1, b1) => b1.at - a1.at).slice(0, 8).map((u) => ({ c: u.c, n: u.n, at: hhmmss(u.at), id: u.id, q: u.q })) };
        } catch (e) { return { unk: [], col: null, id: null, x: null, code: null, q: null, unknown: false, msgs: 0 }; }
    }
    const oddCodes = () => (st.odd.length ? st.odd.join('  ·  ') : 'none yet (no code other than 0, 2, 15 and no status or arrow set)');
    const history = () => (st.hist.length ? st.hist.join('  ·  ') : 'nothing yet');
    /** the raw message of the last real colour (not none) the camera sent */
    const sample = () => {
        // 0.7.54: the raw message of the last code 0 as well (0 is red, but also came for a flashing amber light): its status / arrow / direction fields may tell them apart
        const a = st.lastReal ? 'code ' + st.lastReal + ': ' + st.sample[st.lastReal] : 'no colour seen yet';
        const z = st.sample['0'] ? '   ·   code 0: ' + st.sample['0'] : '';
        return a + z;
    };
    return { onRaw, speed, turn, now, go, info, history, oddCodes, view, mark, marksText, sample, map, approaches };
}

module.exports = { createCamLights };
