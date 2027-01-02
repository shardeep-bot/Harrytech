'use strict';
/**
 * route_line.js - how far along the route the car is, for the ETA card's line; it goes on after a restart or an update.
 *
 * The line is the km driven since the route started over those plus the km still to go. A snapshot (km driven, km left,
 * odometer, time) is kept in a file. After a pause (head unit restarted, app updated, phone reconnecting) the car has
 * usually driven on: the odometer says how far, so the km left are compared with what they should be by now, and the
 * missed km are added. Only km left that keep disagreeing start a new line; a figure that is wrong for a moment (the
 * phone just reconnected) holds the line where it was. The head unit's clock can be far off right after it starts:
 * time is then not used.
 *
 *   const line = new RouteLine({ load: () => object | null, save: (object) => {} });
 *   line.update({ now, mono, km, speed, odo }) -> 0..1 | null      now, mono: ms (clock, and one that never jumps)
 */
const ok = (v) => typeof v === 'number' && isFinite(v);
const PAUSE = 60000, OLD = 3 * 3600000, ODO_WAIT = 20000;
class RouteLine {
    constructor(o) {
        this.o = o; this.covered = 0; this.left = NaN; this.at = 0; this.odo = null; this.started = 0; this.arrived = false;
        this.src = 'not loaded yet'; this.why = 'not reset since the app started'; this.held = 0; this.resumed = '';
        this.mono = null;      // the last time the km left agreed, on the clock that never jumps; null: not since the start
        this.roll = 0;         // km driven since then, from the speed
        this.pend = null; this.tick = null; this.first = null; this.savedAt = null; this.nearZero = null;
    }
    _load(now, mono) {
        this.first = mono; let r = null; try { r = this.o.load(); } catch (e) { r = null; }
        if (r && ok(r.covered) && ok(r.left) && ok(r.at)) { this.covered = Math.max(0, r.covered); this.left = r.left; this.at = r.at; this.odo = ok(r.odo) ? r.odo : null; this.started = r.started || 0; this.arrived = !!r.arrived; this.src = r.src || 'file'; } else this.src = 'nothing kept';
    }
    _save(now, mono, sane) {
        this.savedAt = mono; if (sane) this.at = now;
        const c = Math.round(this.covered * 100) / 100, same = [c, this.left, this.odo, this.arrived].join(); if (same === this.last && now - (this.lastAt || 0) < 60000) return;      // standing still: nothing new to write
        this.last = same; this.lastAt = now;
        try { this.o.save({ covered: c, left: this.left, at: this.at || now, odo: this.odo, started: this.started || now, arrived: this.arrived }); } catch (e) { /* the next one */ }
    }
    _done(left) { const t = this.covered + this.roll + Math.max(0, left); return t > 0.2 ? Math.max(0, Math.min(1, (this.covered + this.roll) / t)) : null; }
    _agree(km, left, covered, odo) { this.covered = covered; this.left = km; this.roll = 0; if (ok(odo)) this.odo = odo; this.pend = null; }
    update(x) {
        const mono = x.mono, now = x.now, odo = ok(x.odo) && x.odo > 0 ? x.odo : null;
        if (this.first === null) this._load(now, mono);
        const dt = this.tick === null ? 0 : Math.max(0, Math.min(2000, mono - this.tick)) / 1000; this.tick = mono;
        const step = ok(x.speed) && x.speed > 1 ? x.speed * dt / 3600 : 0;
        if (!this.arrived) this.roll += step;
        if (this.pend) this.pend.km += step;
        const km = ok(x.km) && x.km >= 0 ? x.km : null; if (km === null) return null;
        const had = ok(this.left), sane = now > 1.6e12 && now >= this.at - 60000;
        const since = this.mono === null ? (sane && this.at ? now - this.at : null) : mono - this.mono;      // null: the clock cannot say
        const pause = this.mono === null || since > PAUSE;
        if (!had || (since !== null && since > OLD)) return this._new(x, km, odo, sane, had ? 'over 3 hours ago' : 'nothing kept', 0);
        if (this.arrived && km >= 0.3) return this._new(x, km, odo, sane, 'arrived, a new route', 0);

        const near = this.left < 10, slack = near ? 0.3 : Math.max(2, this.left * 0.1);
        let agrees, driven = this.roll;
        if (!pause) {
            // guided: driving only takes it down a little at a time
            agrees = Math.abs(km - (this.left - this.roll)) <= (near ? Math.max(0.6, this.left * 0.2) : Math.max(2, this.left * 0.2));
        } else {
            if (this.odo !== null && odo === null && mono - this.first < ODO_WAIT) { this.held++; return this._done(this.left - this.roll); }
            const due = this.left - this.roll, long = since === null || since <= 20 * 60000;
            if (this.odo !== null && odo !== null && odo >= this.odo) {
                // the odometer counts whole km: up to one more or less than it says
                const d = odo - this.odo; if (d > this.roll + 1) driven = d;
                const hi = this.left - Math.max(this.roll, d - 1), lo = this.left - Math.max(this.roll, d + (long ? 1 : 0));
                agrees = km <= hi + slack + d * 0.15 && km >= lo - slack - d * 0.15;
            } else {
                // no odometer: in a short pause the car may have driven on, at most 150 km/h of it
                const more = long ? (since === null ? 10 * 60000 : since) / 3600000 * 150 : 0;
                agrees = km <= due + slack && km >= due - slack - more;
            }
            if (agrees) { const gone = this.left - km; driven = Math.max(driven, Math.min(gone, driven + 1.5)); if (this.odo === null || odo === null) driven = Math.max(driven, gone); }
        }
        if (agrees) {
            if (pause && this.mono === null) this.resumed = 'went on at ' + (Math.round(this.covered * 10) / 10) + ' km, ' + (Math.round(Math.max(0, driven) * 10) / 10) + ' km driven meanwhile';
            const before = this.left; this._agree(km, before, this.covered + Math.max(0, driven), odo); this.mono = mono;
            // at the destination: under 300 m left, and it had been close
            if (km < 0.3 && before < 2) this.arrived = true;
            if (this.savedAt === null || mono - this.savedAt >= 5000) this._save(now, mono, sane);      // a snapshot every 5 seconds
            return this._done(km);
        }
        // it disagrees: another destination, or a figure that is not right yet. Only when it stays, and steadily
        this.held++; const p = this.pend;
        if (km < 0.3 || !p || Math.abs(km - (p.at - p.km)) > Math.max(0.6, p.at * 0.1)) { this.pend = km < 0.3 ? null : { since: mono, at: km, km: 0 }; return this._done(Math.max(0, this.left - this.roll)); }
        const wait = mono - this.first < 300000 && this.mono === null ? 60000 : 15000;
        if (mono - p.since < wait) return this._done(Math.max(0, this.left - this.roll));
        return this._new(x, km, odo, sane, 'km left ' + this.left + ' -> ' + km + (pause ? ' after a pause' : ' while guided'), p.km);
    }
    _new(x, km, odo, sane, why, covered) {
        this.why = why + ', ' + (Math.round((this.covered + this.roll) * 10) / 10) + ' km had been driven'; if (this.o.reset) this.o.reset(this.why);
        this.arrived = false; this.started = x.now; this._agree(km, NaN, covered, odo); this.mono = x.mono; this._save(x.now, x.mono, sane || x.now > 1.6e12); return this._done(km);
    }
}
module.exports = { RouteLine };
