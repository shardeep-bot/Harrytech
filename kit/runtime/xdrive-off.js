'use strict';
/**
 * xdrive-off.js - the head unit's diagnostic link for ONE write: switching the xDrive front drive off
 * until the ignition is cycled. Everything else it can send is a read of three identifiers.
 *
 * Unlike readonly-diag.js this link CAN write, so it is a separate module that only the app
 * "HT xDrive Off" (apps/ht_xdrive_off) loads. The Diag underneath is private to this module and every
 * request passes check() first. What may leave the head unit:
 *
 *   22 F1 50   to the DSC (0x29) and the transfer case LMV (0x19): the unit's SGBD index
 *   22 DB E1   to the DSC: whether the xDrive function (LMV_FUNKTION) is on
 *   22 DB 32   to the LMV: its torque / state record
 *   2E DB E1 00  to the DSC: LMV_FUNKTION off for the current terminal-15 cycle (no "on" command exists:
 *                an ignition cycle brings xDrive back)
 *   10 03      to the DSC: extended session, only to retry that one write when the DSC asks for it
 *
 * Anything else throws before it reaches the transport. The request frames come from the public
 * description of the xDrive remover (mazzahaker/idrive8-features, GPL-3.0) and xDrive Control
 * (inotbarnacle/iDriveDeck); the code here is written independently.
 */
const { Diag, hex, replyTo } = require('./diag');

const DSC = 0x29, LMV = 0x19;
const KNOWN = Object.freeze({ dsc: 0x0F2510, lmv: 0x0F29E0 });      // the only unit versions this write was reported on

const eq = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
const READS = [
    [DSC, [0xF1, 0x50]], [LMV, [0xF1, 0x50]], [DSC, [0xDB, 0xE1]], [LMV, [0xDB, 0x32]],
];

/** Throws unless the request is one of the five above. Exported for the tests. */
function check(target, sid, data) {
    if (sid === 0x22 && READS.some(([t, d]) => t === target && eq(data, d))) return;
    if (target === DSC && sid === 0x2E && eq(data, [0xDB, 0xE1, 0x00])) return;
    if (target === DSC && sid === 0x10 && eq(data, [0x03])) return;
    throw new Error('xdrive-off: request ' + hex(target) + ' ' + hex(sid) + ' ' + (Array.isArray(data) ? data.map((b) => hex(b)).join(' ') : '?') + ' is not allowed');
}

const LINKS = new WeakMap();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idx = (u) => (Array.isArray(u) && u.length === 6 && u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x50 ? ((u[3] << 16) | (u[4] << 8) | u[5]) : null);

class XDriveLink {
    constructor(signals, log) {
        const diag = new Diag(signals, log);
        diag.quiet = true; diag.busyMs = 100; diag.busyLog = false;
        LINKS.set(this, diag);
        this.log = log;
        this.chain = Promise.resolve();
        this.next = 0;
    }

    async init() { await LINKS.get(this).init(); return this; }
    get available() { return LINKS.get(this).available; }
    get error() { return LINKS.get(this).error; }

    /** One request at a time, 40 ms apart: the unit's reply bytes, or null when it did not answer. */
    send(target, sid, data, timeoutMs) {
        const d = Array.isArray(data) ? data.slice() : data;          // checked = sent
        try { check(target, sid, d); } catch (e) { return Promise.reject(e); }
        const run = async () => {
            const wait = this.next - Date.now(); if (wait > 0) await sleep(wait);
            try {
                return await LINKS.get(this).physical(target, sid, d, timeoutMs || 1500, replyTo(sid, d), { retryBaseMs: 150, pendingTimeoutMs: 2000, callTimeoutMs: 3000 });
            } finally { this.next = Date.now() + 40; }
        };
        const p = this.chain.then(run, run);
        this.chain = p.catch(() => {});
        return p;
    }

