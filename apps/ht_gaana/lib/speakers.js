'use strict';
/**
 * speakers.js - the sound on the car's speakers, as in HT IPTV Pro (car_audio.js): the head unit's sound manager
 * connects its CarLife input (287, unused outside China) to the front speakers (1024). New here: it notices when the
 * car gives the speakers to something else (the radio, CarPlay chosen by hand) and when it holds the music for a
 * moment (a call, a spoken direction), and tells the app instead of taking the speakers back. Node 8.
 *   createSpeakers(signals, log, file, { lost(), held(on) }) -> { want(on), state() }
 */
const fs = require('fs');
const AM = 'org.genivi.am.commandinterface.CommandControl', AMR = 'org.genivi.am.routinginterface.RoutingControlObserver', SRC = 287, SINK = 1024;
function createSpeakers(signals, log, file, on) {
    const st = { on: false, connected: false, held: false, error: null };
    let p = null, r = null, id = null, q = Promise.resolve(), watch = null, retry = null;
    const boot = () => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch (e) { return null; } };
    const save = (v) => { try { if (v == null) fs.unlinkSync(file); else fs.writeFileSync(file, JSON.stringify({ id: v, boot: boot() })); } catch (e) { /* none */ } };
    const saved = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j.boot && j.boot === boot() ? j.id : null; } catch (e) { return null; } };
    const proxies = async () => { if (!p) p = await signals.proxy(AM, '1'); if (!r) r = await signals.proxy(AMR, '1'); };
    const avail = (yes) => signals.call(r, 'hookSourceAvailablityStatusChange', { sourceID: SRC, availability: { availability: yes ? 'A_AVAILABLE' : 'A_UNAVAILABLE', availabilityReason: 0 } });
    const lines = async () => { const v = await signals.call(p, 'getListMainConnections', {}); const l = Array.isArray(v) ? v : (v && Object.keys(v).map((k) => v[k]).filter(Array.isArray)[0]) || []; return l.filter((x) => x && x.sourceID === SRC); };
    async function connect() {
        await proxies();
        const now = await lines(), left = saved();
        if (left != null && now.some((c) => c.mainConnectionID === left)) id = left;
        if (id == null) {
            for (const c of now) await signals.call(p, 'disconnect', { mainConnectionID: c.mainConnectionID });
            await avail(true);
            const a = await signals.call(p, 'connect', { sourceID: SRC, sinkID: SINK });
            if (!a || (a.amError !== 'E_OK' && a.amError !== 0) || a.mainConnectionID == null) throw new Error('the car did not give the speakers');
            id = a.mainConnectionID; save(id); log.info('speakers: on');
        }
        st.connected = true;
        if (!watch) watch = setInterval(look, 1500);
    }
    async function look() {
        if (!st.on || id == null) return;
        try {
            const c = (await lines()).filter((x) => x.mainConnectionID === id)[0];
            if (!st.on || id == null) return;
            const s = c && c.connectionState;
            if (!c || s === 4 || s === 'CS_DISCONNECTED' || s === 3 || s === 'CS_DISCONNECTING') { id = null; save(null); st.on = false; st.connected = false; st.held = false; clearInterval(watch); watch = null; log.info('speakers: given to another source'); on.lost(); return; }
            const held = s === 5 || s === 'CS_SUSPENDED';
            if (held !== st.held) { st.held = held; on.held(held); }
        } catch (e) { /* the next look */ }
    }
    async function disconnect() {
        clearInterval(watch); watch = null; st.held = false;
        await proxies();
        const mine = id != null ? id : saved(); id = null; save(null); st.connected = false;
        if (mine == null) return;
        if ((await lines()).some((c) => c.mainConnectionID === mine)) await signals.call(p, 'disconnect', { mainConnectionID: mine });
        if (!(await lines()).length) await avail(false);
        log.info('speakers: off');
    }
    function step() { q = q.then(() => (st.on ? (st.connected ? null : connect()) : disconnect())).then(() => { st.error = null; }, (e) => { st.error = String(e.message || e); log.warn('speakers: ' + st.error); }); return q; }
    return {
        want(yes) { yes = !!yes; if (yes === st.on) return; st.on = yes; clearInterval(retry); retry = yes ? setInterval(() => { if (st.on && !st.connected) step(); else clearInterval(retry); }, 5000) : null; step(); },
        state: () => Object.assign({}, st),
    };
}
module.exports = { createSpeakers, SRC, SINK };
