'use strict';
/*
 * The relay behind the live buffer. It reads the provider's stream, reconnects by itself, leaves out what is sent twice
 * (Splicer, livebuf.js) and serves the joined result on this TV only (127.0.0.1), where the TV's own player reads it.
 * It stops reading when nobody has been listening for a few seconds: the account allows one connection.
 * The stream address holds the login: it is kept in memory only and never written or logged.
 */
var http = require('http'), https = require('https'), URL = require('url'), crypto = require('crypto');
var Splicer = require('./livebuf.js').Splicer;

function Relay(o) {
    o = o || {};
    var MAX = o.maxBytes || 80e6, IDLE = o.idle || 10000, cur = null, server = null, port = 0, asks = [];

    function stop() {
        var s = cur; cur = null;
        if (!s) return;
        s.stopped = true; clearInterval(s.tick); clearTimeout(s.again);
        try { if (s.req) s.req.destroy(); } catch (e) { /* gone */ }
        try { if (s.res) s.res.end(); } catch (e) { /* gone */ }
        s.q = []; if (o.onStop) o.onStop();
    }
    function pump(s) {
        while (s.res && !s.blocked && s.q.length) {
            var d = s.q.shift(); s.qBytes -= d.length; if (s.res.ask) s.res.ask.sent += d.length;
            if (!s.res.write(d)) s.blocked = true;
        }
    }
    function connect(s, url, hops) {
        if (s.stopped) return;
        var u = URL.parse(url), got = 0, over = false;
        function next() {
            if (over || s.stopped) return; over = true;
            s.splicer.rejoin();
            s.backoff = got > 100000 ? 200 : Math.min(4000, (s.backoff || 200) * 2);
            s.again = setTimeout(function () { connect(s, s.url, 0); }, s.backoff);
        }
        s.lastData = Date.now();
        var req = (u.protocol === 'https:' ? https : http).get({ protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.path, headers: s.headers }, function (r) {
            if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && hops < 5) { over = true; r.resume(); connect(s, URL.resolve(url, r.headers.location), hops + 1); return; }
            if (r.statusCode !== 200) { s.status = r.statusCode; r.resume(); next(); return; }
            s.status = 200; s.connects++;
            r.on('data', function (c) {
                if (s.stopped) return;
                s.lastData = Date.now(); got += c.length; s.bytes += c.length; s.rate.push([s.lastData, c.length]);
                while (s.rate.length && s.lastData - s.rate[0][0] > 5000) s.rate.shift();
                s.splicer.feed(new Uint8Array(c.buffer, c.byteOffset, c.length));
                pump(s);
            });
            r.on('end', next); r.on('error', next); r.on('aborted', next); r.on('close', next);
        });
        req.on('error', next);
        s.req = req; s.abort = function () { req.destroy(); next(); };
    }
    function listen(done) {
        if (server) return done(port);
        server = http.createServer(function (q, res) {
            var s = cur;
            if (!s || q.url !== '/' + s.id + '.ts') { res.statusCode = 404; return res.end(); }
            var born = Date.now(), ask = { m: q.method, v: q.httpVersion, range: q.headers.range || '', agent: String(q.headers['user-agent'] || '').slice(0, 40), sent: 0, ms: 0, open: true };
            asks.push(ask); while (asks.length > 8) asks.shift();
            res.ask = ask; res.on('close', function () { ask.open = false; ask.ms = Date.now() - born; });
            if (s.res) try { s.res.end(); } catch (e) { /* gone */ }
            res.useChunkedEncodingByDefault = false;
            res.shouldKeepAlive = false;
            res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'Connection': 'close' });
            if (q.method === 'HEAD') return res.end();
            s.res = res; s.blocked = false;
            res.on('drain', function () { if (s.res === res) { s.blocked = false; pump(s); } });
            res.on('close', function () { if (s.res === res) { s.res = null; s.alone = Date.now(); } });
            pump(s);
        });
        server.listen(0, '127.0.0.1', function () { port = server.address().port; done(port); });
    }
    this.open = function (url, agent, done) {
        if (!/^https?:\/\//i.test(url || '')) return done(null);
        stop(); asks = [];
        var s = cur = { id: crypto.randomBytes(12).toString('hex'), url: url, headers: agent ? { 'User-Agent': agent } : {}, q: [], qBytes: 0, res: null, blocked: false,
            connects: 0, bytes: 0, rate: [], status: 0, alone: Date.now(), lastData: Date.now() };
        s.splicer = new Splicer(function (d) {
            s.q.push(Buffer.from(d.buffer, d.byteOffset, d.length)); s.qBytes += d.length;
            while (s.qBytes > MAX && s.q.length > 1) s.qBytes -= s.q.shift().length;
        });
        listen(function (p) {
            if (cur !== s) return done(null);
            s.tick = setInterval(function () {
                if (!s.res && Date.now() - s.alone > IDLE) return stop();
                if (s.abort && Date.now() - s.lastData > 8000) { s.lastData = Date.now(); s.abort(); }
            }, 1000);
            connect(s, s.url, 0);
            done({ id: s.id, url: 'http://127.0.0.1:' + p + '/' + s.id + '.ts' });
        });
    };
    this.close = function (id) { if (cur && (!id || cur.id === id)) stop(); };
    this.stats = function () {
        var s = cur, now = Date.now(), b = 0, i;
        if (!s) return { on: false, asks: asks };
        for (i = 0; i < s.rate.length; i++) if (now - s.rate[i][0] < 5000) b += s.rate[i][1];
        return { on: true, asks: asks, id: s.id, encoding: s.splicer.encoding(), heldMB: s.qBytes / 1e6, mbps: b * 8 / 5 / 1e6, joins: Math.max(0, s.connects - 1), repeats: s.splicer.dropped(), seconds: s.splicer.media(), status: s.status, listening: !!s.res };
    };
    this.shutdown = function () { stop(); if (server) server.close(); server = null; };
}
module.exports = Relay;
