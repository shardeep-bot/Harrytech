'use strict';
/**
 * battery12.js - the 12 V battery's voltage for HT's HUD, read only (kit/readonly-diag): the engine unit's
 * (DME, 0x12) control module voltage, first as UDS 22 F442, else as OBD-II 01 42 (both are volts x 1000 in two bytes).
 * Whichever answers first is kept; one that says it has no such identifier is not asked again. Asked every
 * POLL_MS while a shown widget wants it (visible()), every SLOW_MS when the unit does not answer.
 *
 *   const b = new Battery12(ctx, log, () => visible).start();
 *   b.volts()    volts, or null (not read yet / stale)
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const DME = 0x12, POLL_MS = 10000, SLOW_MS = 60000, FRESH_MS = 40000, MIN = 6, MAX = 20;
const ABSENT = [0x11, 0x12, 0x31];

class Battery12 {
    constructor(ctx, log, visible) {
        this.ctx = ctx; this.log = log; this.visible = visible || (() => true);
        this.cands = [{ name: 'UDS F442', gone: false }, { name: 'OBD 01 42', gone: false }];
        this.v = null; this.at = 0; this.silent = 0; this.failed = 0; this.timer = null; this.link = null; this.logged = {};
    }

    start() {
        this.link = new ReadOnlyDiag(this.ctx.signals, this.log);
        this.link.init().then(() => { if (this.link.ready) this._next(3000); else this.log.info('12 V: no diagnostic link'); })
            .catch((e) => this.log.warn('12 V: diagnostic link: ' + (e && e.message || e)));
        return this;
    }

    stop() { this.stopped = true; clearTimeout(this.timer); this.timer = null; }

    volts() { return this.v !== null && Date.now() - this.at < FRESH_MS ? this.v : null; }

    _next(ms) { clearTimeout(this.timer); this.timer = this.stopped ? null : setTimeout(() => this._poll(), ms); }

    _once(key, msg) { if (!this.logged[key]) { this.logged[key] = true; this.log.info(msg); } }

    async _poll() {
        clearTimeout(this.timer); this.timer = null;
        if (this.stopped) return;
        const ask = this.cands.filter((c) => !c.gone);
        if (!ask.length) { this._once('none', '12 V: the engine unit has no voltage identifier'); return; }
        if (!this.visible()) { this._next(POLL_MS); return; }
        if (this.link.wake) this.link.wake(DME);
        const c = ask.find((x) => x.ok) || ask[0];
        let r = null;
        try {
            r = c.name === 'UDS F442' ? await this.link.read(DME, 0xF442)
                : await this.link.physical(DME, 0x01, [0x42], 1500, (u) => (u[0] === 0x41 && u[1] === 0x42) || u[0] === 0x7F);
        } catch (err) {
            this._once('err', '12 V: ' + (err && err.message || err) + ' (trying again)');
            this.failed++; this._next(this.failed >= 15 ? SLOW_MS : 2000); return;
        }
        this.failed = 0;
        const uds = c.name === 'UDS F442', head = uds ? [0x62, 0xF4, 0x42] : [0x41, 0x42];
        if (r && head.every((b, i) => r[i] === b) && r.length >= head.length + 2) {
            const v = ((r[head.length] << 8) | r[head.length + 1]) / 1000;
            this.silent = 0; c.ok = true;
            if (v >= MIN && v <= MAX) { this.v = v; this.at = Date.now(); this._once('ok', '12 V: ' + c.name + ' -> ' + v.toFixed(2) + ' V'); }
            else this._once('range', '12 V: ' + c.name + ' gave ' + v + ' V (out of range)');
            this._next(POLL_MS);
        } else if (r && r[0] === 0x7F) {
            this.silent = 0;
            const nrc = r[2];
            if (ABSENT.indexOf(nrc) >= 0 || (!uds && nrc !== 0x21)) { c.gone = true; this.log.info('12 V: ' + c.name + ' refused (NRC ' + (nrc || 0).toString(16) + ')'); }
            this._next(c.gone ? 100 : POLL_MS);
        } else {
            this._once('quiet', '12 V: no answer from the engine unit (' + c.name + ')');
            this.silent++; this._next(this.silent >= 3 ? SLOW_MS : POLL_MS);
        }
    }
}

module.exports = { Battery12, DME };
