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
    const st = { lights: {}, seen: {}, n: 0, last: null, armedAt: 0, armedId: null, goAt: 0, goN: 0, speed: null, inDrive: false, lastCode: undefined, hist: [], sample: {}, lastReal: null };
    const speedNow = () => st.speed;
    // 0.7.45: red is code 0 (the car sent 0 while approaching and waiting at red lights), amber is 3 (to test), green 2
    const red = () => { const v = num(codes && codes.red && codes.red()); return v === null ? 0 : v; };
    const amber = () => { const v = num(codes && codes.amber && codes.amber()); return v === null ? 3 : v; };
    const green = () => num(codes && codes.green && codes.green()) || 2;

    // 0.7.45: code 0 also comes with no light, but then with quality 15 like 'none' (15); a real light has quality below 15 (the car sent 0 with q10 at 19 and 24 km/h).
    // So 0 counts as red at any speed while the car is in D with a quality below 15; in P it stays 'no light'
    function colourOf(c, q) {
        if (c === null || c === 15) return null;
        if (c === green()) return 'green';
        if (c === amber()) return 'amber';
        if (c === red()) return c === 0 ? (st.inDrive && (q === null || q < 15) ? 'red' : null) : 'red';
        return c === 0 ? null : 'amber';
    }

    /** one broadcast from the camera */
    function onRaw(v) {
        try {
            if (!v) return;
            const id = num(v.trafficLightID), c = num(v.trafficLightColor), q = num(v.qualityRecognitionTrafficLight), now = Date.now();
            st.n++;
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
            const col = colourOf(c, q);
            if (!col) return;
            const key = String(id), prev = st.lights[key];
            st.lights[key] = { id, c, col, q, at: now };
            st.last = st.lights[key];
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
        return best;
    }

    /** true for GO_MS after a red light turned green while standing */
    const go = () => Date.now() - st.goAt < GO_MS;

    function info() {
        const codesSeen = Object.keys(st.seen).map((k) => k + ' x' + st.seen[k]).join(', ');
        const L = now();
        return st.n
            ? 'camera sent ' + st.n + '  ·  colour codes seen: ' + codesSeen + ' (red ' + red() + ', amber ' + amber() + ', green ' + green() + ')  ·  now: ' + (L ? L.col + ' (code ' + L.c + ', light ' + L.id + ')' : 'none') + '  ·  GO ' + st.goN + 'x'
            : 'nothing from the front camera yet (stop at a traffic light)';
    }

    /** the last colour code changes, newest last: for the Diagnostic page */
    const history = () => (st.hist.length ? st.hist.join('  ·  ') : 'nothing yet');
    /** the raw message of the last real colour (not none) the camera sent */
    const sample = () => (st.lastReal ? 'code ' + st.lastReal + ': ' + st.sample[st.lastReal] : 'no colour seen yet');
    return { onRaw, speed, now, go, info, history, sample };
}

module.exports = { createCamLights };
