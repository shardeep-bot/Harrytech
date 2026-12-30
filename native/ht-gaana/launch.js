'use strict';
/**
 * launch.js - the root part of ht-gaana: makes the folders, keeps the service's resolver file on the uplink's DNS
 * servers, and starts gaana-launch, which gives up root for good. Everything that talks to the internet or to a page
 * runs as uid 13162 (component.json "uids": the uid mgu-uplink routes). Node 8.
 */
const fs = require('fs'), net = require('net'), cp = require('child_process');
const BASE = '/var/opt/ht-gaana', UID = 13162, LEASE = '/run/mgu-uplink/lease.json';

function dir(p, mode, owner) {
    try { fs.mkdirSync(p, mode); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const s = fs.lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink() || (s.uid !== 0 && s.uid !== owner)) throw new Error('unexpected folder ' + p);
    fs.chownSync(p, owner, owner); fs.chmodSync(p, mode);
}
/** the uplink's lease -> resolv.conf text; without one a resolver that answers at once with nothing */
function resolver(text) {
    let dns = [];
    try { const l = JSON.parse(text); dns = (Array.isArray(l.dns) ? l.dns : []).filter((ip) => typeof ip === 'string' && net.isIP(ip)).slice(0, 3); } catch (e) { /* offline */ }
    return (dns.length ? dns : ['127.0.0.1']).map((ip) => 'nameserver ' + ip + '\n').join('') + 'options timeout:' + (dns.length ? 2 : 1) + ' attempts:' + (dns.length ? 2 : 1) + '\n';
}
/** the car's sound group (SmartX' lock files are its), 0 where there is none */
function audioGid(groupText) {
    const g = String(groupText).split('\n').map((l) => l.split(':')).filter((x) => x[0] === 'mgu_alsa');
    const id = g.length === 1 ? Number(g[0][2]) : 0;
    return id > 0 && id <= 65535 ? id : 0;
}
module.exports = { resolver, audioGid };

if (require.main === module) {
    dir(BASE, 0o755, 0); dir(BASE + '/network', 0o755, 0); dir(BASE + '/work', 0o755, 0);
    dir(BASE + '/data', 0o700, UID); dir(BASE + '/profile', 0o700, UID);
    // the same file is written in place: the service sees it through a bind mount
    const file = BASE + '/network/resolv.conf';
    let last = null;
    const sync = () => {
        let t = ''; try { t = fs.readFileSync(LEASE, 'utf8'); } catch (e) { /* offline */ }
        const r = resolver(t);
        if (r === last) return;
        try { fs.writeFileSync(file, r, { mode: 0o644 }); fs.chmodSync(file, 0o644); last = r; } catch (e) { console.error('resolver: ' + e.message); }
    };
    sync(); setInterval(sync, 3000);
    try { require('./sockgroup').apply(); } catch (e) { console.error('socket: ' + e.message); }
    let gid = 0; try { gid = audioGid(fs.readFileSync('/etc/group', 'utf8')); } catch (e) { /* none */ }
    const child = cp.spawn(__dirname + '/gaana-launch', [String(gid)], { stdio: ['ignore', 'inherit', 'inherit', 3] });
    child.on('error', (e) => { console.error(e.message); process.exit(1); });
    child.on('exit', (code, sig) => process.exit(sig ? 1 : code || 0));
    ['SIGTERM', 'SIGINT'].forEach((s) => process.on(s, () => child.kill('SIGTERM')));
}
