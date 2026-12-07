'use strict';
/**
 * rear_steer.js - the rear axle's steering angle (Integral Active Steering), read-only.
 *
 * The rear axle steering unit (HSR_G11, address 0x2B, SGBD index 0F2010) answers 22 DB33 (LENKWINKEL_HINTERACHSE). Layout from its
 * SGBD description (emdzej/ediabasx-docs-sgbd, HSR_G11, table RES_0XDB33_D, in table order, not confirmed on the wire):
 *   bytes 0-1  actual angle, unsigned: raw x 2.747 / 1000 - 90 = degrees
 *   byte 2     validity: 1 valid, 6 invalid, 8 initialising
 *   bytes 3-4  target angle (from the chassis controller), the same scaling
 * It only uses 22 (ReadDataByIdentifier), which kit/readonly-diag allows. Asked about 4 times a second while wanted().
 *
 *   const r = new RearSteer(ctx, log, () => wanted).start();
 *   r.angle()  -> { deg, target, valid, age } or null
 *   r.info()   -> one line for the app's screen
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const HSR = 0x2B, DID = 0xDB33, STEP_MS = 250, SLOW_MS = 30000;
const deg = (hi, lo) => Math.round((((hi << 8) | lo) * 2.747 / 1000 - 90) * 1000) / 1000;

class RearSteer {
    constructor(ctx, log, wanted) {
        this.ctx = ctx; this.log = log; this.wanted = wanted || (() => true);
        this.link = null; this.timer = null; this.stopped = false; this.last = null; this.lastAt = 0; this.miss = 0; this.logged = 0; this.note = 'waiting';
    }

    start() {
        this.link = new ReadOnlyDiag(this.ctx.signals, this.log, { silentAfter: Infinity });
        this.link.init().then(() => this._next(4000)).catch((e) => { this.note = 'no diagnostic link'; this.log.info('rear steering: no diagnostic link: ' + (e && e.message || e)); });
        return this;
    }

    stop() { this.stopped = true; clearTimeout(this.timer); }
    _next(ms) { clearTimeout(this.timer); this.timer = this.stopped ? null : setTimeout(() => this._poll(), ms); }

    /** The latest reading, while it is fresh (3 s). */
    angle() { return this.last && Date.now() - this.lastAt < 3000 ? this.last : null; }

    info() {
        const a = this.angle();
        if (!a) return 'rear axle angle: ' + this.note;
        const q = a.valid === 1 ? '' : a.valid === 8 ? '  (starting up)' : '  (not valid, code ' + a.valid + ')';
        return 'rear axle angle: ' + a.deg.toFixed(2) + '°   target ' + a.target.toFixed(2) + '°' + q;
    }

    async _poll() {
        this.timer = null;
        if (this.stopped) return;
        if (!this.wanted()) { this.note = 'switched off'; return this._next(2000); }
        let r = null;
        try { r = await this.link.read(HSR, DID, 1500); } catch (e) { this.note = 'link error'; return this._next(3000); }
        if (r && r[0] === 0x62 && r[1] === 0xDB && r[2] === 0x33 && r.length >= 8) {
            if (this.logged < 5) { this.logged++; this.log.info('rear steering raw: ' + Array.prototype.map.call(r, (x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' ')); }
            this.miss = 0;
            this.last = { deg: deg(r[3], r[4]), valid: r[5], target: deg(r[6], r[7]), raw: r };
            this.lastAt = Date.now(); this.note = '';
            return this._next(STEP_MS);
        }
        this.miss++;
        if (r && r[0] === 0x7F) { this.note = 'the unit refused (code ' + (r[2] !== undefined ? r[2].toString(16) : '?') + ')'; if (this.miss === 1) this.log.info('rear steering: the unit refused 22 DB33, NRC ' + (r[2] !== undefined ? r[2].toString(16) : '?')); }
        else { this.note = 'no answer from 0x2B'; if (this.miss === 1) this.log.info('rear steering: no answer from 0x2B'); }
        this._next(this.miss >= 5 ? SLOW_MS : 2000);
    }
}

module.exports = { RearSteer, deg };
