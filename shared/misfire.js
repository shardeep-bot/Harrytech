'use strict';
/**
 * misfire.js - engine misfire watch, read-only.
 *
 * The engine control unit (DME, 0x12) keeps on-board monitor results for misfire: monitor ids A2.. (cylinder 1..6) which
 * the UDS engines also answer as data identifier F6<mid> (22 F6 A2 ...; each result is TID, unit, value(2), min(2), max(2)).
 * This reads those, one cylinder at a time while the engine runs, and raises an alert when a cylinder's misfire count
 * goes up (TID 0B / 0C, the counts). It only uses 22 (ReadDataByIdentifier), which kit/readonly-diag allows.
 * NOT YET TRIED ON A CAR: if the unit does not answer these identifiers nothing is raised (the log says so once).
 *
 *   const m = new Misfire(ctx, log, () => engineRuns).start();
 *   m.alert()     -> { cyl, events } while an alert is up (ALERT_MS after the last rise), else null
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const DME = 0x12, FIRST_MID = 0xA2, CYLINDERS = 6, STEP_MS = 700, SLOW_MS = 60000, ALERT_MS = 20000;
const COUNT_TIDS = [0x0B, 0x0C];

class Misfire {
    constructor(ctx, log, wanted) {
        this.ctx = ctx; this.log = log; this.wanted = wanted || (() => true);
        this.prev = {}; this.gone = {}; this.logged = {}; this.events = 0; this.cyl = 0; this.until = 0;
        this.i = 0; this.silent = 0; this.timer = null; this.link = null; this.stopped = false;
    }

    start() {
        this.link = new ReadOnlyDiag(this.ctx.signals, this.log, { silentAfter: Infinity });
        this.link.init().then(() => this._next(3000))
            .catch((e) => this.log.info('misfire: no diagnostic link: ' + (e && e.message || e)));
        return this;
    }

    stop() { this.stopped = true; clearTimeout(this.timer); this.timer = null; }

    alert(now) { now = now || Date.now(); return this.until > now ? { cyl: this.cyl, events: this.events } : null; }

    _once(key, msg) { if (!this.logged[key]) { this.logged[key] = true; this.log.info(msg); } }
    _next(ms) { clearTimeout(this.timer); this.timer = this.stopped ? null : setTimeout(() => this._poll(), ms); }

    async _poll() {
        this.timer = null;
        if (this.stopped) return;
        if (!this.wanted()) { this._next(2000); return; }
        const open = [];
        for (let c = 0; c < CYLINDERS; c++) if (!this.gone[c]) open.push(c);
        if (!open.length) { this._once('none', 'misfire: the engine unit has no misfire monitor identifiers: no alerts'); return; }
        const c = open[this.i++ % open.length], mid = FIRST_MID + c;
        let r = null;
        try { r = await this.link.read(DME, 0xF600 | mid, 2000); } catch (e) { this._next(3000); return; }
        if (r && r[0] === 0x62 && r[1] === 0xF6 && r[2] === mid) {
            this.silent = 0;
            const now = Date.now();
            for (let k = 3; k + 8 <= r.length; k += 8) {
                const tid = r[k], value = (r[k + 2] << 8) | r[k + 3], key = c + ':' + tid;
                this._once('seen' + key, 'misfire: cylinder ' + (c + 1) + ' TID ' + tid.toString(16).toUpperCase() + ' = ' + value);
                if (COUNT_TIDS.indexOf(tid) < 0) continue;
                if (this.prev[key] !== undefined && value > this.prev[key]) { this.events += value - this.prev[key]; this.cyl = c + 1; this.until = now + ALERT_MS; this.log.warn('misfire: cylinder ' + (c + 1) + ' count up to ' + value); }
                this.prev[key] = value;
            }
            this._next(STEP_MS);
        } else if (r && r[0] === 0x7F) {
            this.silent = 0;
            if (r[2] === 0x31 || r[2] === 0x11 || r[2] === 0x12) { this.gone[c] = true; this._once('gone' + c, 'misfire: cylinder ' + (c + 1) + ' monitor not offered (NRC ' + r[2].toString(16) + ')'); this._next(200); }
            else { this._once('nrc' + r[2], 'misfire: engine unit refused (NRC ' + r[2].toString(16) + ')'); this._next(3000); }
        } else {
            this._once('none-answer', 'misfire: no answer from the engine unit');
            this._next(++this.silent >= 3 ? SLOW_MS : 3000);
        }
    }
}

module.exports = { Misfire };
