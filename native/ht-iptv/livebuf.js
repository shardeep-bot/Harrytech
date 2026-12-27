'use strict';
/*
 * livebuf.js - the few seconds of live TV held for HT IPTV Pro (the app asks for it when it plays a channel).
 * Splicer (the TV app's, webos/ht_iptv_relay/livebuf.js): MPEG-TS in, MPEG-TS out, whole PES packets only; after a new
 * connection, what was already passed on is left out. createCushion holds the result and hands it to the player at the
 * stream's own pace, LEAD seconds ahead, so a dropped connection can be opened again while the picture goes on.
 *
 * Node 8.
 */
    var TS = 188, WRAP = 8589934592, HZ = 90000;

    function stamp(p, o) { return (p[o] & 0x0e) * 536870912 + p[o + 1] * 4194304 + (p[o + 2] & 0xfe) * 16384 + p[o + 3] * 128 + (p[o + 4] >> 1); }
    function diff(a, b) { var d = (a - b) % WRAP; if (d > WRAP / 2) d -= WRAP; if (d < -WRAP / 2) d += WRAP; return d / HZ; }

    /* MPEG-2 check sum of a table */
    function crc32(p, from, to) { var c = 0xffffffff, i, j; for (i = from; i < to; i++) { c ^= p[i] << 24; for (j = 0; j < 8; j++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1; } return c >>> 0; }

    /* want: which of several sound tracks to leave in the stream's list (0, 1, ...); without it the list is passed on as it is */
    function Splicer(out, want) {
        var tracks = [], wanted = want === null || want === undefined ? -1 : want;
        var carry = new Uint8Array(0), pmtPid = -1, pids = {}, cc = {}, vPid = -1, media = 0, vLast = null, dropped = 0, types = [], idr = false, pictures = 0;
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

        function payload(p) { var o = 4; if (p[3] & 0x20) o += 1 + p[4]; return (p[3] & 0x10) && o < TS ? o : -1; }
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
            if (isVideo && s.type === 0x1b && !idr) { pictures++; if (firstSlice(list) === 5) idr = true; }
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
                if (entries[i].sound >= 0 && entries[i].sound !== wanted) continue;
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
                        while (k + 5 <= end && k + 5 <= TS) { e = ((p[k + 1] & 31) << 8) | p[k + 2]; if (!pids[e]) { pids[e] = { skip: false, pes: null, last: null, rejoin: false, type: dolby(p, k) }; types.push(pids[e].type); } k += 5 + (((p[k + 3] & 15) << 8) | p[k + 4]); }
                    }
                }
                // the car's player also takes sound it finds outside the list: the other tracks are not passed on at all
                if (wanted >= 0 && pusi && o >= 0 && p[s] === 2 && found.length > 1 && wanted < found.length) entries.forEach(function (x) { var y = pids[((p[x.at + 1] & 31) << 8) | p[x.at + 2]]; if (y) y.skip = x.sound >= 0 && x.sound !== wanted; });
                if (wanted >= 0 && pusi && o >= 0 && p[s] === 2 && found.length > 1 && wanted < found.length && end + 4 <= TS) p = only(p, s, first, entries);
                send([p], false, false, 'pmt'); return;
            }
            s = pids[pid];
            if (!s || s.skip) return;                                                                   // other tables and padding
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
            return v || a.length ? (v || 'video type not listed') + ' / ' + (a.join(', ') || 'audio type not listed') : '';
        };
        this.tracks = function () { return tracks; };
        this.dropped = function () { return dropped; };
    }


const LEAD = 2;                 // seconds the player is given ahead (it queues 1.5 s before it starts)
const MAX_BYTES = 24e6;         // held at most: then the server is made to wait
const NO_TIME_MS = 8000;        // no picture time stamps to go by: the stream is passed on as it comes

/** o: { seconds, track (which sound track, null: as it comes), write(buf) -> bool (false: wait for drain), drain(fn), now() } */
function createCushion(o) {
    const now = o.now || Date.now;
    let q = [], bytes = 0, released = 0, running = false, base = 0, t0 = 0, waiting = false, firstAt = 0, raw = false, stopped = false;
    const splicer = new Splicer((d, media) => { q.push({ d: Buffer.from(d.buffer, d.byteOffset, d.length), at: media }); bytes += d.length; }, o.track);
    function pump() {
        if (stopped || waiting || !q.length) return;
        const t = now();
        if (!raw && splicer.media() === 0 && t - firstAt >= NO_TIME_MS) raw = true;
        if (!running) {
            // the start: the whole cushion first (a server that sends a backlog fills it at once)
            if (!raw && splicer.media() - released < o.seconds && t - firstAt < o.seconds * 1000 + 3000) return;
            running = true; base = released; t0 = t;
        }
        const upTo = raw ? Infinity : base + (t - t0) / 1000 + LEAD;
        const parts = [];
        let n = 0;
        while (q.length && q[0].at <= upTo && n < 1e6) { const x = q.shift(); parts.push(x.d); n += x.d.length; released = Math.max(released, x.at); }
        bytes -= n;
        // ran empty: the clock waits for the stream, so what comes next is not all sent at once
        if (!q.length) { base = released - LEAD; t0 = t; }
        if (n && !o.write(Buffer.concat(parts, n))) { waiting = true; o.drain(() => { waiting = false; }); }
    }
    const timer = setInterval(pump, 100);
    return {
        feed(d) {
            if (!firstAt) firstAt = now();
            if (raw) { q.push({ d, at: 0 }); bytes += d.length; } else splicer.feed(new Uint8Array(d.buffer, d.byteOffset, d.length));
        },
        rejoin() { splicer.rejoin(); },
        /** seconds held and not yet given to the player */
        held() { return Math.max(0, splicer.media() - released); },
        full() { return bytes >= MAX_BYTES; },
        dropped() { return splicer.dropped(); },
        /** the channel's sound tracks: [{ lang, kind }] */
        tracks() { return splicer.tracks(); },
        pump,
        stop() { stopped = true; clearInterval(timer); q = []; bytes = 0; },
    };
}

module.exports = { Splicer, createCushion };
