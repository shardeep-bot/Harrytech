'use strict';
/* What is on, for the favourite channels only, from a public TV guide (XMLTV, one file per country).
   A file is read as it arrives and never kept: a small piece at a time with a rest in between, because the same
   process carries the live picture. A favourite gets a schedule only when the guide has a channel of the same name.
   guide([{ id, name }], done) -> done({ id: { from: guide's name, l: [{ s, e, t }] } }, [what went wrong]) */
var https = require('https'), http = require('http'), zlib = require('zlib'), urls = require('url'), SD = require('string_decoder').StringDecoder;
var BASE = '://epgshare01.online/epgshare01/epg_ripper_';
var FILES = { AE: 'AE1', AL: 'AL1', ALB: 'AL1', AR: 'AR1', AT: 'AT1', AU: 'AU1', BE: 'BE2', BG: 'BG1', BR: 'BR1', CA: 'CA2', CH: 'CH1', CZ: 'CZ1', DE: 'DE1', DK: 'DK1', ES: 'ES1', FI: 'FI1', FR: 'FR1', FRA: 'FR1', GR: 'GR1', HR: 'HR1', HU: 'HU1', IE: 'IE1', IL: 'IL1', IN: 'IN4', IT: 'IT1', MX: 'MX1', MY: 'MY1', NL: 'NL1', NO: 'NO1', NZ: 'NZ1', PL: 'PL1', PT: 'PT1', RO: 'RO1', RS: 'RS1', SE: 'SE1', SG: 'SG1', SK: 'SK1', TR: 'TR1', UK: 'UK1', GB: 'UK1', US: 'US2', USA: 'US2', ZA: 'ZA1' };
var QUALITY = /\b(u?hd|fhd|sd|4k|8k|uhd|hevc|h\.?26[45]|raw|hdr|50 ?fps|60 ?fps|backup|vip|1080p?|720p?|2160p|3840p|lq|hq)\b/g;
/* the same channel under its other names */
var SAME = {
    UK: { bbcworldnews: 'bbcnews', bbcworld: 'bbcnews', cnninternational: 'cnn', skysportsformula1: 'skysportsf1' },
    US: { foxnewschannel: 'foxnews' }, AU: { foxsports501: 'foxcricket' },
    IN: { nationalgeographic: 'nationalgeo', nationalgeographicchannel: 'nationalgeo', natgeo: 'nationalgeo', historytv18: 'historytv', historychannel: 'historytv' }
};
function squash(s, land) {
    s = s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(QUALITY, ' ').replace(/[^a-z0-9]/g, '')
        .replace(/skysorts/, 'skysports').replace(/skysp(?!orts)/, 'skysports').replace(/mainev(hd|ents?)?$/, 'mainevent').replace(/^sony(sports)?(?=ten\d)/, '');
    var m = SAME[land === 'GB' ? 'UK' : land === 'USA' ? 'US' : land] || {}; return m[s] || s;
}
/* 'UK: Sky News HD' -> { land: 'UK', key: 'skynews' } */
function nameOf(name) {
    var n = String(name || '').toLowerCase(), m = /^[^a-z0-9]*([a-z]{2,3})(?:-[a-z]+)?\s*[:|\u258e\u2503]+/.exec(n), land = '';
    if (m && FILES[m[1].toUpperCase()]) { land = m[1].toUpperCase(); n = n.slice(m[0].length); } else {
        m = /\[([a-z]{2,3})\]/.exec(n); if (m && FILES[m[1].toUpperCase()]) land = m[1].toUpperCase();
        n = n.replace(/^[^a-z0-9]*(u?hd|fhd|4k)\s*[:|\u258e\u2503]+/, '');
    }
    if (/\blive event\b/.test(n)) land = '';                                  // on only now and then: no schedule of its own
    return { land: land, key: squash(n, land) };
}
function text(s) {
    return s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/\\u([0-9a-f]{4})/gi, function (_, x) { return String.fromCharCode(parseInt(x, 16)); })
        .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); }).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
