'use strict';
/**
 * unit_scan.js - which control units does the car have? Read-only, once per start, only when asked for.
 *
 * Sends the one request kit/readonly-diag allows to all units (22 F1 50) and writes the list to the log (and to units.txt in the
 * app's data folder): each unit's address and its SGBD index (what BMW's tools identify a unit by). Nothing else is sent.
 *
 *   new UnitScan(ctx, log, () => wanted).start()
 */
const fs = require('fs');
const path = require('path');
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const hex2 = (n) => '0x' + (n & 0xFF).toString(16).toUpperCase().padStart(2, '0');

class UnitScan {
    constructor(ctx, log, wanted) { this.ctx = ctx; this.log = log; this.wanted = wanted || (() => true); this.done = false; this.tries = 0; this.timer = null; this.link = null; this.stopped = false; this.rows = []; this.state = 'waiting for the car'; }

    start() { this._later(8000); return this; }
    stop() { this.stopped = true; clearTimeout(this.timer); }
    _later(ms) { clearTimeout(this.timer); if (!this.stopped && !this.done) this.timer = setTimeout(() => this._run(), ms); }

    async _run() {
        if (this.stopped || this.done) return;
        if (!this.wanted()) return this._later(5000);
        this.state = 'asking the units...';
        try {
            if (!this.link) { this.link = new ReadOnlyDiag(this.ctx.signals, this.log, { silentAfter: Infinity }); await this.link.init(); }
            const units = await this.link.discover();
            if (!units || !units.size) {
                if (++this.tries < 3) { this.state = 'no unit answered, trying again'; this.log.info('unit scan: no unit answered, trying again in a minute'); return this._later(60000); }
                this.state = 'no unit answered'; this.log.info('unit scan: no unit answered'); this.done = true; return;
            }
            const rows = Array.from(units.entries()).sort((a, b) => a[0] - b[0]).map(([a, s]) => hex2(a) + ' ' + (s || '(no index)'));
            this.rows = rows; this.state = rows.length + ' control units answered';
            this.log.info('unit scan: ' + rows.length + ' control units answered');
            for (let i = 0; i < rows.length; i += 6) this.log.info('units: ' + rows.slice(i, i + 6).join(' | '));
            try { fs.writeFileSync(path.join(this.ctx.dataDir || '.', 'units.txt'), rows.join('\n') + '\n'); } catch (e) { /* the log has it */ }
            this.done = true;
        } catch (e) {
            this.state = 'failed: ' + (e && e.message || e); this.log.info('unit scan failed: ' + (e && e.message || e));
            if (++this.tries < 3) this._later(60000); else this.done = true;
        }
    }
}

module.exports = { UnitScan };
