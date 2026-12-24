'use strict';
/*
 * Sign-in from a phone: a tiny web page on the home network (pair.html, shared with Google TV), served only while the TV
 * shows its sign-in screen. The address holds a random code (it is in the QR code), so only someone who can see the
 * screen can use it. Nothing is written down or logged: what the phone sends waits in memory for the sign-in screen.
 */
var http = require('http'), os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto'), qs = require('querystring');

function Pair(o) {
    o = o || {};
    var server = null, port = o.port || 8765, details = null, answer = null, seen = 0, watch = null;
    var abc = 'abcdefghijkmnpqrstuvwxyz23456789', bytes = crypto.randomBytes(10), code = '';
    for (var i = 0; i < 10; i++) code += abc[bytes[i] % abc.length];

    function address() {
        if (o.address) return o.address;
        var all = os.networkInterfaces(), other = null;
        var names = Object.keys(all);
        for (var i = 0; i < names.length; i++) {
            for (var j = 0; j < all[names[i]].length; j++) {
                var a = all[names[i]][j];
                if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !local(a.address)) continue;
                if (/^(wlan|eth)/.test(names[i])) return a.address;
                other = a.address;
            }
        }
        return other;
    }
    function local(a) { return /^(::ffff:)?(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a || ''); }
    function reply(res, status, type, body) {
        res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Connection': 'close' });
        res.end(body);
    }
    function settle(text) {
        var a = answer; answer = null; details = null;
        if (a) { clearTimeout(a.timer); reply(a.res, 200, 'text/plain', text); }
    }
    function serve(req, res) {
        if (!local(req.socket.remoteAddress)) { req.socket.destroy(); return; }
        if (req.url !== '/' + code) return reply(res, 404, 'text/plain', 'Scan the code on the TV.');
        if (req.method === 'GET') return reply(res, 200, 'text/html', fs.readFileSync(o.page || path.join(__dirname, 'pair.html'), 'utf8'));
        if (req.method !== 'POST') return reply(res, 400, 'text/plain', 'Not understood.');
        var body = '';
        req.setEncoding('utf8');
        req.on('data', function (d) { body += d; if (body.length > 8192) req.socket.destroy(); });
        req.on('end', function () {
            if (answer) return reply(res, 200, 'text/plain', 'The TV is already signing in.');
            details = qs.parse(body);
            answer = { res: res, timer: setTimeout(function () { settle('The TV did not answer. Look at its screen.'); }, 60000) };
        });
    }
    function stop() {
        clearInterval(watch); watch = null;
        if (answer) settle('The TV left the sign-in screen.');
        details = null;
        if (!server) return;
        server.close(); server = null;
        if (o.onStop) o.onStop();
    }
    return {
        /* the address for the QR code, '' without a home network */
        start: function (done) {
            var ip = address();
            if (!ip) return done('');
            seen = Date.now();
            var url = function () { return 'http://' + ip + ':' + port + '/' + code; };
            if (server) return server.listening ? done(url()) : void server.once('listening', function () { done(url()); });
            var s = server = http.createServer(serve);
            s.once('error', function () {                      // the port is taken: any free one
                s.once('error', function () { server = null; done(''); });
                s.listen(0);
            });
            s.once('listening', function () { port = s.address().port; done(url()); });
            s.listen(port);
            // the app asks every second; if it went away without saying so, close the page
            watch = setInterval(function () { if (Date.now() - seen > (o.idle || 15000)) stop(); }, 3000);
        },
        poll: function () { seen = Date.now(); var d = details; details = null; return d; },
        result: function (error) { settle(error || 'OK'); },
        stop: stop,
        active: function () { return !!server; }
    };
}
module.exports = Pair;
