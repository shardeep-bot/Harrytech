'use strict';
// Saves or restores the app's own settings (login, favourites, hidden categories, picture choices) around an update.
// node ht-storage.js <ws-url-of-the-app-page> dump            -> prints the saved settings as JSON
// node ht-storage.js <ws-url-of-the-app-page> restore <file>  -> puts them back and reloads the app
const WebSocket = require('ws');
const fs = require('fs');
const [, , url, mode, file] = process.argv;
const ws = new WebSocket(url);
let id = 0;
const call = (method, params) => new Promise((ok) => { const i = ++id; const h = (d) => { const m = JSON.parse(d); if (m.id === i) { ws.off('message', h); ok(m.result); } }; ws.on('message', h); ws.send(JSON.stringify({ id: i, method, params })); });
const val = async (expression) => { const r = await call('Runtime.evaluate', { expression, returnByValue: true }); return r && r.result ? r.result.value : undefined; };
ws.on('error', (e) => { console.error('cannot reach the app page: ' + e.message); process.exit(2); });
ws.on('open', async () => {
    try {
        if (mode === 'dump') {
            const j = await val("JSON.stringify(Object.keys(localStorage).filter(k=>k.indexOf('ht.')===0).reduce((o,k)=>(o[k]=localStorage.getItem(k),o),{}))");
            process.stdout.write(j || '{}');
        } else if (mode === 'restore') {
            const data = fs.readFileSync(file, 'utf8');
            await val('(()=>{const d=' + JSON.stringify(data) + ';const o=JSON.parse(d);Object.keys(o).forEach(k=>localStorage.setItem(k,o[k]));setTimeout(()=>location.reload(),300);return true})()');
            process.stdout.write('restored');
        }
    } catch (e) { console.error(String(e)); process.exit(1); }
    setTimeout(() => process.exit(0), 600);
});
