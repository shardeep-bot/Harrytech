'use strict';
/**
 * map_refresh.js - the car fetches its own traffic lights and speed cameras (HT HUD Max 0.7.18 / Pro 0.11.18).
 *
 * Over the head unit's internet link (the phone's hotspot, the same link the Store uses) the app asks OpenStreetMap's
 * Overpass API for the traffic lights and the fixed speed cameras of the Netherlands and Belgium, turns them into the
 * same points the makers in kit/tools build (signals of one junction joined within 40 m; camera points within 15 m
 * joined, their speed kept), saves them in the app's data folder and hands them to the HUD. The data the app was built
 * with stays as the fallback: nothing changes when a download fails or looks too small.
 *
 * When: once a week, while the car stands still (the download and its sums are kept away from driving), and at once
 * from the Diagnostic page's REFRESH MAP DATA button. A failed try waits 6 hours before the next automatic one.
 * Written for the head unit's Node 8: http / https and zlib only. Data (c) OpenStreetMap contributors, ODbL.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const urlp = require('url');
const { hhmm } = require('./localtime');
const { buildZones } = require('./avgzones_build');
const brussels = require('./brussels_zones');   // HUD Max 0.7.37
const dgram = require('dgram');
const net = require('net');

const LIGHTS_Q = '[out:json][timeout:300];area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;node(area.a)[highway=traffic_signals];out skel;';
const ZONES_Q = '[out:json][timeout:300];area["ISO3166-1"~"^(NL|BE)$"][admin_level=2]->.a;rel(area.a)[type=enforcement][enforcement=average_speed];out body geom;';   // 0.7.24 (HUD Max): the average-speed zones too
const CAMS_Q = '[out:json][timeout:300];area["ISO3166-1"~"^(NL|BE|DE)$"][admin_level=2]->.a;(node(area.a)[highway=speed_camera];node(area.a)["enforcement"];);out body;';   // 0.7.37: Germany's cameras too (lights and zones stay NL + BE)
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter', 'http://overpass-api.de/api/interpreter'];   // last: plain http, in case the car's certificates are too old
const UA = 'Harrytech-HUD/1.0 (BMW head unit; +https://github.com/shardeep-bot/Harrytech)';
const WEEK = 7 * 864e5, RETRY = 6 * 3600e3, FIRST_WAIT = 120e3, CHECK_EVERY = 10 * 60e3;
const MAX_BYTES = 60 * 1024 * 1024, TIMEOUT = 330e3;
const FILE = 'map_data.json';


/* ---------- names through the Store's uplink (0.7.20 / 0.11.20) ----------
 * The head unit's own resolver does not reach the internet: mgu-uplink writes each allowed app a lease,
 * <data folder>/uplink.json {ip, dns[], dnsSource?}, present only while online, and allowed apps ask those DNS
 * servers themselves (UDP 53, bound to dnsSource when the lease gives one), as the Store's updater does
 * (native/mgu-uplink/README.md, native/mgu-updater/go/dns.go in robertnisipeanu/mgu-store). */
function readLease(dataDir) {
    const uid = process.getuid ? process.getuid() : -1;
    const files = [path.join(dataDir || '.', 'uplink.json'), path.join(process.cwd(), 'uplink.json'), '/var/opt/public/oap/oap_' + uid + '/data/uplink.json', '/run/mgu-uplink/lease.json'];
    for (let i = 0; i < files.length; i++) {
        try { const l = JSON.parse(fs.readFileSync(files[i], 'utf8')); if (l && Array.isArray(l.dns)) { l.file = files[i]; return l; } } catch (e) { /* next */ }
    }
    return null;
}