function when(s) {
    var m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*(?:([+-])(\d\d)(\d\d))?/.exec(s || ''); if (!m) return 0;
    return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000 - (m[7] ? (m[7] === '-' ? -1 : 1) * (m[8] * 3600 + m[9] * 60) : 0);
}
/* eats the file's text piece by piece, keeps the wanted channels' next day and a half */
function Reader(land, want, now) {
    var buf = '', chans = {}, got = {}, until = now + 36 * 3600;
    function channel(x) {
        var id = (/ id="([^"]*)"/.exec(x) || [])[1]; if (!id) return;
        var names = [text(id).replace(/\.[a-z]{2}\d?$/i, '').replace(/\./g, ' ')]; x.replace(/<display-name[^>]*>([^<]*)</g, function (_, n) { names.push(text(n)); });
        for (var i = 0; i < names.length; i++) { var k = squash(names[i].toLowerCase(), land); if (want[k]) { chans[id] = k; got[id] = { from: names[i], l: [] }; return; } }
    }
    function programme(x) {
        var id = (/ channel="([^"]*)"/.exec(x) || [])[1]; if (!chans[id]) return;
        var s = when((/ start="([^"]*)"/.exec(x) || [])[1]), e = when((/ stop="([^"]*)"/.exec(x) || [])[1]); if (!s || e <= now || s > until) return;
        var t = text((/<title[^>]*>([\s\S]*?)<\/title>/.exec(x) || [])[1] || ''); if (t) got[id].l.push({ s: s, e: e, t: t.slice(0, 120) });
    }
    this.eat = function (s) {
        buf += s; var at = 0;
        for (;;) {
            var c = buf.indexOf('<channel ', at), p = buf.indexOf('<programme ', at), ch = c >= 0 && (p < 0 || c < p), a = ch ? c : p; if (a < 0) { at = Math.max(at, buf.length - 12); break; }
            var end = ch ? '</channel>' : '</programme>', b = buf.indexOf(end, a); if (b < 0) { at = a; break; }
            if (ch) channel(buf.slice(a, b)); else programme(buf.slice(a, b)); at = b + end.length;
        }
        buf = buf.slice(at); if (buf.length > 1e6) buf = '';
    };
    /* of two entries for one channel (CNN and CNN HD) the fuller one */
    this.done = function () {
        var out = {}; Object.keys(got).forEach(function (id) { var g = got[id], k = chans[id]; if (!g.l.length) return; g.l.sort(function (a, b) { return a.s - b.s; }); if (!out[k] || g.l.length > out[k].l.length) out[k] = g; }); return out;
    };
}
function read(land, want, now, rest, done) {
    var over = false, timer = null, req = null;
    function end(err, r) { if (over) return; over = true; clearTimeout(timer); if (err && req) req.abort(); done(err, r); }
    function go(url, hops) {
        var o = urls.parse(url); o.headers = { 'User-Agent': 'HT IPTV' };            // not get(url, options): a TV's older Node does not know that
        req = (/^https/.test(url) ? https : http).get(o, function (res) {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) { res.resume(); go(urls.resolve(url, res.headers.location), hops + 1); return; }
            if (res.statusCode !== 200) { res.resume(); end(land + ': answer ' + res.statusCode); return; }
            var z = zlib.createGunzip({ chunkSize: 65536 }), dec = new SD('utf8'), r = new Reader(land, want, now);
            res.on('error', function () { end(land + ': cut off'); }); res.on('aborted', function () { end(land + ': cut off'); });
            z.on('error', function () { end(land + ': not readable'); });
            z.on('data', function (d) { r.eat(dec.write(d)); z.pause(); setTimeout(function () { z.resume(); }, rest); });
            z.on('end', function () { end(null, r.done()); });
            res.pipe(z);
        });
        req.on('error', function (e) { end(land + ': ' + (e.code || 'no answer')); }); req.setTimeout(30000, function () { end(land + ': no answer'); });
    }
    timer = setTimeout(function () { end(land + ': too slow'); }, 300000); go('https' + BASE + FILES[land] + '.xml.gz', 0);
}
function guide(list, done, o) {
    var by = {}, out = {}, bad = [], now = (o && o.now) || Math.floor(Date.now() / 1000);
    (list || []).slice(0, 200).forEach(function (x) { var n = nameOf(x.name); if (!n.land || !n.key) return; var f = FILES[n.land]; (by[f] = by[f] || { land: n.land, want: {} }).want[n.key] = (by[f].want[n.key] || []).concat(x.id); });
    var files = Object.keys(by);
    (function next() {                                                          // one country after another
        var f = files.shift(); if (!f) { done(out, bad); return; }
        read(by[f].land, by[f].want, now, o && o.rest !== undefined ? o.rest : 4, function (err, r) { if (err) bad.push(err); else Object.keys(r).forEach(function (k) { by[f].want[k].forEach(function (id) { out[id] = r[k]; }); }); next(); });
    }());
}
module.exports = { guide: guide, nameOf: nameOf, Reader: Reader };