    /** Reads the four identifiers: { dsc, lmv (SGBD index numbers or null), on (LMV_FUNKTION 1 / 0 / null), qual (LMV state word or null), frontNm, failure }. */
    async state() {
        const out = { dsc: null, lmv: null, on: null, qual: null, frontNm: null, failure: null };
        const want = async (label, target, data) => {
            const u = await this.send(target, 0x22, data);
            if (!u) throw new Error(label + ': no answer');
            if (u[0] === 0x7F) throw new Error(label + ': refused (NRC 0x' + hex(u[2]) + ')');
            return u;
        };
        try {
            out.dsc = idx(await want('DSC F150', DSC, [0xF1, 0x50]));
            out.lmv = idx(await want('LMV F150', LMV, [0xF1, 0x50]));
            const f = await want('DSC DBE1', DSC, [0xDB, 0xE1]);
            out.on = f.length === 4 && f[1] === 0xDB && f[2] === 0xE1 && (f[3] === 0 || f[3] === 1) ? f[3] : null;
            const q = await want('LMV DB32', LMV, [0xDB, 0x32]);
            if (q.length === 11 && q[1] === 0xDB && q[2] === 0x32) {
                out.frontNm = ((q[3] << 8 | q[4]) << 16 >> 16) / 4;                 // signed 16 bit / 4
                out.qual = (q[9] << 8) | q[10];
            }
        } catch (e) { out.failure = e.message; }
        return out;
    }

    /** True when both units are the versions this write is known on. */
    static known(s) { return !!s && s.dsc === KNOWN.dsc && s.lmv === KNOWN.lmv; }

    /**
     * The write. guard(stage) is asked before each request and must return null to go on, or a text to stop.
     * Resolves { sent: bool, accepted: bool, note }. Never retries more than once, and only after 10 03.
     */
    async frontOff(guard) {
        const stop = (stage) => { const g = guard(stage); return g ? { sent: false, accepted: false, note: 'Stopped before ' + stage + ': ' + g + '. Nothing more was sent' } : null; };
        let s = stop('the DSC write'); if (s) return s;
        this.log.info('-> DSC 2E DB E1 00');
        let r = await this.send(DSC, 0x2E, [0xDB, 0xE1, 0x00], 3000);
        this.log.info('<- DSC ' + (r ? r.map((b) => hex(b)).join(' ') : 'no answer'));
        if (r && r[0] === 0x7F && (r[2] === 0x7E || r[2] === 0x7F)) {              // "not in this session": once more in the extended one
            s = stop('the extended session request'); if (s) return Object.assign(s, { sent: true });
            this.log.info('-> DSC 10 03');
            const ses = await this.send(DSC, 0x10, [0x03], 3000);
            this.log.info('<- DSC ' + (ses ? ses.map((b) => hex(b)).join(' ') : 'no answer'));
            if (!(ses && ses[0] === 0x50)) return { sent: true, accepted: false, note: 'DSC refused the extended session' + (ses && ses[0] === 0x7F ? ' (NRC 0x' + hex(ses[2]) + ')' : '') };
            s = stop('the repeated write'); if (s) return Object.assign(s, { sent: true });
            this.log.info('-> DSC 2E DB E1 00 (repeat)');
            r = await this.send(DSC, 0x2E, [0xDB, 0xE1, 0x00], 3000);
            this.log.info('<- DSC ' + (r ? r.map((b) => hex(b)).join(' ') : 'no answer'));
        }
        if (r && r[0] === 0x6E) return { sent: true, accepted: true, note: 'Accepted by the DSC' };
        if (r && r[0] === 0x7F) {
            const why = { 0x22: 'conditions not met', 0x31: 'not supported by this DSC', 0x33: 'refused (security access): put the car in diagnostic mode (Start button 3 times without the brake) and try again' }[r[2]] || 'NRC 0x' + hex(r[2]);
            return { sent: true, accepted: false, note: 'DSC refused: ' + why };
        }
        return { sent: true, accepted: false, note: r ? 'No matching answer from the DSC' : 'No answer from the DSC; read the state again before trying more' };
    }
}

module.exports = { XDriveLink, check, KNOWN, DSC, LMV };