function askDns(server, source, host, timeoutMs) {
    return new Promise((resolve, reject) => {
        const id = Math.floor(Math.random() * 65535);
        const parts = host.split('.').filter(Boolean), q = [];
        q.push(Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]));       // recursion desired, one question
        parts.forEach((p) => { q.push(Buffer.from([p.length])); q.push(Buffer.from(p, 'ascii')); });
        q.push(Buffer.from([0, 0, 1, 0, 1]));                                          // end of name, type A, class IN
        const msg = Buffer.concat(q), sock = dgram.createSocket('udp4');
        let done = false;
        const end = (e, v) => { if (done) return; done = true; clearTimeout(t); try { sock.close(); } catch (x) { /* closed */ } if (e) reject(e); else resolve(v); };
        const t = setTimeout(() => end(new Error('DNS ' + server + ': no answer')), timeoutMs);
        sock.on('error', (e) => end(e));
        sock.on('message', (r) => {
            try {
                if (r.length < 12 || r.readUInt16BE(0) !== id) return;
                const rcode = r[3] & 15, an = r.readUInt16BE(6);
                if (rcode) return end(Object.assign(new Error('DNS ' + server + ': ' + (rcode === 3 ? 'no such name' : 'error ' + rcode)), { code: rcode === 3 ? 'ENOTFOUND' : 'EDNS' }));
                const skip = (i) => { while (i < r.length) { const n = r[i]; if (n === 0) return i + 1; if ((n & 0xc0) === 0xc0) return i + 2; i += n + 1; } return i; };
                let i = skip(12) + 4; const ips = [];
                for (let k = 0; k < an && i < r.length; k++) {
                    i = skip(i);
                    const type = r.readUInt16BE(i), len = r.readUInt16BE(i + 8);
                    if (type === 1 && len === 4) ips.push(r[i + 10] + '.' + r[i + 11] + '.' + r[i + 12] + '.' + r[i + 13]);
                    i += 10 + len;
                }
                if (ips.length) end(null, ips); else end(Object.assign(new Error('DNS ' + server + ': no address for ' + host), { code: 'ENOTFOUND' }));
            } catch (e) { end(e); }
        });
        const send = () => sock.send(msg, 0, msg.length, 53, server, (e) => { if (e) end(e); });
        if (source) sock.bind(0, source, send); else send();
    });
}

/** a lookup for http / https (net.connect's lookup option): the lease's DNS servers, else the unit's own resolver */
function leaseLookup(lease) {
    return (host, opts, cb) => {
        if (typeof opts === 'function') { cb = opts; opts = {}; }
        if (net.isIP(host)) return cb(null, host, net.isIP(host));
        const servers = (lease && lease.dns || []).filter((x) => net.isIPv4(x));
        if (!servers.length) return require('dns').lookup(host, { family: 4 }, cb);
        let i = 0, last = null;
        const next = () => {
            if (i >= servers.length * 2) return cb(last || new Error('DNS: no answer'));
            const s = servers[i % servers.length]; i++;
            askDns(s, lease.dnsSource, host, 3000).then((ips) => cb(null, ips[0], 4), (e) => { last = e; next(); });
        };
        next();
    };
}

/* ---------- download ---------- */
/** HUD Max 0.7.26: a plain GET (the Lufop camera list the GitHub job keeps in the repository); resolves the text */
function getText(url, lease, onBytes) {
    return new Promise((resolve, reject) => {
        const u = urlp.parse(url), lib = u.protocol === 'http:' ? http : https;
        let done = false;
        const fail = (e) => { if (!done) { done = true; reject(e); } };
        const req = lib.get({ hostname: u.hostname, port: u.port, path: u.path, lookup: leaseLookup(lease), family: 4,
            localAddress: lease && lease.ip && net.isIPv4(lease.ip) ? lease.ip : undefined, headers: { 'User-Agent': UA } }, (res) => {
            const parts = []; let n = 0;
            res.on('data', (b) => { n += b.length; if (onBytes) onBytes(n); if (n > MAX_BYTES) { req.abort(); fail(new Error('answer too big')); } else parts.push(b); });
            res.on('end', () => { if (done) return; if (res.statusCode !== 200) return fail(new Error('HTTP ' + res.statusCode)); done = true; resolve(Buffer.concat(parts).toString('utf8')); });
            res.on('error', fail);
        });
        req.setTimeout(60000, () => { req.abort(); fail(new Error('no answer in 60 s')); });
        req.on('error', fail);
    });
}

/**
 * HUD Max 0.7.27: Belgium's fixed speed cameras straight from the Lufop API (since 1.5.2 only when the ready-made list is old:
 * about 100 requests, 6.2 s apart for the free plan's 10 a minute, some 10 minutes). A square that comes back full (200) is split in four.
 * Fixed speed cameras only ("Radar Fixe BE <limit>"), with their limit; resolves { data, count, fetched } or throws.
 */
