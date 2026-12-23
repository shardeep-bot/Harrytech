'use strict';
/*
 * M3U playlists. parse(text) reads the list and sorts every entry into live channels, films or series; api(data, params)
 * then answers the same questions the app asks an Xtream server, so every screen works the same for both kinds.
 * Ids are made from the stream address, so favourites and watch progress stay when the playlist is loaded again.
 */
(function (root) {
    function hash(s) {                                   // cyrb53
        var a = 0xdeadbeef, b = 0x41c6ce57, i, c;
        for (i = 0; i < s.length; i++) { c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
        a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
        b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
        return String(4294967296 * (2097151 & b) + (a >>> 0));
    }
    var FILE = /\.(mp4|mkv|avi|mov|m4v|wmv|flv|mpg|mpeg|webm)(\?|$)/i;
    var EPISODE = /^(.*?)[\s._\-:|]*\bS(\d{1,2})[\s._\-]*E(\d{1,4})\b[\s._\-:|]*(.*)$/i;

    function parse(text) {
        var out = { urls: {}, live: [], movie: [], series: [], cats: { live: [], movie: [], series: [] }, episodes: {} };
        var seen = { live: {}, movie: {}, series: {} }, shows = {};
        var lines = String(text || '').split(/\r?\n/), info = null, group = '', i, l;
        function cat(kind, name) { if (!seen[kind][name]) { seen[kind][name] = 1; out.cats[kind].push({ category_id: name, category_name: name }); } return name; }
        for (i = 0; i < lines.length; i++) {
            l = lines[i].trim(); if (!l) continue;
            if (l.lastIndexOf('#EXTINF', 0) === 0) {
                var attrs = {}, re = /([A-Za-z0-9\-]+)="([^"]*)"/g, m, end = 0;
                while ((m = re.exec(l))) { attrs[m[1].toLowerCase()] = m[2]; end = re.lastIndex; }
                var comma = l.indexOf(',', end);
                info = { name: (comma >= 0 ? l.slice(comma + 1).trim() : '') || attrs['tvg-name'] || 'No name', icon: attrs['tvg-logo'] || '', group: attrs['group-title'] || '' };
                continue;
            }
            if (l.lastIndexOf('#EXTGRP:', 0) === 0) { group = l.slice(8).trim(); continue; }
            if (l.charAt(0) === '#') continue;
            if (!/^https?:\/\//i.test(l)) { info = null; group = ''; continue; }
            var e = info || { name: l.split('/').pop(), icon: '', group: '' }, g = e.group || group || 'Other', id = hash(l);
            info = null; group = '';
            var f = FILE.exec(l), ext = f ? f[1].toLowerCase() : 'mp4', ep = EPISODE.exec(e.name);
            out.urls[id] = l;
            if (/\/series\//i.test(l) || (f && ep)) {
                var title = (ep && ep[1].trim()) || e.name, key = g + '\n' + title, show = shows[key];
                if (!show) { show = shows[key] = { series_id: hash(key), name: title, cover: e.icon, category_id: cat('series', g) }; out.series.push(show); out.episodes[show.series_id] = {}; }
                var sn = ep ? Number(ep[2]) : 1, list = out.episodes[show.series_id][sn] || (out.episodes[show.series_id][sn] = []);
                list.push({ id: id, episode_num: ep ? Number(ep[3]) : list.length + 1, title: ep ? ep[4] : e.name, container_extension: ext });
            } else if (f || /\/movie\//i.test(l)) {
                out.movie.push({ stream_id: id, name: e.name, stream_icon: e.icon, category_id: cat('movie', g), container_extension: ext });
            } else {
                out.live.push({ stream_id: id, name: e.name, stream_icon: e.icon, category_id: cat('live', g) });
            }
        }
        out.count = out.live.length + out.movie.length + out.series.length;
        return out;
    }

    function api(d, p) {
        p = p || {};
        var byCat = function (l) { return p.category_id === undefined ? l : l.filter(function (x) { return x.category_id === String(p.category_id); }); };
        switch (p.action) {
            case 'get_live_categories': return d.cats.live;
            case 'get_vod_categories': return d.cats.movie;
            case 'get_series_categories': return d.cats.series;
            case 'get_live_streams': return byCat(d.live);
            case 'get_vod_streams': return byCat(d.movie);
            case 'get_series': return byCat(d.series);
            case 'get_series_info':
                var s = d.series.filter(function (x) { return x.series_id === String(p.series_id); })[0];
                return { info: { cover: s ? s.cover : '' }, episodes: d.episodes[p.series_id] || {} };
            case 'get_vod_info': return { info: {}, movie_data: {} };
            default: return {};
        }
    }

    var M3U = { parse: parse, api: api, hash: hash };
    root.M3U = M3U;
    if (typeof module !== 'undefined' && module.exports) module.exports = M3U;
})(typeof window !== 'undefined' ? window : globalThis);
