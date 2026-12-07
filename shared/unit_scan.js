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

// the chassis units (ICM 0x1C, DSC 0x29, EPS 0x30 and their neighbours): asked for their part number (F187) and software version (F189), standard identification, to find the rear steering unit
const CANDIDATES = [0x1C, 0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x30, 0x37, 0x38, 0x39, 0x3A];
const IDS = [[0xF187, 'PN'], [0xF189, 'SW']];
const text = (r) => { const b = Array.prototype.slice.call(r, 3); const ok = b.length && b.every((x) => x >= 0x20 && x < 0x7F); return ok ? String.fromCharCode.apply(null, b).trim() : b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(''); };
const hex2 = (n) => '0x' + (n & 0xFF).toString(16).toUpperCase().padStart(2, '0');

class UnitScan {
    constructor(ctx, log, wanted) { this.ctx = ctx; this.log = log; this.wanted = wanted || (() => true); this.done = false; this.tries = 0; this.timer = null; this.link = null; this.stopped = false; this.rows = []; this.ids = []; this.state = 'waiting for the car'; }

    start() { this._later(8000); return this; }
    stop() { this.stopped = true; clearTimeout(this.timer); }
    _later(ms) { clearTimeout(this.timer); if (!this.stopped && !this.done) this.timer = setTimeout(() => this._run(), ms); }

    /** Part number and software version of the candidate chassis units that answered. */
    async _ids(units) {
        for (const a of CANDIDATES) {
            if (this.stopped || !units.has(a)) continue;
            const parts = [];
            for (const [did, name] of IDS) {
                let r = null;
                try { r = await this.link.read(a, did, 1500); } catch (e) { r = null; }
                if (r && r[0] === 0x62 && r.length > 3) parts.push(name + ' ' + text(r));
                else if (r && r[0] === 0x7F) parts.push(name + ' -');
                else parts.push(name + ' ?');
            }
            const line = hex2(a) + '  ' + parts.join('  ');
            this.ids.push(line); this.log.info('unit id: ' + line);
        }
        try { fs.appendFileSync(path.join(this.ctx.dataDir || '.', 'units.txt'), this.ids.join('\n') + '\n'); } catch (e) { /* the log has it */ }
    }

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
            await this._ids(units);
            this.done = true;
        } catch (e) {
            this.state = 'failed: ' + (e && e.message || e); this.log.info('unit scan failed: ' + (e && e.message || e));
            if (++this.tries < 3) this._later(60000); else this.done = true;
        }
    }
}

module.exports = { UnitScan };
