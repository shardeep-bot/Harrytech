'use strict';
/**
 * slip.js - wheel slip from the four wheel speeds (Powertrain.ActualValueRPMWheel). Read-only: it only listens.
 *
 *   const s = new WheelSlip({ log });
 *   s.feed(value)                    from the signal's handler (the value holds the four wheels' speeds)
 *   s.steer(deg)                     optional: the steering wheel angle, to allow for the wheels turning at different speeds in a bend
 *   s.update(speedKmh, now)          once per frame: returns the alert { kind, title, sub, bad[], wheels{FL,FR,RL,RR}, car, until } or null
 *
 * Wheel speeds are compared against each other only, so their scaling does not matter; they are shown in km/h by matching
 * them to the car's own speed (learned while the four agree, else the median of the four).
 *   kind 'front': one front wheel against the other   'rear': one rear wheel against the other
 *   kind 'axle':  the front pair against the rear pair (no wheel alone is off); left out with opts.sameAxleOnly (only the two wheels of one axle are compared)
 * Needs the car above MIN_KMH, a difference of more than TOL (and 4 km/h) held for HOLD_MS; the alert then stays for SHOW_MS while the car
 * keeps moving, its figures updated every frame; it ends at once when the car slows under MIN_KMH or the wheel speeds stop or turn invalid.
 * Invalid: 65000 and up (the car sends 65407 when parked, not only 65535). The raw values are logged every 30 s, to decode them.
 */
const MIN_KMH = 15, TOL = 0.08, MIN_DIFF_KMH = 4, HOLD_MS = 200, SHOW_MS = 10000, FRESH_MS = 1000;
const WHEELS = ['FL', 'FR', 'RL', 'RR'];

class WheelSlip {
    constructor(opts) {
        opts = opts || {};
        this.log = opts.log || { info() {} };
        this.sameAxleOnly = !!opts.sameAxleOnly;
        this.raw = null; this.rawAt = 0; this.k = null; this.steerDeg = 0; this.steerAt = 0;
        this.since = 0; this.alertState = null; this.seen = 0;
    }

    /** The signal's value: any object (or nesting) holding the four wheels' numbers under keys ending FLH / FRH / RLH / RRH. */
    feed(v) {
        const got = {};
        const walk = (o, depth) => {
            if (!o || typeof o !== 'object' || depth > 4) return;
            for (const key of Object.keys(o)) {
                const x = o[key];
                if (typeof x === 'number') {
                    const m = /(FL|FR|RL|RR)H?$/i.exec(key);
                    if (m) got[m[1].toUpperCase()] = x;
                } else walk(x, depth + 1);
            }
        };
        walk(v, 0);
        const nowMs = Date.now();
        if (this.seen < 3 || nowMs - (this.loggedAt || 0) > 30000) { this.seen++; this.loggedAt = nowMs; this.log.info('wheel speeds raw: ' + JSON.stringify(v)); }
        this.rawAt = Date.now(); this.last = got;
        if (WHEELS.some((w) => typeof got[w] !== 'number' || !isFinite(got[w]) || got[w] < 0 || got[w] >= 65000)) { this.raw = null; return; }
        this.raw = got; this.rawAt = Date.now();
    }

    /** One line for the screen: the four raw wheel values as the car sends them, or why there are none. */
    info() {
        if (!this.rawAt) return 'wheel speeds: no signal yet';
        const age = Date.now() - this.rawAt;
        const r = this.last;
        return 'wheel speeds (raw): ' + (r ? WHEELS.map((w) => w + ' ' + (typeof r[w] === 'number' ? Math.round(r[w] * 100) / 100 : '-')).join('  ') : 'unreadable') + (age > 3000 ? '  (' + Math.round(age / 1000) + ' s old)' : '');
    }

    steer(deg) { if (typeof deg === 'number' && isFinite(deg)) { this.steerDeg = deg; this.steerAt = Date.now(); } }

    /** The wheels in km/h (matched to the car's speed), or null. */
    wheels(speed) {
        if (!this.raw) return null;
        const r = this.raw, v = WHEELS.map((w) => r[w]);
        const mean = v.reduce((a, b) => a + b, 0) / 4;
        if (mean <= 0) return null;
        if (speed >= 20 && v.every((x) => Math.abs(x - mean) / mean < 0.02)) {       // all four agree: learn km/h per unit
            const k = speed / mean;
            this.k = this.k === null ? k : this.k * 0.9 + k * 0.1;
        }
        let k = this.k;
        if (k === null) { const s = v.slice().sort((a, b) => a - b); const med = (s[1] + s[2]) / 2; if (med <= 0) return null; k = speed / med; }
        const out = {};
        WHEELS.forEach((w) => { out[w] = r[w] * k; });
        return out;
    }

