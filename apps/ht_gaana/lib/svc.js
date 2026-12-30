'use strict';
/**
 * svc.js - the app's line to its background part (native/ht-gaana, /run/ht-gaana.sock): one connection kept open while
 * it is used, one JSON line per question, answers by id. Node 8.
 *   ask({ cmd: 'state' }) -> value      (rejects with code ENOSVC while the service is not installed)
 */
const net = require('net');
const SOCK = process.env.HT_GAANA_SOCK || '/run/ht-gaana.sock';
let c = null, b = '', n = 0, idle = null;
const open = {};
function drop(err) { const x = c; c = null; b = ''; if (x) x.destroy(); Object.keys(open).forEach((k) => { const o = open[k]; delete open[k]; clearTimeout(o.t); o.no(err); }); }
function line() {
    if (c) return c;
    const s = c = net.connect(SOCK); s.setEncoding('utf8');
    s.on('data', (d) => {
        if (s !== c) return;
        b += d; let i;
        while ((i = b.indexOf('\n')) >= 0) {
            let m = null; try { m = JSON.parse(b.slice(0, i)); } catch (e) { /* skipped */ }
            b = b.slice(i + 1);
            const o = m && open[m.id]; if (!o) continue;
            delete open[m.id]; clearTimeout(o.t);
            if (m.error) o.no(new Error(m.error)); else o.ok(m.value);
        }
    });
    s.on('error', (e) => { if (s === c) drop(Object.assign(new Error(e.code === 'EACCES' ? 'Restart the head unit once, then open HT Gaana again' : 'The HT Gaana service is not running'), { code: e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'ENOSVC' : e.code })); });
    s.on('close', () => { if (s === c) drop(new Error('The HT Gaana service stopped')); });
    return s;
}
function ask(m, ms) {
    return new Promise((ok, no) => {
        const id = ++n, s = line();
        open[id] = { ok, no, t: setTimeout(() => { delete open[id]; no(new Error('Gaana takes too long to answer')); }, ms || 20000) };
        s.write(JSON.stringify(Object.assign({}, m, { id })) + '\n');
        // a line nobody uses is closed: the service then ends by itself after a while
        clearTimeout(idle); idle = setTimeout(() => { if (c && !Object.keys(open).length) { const x = c; c = null; b = ''; x.destroy(); } }, 60000);
    });
}
module.exports = { ask, SOCK };