async function fetchLufop(lz, lease, progress, onBytes, gap) {
    const found = {}, queue = (lz.tiles || []).map((t) => t.slice());
    let calls = 0, fails = 0, sum = 0;   // 0.7.41: sum = the bytes of the answers so far, for the data counter
    while (queue.length && calls < 190) {
        const t = queue.shift(), began = Date.now();
        progress('Lufop cameras ' + (calls + 1) + ' of about ' + (calls + 1 + queue.length));
        try {
            const txt = await getText('https://api.lufop.net/api?key=' + lz.key + '&format=json&nbr=200&q=' + t[0] + ',' + t[1] + '&m=' + t[2], lease, (n) => { if (onBytes) onBytes(sum + n); });
            sum += Buffer.byteLength(txt || ''); if (onBytes) onBytes(sum);
            const d = JSON.parse(txt || 'null') || [];
            if (!Array.isArray(d)) throw new Error('not a list');
            d.forEach((x) => { found[x.ID] = x; });
            if (d.length >= 200 && t[2] >= 30) [-1, 1].forEach((a) => [-1, 1].forEach((b) => queue.push([+(t[0] + a * 0.0425 * t[2] / 100).toFixed(4), +(t[1] + b * 0.065 * t[2] / 100).toFixed(4), Math.floor(t[2] / 2)])));
            fails = 0;
        } catch (e) { if (++fails >= 5) throw new Error('Lufop stopped answering: ' + why(e)); }
        calls++;
        // 1.5.2: 10 a minute counts from one request to the next: the answer's own time is part of the wait
        if (queue.length) await new Promise((r) => setTimeout(r, Math.max(0, (gap === undefined ? 6200 : gap) - (Date.now() - began))));
    }
    const pts = [];
    Object.keys(found).forEach((k) => {
        const x = found[k], m = /^(?:BE )?Radar Fixe BE (\d{2,3})$/.exec(String(x.name || '').trim());
        if (x.pays === 'BE' && m && isFinite(+x.lat) && isFinite(+x.lng)) pts.push([+x.lat, +x.lng, parseInt(m[1], 10)]);
    });
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const keep = [];
    pts.forEach((p) => { const q = keep[keep.length - 1]; if (!q || Math.abs(q[0] - p[0]) >= 0.00015 || Math.abs(q[1] - p[1]) >= 0.0002) keep.push(p); });
    return { data: encode(keep), count: keep.length, fetched: today() + ' (in the car)', calls };
}

function post(server, query, lease, onBytes) {
    return new Promise((resolve, reject) => {
        const u = urlp.parse(server), body = 'data=' + encodeURIComponent(query);
        const lib = u.protocol === 'http:' ? http : https;
        let done = false;
        const fail = (e) => { if (!done) { done = true; reject(e); } };
        const req = lib.request({
            hostname: u.hostname, port: u.port, path: u.path, method: 'POST', lookup: leaseLookup(lease), family: 4,
            localAddress: lease && lease.ip && net.isIPv4(lease.ip) ? lease.ip : undefined,   // the uplink's address: its routing table
            headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Accept-Encoding': 'gzip',
                'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
        }, (res) => {
            const parts = []; let n = 0;
            res.on('data', (b) => { n += b.length; if (onBytes) onBytes(n); if (n > MAX_BYTES) { req.abort(); fail(new Error('answer too big')); } else parts.push(b); });
            res.on('end', () => {
                if (done) return;
                let buf = Buffer.concat(parts);
                try { if (/gzip/i.test(res.headers['content-encoding'] || '')) buf = zlib.gunzipSync(buf); } catch (e) { return fail(new Error('could not unpack: ' + e.message)); }
                if (res.statusCode !== 200) return fail(new Error('HTTP ' + res.statusCode + ' ' + buf.slice(0, 120).toString().replace(/\s+/g, ' ')));
                let j;
                try { j = JSON.parse(buf.toString('utf8')); } catch (e) { return fail(new Error('not map data: ' + buf.slice(0, 80).toString().replace(/\s+/g, ' '))); }
                if (j.remark) return fail(new Error('server: ' + String(j.remark).slice(0, 120)));
                done = true; resolve(j);
            });
            res.on('error', fail);
        });
        req.setTimeout(TIMEOUT, () => { req.abort(); fail(new Error('no answer in ' + Math.round(TIMEOUT / 1000) + ' s')); });
        req.on('error', (e) => fail(e));
        req.end(body);
    });
}

/** plain words for the usual network errors, so the Diagnostic page says what is wrong */
function why(e) {
    const c = e && e.code, m = String(e && e.message || e);
    if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return 'no internet (name not found) - hotspot on, Store Online?';
    if (c === 'ENETUNREACH' || c === 'EHOSTUNREACH') return 'no internet (uplink down) - hotspot on, Store Online?';
    if (c === 'EADDRNOTAVAIL') return 'the uplink address went away (hotspot changed?)';
    if (c === 'NOLEASE') return m;
    if (c === 'ECONNREFUSED') return 'connection refused';
    if (c === 'EACCES' || c === 'EPERM') return 'blocked by the car (' + c + ')';
    if (c === 'ECONNRESET') return 'connection dropped';
    if (/certificate|CERT|SSL|TLS/i.test(m + (c || ''))) return 'secure connection failed: ' + m.slice(0, 80);
    return m.slice(0, 140);
}

