'use strict';
/**
 * fuel.js - the fuel's ethanol share and the engine's fuel quality value, read-only (UDS 22) from the engine unit (DME 0x12).
 *
 *   550D  alcohol in the fuel, one byte, 0..255 = 0..100 %
 *   5776  adapted fuel quality, first byte / 256: 0 = RON 98, 1 = RON 91
 * Identifiers, scaling and the retry while the link is busy follow the community "mgu-ethanol" app (public domain, JackieZ123430);
 * F452 (the standard OBD ethanol share) is tried when the unit refuses 550D. NOT YET TRIED ON THIS CAR.
 * Both change only after a fill-up: asked once a minute; with no answer 3 times in a row, every 10 minutes (an unanswered
 * request holds the head unit's diagnostic link for seconds, which the blind spot and battery readings need).
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');

const DME = 0x12, EVERY_MS = 60000, RETRY_MS = 30000, SLOW_MS = 600000;
const BUSY = /TEMPORARILY_NOT_ACCEPTED|BUSY/i, BUSY_MS = 1000, BUSY_TRIES = 8;
const ITEMS = {
    ethanol: { did: 0x550D, other: 0xF452, label: 'ethanol', value: (b) => Math.round(b * 100 / 255) },
    ron: { did: 0x5776, label: 'fuel quality', value: (b) => Math.round(98 - 7 * b / 256) },
};

/** wanted(name) says whether this value may be asked for now (app visible, car not parked off, part switched on). */
function createFuel(signals, log, wanted, opts) {
    const busyMs = (opts && opts.busyMs) || BUSY_MS;
    const link = new ReadOnlyDiag(signals, log, { silentAfter: Infinity });
    const s = {};
    Object.keys(ITEMS).forEach((k) => { s[k] = { value: null, did: ITEMS[k].did, due: 0, miss: 0, off: false, why: 'not asked yet' }; });
    let busy = false;

    // the head unit turns a request away while it still waits for an earlier unanswered one: ask again shortly
    async function ask(did) {
        for (let n = 0; ; n++) {
            try { return await link.read(DME, did, 1500); } catch (e) {
                if (n >= BUSY_TRIES || !BUSY.test(String(e && e.message || e))) return null;
                await new Promise((resolve) => setTimeout(resolve, busyMs));
            }
        }
    }

    async function step(now) {
        if (busy) return;
        const k = Object.keys(ITEMS).find((n) => !s[n].off && now >= s[n].due && wanted(n));
        if (!k) return;
        busy = true;
        const it = ITEMS[k], st = s[k];
        const r = await ask(st.did);
        if (r && r[0] === 0x62 && r.length > 3) {
            if (st.value === null) log.info(it.label + ': ' + it.value(r[3]) + ' (raw ' + r[3] + ') from the engine unit');
            st.value = it.value(r[3]); st.miss = 0; st.why = 'raw ' + r[3]; st.due = now + EVERY_MS;
        } else {
            st.miss++;
            const nrc = r && r[0] === 0x7F ? r[2] : null;
            st.why = nrc === null ? 'no answer' : 'refused (NRC ' + nrc.toString(16) + ')';
            const refused = nrc === 0x31 || nrc === 0x11 || nrc === 0x12;          // this unit does not offer it
            if (refused && it.other && st.did !== it.other) { st.did = it.other; st.miss = 0; st.due = now; }
            else { st.off = refused; st.due = now + (st.miss >= 3 ? SLOW_MS : RETRY_MS); }
            if (st.miss === 1 || st.miss === 3) log.info(it.label + ': ' + st.why);
        }
        busy = false;
    }

    return {
        start() {
            Promise.resolve().then(() => link.init())
                .then(() => setInterval(() => { step(Date.now()).catch(() => { busy = false; }); }, 2000))
                .catch((e) => log.info('fuel readings: no diagnostic link: ' + (e && e.message || e)));
            return this;
        },
        step,
        get: (k) => s[k].value,
        why: (k) => s[k].why,
        info: () => Object.keys(ITEMS).map((k) => ITEMS[k].label + ' ' + (s[k].value === null ? s[k].why : s[k].value)).join(' | '),
    };
}

module.exports = { createFuel };
