'use strict';
/**
 * sockgroup.js - the control socket is for the app HT Gaana only. Every app runs as its own uid and owns the folder
 * /var/opt/public/oap/oap_<uid>; the socket gets that folder's group. Without the app it stays root's. Node 8.
 */
const fs = require('fs'), path = require('path');
const APP = 'ht_gaana', SOCK = '/run/ht-gaana.sock', OAP = '/var/opt/public/oap';
function group(dir) {
    let names = []; try { names = fs.readdirSync(dir || OAP); } catch (e) { return 0; }
    for (const n of names) {
        if (!/^oap_\d+$/.test(n)) continue;
        try { if (JSON.parse(fs.readFileSync(path.join(dir || OAP, n, 'source', 'package.json'), 'utf8')).name === APP) return fs.statSync(path.join(dir || OAP, n)).gid; } catch (e) { /* not this one */ }
    }
    return 0;
}
function apply(sock, dir) {
    const g = group(dir), s = sock || SOCK;
    fs.chownSync(s, 0, g); fs.chmodSync(s, g ? 0o660 : 0o600);
    return g;
}
module.exports = { group, apply };
if (require.main === module) { try { console.log('ht-gaana socket: ' + (apply() ? 'open to the app' : 'root only, the app is not installed')); } catch (e) { console.log(e.message); } }