/* ---------- the same points the makers build ---------- */
function b36(n) { return n.toString(36); }

function buildLights(j) {
    const pts = [];
    (j.elements || []).forEach((e) => { if (e.type === 'node' && isFinite(e.lat) && e.lat > 49 && e.lat < 54.5 && e.lon > 2 && e.lon < 7.5) pts.push([e.lat, e.lon]); });
    const g = 0.0005, cell = new Map(), used = new Uint8Array(pts.length), out = [];
    pts.forEach((p, i) => { const k = Math.floor(p[0] / g) + ':' + Math.floor(p[1] / g); let a = cell.get(k); if (!a) cell.set(k, a = []); a.push(i); });
    for (let i = 0; i < pts.length; i++) {
        if (used[i]) continue;
        const la1 = pts[i][0], lo1 = pts[i][1], ky = 111320, kx = 111320 * Math.cos(la1 * Math.PI / 180);
        const a0 = Math.floor(la1 / g), b0 = Math.floor(lo1 / g), grp = [];
        for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
            const l = cell.get((a0 + da) + ':' + (b0 + db));
            if (l) l.forEach((k) => { if (!used[k] && Math.hypot((pts[k][0] - la1) * ky, (pts[k][1] - lo1) * kx) <= 40) grp.push(k); });
        }
        let sa = 0, so = 0;
        grp.forEach((k) => { used[k] = 1; sa += pts[k][0]; so += pts[k][1]; });
        out.push([Math.round(sa / grp.length * 1e5) / 1e5, Math.round(so / grp.length * 1e5) / 1e5]);
    }
    return { pts: out, from: pts.length };
}

function limitOf(t) {
    const m = /^\s*(\d{2,3})\s*$/.exec(t.maxspeed || t['maxspeed:forward'] || t['maxspeed:backward'] || '');
    return m ? parseInt(m[1], 10) : null;
}

function buildCameras(j) {
    const pts = [];
    (j.elements || []).forEach((e) => {
        if (e.type !== 'node' || !isFinite(e.lat)) return;
        const t = e.tags || {};
        if (!(t.highway === 'speed_camera' || 'enforcement' in t)) return;
        if (!(e.lat > 49 && e.lat < 54.5 && e.lon > 2 && e.lon < 10)) return;
        pts.push([e.lat, e.lon, limitOf(t)]);
    });
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    pts.forEach((p) => {
        const ky = 111320, kx = 111320 * Math.cos(p[0] * Math.PI / 180);
        let near = null;
        for (let i = Math.max(0, out.length - 50); i < out.length && !near; i++) if (Math.hypot((out[i][0] - p[0]) * ky, (out[i][1] - p[1]) * kx) <= 15) near = out[i];
        if (near) { if (near[2] === null && p[2]) near[2] = p[2]; return; }
        out.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5, p[2]]);
    });
    return { pts: out, from: pts.length };
}

/** the makers' text form (base-36 deltas in 1e-5 degrees), so the file is small and lights.js / cameras.js read it as they read the built-in data */
function encode(pts) {
    let pa = 0, po = 0;
    return pts.map((p) => { const a = Math.round(p[0] * 1e5), b = Math.round(p[1] * 1e5), s = b36(a - pa) + ',' + b36(b - po) + (p.length > 2 && p[2] ? ',' + b36(p[2]) : ''); pa = a; po = b; return s; }).join(';');
}

const fmtB = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : Math.round(n || 0) + ' B');
const today = () => new Date().toISOString().slice(0, 10);
const dayMs = (d) => { const t = Date.parse(String(d || '') + 'T12:00:00Z'); return isFinite(t) ? t : 0; };

/**
 * opts: { dataDir, log, builtIn: data_info.js's object, canRun(): true while the car stands still,
 *         apply(lightsText, camsText, info): hands new data to the HUD }
 */
