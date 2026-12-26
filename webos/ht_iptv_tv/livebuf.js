'use strict';
/*
 * Live buffer. The provider closes the stream every 20 seconds or so and, on the next connection, sends again footage that
 * was already received. LiveBuf keeps reading through those closes, leaves the repeated part out so the two connections
 * join exactly, holds the result in memory, and hands it to mpegts.js a few seconds ahead of the picture.
 *
 * Splicer: MPEG-TS in, MPEG-TS out. It passes on whole PES packets only (one picture, one run of sound). After a new
 * connection, a PES whose time stamp is not later than the last one passed on for that stream is a repeat and is dropped;
 * a half-received one from the old connection is thrown away and arrives whole again.
 */
(function (root) {
    var TS = 188, WRAP = 8589934592, HZ = 90000;

    function stamp(p, o) { return (p[o] & 0x0e) * 536870912 + p[o + 1] * 4194304 + (p[o + 2] & 0xfe) * 16384 + p[o + 3] * 128 + (p[o + 4] >> 1); }
    function diff(a, b) { var d = (a - b) % WRAP; if (d > WRAP / 2) d -= WRAP; if (d < -WRAP / 2) d += WRAP; return d / HZ; }

    /* MPEG-2 check sum of a table */
    function crc32(p, from, to) { var c = 0xffffffff, i, j; for (i = from; i < to; i++) { c ^= p[i] << 24; for (j = 0; j < 8; j++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; } return c >>> 0; }

    /* want: which of several sound tracks to leave in the stream's list (0, 1, ...); without it the list is passed on as it is */
    function Splicer(out, want) {
        var tracks = [];
        var carry = new Uint8Array(0), pmtPid = -1, pids = {}, cc = {}, vPid = -1, media = 0, vLast = null, dropped = 0, types = [], idr = false, pictures = 0, surround = '', hdr = '', hdrTries = 0;
        var VIDEO = { 0x01: 'MPEG-1', 0x02: 'MPEG-2', 0x1b: 'H.264', 0x24: 'H.265 (HEVC)' }, AUDIO = { 0x03: 'MP2', 0x04: 'MP2', 0x0f: 'AAC', 0x11: 'AAC', 0x81: 'AC-3 (Dolby Digital)', 0x87: 'E-AC-3 (Dolby Digital Plus)' };

        /* does this H.264 picture start with a full start picture (IDR)? Looks at its first slice only. */
        function firstSlice(list) {
            var i, p, o, k, t;
            for (i = 0; i < list.length && i < 40; i++) {
                p = list[i]; o = payload(p); if (o < 0) continue;
                for (k = o; k + 3 < TS; k++) if (p[k] === 0 && p[k + 1] === 0 && p[k + 2] === 1) { t = p[k + 3] & 31; if (t === 1 || t === 5) return t; }
            }
            return 0;
        }

        /* HDR, from the H.265 picture description (SPS) that comes with a start picture: its "transfer" (16 HDR10, 18 HLG);
           HLG made to play on older TVs says so in an extra note (SEI 147) instead. '' for SDR, null when none was in this run */
        function hdrOf(list) {
            var es = [], i, p, o, k, t, j, v = null, alt = false;
            for (i = 0; i < list.length && es.length < 6000; i++) {
                p = list[i]; o = payload(p); if (o < 0) continue;
                if (i === 0 && p[o] === 0 && p[o + 1] === 0 && p[o + 2] === 1) o += 9 + p[o + 8];
                for (k = o; k < TS; k++) es.push(p[k]);
            }
            for (k = 0; k + 5 < es.length; k++) {
                if (es[k] !== 0 || es[k + 1] !== 0 || es[k + 2] !== 1) continue;
                t = (es[k + 3] >> 1) & 63;
                if (t !== 33 && t !== 39) continue;
                for (j = k + 5, o = []; j < es.length && o.length < 1500; j++) {
                    if (es[j] === 0 && es[j + 1] === 0 && es[j + 2] === 1) break;
                    if (es[j] === 3 && es[j - 1] === 0 && es[j - 2] === 0) continue;      // the byte put in to keep start codes apart
                    o.push(es[j]);
                }
                if (t === 33) v = transfer(o);
                else if (o[0] === 147 && o[2] === 18) alt = true;
            }
            if (v === null) return null;
            return v === 16 ? 'HDR10' : v === 18 || alt ? 'HLG' : '';
        }
        /* the transfer number in an H.265 SPS (after its two header bytes), 0 when it gives none */
        function transfer(b) {
            var at = 0, i, j, max, prof = [], lev = [], w, sets, counts = [], n, neg, pos, used, inter, bits;
            function u(c) { var r = 0; while (c--) { if (at >= b.length * 8) throw 0; r = r * 2 + ((b[at >> 3] >> (7 - (at & 7))) & 1); at++; } return r; }
            function ue() { var z = 0; while (!u(1)) { if (++z > 31) throw 0; } return Math.pow(2, z) - 1 + (z ? u(z) : 0); }
            try {
                u(4); max = u(3); u(1); u(88); u(8);
                for (i = 0; i < max; i++) { prof.push(u(1)); lev.push(u(1)); }
                if (max) for (i = max; i < 8; i++) u(2);
                for (i = 0; i < max; i++) { if (prof[i]) u(88); if (lev[i]) u(8); }
                ue(); if (ue() === 3) u(1); ue(); ue();
                if (u(1)) { ue(); ue(); ue(); ue(); }
                ue(); ue(); bits = ue() + 4;
                for (i = u(1) ? 0 : max; i <= max; i++) { ue(); ue(); ue(); }
                ue(); ue(); ue(); ue(); ue(); ue();
                if (u(1) && u(1)) {                                                        // scaling lists, given here
                    for (i = 0; i < 4; i++) for (j = 0; j < 6; j += i === 3 ? 3 : 1) {
                        if (!u(1)) { ue(); continue; }
                        n = Math.min(64, 1 << (4 + (i << 1))); if (i > 1) ue();
                        while (n--) ue();
                    }
                }
                u(2);
                if (u(1)) { u(8); ue(); ue(); u(1); }
                sets = ue(); if (sets > 64) return 0;
                for (i = 0; i < sets; i++) {                                               // the reference picture sets, only to get past them
                    inter = i ? u(1) : 0;
                    if (inter) {
                        u(1); ue();
                        for (j = 0, n = 0; j <= counts[i - 1]; j++) { used = u(1); if (used || u(1)) n++; }
                        counts.push(n);
                    } else {
                        neg = ue(); pos = ue(); if (neg + pos > 32) return 0;
                        for (j = 0; j < neg + pos; j++) { ue(); u(1); }
                        counts.push(neg + pos);
                    }
                }
                if (u(1)) { n = ue(); for (i = 0; i < n && i < 33; i++) { u(bits); u(1); } }
                u(2);
                if (!u(1)) return 0;                                                       // no display notes
                if (u(1) && u(8) === 255) u(32);
                if (u(1)) u(1);
                if (!u(1)) return 0;
                u(4);
                if (!u(1)) return 0;
                u(8); w = u(8);
                return w;
            } catch (e) { return 0; }
        }
        function payload(p) { var o = 4; if (p[3] & 0x20) o += 1 + p[4]; return (p[3] & 0x10) && o < TS ? o : -1; }
        /* how many speakers the sound is made for (5.1, 7.1), read from the first sound header of a run; '' when stereo or not found */
        function speakers(list, type) {
            var es = [], i, p, o, k, b, n, bit, m, lfe;
            for (i = 0; i < list.length && es.length < 600; i++) {
                p = list[i]; o = payload(p); if (o < 0) continue;
                if (i === 0 && p[o] === 0 && p[o + 1] === 0 && p[o + 2] === 1) o += 9 + p[o + 8];
                for (k = o; k < TS; k++) es.push(p[k]);
            }
            for (k = 0; k + 8 < es.length; k++) {
                if (type === 0x0f && es[k] === 0xff && (es[k + 1] & 0xf6) === 0xf0) {
                    n = ((es[k + 2] & 1) << 2) | (es[k + 3] >> 6);
                    return n === 6 ? '5.1' : n === 7 ? '7.1' : '';
                }
                if ((type === 0x81 || type === 0x87) && es[k] === 0x0b && es[k + 1] === 0x77) {
                    b = es[k + 5] >> 3;                                   // bsid: up to 10 is AC-3, above it E-AC-3
                    if (b <= 10) {
                        m = es[k + 6] >> 5; bit = 3;
                        if ((m & 1) && m !== 1) bit += 2;
                        if (m & 4) bit += 2;
                        if (m === 2) bit += 2;
                        lfe = (((es[k + 6] << 8) | es[k + 7]) >> (15 - bit)) & 1;
                    } else { m = (es[k + 4] >> 1) & 7; lfe = es[k + 4] & 1; }
                    n = [2, 1, 2, 3, 3, 4, 4, 5][m] + lfe;
                    return n === 6 ? '5.1' : n === 8 ? '7.1' : '';
                }
            }
            return '';
        }
        /* a stream's kind in the table; DVB lists Dolby sound as private data (6) with a descriptor that names it */
        function dolby(p, k) {
            var i = k + 5, end = i + (((p[k + 3] & 15) << 8) | p[k + 4]);
            if (p[k] !== 0x06) return p[k];
            for (; i + 2 <= end && i + 2 <= TS; i += 2 + p[i + 1]) { if (p[i] === 0x6a) return 0x81; if (p[i] === 0x7a) return 0x87; }
            return p[k];
        }
        function send(list, isVideo, key, table) {
            var d = new Uint8Array(list.length * TS), i, pid;
            for (i = 0; i < list.length; i++) {
                d.set(list[i], i * TS);
                pid = ((d[i * TS + 1] & 0x1f) << 8) | d[i * TS + 2];
                if (d[i * TS + 3] & 0x10) cc[pid] = ((cc[pid] === undefined ? 15 : cc[pid]) + 1) & 15;      // counters run on across the join
                d[i * TS + 3] = (d[i * TS + 3] & 0xf0) | (cc[pid] || 0);
            }
            out(d, media, isVideo, key, table);
        }
        function finish(pid) {
            var s = pids[pid], list = s.pes; s.pes = null;
            if (!list) return;
            var p = list[0], o = payload(p), t = null, d, isVideo;
            if (o >= 0 && o + 14 <= TS && p[o] === 0 && p[o + 1] === 0 && p[o + 2] === 1 && (p[o + 7] & 0x80)) {
                t = stamp(p, (p[o + 7] & 0x40) && o + 19 <= TS ? o + 14 : o + 9);          // the decode time if there is one: it only goes up
                var sid = p[o + 3];
                if (vPid < 0 && sid >= 0xe0 && sid <= 0xef) vPid = pid;
            }
            isVideo = pid === vPid;
            if (!surround && (s.type === 0x0f || s.type === 0x81 || s.type === 0x87)) surround = speakers(list, s.type);
            if (isVideo && s.type === 0x1b && !idr) { pictures++; if (firstSlice(list) === 5) idr = true; }
            // looked for on the first pictures, then at start pictures now and then (a channel can switch)
            if (isVideo && s.type === 0x24 && (hdrTries++ < 300 || (!!(p[3] & 0x20) && p[4] > 0 && !!(p[5] & 0x40)))) { var h = hdrOf(list); if (h !== null) { hdr = h; hdrTries = 300; } }
            if (t !== null && s.last !== null) {
                d = diff(t, s.last);
                if (s.rejoin && d <= 0.0001 && d > -180) { dropped++; return; }              // seen before
            }
            if (s.rejoin && t === null && s.last !== null) return;
            s.rejoin = false;
            if (t !== null) s.last = t;
            if (isVideo && t !== null) { if (vLast !== null) { d = diff(t, vLast); if (d > 0 && d < 120) media += d; } vLast = t; }
            // can a player start at this picture? the stream's own mark (random access), or a full start picture
            send(list, isVideo, isVideo && ((!!(p[3] & 0x20) && p[4] > 0 && !!(p[5] & 0x40)) || (s.type === 0x1b && firstSlice(list) === 5)));
        }
        /* the same table with one sound track: the others are left out of the list, so the player never sees them */
        function only(p, s, first, entries) {
            var q = new Uint8Array(TS).fill(0xff), k = first, i, len, c;
            q.set(p.subarray(0, first), 0);
            for (i = 0; i < entries.length; i++) {
                if (entries[i].sound >= 0 && entries[i].sound !== want) continue;
                q.set(p.subarray(entries[i].at, entries[i].at + entries[i].size), k); k += entries[i].size;
            }
            len = k + 4 - (s + 3);
            q[s + 1] = (p[s + 1] & 0xf0) | (len >> 8); q[s + 2] = len & 255;
            c = crc32(q, s, k);
            q[k] = c >>> 24; q[k + 1] = (c >>> 16) & 255; q[k + 2] = (c >>> 8) & 255; q[k + 3] = c & 255;
            return q;
        }
        function packet(p) {
            var pid = ((p[1] & 0x1f) << 8) | p[2], pusi = p[1] & 0x40, o = payload(p), s, e, end, k;
            if (pid === 0) {
                if (pusi && o >= 0) { s = o + 1 + p[o]; if (p[s] === 0 && s + 12 <= TS) { end = s + 3 + (((p[s + 1] & 15) << 8) | p[s + 2]) - 4; for (k = s + 8; k + 4 <= end && k + 4 <= TS; k += 4) if ((p[k] << 8 | p[k + 1]) !== 0) { pmtPid = ((p[k + 2] & 31) << 8) | p[k + 3]; break; } } }
                send([p], false, false, 'pat'); return;
            }
            if (pid === pmtPid) {
                if (pusi && o >= 0) {
                    s = o + 1 + p[o];
                    if (p[s] === 2) {
                        end = s + 3 + (((p[s + 1] & 15) << 8) | p[s + 2]) - 4;
                        k = s + 12 + (((p[s + 10] & 15) << 8) | p[s + 11]);
                        var found = [], entries = [], first = k;
                        while (k + 5 <= end && k + 5 <= TS) {
                            var type = dolby(p, k), size = 5 + (((p[k + 3] & 15) << 8) | p[k + 4]), sound = !!AUDIO[type], lang = '', i;
                            for (i = k + 5; i + 5 <= k + size && i + 5 <= TS; i += 2 + p[i + 1]) if (p[i] === 0x0a) { lang = String.fromCharCode(p[i + 2], p[i + 3], p[i + 4]); break; }
                            if (sound) found.push({ lang: lang.toLowerCase(), kind: AUDIO[type] });
                            entries.push({ at: k, size: size, sound: sound ? found.length - 1 : -1 }); k += size;
                        }
                        if (found.length) tracks = found;
                        k = first;
                        while (k + 5 <= end && k + 5 <= TS) { e = ((p[k + 1] & 31) << 8) | p[k + 2]; if (!pids[e]) { pids[e] = { pes: null, last: null, rejoin: false, type: dolby(p, k) }; types.push(pids[e].type); } k += 5 + (((p[k + 3] & 15) << 8) | p[k + 4]); }
                    }
                }
                if (want >= 0 && pusi && o >= 0 && p[s] === 2 && found.length > 1 && want < found.length && end + 4 <= TS) p = only(p, s, first, entries);
                send([p], false, false, 'pmt'); return;
            }
            s = pids[pid];
            if (!s) return;                                                                   // other tables and padding
            if (pusi) finish(pid);
            if (pusi) s.pes = [p.slice()];
            else if (s.pes) s.pes.push(p.slice());
        }
        this.feed = function (chunk) {
            var b, i = 0, n;
            if (carry.length) { b = new Uint8Array(carry.length + chunk.length); b.set(carry, 0); b.set(chunk, carry.length); } else b = chunk;
            n = b.length;
            while (i + TS <= n) {
                if (b[i] !== 0x47 || (i + TS < n && b[i + TS] !== 0x47)) { i++; continue; }
                packet(b.subarray(i, i + TS)); i += TS;
            }
            carry = b.slice(i);
        };
        this.rejoin = function () { var k; carry = new Uint8Array(0); for (k in pids) { pids[k].pes = null; pids[k].rejoin = true; } };
        this.media = function () { return media; };
        this.encoding = function () {
            var v = '', a = [], i;
            for (i = 0; i < types.length; i++) {
                if (VIDEO[types[i]] && !v) v = VIDEO[types[i]] + (types[i] === 0x1b ? idr ? ', full start pictures' : pictures > 250 ? ', refresh points only' : '' : '');
                else if (AUDIO[types[i]] && a.indexOf(AUDIO[types[i]]) < 0) a.push(AUDIO[types[i]]);
            }
            return v || a.length ? (v || 'video type not listed') + ' / ' + (a.join(', ') || 'audio type not listed') + (surround ? ' ' + surround : '') : '';
        };
        this.hdr = function () { return hdr; };
        this.audio = function () { return tracks; };
        this.dropped = function () { return dropped; };
    }

    /* reads the stream (reconnecting by itself) and queues the joined result */
    function LiveBuf(url, o) {
        o = o || {};
        var self = this, maxBytes = o.maxBytes || 100e6, q = [], qBytes = 0, released = 0, total = 0, rate = [], seen = [], ctl = null, wd = null,
            stopped = false, lastData = 0, connects = 0;
        var splicer = new Splicer(function (d, media) {
            q.push({ d: d, at: media }); qBytes += d.length;
            while (qBytes > maxBytes && q.length > 1) qBytes -= q.shift().d.length;
        }, o.audio);
        async function run() {
            var backoff = 200, r, rd, x, got;
            while (!stopped) {
                got = 0;
                try {
                    ctl = new AbortController(); lastData = Date.now();
                    r = await fetch(url, { signal: ctl.signal });
                    if (!r.ok) throw new Error('http ' + r.status);
                    connects++;
                    rd = r.body.getReader();
                    for (;;) {
                        x = await rd.read();
                        if (x.done) break;
                        lastData = Date.now(); got += x.value.length; total += x.value.length;
                        rate.push([lastData, x.value.length]); while (rate.length && lastData - rate[0][0] > 5000) rate.shift();
                        if (stopped) break;
                        splicer.feed(x.value);
                        if (!seen.length || lastData - seen[seen.length - 1][0] > 1000) { seen.push([lastData, splicer.media(), total]); while (seen.length > 40) seen.shift(); }
                    }
                } catch (e) { /* closed or failed: open again */ }
                if (stopped) break;
                splicer.rejoin();
                backoff = got > 100000 ? 200 : Math.min(4000, backoff * 2);
                await new Promise(function (ok) { setTimeout(ok, backoff); });
            }
        }
        this.start = function () {
            stopped = false; run();
            wd = setInterval(function () { if (!stopped && ctl && Date.now() - lastData > 8000) { lastData = Date.now(); try { ctl.abort(); } catch (e) { /* gone */ } } }, 1000);
        };
        this.stop = function () { stopped = true; clearInterval(wd); try { if (ctl) ctl.abort(); } catch (e) { /* gone */ } q = []; qBytes = 0; };
        this.queued = function () { return Math.max(0, splicer.media() - released); };               // seconds held, not yet handed on
        this.released = function () { return released; };
        this.take = function (upTo, limit) {
            var parts = [], n = 0, i, d, x;
            while (q.length && q[0].at <= upTo && n < (limit || 2e6)) { x = q.shift(); parts.push(x.d); n += x.d.length; qBytes -= x.d.length; released = Math.max(released, x.at); }
            if (!n) return null;
            d = new Uint8Array(n); for (i = 0, n = 0; i < parts.length; i++) { d.set(parts[i], n); n += parts[i].length; }
            return d;
        };
        this.stats = function () {
            var now = Date.now(), b = 0, i, a = seen[0], z = seen[seen.length - 1];
            for (i = 0; i < rate.length; i++) if (now - rate[i][0] < 5000) b += rate[i][1];
            return { encoding: splicer.encoding(), hdr: splicer.hdr(), audio: splicer.audio(), mbps: b * 8 / 5 / 1e6, reconnects: Math.max(0, connects - 1), dropped: splicer.dropped(), bytes: total,
                bitrate: a && z && z[1] > a[1] + 3 ? (z[2] - a[2]) * 8 / (z[1] - a[1]) / 1e6 : 0 };
        };
        this.bitrate = function () { return self.stats().bitrate; };
    }

    /* the loader mpegts.js reads from: the queue, kept `ahead` seconds in front of the picture so the TV's buffer stays small */
    function loaderFor(mpegts, buf, video, ahead) {
        return class QueueLoader extends mpegts.BaseLoader {
            constructor() { super('ht-queue'); this._needStash = false; this._t = null; this._sent = 0; }
            open() {
                this._status = 2;                                        // buffering
                var self = this;
                this._t = setInterval(function () {
                    var d = buf.take((video.currentTime || 0) + ahead);
                    if (!d || !self._onDataArrival) return;
                    var at = self._sent; self._sent += d.length;
                    self._onDataArrival(d.buffer, at, self._sent);
                }, 100);
            }
            abort() { clearInterval(this._t); this._t = null; this._status = 4; }
            destroy() { this.abort(); super.destroy(); }
        };
    }

    var api = { Splicer: Splicer, LiveBuf: LiveBuf, loaderFor: loaderFor };
    root.HTLive = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