    /** Called each frame. Returns the alert to show (10 s after the last slip), or null. */
    update(speed, now) {
        now = now || Date.now();
        const keep = () => (this.alertState && now < this.alertState.until ? this.alertState : (this.alertState = null));
        // stopped, slow, or no good wheel speeds: no slip, and an alert still showing ends now (it kept old figures for 10 s before)
        if (!this.raw || now - this.rawAt > FRESH_MS || typeof speed !== 'number' || !isFinite(speed) || speed < MIN_KMH) { this.since = 0; this.alertState = null; return null; }
        const w = this.wheels(speed);
        if (!w) { this.since = 0; this.alertState = null; return null; }
        if (this.alertState) {                                          // a showing alert follows the wheels and the car as they are now
            const round = {}; WHEELS.forEach((x) => { round[x] = Math.round(w[x]); });
            this.alertState.wheels = round; this.alertState.car = Math.round(speed);
        }
        const avg = (a, b) => (a + b) / 2;
        const F = avg(w.FL, w.FR), R = avg(w.RL, w.RR), all = (F + R) / 2;
        if (all < 1) { this.since = 0; return keep(); }
        // in a bend the outer wheels run faster: allow for the steering (wheel angle ~ steering wheel angle / 15)
        const steer = now - this.steerAt < 2000 ? this.steerDeg : 0;
        const bend = 0.7 * Math.abs(Math.tan(steer / 15 * Math.PI / 180));
        const tolLR = TOL + bend, tolAx = TOL + bend * 0.3;
        const dFront = Math.abs(w.FL - w.FR), dRear = Math.abs(w.RL - w.RR), dAxle = Math.abs(F - R);
        const sFront = dFront / all - tolLR, sRear = dRear / all - tolLR, sAxle = dAxle / all - tolAx;
        let ev = null;
        const big = (d, s) => s > 0 && d >= MIN_DIFF_KMH;
        if (big(dFront, sFront) && sFront >= sRear && sFront >= sAxle) {
            const bad = Math.abs(w.FL - R) > Math.abs(w.FR - R) ? 'FL' : 'FR';
            ev = { kind: 'front', title: 'SLIP  FRONT AXLE', bad: [bad], sub: bad + (w[bad] > R ? ' spinning +' : ' slow -') + Math.round(Math.abs(w[bad] - w[bad === 'FL' ? 'FR' : 'FL'])) };
        } else if (big(dRear, sRear) && sRear >= sAxle) {
            const bad = Math.abs(w.RL - F) > Math.abs(w.RR - F) ? 'RL' : 'RR';
            ev = { kind: 'rear', title: 'SLIP  REAR AXLE', bad: [bad], sub: bad + (w[bad] > F ? ' spinning +' : ' slow -') + Math.round(Math.abs(w[bad] - w[bad === 'RL' ? 'RR' : 'RL'])) };
        } else if (!this.sameAxleOnly && big(dAxle, sAxle) && dFront / all <= tolLR && dRear / all <= tolLR) {
            const rearFast = R > F;
            ev = { kind: 'axle', title: 'FRONT vs REAR', bad: rearFast ? ['RL', 'RR'] : ['FL', 'FR'], sub: (rearFast ? 'Rear +' : 'Front +') + Math.round(dAxle) + ' km/h' };
        }
        if (!ev) { this.since = 0; return keep(); }
        if (!this.since) this.since = now;
        if (now - this.since >= HOLD_MS || this.alertState) {
            const round = {}; WHEELS.forEach((x) => { round[x] = Math.round(w[x]); });
            ev.wheels = round; ev.car = Math.round(speed); ev.until = now + SHOW_MS;
            if (!this.alertState) this.log.info('wheel slip: ' + ev.title + ' ' + ev.sub + ' ' + JSON.stringify(round) + ' car ' + Math.round(speed) + ' raw ' + JSON.stringify(this.raw));
            this.alertState = ev;
        }
        return keep();
    }
}

module.exports = { WheelSlip, WHEELS, MIN_KMH, TOL, SHOW_MS };
