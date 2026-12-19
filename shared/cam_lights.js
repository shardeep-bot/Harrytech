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
const FRESH_MS = 2500, GO_MS = 4000, ARM_MS = 20000;

const num = (v) => {
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object' && 'value' in v) return num(v.value);
    const n = parseInt(v, 10);
    return isFinite(n) ? n : null;
};

function createCamLights(log, codes) {
    const st = { lights: {}, seen: {}, n: 0, last: null, armedAt: 0, armedId: null, goAt: 0, goN: 0, speed: null, inDrive: false, lastCode: undefined, hist: [], sample: {}, lastReal: null, app: [], cur: null, zSince: 0, zLast: 0, redAt: 0, redL: null, greenAt: 0, greenL: null, turn: 'none' };
    const speedNow = () => st.speed;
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
                st.cur = { at: new Date().toTimeString().slice(0, 5), b: {}, lastM: st.mapM };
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
            record(c, q, v);
            // 0.7.39: every change of the colour code, with the time and the raw message, for the Diagnostic page
            if (c !== st.lastCode) {
                st.lastCode = c;
                st.hist.push(new Date().toTimeString().slice(0, 8) + ' code ' + c + (q !== null ? ' q' + q : '') + (speedNow() !== null ? ' @' + Math.round(speedNow()) + 'km/h' : ''));
                if (st.hist.length > 10) st.hist.shift();
                try { st.sample[String(c)] = JSON.stringify(v).slice(0, 170); if (c !== 15 && c !== 0 && c !== null) st.lastReal = String(c); } catch (e2) { /* next */ }
            }
            if (c !== null) {
                const k = String(c);
                if (!st.seen[k]) log.info('traffic light camera: first colour code ' + c + ' (light ' + id + ', quality ' + q + ')');
                st.seen[k] = (st.seen[k] || 0) + 1;
            }
            const standing = st.speed === null || st.speed < 3;
            const col = colourOf(c, q, v);
            if (!col) return;
            const key = String(id), prev = st.lights[key];
            st.lights[key] = { id, c, col, q, at: now };
            st.last = st.lights[key];
            if (col === 'red') { st.redAt = now; st.redL = st.lights[key]; }
            if (col === 'green') { st.greenAt = now; st.greenL = st.lights[key]; }
            if (col === 'red' && standing) { st.armedAt = now; st.armedId = key; }
            const wasRed = prev && prev.col === 'red';
            if (col === 'green' && standing && (wasRed || (st.armedAt && now - st.armedAt < ARM_MS)) && now - st.goAt > 8000) {
                st.goAt = now; st.goN++; st.armedAt = 0;
                log.info('traffic light camera: GO (light ' + key + ' ' + (prev ? prev.c : '?') + ' -> ' + c + ')');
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
    function now() {
        const t = Date.now();
        let best = null;
        Object.keys(st.lights).forEach((k) => {
            const L = st.lights[k];
            if (t - L.at > FRESH_MS) { if (t - L.at > 60000) delete st.lights[k]; return; }
            if (!best || L.at >= best.at) best = L;
        });
        // 0.7.58: with your indicator on (left or right) at a combi signal, the green arrow is the one for you: while it keeps coming, green wins over the red
        if (turning()) {
            if (best && best.col === 'red' && st.greenL && t - st.greenAt < FRESH_MS) return st.greenL;
            return best;
        }
        // 0.7.47: at a combi signal the camera reports the red and the green arrow together; while the car moves and the red keeps coming, red wins (no indicator)
        if (best && best.col === 'green' && st.redL && t - st.redAt < 700 && st.speed !== null && st.speed >= 3) return st.redL;
        return best;
    }

    /** true for GO_MS after a red light turned green while standing */
    const go = () => Date.now() - st.goAt < GO_MS;

    function info() {
        const codesSeen = Object.keys(st.seen).map((k) => k + ' x' + st.seen[k]).join(', ');
        const L = now();
        return st.n
            ? 'camera sent ' + st.n + '  ·  colour codes seen: ' + codesSeen + ' (red ' + red() + ', amber ' + amber() + ', green ' + green() + ')  ·  now: ' + (L ? L.col + ' (code ' + L.c + ', light ' + L.id + ')' : 'none') + '  ·  indicator: ' + (turning() ? st.turn + ' (green arrow preferred)' : st.turn === 'both' ? 'hazards' : 'off') + '  ·  GO ' + st.goN + 'x'
            : 'nothing from the front camera yet (stop at a traffic light)';
    }

    /** the last colour code changes, newest last: for the Diagnostic page */
    const history = () => (st.hist.length ? st.hist.join('  ·  ') : 'nothing yet');
    /** the raw message of the last real colour (not none) the camera sent */
    const sample = () => {
        // 0.7.54: the raw message of the last code 0 as well (0 is red, but also came for a flashing amber light): its status / arrow / direction fields may tell them apart
        const a = st.lastReal ? 'code ' + st.lastReal + ': ' + st.sample[st.lastReal] : 'no colour seen yet';
        const z = st.sample['0'] ? '   ·   code 0: ' + st.sample['0'] : '';
        return a + z;
    };
    return { onRaw, speed, turn, now, go, info, history, sample, map, approaches };
}

module.exports = { createCamLights };
