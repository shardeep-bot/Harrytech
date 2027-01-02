'use strict';
/*
 * The relay behind the live buffer. It reads the provider's stream, reconnects by itself, leaves out what is sent twice
 * (Splicer, livebuf.js) and serves the joined result on this TV only (127.0.0.1) as a live HLS list of short pieces, which
 * the TV's own player reads (it would not stay on one endless stream).
 * It stops reading when nobody has been listening for a few seconds: the account allows one connection.
 * The stream address holds the login: it is kept in memory only and never written or logged.
 */
var http = require('http'), https = require('https'), URL = require('url'), crypto = require('crypto');
var Splicer = require('./livebuf.js').Splicer;

function Relay(o) {
    o = o || {};
    var MAX = o.maxBytes || 80e6, MAX_RESERVE = 140e6, START = 6, IDLE = o.idle || 15000, PIECE = o.piece || 3, cur = null, server = null, port = 0, asks = [];

    function stop() {
        var s = cur; cur = null;
        if (!s) return;
        s.stopped = true; clearInterval(s.tick); clearTimeout(s.again);
        try { if (s.req) s.req.destroy(); } catch (e) { /* gone */ }
        s.waiting.forEach(function (w) { w(); }); s.waiting = [];
        s.pieces = []; s.part = []; if (o.onStop) o.onStop();
    }
    /* one piece: the stream's two tables first, then whole packets; cut where a player can start */
    function close(s, media) {
        var d = Buffer.concat(s.part);
        s.pieces.push({ n: s.next++, d: d, len: Math.max(0.1, media - s.from), end: media }); s.held += d.length; s.part = []; s.partBytes = 0;
        while (s.pieces.length > 3 && (s.held > (s.deep ? MAX_RESERVE : MAX) || s.pieces.length > (s.deep ? 30 : 20))) s.held -= s.pieces.shift().d.length;
        if (!s.reserve && s.pieces.length >= 2) flush(s);
    }
    function flush(s) { var w = s.waiting; s.waiting = []; w.forEach(function (f) { f(); }); }
    /* with a reserve: the newest s.reserve seconds are held back and handed out at the stream's own pace, so the player
       goes on while the provider stalls. Starts when that much (and a few pieces to play) is there, or after 30 s. */
    function begin(s) {
        if (!s.reserve || s.t0 || s.pieces.length < 2) return;
        var last = s.pieces[s.pieces.length - 1].end, have = last - (s.pieces[0].end - s.pieces[0].len);
        if (have < s.reserve + START && Date.now() - s.opened < 30000) return;
        s.base = Math.max(s.pieces[1].end, last - s.reserve); s.t0 = Date.now(); flush(s);
    }
    function position(s) {
        var now = Date.now(), last = s.pieces[s.pieces.length - 1].end, pos = s.base + (now - s.t0) / 1000;
        if (pos > last) { s.base = last; s.t0 = now; pos = last; }           // ran empty: time is not saved up
        return pos;
    }
    function published(s) {
        if (!s.reserve) return s.pieces;
        if (!s.t0 || !s.pieces.length) return [];
        var pos = position(s) + 0.01;
        return s.pieces.filter(function (p) { return p.end <= pos; });
    }
    function take(s, d, media, isVideo, key, table) {
        var b = Buffer.from(d.buffer, d.byteOffset, d.length);
        if (table === 'pat') s.pat = b; else if (table === 'pmt') s.pmt = b;
        if (!s.started) {
            if (!(key && s.pat && s.pmt)) return;                           // the first piece begins at a picture a player can start on
            s.started = true; s.from = media; s.part = [s.pat, s.pmt];
        } else if (isVideo && ((key && media - s.from >= PIECE) || media - s.from >= PIECE * 4 || s.partBytes > 12e6)) {
            close(s, media); s.from = media; s.part = [s.pat, s.pmt];
        }
        s.part.push(b); s.partBytes += b.length;
    }
    function playlist(s, list) {
        var longest = list.reduce(function (m, p) { return Math.max(m, p.len); }, 1);
        return ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:' + Math.ceil(longest), '#EXT-X-MEDIA-SEQUENCE:' + (list.length ? list[0].n : 0)]
            .concat(list.map(function (p) { return '#EXTINF:' + p.len.toFixed(3) + ',\n' + s.id + '-' + p.n + '.ts'; })).join('\n') + '\n';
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
            s.status = 200; s.connects++; s.joined = Date.now(); s.joinMedia = s.splicer.media(); s.best = null; s.short = 0;
            r.on('data', function (c) {
                if (s.stopped) return;
                s.lastData = Date.now(); got += c.length; s.rate.push([s.lastData, c.length]);
                while (s.rate.length && s.lastData - s.rate[0][0] > 5000) s.rate.shift();
                s.splicer.feed(new Uint8Array(c.buffer, c.byteOffset, c.length));
            });
            r.on('end', next); r.on('error', next); r.on('aborted', next); r.on('close', next);
        });
        req.on('error', next);
        s.req = req; s.abort = function () { req.destroy(); next(); };
    }
    /* Many providers send a burst of some 30 s on each connection and then less than real time. What was missed since then is
       waiting at the provider, and a new connection brings it. That starts with footage already here, which can take 10 s to
       come in, so the relay connects again as soon as it has fallen some seconds behind, while the player still has plenty.
       A connection that brought nothing extra makes the next try wait longer. */
    var SHORT = 8, LOW = 15, PAUSE = o.pause || 12000, PAUSE_MAX = 90000;
    function watchFlow(s) {
        var now = Date.now(), m = s.splicer.media(), lead = m - now / 1000;
        if (s.status !== 200 || !s.abort) return;
        if (s.best === null) { if (m <= s.joinMedia + 0.5) return; s.best = lead; }              // still sending what is already here
        s.best = Math.max(s.best, lead); s.short = s.best - lead;                                // seconds lost since this connection was at its best
        if (s.tryAt && now - s.tryAt >= PAUSE) { s.pause = s.best - s.tryLead >= 2 ? PAUSE : Math.min(PAUSE_MAX, s.pause * 2); s.tryAt = 0; }
        if (s.reserve || !s.asked_end || now - s.joined < s.pause) return;
        if (s.short >= SHORT || (s.short >= 3 && s.left >= 0 && s.left < LOW && now - s.leftAt < 5000)) {
            s.early++; s.tryAt = now; s.tryLead = lead; s.lastData = s.joined = now; s.joinMedia = m; s.best = null; s.short = 0;      // one try at a time: it counts from here
            s.abort();
        }
    }
    /* the app tells how many seconds the TV has left */
    function told(s, ahead) { if (ahead >= 0) { s.left = ahead + Math.max(0, s.splicer.media() - s.asked_end); s.leftAt = Date.now(); } }
    function serve(q, res) {
        var s = cur, m = s && /^\/([0-9a-f]+)(?:-(\d+))?\.(m3u8|ts)$/.exec(q.url);
        function note(what, code, size) { asks.push([what, code, Math.round(size / 1e3)]); while (asks.length > 12) asks.shift(); }
        function send(type, body) {
            res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'no-store' });
            res.end(q.method === 'HEAD' ? undefined : body);
        }
        function no(what) { note(what, 404, 0); res.statusCode = 404; res.end(); }
        if (!m || m[1] !== s.id) return no('?');
        s.asked = Date.now();
        if (m[3] === 'ts') {
            var p = s.pieces.filter(function (x) { return String(x.n) === m[2]; })[0];
            if (!p) return no('piece ' + m[2]);
            s.asked_end = Math.max(s.asked_end, p.end);                    // how far behind the newest the player is
            note('piece ' + p.n, 200, p.d.length); return send('video/mp2t', p.d);
        }
        var done = false, answer = function () {
            if (done) return; done = true; clearTimeout(timer);
            var list = cur === s ? published(s) : [];
            if (!list.length) return no('list');
            var body = Buffer.from(playlist(s, list)); note('list ' + list.length, 200, body.length); send('application/vnd.apple.mpegurl', body);
        };
        var timer = null;
        if (published(s).length >= 2) answer(); else { s.waiting.push(answer); timer = setTimeout(answer, 9000); }      // hold the first request until there is something to play
    }
    function listen(done) {
        if (server) return done(port);
        server = http.createServer(serve);
        server.listen(0, '127.0.0.1', function () { port = server.address().port; done(port); });
    }
    this.open = function (url, agent, done, reserve, deep, audio) {
        if (!/^https?:\/\//i.test(url || '')) return done(null);
        stop(); asks = [];
        var s = cur = { id: crypto.randomBytes(12).toString('hex'), url: url, headers: agent ? { 'User-Agent': agent } : {}, pieces: [], part: [], partBytes: 0, held: 0, next: 0, from: 0,
            waiting: [], reserve: Math.max(0, Math.min(30, Number(reserve) || 0)), deep: !!deep || Number(reserve) > 0, asked_end: 0, opened: Date.now(), t0: 0, base: 0, started: false, connects: 0, rate: [], status: 0, asked: Date.now(), lastData: Date.now(), joined: Date.now(), pause: PAUSE, best: null, joinMedia: 0, short: 0, left: -1, leftAt: 0, early: 0, tryAt: 0, tryLead: 0 };
        s.splicer = new Splicer(function (d, media, isVideo, key, table) { take(s, d, media, isVideo, key, table); }, audio);
        listen(function (p) {
            if (cur !== s) return done(null);
            s.tick = setInterval(function () {
                begin(s); watchFlow(s);
                if (Date.now() - s.asked > IDLE) return stop();                     // nobody is playing: give up the one connection
                if (s.abort && Date.now() - s.lastData > 8000) { s.lastData = Date.now(); s.abort(); }
            }, 1000);
            connect(s, s.url, 0);
            done({ id: s.id, url: 'http://127.0.0.1:' + p + '/' + s.id + '.m3u8' });
        });
    };
    this.close = function (id) { if (cur && (!id || cur.id === id)) stop(); };
    this.active = function () { return !!cur; };
    this.stats = function (ahead) {
        var s = cur, now = Date.now(), b = 0, i;
        if (!s) return { on: false, asks: asks };
        told(s, ahead);
        var newest = s.pieces.length ? s.pieces[s.pieces.length - 1].end : 0;
        if (s.reserve && !s.t0) s.asked = now;                              // the app is waiting for the reserve
        for (i = 0; i < s.rate.length; i++) if (now - s.rate[i][0] < 5000) b += s.rate[i][1];
        return { on: true, behind: s.asked_end ? Math.max(0, newest - s.asked_end) : 0, reserve: s.reserve, ready: !s.reserve || !!s.t0, collected: s.pieces.length ? newest - (s.pieces[0].end - s.pieces[0].len) : 0, ahead: s.reserve && s.t0 ? Math.max(0, newest - position(s)) : 0, asks: asks, id: s.id, encoding: s.splicer.encoding(), hdr: s.splicer.hdr(), audio: s.splicer.audio(), heldMB: s.held / 1e6, pieces: s.pieces.length, mbps: b * 8 / 5 / 1e6, joins: Math.max(0, s.connects - 1), early: s.early, short: s.short, repeats: s.splicer.dropped(), seconds: s.splicer.media(), status: s.status, listening: now - s.asked < 8000 };
    };
    this.shutdown = function () { stop(); if (server) server.close(); server = null; };
}
module.exports = Relay;
