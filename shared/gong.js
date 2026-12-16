'use strict';
/**
 * gong.js - a short BMW gong from the head unit's own gong player (HT HUD Max 0.7.26).
 *
 * de.bmw.infotainment.gp.gongplayer.IGPCommand.requestGong, as alexp50's Green Light Alert plays it: a request to the head
 * unit's gong player (the sound BMW uses for its own notices), not a message to any of the car's control units. Each call
 * plays one gong; at most one every 3 s. Optional: without the player the HUD stays visual. Never throws.
 */
const IFACE = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';

function createGong(signals, log) {
    const st = { p: null, ok: false, tried: false, handle: 80, n: 0, last: 0, why: 'not asked yet' };
    async function open() {
        if (st.tried) return;
        st.tried = true;
        try {
            st.p = await signals.proxy(IFACE, '1');
            await signals.onAvailable(st.p, (a) => { st.ok = a; });
            if (st.p.isAvailable && st.p.isAvailable()) st.ok = true;
            st.why = st.ok ? 'ready' : 'waiting for the gong player';
        } catch (e) { st.why = 'no gong player: ' + (e && e.message || e); }
    }
    open();
    /** one gong; resolves true when the player took it */
    async function play(reason) {
        const now = Date.now();
        if (now - st.last < 3000) return false;
        st.last = now;
        try {
            if (!st.p || !st.ok) { st.why = 'gong player not available'; return false; }
            st.handle = (st.handle + 1) & 255;
            await signals.call(st.p, 'requestGong', { location: 0, identifier: 208, handle: st.handle, duration: 0, type: 16, distance: 0, angle: 0 }, 2500);
            st.n++; st.why = 'played for ' + (reason || '?');
            return true;
        } catch (e) {
            st.why = 'failed: ' + String(e && e.message || e).slice(0, 80);
            if (log) log.warn('gong: ' + st.why);
            return false;
        }
    }
    const info = () => 'gong ' + (st.ok ? 'ready' : 'not available') + '  ·  played ' + st.n + 'x  ·  last: ' + st.why;
    return { play, info };
}

module.exports = { createGong };
