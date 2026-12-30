'use strict';
// after an install: the service answers on its socket
const net = require('net'); let tries = 0;
(function go() {
    const c = net.connect(process.argv[2] || '/run/ht-gaana.sock'); let b = '', over = false;
    const again = (w) => { if (over) return; over = true; clearTimeout(t); c.destroy(); if (++tries >= 10) { console.error('ht-gaana: ' + w); process.exit(1); } setTimeout(go, 1000); };
    const t = setTimeout(() => again('no answer'), 3000);
    c.on('connect', () => c.write('{"id":1,"cmd":"version"}\n'));
    c.on('data', (d) => { b += d; if (b.indexOf('\n') < 0) return; try { console.log('ht-gaana ' + JSON.parse(b.split('\n')[0]).value + ' answers'); process.exit(0); } catch (e) { again('unreadable answer'); } });
    c.on('error', (e) => again(e.code || e.message)); c.on('close', () => again('closed'));
})();
