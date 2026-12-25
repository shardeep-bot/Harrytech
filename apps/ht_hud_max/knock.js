'use strict';
/**
 * knock.js - knock and the engine's fuel quality record from the engine unit (DME 0x12), read-only (UDS 22), for the Diagnostic page only.
 *
 *   4A36           knock detected right now (flag)
 *   554C / 554A    mean ignition retard by knock control (s8 x 0.375 deg) / change learned by its adaptation (s16 x 0.1 deg)
 *   4A49..4A4F     ignition angle per cylinder (s16 x 0.1 deg)
 *   5883..5895     knock sensor signal per cylinder, and 4A37..4A3C the level knock control compares it with (u32 x 7.62939e-07 V*ms)
 *   4B10..4B22     injection cuts caused by superknock (pre-ignition), 9 counters (u16)
 *   4035           fuel quality detection: refuellings counted low / medium / high (3 x u16)
 * Identifiers and scaling: BMW's DME8FF_R (B58) list, as in cauliflowermossgrape/idrive7-apps (MIT licence). NOT YET TRIED ON THIS CAR.
 * The flag, the retard and the learned change are asked while the engine runs; everything else only while the Diagnostic
 * page is being painted. One question at a time, so a short knock between two is not seen: "seen" is a minimum.
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const DME = 0x12, TICK_MS = 500, IDLE_MS = 2500, PAGE_MS = 3000, ADAPT_MS = 60000, CYL_MS = 5000, SLOW_MS = 600000;
const u = (r, at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + r[3 + at + i]; return v; };
const s = (r, n) => { const v = u(r, 0, n), top = Math.pow(256, n); return v >= top / 2 ? v - top : v; };
const volts = (r) => u(r, 0, 4) * 7.62939e-07;

const ITEMS = {
    now: { did: 0x4A36, bytes: 1, every: 0, value: (r) => r[3] !== 0 },
    retard: { did: 0x554C, bytes: 1, every: 2000, value: (r) => s(r, 1) * 0.375 },
    learned: { did: 0x554A, bytes: 2, every: ADAPT_MS, value: (r) => s(r, 2) * 0.1 },
    quality: { did: 0x4035, bytes: 6, every: SLOW_MS, page: true, value: (r) => [u(r, 0, 2), u(r, 2, 2), u(r, 4, 2)] },
};
// the six ignition angles in one question, so they are from the same moment and can be compared with each other
const IGN = [0x4A49, 0x4A4A, 0x4A4C, 0x4A4D, 0x4A4E, 0x4A4F];
ITEMS.ign = { did: IGN[0], dids: IGN, bytes: 22, every: 2000, page: true, value: (r) => IGN.map((d, i) => { const v = r[3 + i * 4] * 256 + r[4 + i * 4]; return (v > 32767 ? v - 65536 : v) * 0.1; }) };
[0x5883, 0x5885, 0x5886, 0x5888, 0x5894, 0x5895].forEach((did, i) => { ITEMS['sig' + i] = { did, bytes: 4, every: CYL_MS, page: true, value: volts }; });
[0x4A37, 0x4A38, 0x4A39, 0x4A3A, 0x4A3B, 0x4A3C].forEach((did, i) => { ITEMS['ref' + i] = { did, bytes: 4, every: CYL_MS, page: true, value: volts }; });
const CUTS = [0x4B10, 0x4B11, 0x4B12, 0x4B13, 0x4B14, 0x4B15, 0x4B20, 0x4B21, 0x4B22];
CUTS.forEach((did, i) => { ITEMS['cut' + i] = { did, bytes: 2, every: ADAPT_MS, page: true, value: (r) => u(r, 0, 2) }; });

/** wanted() says whether the engine may be asked now (app visible, engine running, not in reverse). */
function createKnock(signals, log, wanted) {
    const link = new ReadOnlyDiag(signals, log, { silentAfter: Infinity });
    const st = {};
    Object.keys(ITEMS).forEach((k) => { st[k] = { value: null, due: 0, miss: 0, why: 'not asked yet' }; });
    let busy = false, seen = 0, worst = 0, was = false, shownAt = -Infinity, askedAt = -Infinity, turn = 0, silent = 0, rest = 0;

    async function step(now) {
        if (busy || !wanted()) return;
        const page = now - shownAt < PAGE_MS && now >= rest;
        if (!page && now - askedAt < IDLE_MS) return;
        const waiting = (n) => now >= st[n].due && (page || !ITEMS[n].page);
        // the one waiting longest; with the page open every other question is the knock flag, so it stays current
        const k = (page && ++turn % 2 && waiting('now')) ? 'now'
            : Object.keys(ITEMS).filter((n) => waiting(n) && !(page && n === 'now')).sort((a, b) => st[a].due - st[b].due)[0] || (waiting('now') ? 'now' : null);
        if (!k) return;
        busy = true; askedAt = now;
        const it = ITEMS[k], x = st[k];
        let r = null, err = null;
        try { r = await (it.dids ? link.readMany(DME, it.dids, 1500) : link.read(DME, it.did, 1500)); } catch (e) { err = String(e && e.message || e); }
        // the link is busy with another question (the misfire and fuel readings share it): not a miss, ask again in a moment
        if (err && /TEMPORARILY_NOT_ACCEPTED|BUSY/i.test(err)) { x.why = 'link busy, trying again'; x.due = now + 1000; busy = false; return; }
        // three unanswered in a row: leave the page's extra questions for a minute (the other readings need the link)
        silent = r ? 0 : silent + 1;
        if (silent >= 3) { rest = now + 60000; silent = 0; }
        if (r && r[0] === 0x62 && r.length >= 3 + it.bytes) {
            x.value = it.value(r); x.at = now; x.miss = 0; x.due = now + it.every;
            if (k === 'now') { if (x.value && !was) { seen++; log.info('knock detected (' + seen + ')'); } was = x.value; }
            if (k === 'retard' && Math.abs(x.value) > Math.abs(worst)) worst = x.value;
        } else {
            x.miss++;
            const nrc = r && r[0] === 0x7F ? r[2] : null;
            x.why = nrc !== null ? 'refused (NRC ' + nrc.toString(16) + ')' : err ? err.slice(0, 40) : 'no answer';
            x.due = now + (x.miss >= 3 ? (nrc === null ? 60000 : SLOW_MS) : nrc === null ? 5000 : 30000);
            if (x.miss === 1) log.info('knock ' + k + ': ' + x.why);
        }
        busy = false;
    }

    return {
        start() {
            Promise.resolve().then(() => link.init())
                .then(() => setInterval(() => { step(Date.now()).catch(() => { busy = false; }); }, TICK_MS))
                .catch((e) => log.info('knock: no diagnostic link: ' + (e && e.message || e)));
            return this;
        },
        step,
        /** what the Diagnostic page's box shows; calling it also says the page is open */
        view(now) {
            shownAt = now === undefined ? Date.now() : now;
            // a live cylinder reading older than a minute is not shown: better a dash than an old number
            const live = /^(ign|sig|ref)/;
            const v = (k) => (live.test(k) && shownAt - st[k].at > 60000 ? null : st[k].value), six = (p) => [0, 1, 2, 3, 4, 5].map((i) => v(p + i));
            const cuts = CUTS.map((d, i) => v('cut' + i)).filter((n) => n !== null);
            const ign = v('ign') || [null, null, null, null, null, null];
            const best = v('ign') ? Math.max.apply(null, ign) : null;
            return {
                now: v('now'), why: st.now.why, seen, retard: v('retard'), worst, learned: v('learned'), retardWhy: st.retard.why, cutsRead: cuts.length, quality: v('quality'),
                ign, behind: ign.map((a) => (a === null ? null : best - a)), sig: six('sig'), ref: six('ref'), cuts: cuts.length ? cuts.reduce((a, b) => a + b, 0) : null,
            };
        },
    };
}

module.exports = { createKnock };
