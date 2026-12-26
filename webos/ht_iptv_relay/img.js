'use strict';
/* Channel logos from i.imgur.com: that site refuses the TV's browser (429), so the service fetches them and hands
   them to the app as data addresses. Nothing else is fetched. */
var https = require('https');
module.exports = function (url, done) {
    var m = /^https:\/\/i\.imgur\.com\/([A-Za-z0-9]{5,8})\.(png|jpe?g)$/.exec(String(url || ''));
    if (!m) { done(null); return; }
    var over = false, end = function (d) { if (!over) { over = true; done(d); } };
    // a seven-letter name has a 320 px copy under the same name with an "m" added
    var path = '/' + m[1] + (m[1].length === 7 ? 'm' : '') + '.' + m[2];
    var req = https.get({ host: 'i.imgur.com', path: path, headers: { 'User-Agent': 'HTIPTV/1.8' } }, function (res) {
        var parts = [], size = 0, type = String(res.headers['content-type'] || '');
        if (res.statusCode !== 200 || !/^image\//.test(type)) { res.resume(); end(null); return; }
        res.on('data', function (c) { size += c.length; if (size > 300000) { req.abort(); end(null); } else parts.push(c); });
        res.on('end', function () { end('data:' + type + ';base64,' + Buffer.concat(parts).toString('base64')); });
    });
    req.on('error', function () { end(null); });
    req.setTimeout(5000, function () { req.abort(); end(null); });
};
