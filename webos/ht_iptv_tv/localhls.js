'use strict';
/*
 * Live TV with a cushion, for providers that only give the plain MPEG-TS stream (no HLS list).
 * LocalLive reads the live stream, cuts it into pieces of about 3 seconds at picture boundaries (the audio of a piece
 * is finished inside it), keeps the last pieces in memory and serves them to hls.js as if they were an HLS list.
 * hls.js then does what it is good at: it plays a set number of seconds behind the live edge, buffers ahead, and joins
 * the pieces. If the connection drops, LocalLive opens it again by itself and marks the join, so the picture keeps
 * playing from the cushion meanwhile.
 *
 * LocalLive(url, { target: 3 (seconds per piece), keep: seconds of pieces kept, maxBytes })
 *   .start() .stop() .playlist() -> text, .take(seq) -> Uint8Array | null (and drops it), .seconds() -> cut so far,
 *   .stats() -> { mbps (last 5 s), bitrate (Mbps of the stream), pieces, reconnects, bytes }
 *   .onpiece = function () {}   (called for each new piece)
 */
(function (root) {
    var TS = 188;
    function LocalLive(url, o) {
        o = o || {};
        var self = this, target = o.target || 3, keep = o.keep || 40, maxBytes = o.maxBytes || 90e6;
        var ctl = null, stopped = false, carry = new Uint8Array(0), lastData = 0, wd = null, reconnects = 0, totalBytes = 0, discNext = false;
        var patPkt = null, pmtPid = -1, pmtPkts = [], vPid = -1, pes = {};
        var cur = null, prev = null, tail = {}, tailN = 0, seq = 0, segs = [], rate = [];
        this.onpiece = null;

        function newSeg(startPts) { return { chunks: [], bytes: 0, startPts: startPts, disc: discNext }; }
        function add(seg, buf, a, b) { if (b > a) { seg.chunks.push(buf.subarray(a, b)); seg.bytes += b - a; } }
        function addCopy(seg, p) { seg.chunks.push(new Uint8Array(p)); seg.bytes += p.length; }
        function publish(seg, dur) {
            var d = new Uint8Array(seg.bytes), n = 0, i;
            for (i = 0; i < seg.chunks.length; i++) { d.set(seg.chunks[i], n); n += seg.chunks[i].length; }
            segs.push({ seq: seq++, dur: dur, data: d, disc: seg.disc }); discNext = false;
            trim();
            if (self.onpiece) { try { self.onpiece(); } catch (e) { /* listener */ } }
        }
        function trim() {
            var tot = 0, bytes = 0, i;
            for (i = segs.length - 1; i >= 0; i--) { if (segs[i].data) { tot += segs[i].dur; bytes += segs[i].data.length; } if ((tot > keep || bytes > maxBytes) && i > 0) { segs.splice(0, i); break; } }
        }
        function closePrev(dur) { if (prev) { publish(prev, dur); prev = null; tail = {}; tailN = 0; } }
        function pts(p, off) {
            if (p[off] !== 0 || p[off + 1] !== 0 || p[off + 2] !== 1 || !(p[off + 7] & 0x80)) return -1;
            var o = off + 9;
            return (p[o] & 0x0e) * 536870912 + p[o + 1] * 4194304 + (p[o + 2] & 0xfe) * 16384 + p[o + 3] * 128 + (p[o + 4] >> 1);
        }
        function reset() { carry = new Uint8Array(0); cur = null; prev = null; tail = {}; tailN = 0; }

        function feed(chunk) {
            var buf, i = 0, n, runDest = null, runStart = 0, p, pid, pusi, afc, off, sid, t, dur, dest, k, rai, o2;
            if (carry.length) { buf = new Uint8Array(carry.length + chunk.length); buf.set(carry, 0); buf.set(chunk, carry.length); } else buf = chunk;
            n = buf.length;
            function flush(end) { if (runDest) add(runDest, buf, runStart, end); runDest = null; }
            while (i + TS <= n) {
                if (buf[i] !== 0x47 || (i + TS < n && buf[i + TS] !== 0x47)) { flush(i); i++; runStart = i; continue; }
                p = buf; pid = ((p[i + 1] & 0x1f) << 8) | p[i + 2]; pusi = p[i + 1] & 0x40; afc = (p[i + 3] >> 4) & 3;
                off = i + 4; if (afc & 2) off += 1 + p[i + 4];
                rai = (afc & 2) && p[i + 4] > 0 && (p[i + 5] & 0x40);
                if (pid === 0 && pusi && (afc & 1) && off < i + TS - 12) {                       // PAT: where the PMT is
                    o2 = off + 1 + p[off];
                    if (p[o2] === 0) {
                        t = o2 + 8 + (((p[o2 + 1] & 0x0f) << 8) | p[o2 + 2]) - 12;
                        for (k = o2 + 8; k <= t && k + 3 < i + TS; k += 4) { if (((p[k] << 8) | p[k + 1]) !== 0) { pmtPid = ((p[k + 2] & 0x1f) << 8) | p[k + 3]; break; } }
                        patPkt = new Uint8Array(p.subarray(i, i + TS));
                    }
                } else if (pid === pmtPid) {
                    if (pusi) pmtPkts = [new Uint8Array(p.subarray(i, i + TS))]; else if (pmtPkts.length && pmtPkts.length < 4) pmtPkts.push(new Uint8Array(p.subarray(i, i + TS)));
                }
                if (pusi && (afc & 1) && off + 8 < i + TS && p[off] === 0 && p[off + 1] === 0 && p[off + 2] === 1) {
                    sid = p[off + 3];
                    if (sid >= 0xe0 && sid <= 0xef) { if (vPid < 0) vPid = pid; } else if ((sid >= 0xc0 && sid <= 0xdf) || sid === 0xbd) pes[pid] = 1;
                }
                // a picture starts: maybe a cut here
                if (pid === vPid && pusi && (afc & 1)) {
                    t = pts(p, off);
                    if (t >= 0) {
                        if (!cur) {                                                              // the first picture: the stream begins here
                            flush(i); cur = newSeg(t); if (patPkt) addCopy(cur, patPkt); for (k = 0; k < pmtPkts.length; k++) addCopy(cur, pmtPkts[k]);
                        } else {
                            dur = ((t - cur.startPts) + 8589934592) % 8589934592 / 90000;
                            if (dur >= target && (rai || dur >= target + 3)) {
                                flush(i); closePrev(target);                                      // an unfinished older tail is let go
                                if (dur > 30) dur = target;
                                prev = cur; prev.dur = dur;
                                for (k in pes) { tail[k] = 1; tailN++; }
                                cur = newSeg(t); if (patPkt) addCopy(cur, patPkt); for (k = 0; k < pmtPkts.length; k++) addCopy(cur, pmtPkts[k]);
                            }
                        }
                    }
                }
                if (!cur) { i += TS; runStart = i; continue; }                                    // before the first picture: dropped
                // where does this packet go: the audio of the piece just closed is finished in it, up to the next audio start
                dest = cur;
                if (prev) {
                    if (tail[pid]) { if (pusi && pes[pid]) { delete tail[pid]; tailN--; } else dest = prev; }
                    if (tailN <= 0 || (prev.tailPk = (prev.tailPk || 0) + (dest === prev ? 1 : 0)) > 800) { flush(i); closePrev(prev.dur); dest = cur; }
                }
                if (dest !== runDest) { flush(i); runDest = dest; runStart = i; }
                i += TS;
            }
            flush(i);
            carry = i < n ? new Uint8Array(buf.subarray(i)) : new Uint8Array(0);
        }

        async function run() {
            var backoff = 500, r, rd, x, got;
            while (!stopped) {
                got = false;
                try {
                    ctl = new AbortController(); lastData = Date.now();
                    r = await fetch(url, { signal: ctl.signal });
                    if (!r.ok) throw new Error('http ' + r.status);
                    rd = r.body.getReader();
                    for (;;) {
                        x = await rd.read();
                        if (x.done) break;
                        lastData = Date.now(); got = true; totalBytes += x.value.length; rate.push([lastData, x.value.length]); if (rate.length > 600) rate.shift();
                        feed(x.value);
                        backoff = 500;
                    }
                } catch (e) { /* closed or failed: open again */ }
                if (stopped) break;
                reconnects++; discNext = true; reset();
                await new Promise(function (ok) { setTimeout(ok, backoff); });
                backoff = Math.min(5000, backoff * 2);
                void got;
            }
        }
        this.start = function () {
            stopped = false; run();
            wd = setInterval(function () { if (!stopped && ctl && Date.now() - lastData > 8000) { lastData = Date.now(); try { ctl.abort(); } catch (e) { /* gone */ } } }, 1000);
        };
        this.stop = function () { stopped = true; clearInterval(wd); try { if (ctl) ctl.abort(); } catch (e) { /* gone */ } segs = []; reset(); };
        this.seconds = function () { var s = 0, i; for (i = 0; i < segs.length; i++) s += segs[i].dur; return s; };
        this.pieces = function () { return segs.length; };
        this.playlist = function () {
            var l = segs, t = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:' + Math.ceil(target + 3) + '\n#EXT-X-MEDIA-SEQUENCE:' + (l.length ? l[0].seq : seq) + '\n', i;
            for (i = 0; i < l.length; i++) { if (l[i].disc) t += '#EXT-X-DISCONTINUITY\n'; t += '#EXTINF:' + l[i].dur.toFixed(3) + ',\nseg/' + l[i].seq + '.ts\n'; }
            return t;
        };
        this.take = function (n) {
            var i, s = null, d, newest = -1;
            for (i = 0; i < segs.length; i++) if (segs[i].seq === n) s = segs[i];
            if (!s || !s.data) return null;
            d = s.data; s.data = null; s.gone = true;
            for (i = 0; i < segs.length; i++) if (segs[i].gone && segs[i].seq > newest) newest = segs[i].seq;
            return d;
        };
        this.stats = function () {
            var now = Date.now(), b = 0, i, sec = 0, bytes = 0;
            for (i = rate.length - 1; i >= 0 && now - rate[i][0] < 5000; i--) b += rate[i][1];
            for (i = 0; i < segs.length; i++) { sec += segs[i].dur; bytes += (segs[i].data ? segs[i].data.length : 0); }
            return { mbps: b * 8 / 5 / 1e6, pieces: segs.length, reconnects: reconnects, bytes: totalBytes, seconds: sec, bitrate: this._bps || 0 };
        };
        this.bitrate = function () { var s = 0, b = 0, i; for (i = 0; i < segs.length; i++) { s += segs[i].dur; b += segs[i].sz || 0; } return s && b ? b * 8 / s / 1e6 : 0; };
        var _pub = publish; publish = function (seg, dur) { _pub(seg, dur); var l = segs[segs.length - 1]; if (l) l.sz = seg.bytes; };
    }
    /* the loader hls.js uses: the list and the pieces come from LocalLive, nothing goes to the network */
    function loaderFor(live) {
        return function Loader() {
            var stats = { aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 5e7, loading: { start: 0, first: 0, end: 0 }, parsing: { start: 0, end: 0 }, buffering: { start: 0, first: 0, end: 0 } };
            this.stats = stats; this.context = null;
            this.destroy = function () { /* nothing held */ };
            this.abort = function () { stats.aborted = true; };
            this.getCacheAge = function () { return null; };
            this.load = function (ctx, cfg, cb) {
                var now = (root.performance || Date).now(), m, d, body;
                if (root.console && root.__LLDBG) root.console.log('hls loader ' + ctx.type + ' ' + ctx.url); this.context = ctx; stats.loading.start = now; stats.loading.first = now;
                if (/\/seg\/(\d+)\.ts/.test(ctx.url)) {
                    m = /\/seg\/(\d+)\.ts/.exec(ctx.url); d = live.take(+m[1]);
                    if (!d) { stats.loading.end = now; setTimeout(function () { cb.onError({ code: 404, text: 'piece gone' }, ctx, null, stats); }, 0); return; }
                    stats.loaded = stats.total = d.length; stats.loading.end = now + 1; body = d.buffer;
                } else { body = live.playlist(); stats.loaded = stats.total = body.length; stats.loading.end = now + 1; }
                setTimeout(function () { if (!stats.aborted) cb.onSuccess({ url: ctx.url, data: body }, stats, ctx, null); }, 0);       // as a network answer would come: not inside the call
            };
        };
    }
    root.LocalLive = LocalLive; root.LocalLiveLoader = loaderFor;
    if (typeof module !== 'undefined' && module.exports) module.exports = { LocalLive: LocalLive, loaderFor: loaderFor };
})(typeof window !== 'undefined' ? window : globalThis);