function createMapRefresh(opts) {
    const log = opts.log || console, file = path.join(opts.dataDir || '.', FILE);
    const st = { info: JSON.parse(JSON.stringify(opts.builtIn || {})), source: 'built into the app', state: 'waiting', result: null, resultAt: 0, lastTry: 0, lastErr: '', busy: false, started: Date.now(), timer: null, prog: null, zones: null, usage: { total: 0, refreshes: 0, last: 0, lastAt: '' } };

    // data saved by an earlier refresh in the car, when it is newer than what the app was built with
    try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        const newer = (k) => saved.info && saved.info[k] && dayMs(saved.info[k].refreshed) >= dayMs((st.info[k] || {}).refreshed);
        if (saved.lights && saved.cameras && newer('lights') && newer('cameras')) {
            st.info = saved.info; st.source = 'refreshed in the car';
            opts.apply(saved.lights, saved.cameras, saved.info, opts.zones && Array.isArray(saved.zones) ? saved.zones : null, opts.extraUrl && saved.extra ? saved.extra : null);
            log.info('map data: using the car\'s own copy of ' + saved.info.lights.refreshed);
        }
        if (saved.lastTry) st.lastTry = saved.lastTry;
        if (Array.isArray(saved.zones)) st.zones = saved.zones;
        if (saved.usage && isFinite(saved.usage.total)) st.usage = saved.usage;
    } catch (e) { /* none saved yet */ }

    /** 0.7.38: what the refresh is doing, for the Diagnostic page's progress bar: steps, bytes of the current download, a wait between tries */
    const P = {
        begin: (list) => { st.prog = { steps: list.map((l) => ({ label: l, state: 'wait', bytes: 0 })), total: 0, i: 0, bytes: 0, frac: 0, t0: Date.now(), stepAt: Date.now(), host: '', note: '', waitUntil: 0 }; },
        start: (i, host) => { const q = st.prog; if (!q) return; if (q.bytes) { q.total += q.bytes; q.steps[q.i].bytes += q.bytes; } q.i = i; q.steps[i].state = 'active'; q.bytes = 0; q.frac = 0; q.stepAt = Date.now(); q.host = host || ''; q.note = ''; q.waitUntil = 0; },
        done: (i, note) => { const q = st.prog; if (!q) return; q.total += q.bytes; q.steps[i].bytes += q.bytes; q.steps[i].state = 'done'; q.steps[i].note = note || ''; q.bytes = 0; q.frac = 0; q.note = ''; q.waitUntil = 0; },
        fail: (i, note) => { const q = st.prog; if (!q) return; q.total += q.bytes; q.steps[i].bytes += q.bytes; q.bytes = 0; q.steps[i].state = 'failed'; q.steps[i].note = note || ''; q.waitUntil = 0; },
        bytes: (n) => { if (st.prog) st.prog.bytes = n; },
    };

    /** one download, step i: tries each server, and when they all say "busy" (502, 503, 504, 429, a web page) waits and goes round again, up to 4 rounds */
    async function fetchOne(query, label, i) {
        let last = null;
        const lease = readLease(opts.dataDir);
        if (!lease) throw Object.assign(new Error('no internet from the Store (no uplink lease: hotspot on, Store Online? after an update, restart the head unit once)'), { code: 'NOLEASE' });
        st.lease = lease;
        const servers = opts.servers || SERVERS, ROUNDS = opts.rounds || 4, WAIT = opts.waitMs === undefined ? 15000 : opts.waitMs;
        for (let r = 0; r < ROUNDS; r++) {
            let hard = false;
            for (let k = 0; k < servers.length; k++) {
                const host = urlp.parse(servers[k]).host + (servers[k].indexOf('http:') === 0 ? ' (http)' : '');
                st.state = 'downloading ' + label + ' from ' + host;
                P.start(i, host); if (st.prog && r) st.prog.note = 'round ' + (r + 1) + ' of ' + ROUNDS;
                try { return await post(servers[k], query, lease, P.bytes); } catch (e) {
                    last = why(e);
                    log.warn('map refresh: ' + label + ' from ' + host + ' failed: ' + last);
                    if (/no internet|blocked by the car|uplink/.test(last)) { hard = true; break; }   // no internet at all: the other servers will not do better
                }
            }
            if (hard || r === ROUNDS - 1) break;
            const w = WAIT * (r + 1);
            st.state = 'servers busy, trying ' + label + ' again in ' + Math.round(w / 1000) + ' s';
            if (st.prog) { st.prog.waitUntil = Date.now() + w; st.prog.note = 'servers busy: ' + String(last || '').slice(0, 40); }
            await new Promise((res) => setTimeout(res, w));
        }
        throw new Error(last || 'no server answered');
    }

    /** 0.7.41: what this refresh downloaded (also what failed halfway) goes into the running total kept in the car's own map file */
    function usageAdd() {
        const q = st.prog; if (!q) return;
        const got = q.total + q.bytes; q.total = got; q.bytes = 0;
        if (got > 0) { st.usage = { total: (st.usage.total || 0) + got, refreshes: (st.usage.refreshes || 0) + 1, last: got, lastAt: today() }; }
    }

    /**
     * Lufop's Belgian cameras (1.5.2). The GitHub job fetches them from the Lufop API every week, which takes it some 20 minutes
     * (10 requests a minute); the car takes that ready-made list, one small file. Only when the list is over 3 weeks old or cannot
     * be had does REFRESH MAP DATA ask the API itself, as it always did before (about 100 requests, 10 minutes).
     * -> { list: { data, count, fetched } | null, same: the car has this one already }
     */
    async function lufopList(iX, byHand, mine) {
        const had = (mine || {}).count || 0, age = (d) => Date.now() - dayMs(String(d || '').slice(0, 10));
        let found = null;
        if (opts.extraUrl) {
            try {
                st.state = 'downloading Lufop cameras'; P.start(iX, 'github.com (Harrytech)');
                const txt = await getText(opts.extraUrl, st.lease || readLease(opts.dataDir), P.bytes);
                const m = /data:\s*'([^']*)'/.exec(txt), c = /count:\s*(\d+)/.exec(txt), f = /fetched:\s*'([^']*)'/.exec(txt), n = c ? parseInt(c[1], 10) : 0;
                if (m && n >= 500 && n >= 0.8 * had) found = { data: m[1], count: n, fetched: f ? f[1] : '' };
                else log.warn('Lufop cameras: ' + n + ' in the list, kept the old one');
            } catch (e) { log.warn('Lufop cameras: ' + why(e)); }
        }
        // never an older list than the car has
        const newer = found && dayMs(found.fetched.slice(0, 10)) > dayMs(String((mine || {}).fetched || '').slice(0, 10));
        const best = Math.min(found ? age(found.fetched) : Infinity, mine && mine.fetched ? age(mine.fetched) : Infinity);
        if (best > 3 * WEEK && byHand && opts.lufop && opts.lufop.key) {
            try {
                P.start(iX, 'api.lufop.net'); if (st.prog) st.prog.steps[iX].label = 'Lufop cameras (BE), about 10 min';
                const r = await fetchLufop(opts.lufop, st.lease || readLease(opts.dataDir), (t) => { st.state = t; const m = /(\d+) of about (\d+)/.exec(t); if (m && st.prog) { st.prog.frac = +m[1] / Math.max(1, +m[2]); st.prog.note = t; } }, P.bytes, opts.lufopGap);
                if (r.count >= 500 && r.count >= 0.8 * had) { log.info('Lufop cameras: ' + r.count + ' from the API in ' + r.calls + ' requests'); return { list: r, same: false }; }
                log.warn('Lufop cameras: only ' + r.count + ' from the API');
            } catch (e) { log.warn('Lufop API: ' + why(e)); }
        }
        return newer ? { list: found, same: false } : { list: null, same: !!found };
    }

    async function run(byHand) {
        if (st.busy) return;
        st.busy = true; st.lastTry = Date.now(); st.resultAt = 0; st.brussels = 0;
        const labels = ['traffic lights (NL, BE)', 'speed cameras (NL, BE, DE)'];
        let iZ = -1, iB = -1, iX = -1;
        if (opts.zones) { iZ = labels.length; labels.push('average-speed zones (NL, BE)'); }
        if (opts.zones && opts.brussels) { iB = labels.length; labels.push('Brussels sections'); }
        if (opts.extraUrl || (byHand && opts.lufop && opts.lufop.key)) { iX = labels.length; labels.push('Lufop camera list (BE)'); }
        P.begin(labels);
        try {
            const lj = await fetchOne(LIGHTS_Q, 'traffic lights', 0);
            st.state = 'working out the junctions';
            const L = buildLights(lj);
            P.done(0, L.pts.length + '');
            const cj = await fetchOne(CAMS_Q, 'speed cameras', 1);
            const C = buildCameras(cj);
            P.done(1, C.pts.length + '');
            let Z = null, zj = null, zoneWhy = '';
            if (opts.zones) {                                             // HUD Max 0.7.24: the average-speed zones, built as kit/tools/make_avg_zones.py does
                // 0.7.38: the zones are optional: when the servers stay busy the lights and cameras are still saved and the old zones kept
                try {
                    zj = await fetchOne(ZONES_Q, 'average-speed zones', iZ);
                    st.state = 'working out the zones';
                    Z = buildZones(zj);
                    P.done(iZ, Z.length + '');
                } catch (e) { zj = null; Z = null; zoneWhy = why(e); P.fail(iZ, 'kept the old zones'); log.warn('map refresh: zones failed (' + zoneWhy + '), kept the old ones'); }
            }
            if (Z) {
                // HUD Max 0.7.37: the Brussels-Capital Region's official sections (none of them in OpenStreetMap); a failure keeps OSM's only
                if (opts.brussels) {
                    try {
                        st.state = 'downloading Brussels sections'; P.start(iB, 'data.mobility.brussels');
                        const bz = brussels.toZones(JSON.parse(await getText(brussels.WFS, st.lease || readLease(opts.dataDir), P.bytes)));
                        Z = Z.concat(bz); st.brussels = bz.length; P.done(iB, bz.length + '');
                        log.info('Brussels sections: ' + bz.length);
                    } catch (e) { st.brussels = 0; P.fail(iB, 'OpenStreetMap zones only'); log.warn('Brussels sections: ' + why(e) + ', OpenStreetMap zones only'); }
                }
            }
            const old = st.info, small = (n, k) => n < 0.8 * ((old[k] || {}).count || 0);
            if (L.pts.length < 1000 || small(L.pts.length, 'lights')) throw new Error('too few traffic lights (' + L.pts.length + '): kept the old data');
            if (C.pts.length < 200 || small(C.pts.length, 'cameras')) throw new Error('too few speed cameras (' + C.pts.length + '): kept the old data');
            if (Z && (Z.length < 100 || small(Z.length, 'zones'))) throw new Error('too few average-speed zones (' + Z.length + '): kept the old data');
            const osm = (j) => String((j.osm3s || {}).timestamp_osm_base || '').slice(0, 10);
            const info = {
                lights: { count: L.pts.length, from: L.from, osm: osm(lj), refreshed: today(), where: 'car' },
                cameras: { count: C.pts.length, from: C.from, osm: osm(cj), refreshed: today(), where: 'car' },
            };
            if (Z) info.zones = { count: Z.length, brussels: st.brussels || 0, osm: osm(zj), refreshed: today(), where: 'car' };
            else if (old.zones) info.zones = old.zones;                    // 0.7.38: zones not downloaded this time: the old ones stay
            if (opts.extraUrl) info.extra = old.extra || null;
            const lt = encode(L.pts), ct = encode(C.pts), tmp = file + '.tmp';
            let extraData = null; try { extraData = JSON.parse(fs.readFileSync(file, 'utf8')).extra || null; } catch (e2) { /* none yet */ }
            const save = () => {
                fs.writeFileSync(tmp, JSON.stringify({ info, lights: lt, cameras: ct, zones: Z || st.zones || undefined, usage: st.usage, extra: extraData || undefined, lastTry: st.lastTry }));
                fs.renameSync(tmp, file);
            };
            // 1.5.2: saved and used at once, so nothing is lost when the car is switched off during the last step
            save(); if (Z) st.zones = Z;
            opts.apply(lt, ct, info, Z, extraData || null); st.info = info; st.source = 'refreshed in the car';
            let X = null, same = false;
            if (iX >= 0) {
                const r = await lufopList(iX, byHand, info.extra); X = r.list; same = r.same;
                if (X) { info.extra = { count: X.count, fetched: X.fetched, refreshed: today(), where: 'car' }; extraData = X.data; P.done(iX, X.count + ''); opts.apply(lt, ct, info, null, extraData); }
                else if (same) P.done(iX, (info.extra || {}).count + ', up to date'); else P.fail(iX, 'kept the old list');
            }
            usageAdd(); save();
            st.info = info; st.source = 'refreshed in the car'; st.lastErr = '';
            st.result = 'ok'; st.resultAt = Date.now();
            st.state = 'SUCCESS: refreshed ' + hhmm(Date.now()) + (byHand ? ' (by hand)' : '') + ', ' + L.pts.length + ' traffic lights, ' + C.pts.length + ' speed cameras' + (X ? ' + ' + X.count + ' Lufop (BE)' : '') + (st.usage.last ? ', ' + fmtB(st.usage.last) + ' downloaded' : '') + (Z ? ', ' + Z.length + ' average-speed zones' + (st.brussels ? ' (' + st.brussels + ' Brussels)' : '') : opts.zones ? ', zones NOT updated (servers busy), old zones kept' : '');
            log.info('map refresh: ' + L.pts.length + ' traffic lights, ' + C.pts.length + ' speed cameras (map of ' + info.lights.osm + ')');
        } catch (e) {
            usageAdd();
            st.lastErr = why(e); st.state = 'FAILED ' + hhmm(Date.now()); st.result = 'failed'; st.resultAt = Date.now();
            log.warn('map refresh failed: ' + st.lastErr);
            try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); s.lastTry = st.lastTry; s.usage = st.usage; fs.writeFileSync(file, JSON.stringify(s)); } catch (e2) { /* nothing saved yet */ }
        } finally { st.busy = false; }
    }

    const oldest = () => Math.min(dayMs((st.info.lights || {}).refreshed), dayMs((st.info.cameras || {}).refreshed));
    const ageMs = () => Date.now() - oldest();
    function check() {
        try {
            if (st.busy || Date.now() - st.started < FIRST_WAIT) return;
            if (ageMs() < WEEK) return;
            if (st.lastTry && Date.now() - st.lastTry < RETRY) return;
            if (opts.canRun && !opts.canRun()) return;
            run(false);
        } catch (e) { /* tried again later */ }
    }
    st.timer = setInterval(check, CHECK_EVERY);
    setTimeout(check, FIRST_WAIT + 5000);

    return {
        now: () => { if (!st.busy) run(true); },
        busy: () => st.busy,
        /** 0.7.38: for the progress bar: { pct 0-100, head: 'step 2 of 5: speed cameras ...', steps: [{label, state, note}], bytes } or null when idle */
        progress: () => {
            const q = st.prog; if (!q || !st.busy) return null;
            const n = q.steps.length, done = q.steps.filter((x) => x.state === 'done' || x.state === 'failed').length;
            const cur = q.steps[q.i], active = cur && cur.state === 'active';
            let part = 0;
            if (active) part = q.frac || (q.bytes ? Math.min(0.9, 0.9 * (1 - Math.exp(-q.bytes / 1.5e6))) : 0);   // downloads with no known size: climbs towards 90 % as bytes arrive
            const sofar = q.total + q.bytes;                                  // 0.7.41: everything received in this refresh, in the unit that fits
            const wait = q.waitUntil > Date.now() ? ' · retry in ' + Math.ceil((q.waitUntil - Date.now()) / 1000) + ' s' : '';
            const head = 'step ' + Math.min(n, q.i + 1) + ' of ' + n + ': ' + (cur ? cur.label : '') + (q.host ? ' from ' + q.host : '') + (q.bytes ? ' · ' + fmtB(q.bytes) : '') + wait + ' · total ' + fmtB(sofar) + (q.note ? ' · ' + q.note : '') + ' · ' + Math.round((Date.now() - q.t0) / 1000) + ' s';
            return { pct: Math.min(99, Math.round(100 * (done + part) / n)), head, steps: q.steps.map((x) => ({ label: x.label, state: x.state, note: x.note || '', size: x.bytes + (x.state === 'active' ? q.bytes : 0) ? fmtB(x.bytes + (x.state === 'active' ? q.bytes : 0)) : '' })), bytes: q.bytes, total: sofar };
        },
        /** 'busy', 'ok', 'failed' or null (not tried since the app started): the Diagnostic page colours by it */
        result: () => (st.busy ? 'busy' : st.result),
        resultAt: () => st.resultAt,
        info: () => st.info,
        /** one line for the Diagnostic page */
        status: () => {
            const next = st.busy ? '' : ageMs() < WEEK ? '  ·  next: ' + new Date(oldest() + WEEK).toISOString().slice(0, 10) : '  ·  next: when the car stands still';
            const lz = readLease(opts.dataDir), up = lz ? '  ·  uplink ' + (lz.ip || '?') + ', DNS ' + (lz.dns || []).join(' ') + (lz.dnsSource ? ' from ' + lz.dnsSource : '') : '  ·  no uplink lease';
            const use = st.usage.total ? '  ·  data used: last ' + fmtB(st.usage.last) + ' (' + st.usage.lastAt + '), all refreshes ' + fmtB(st.usage.total) + ' in ' + st.usage.refreshes : '';
            return (st.busy ? st.state + ' ...' : st.state === 'waiting' ? 'not tried yet' : st.state) + (st.lastErr && !st.busy ? ': ' + st.lastErr : '') + use + next + up;
        },
        line: () => {
            const l = st.info.lights || {}, c = st.info.cameras || {};
            const zz = (opts.zones ? '  ·  average-speed zones ' + ((st.info.zones || {}).count || 0) + ((st.info.zones || {}).brussels ? ' (' + st.info.zones.brussels + ' Brussels)' : '') : '') + (opts.extraUrl && st.info.extra ? '  ·  Lufop BE cameras ' + st.info.extra.count + ' (list of ' + (st.info.extra.fetched || '?') + ')' : '');
            return 'traffic lights ' + (l.count || 0) + '  ·  speed cameras ' + (c.count || 0) + zz + '  ·  refreshed ' + (l.refreshed || '?') + ' (map of ' + (l.osm || '?') + ')  ·  ' + st.source;
        },
        stop: () => clearInterval(st.timer),
    };
}

module.exports = { createMapRefresh, buildLights, buildCameras, encode, why, askDns, leaseLookup, readLease, fetchLufop };
