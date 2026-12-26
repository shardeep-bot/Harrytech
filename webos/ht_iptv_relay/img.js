'use strict';
/* Channel pictures for the app: fetched here because some sites (i.imgur.com) refuse the TV's browser, and so the app can
   keep a small copy on the TV. Only pictures, at most 600 kB, are handed back as data addresses. Nothing is stored or logged. */
var http = require('http'), https = require('https'), URL = require('url');
module.exports = function (url, done) {
    var over = false, end = function (d) { if (!over) { over = true; done(d); } };
    var fetch = function (address, hops) {
        var u;
        try { u = URL.parse(String(address || '')); } catch (e) { end(null); return; }
        if (!/^https?:$/.test(u.protocol || '') || !u.hostname || /^(localhost|127\.|0\.|::1)/i.test(u.hostname)) { end(null); return; }
        var req = (u.protocol === 'https:' ? https : http).get({ protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.path,
            headers: { 'User-Agent': 'HTIPTV/1.9 (+https://github.com/shardeep-bot/Harrytech)' } }, function (res) {
            var parts = [], size = 0, type = String(res.headers['content-type'] || '').split(';')[0];
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) { res.resume(); fetch(URL.resolve(address, res.headers.location), hops + 1); return; }
            if (res.statusCode !== 200 || !/^image\//.test(type)) { res.resume(); end(null); return; }
            res.on('data', function (c) { size += c.length; if (size > 600000) { req.abort(); end(null); } else parts.push(c); });
            res.on('end', function () { end('data:' + type + ';base64,' + Buffer.concat(parts).toString('base64')); });
        });
        req.on('error', function () { end(null); });
        req.setTimeout(5000, function () { req.abort(); end(null); });
    };
    fetch(url, 0);
};
