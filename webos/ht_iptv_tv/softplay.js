'use strict';
/*
 * The second picture of Multiview (LG). The TV's own player runs one video only, so this one does the work in the app:
 * it reads the channel's transport stream, takes the H.264 pictures and the AAC sound out of it, decodes the pictures
 * on the processor (WebCodecs, software) onto a canvas and plays the sound through Web Audio. Meant for SD and HD (720p).
 *
 *   const p = SoftPlay({ url, canvas, audio, muted, onPlaying(), onSound(ok), onFail(why) });
 *   p.mute(true|false); p.shown(); p.stop();
 * why: 'net' (could not read), 'codec' (not H.264), 'nokey' (no full picture to start on), 'big' (more than 720p)
 */
(function () {
    /* transport stream -> onVideo(bytes, time in us), onAudio(bytes, time in us); type() is the video's stream type */
    function demux(onVideo, onAudio) {
        let pmt = -1, vPid = -1, aPid = -1, vType = 0, aType = 0, rest = new Uint8Array(0);
        const v = { parts: [], t: null }, a = { parts: [], t: null };
        function flush(s, out) {
            if (!s.parts.length) return;
            let n = 0; s.parts.forEach((p) => { n += p.length; });
            const d = new Uint8Array(n); let o = 0; s.parts.forEach((p) => { d.set(p, o); o += p.length; }); s.parts = [];
            if (s.t !== null) out(d, s.t);
        }
        return {
            type: () => vType, soundType: () => aType,
            push(chunk) {
                const b = new Uint8Array(rest.length + chunk.length); b.set(rest); b.set(chunk, rest.length); let i = 0;
                while (i + 188 <= b.length) {
                    if (b[i] !== 0x47) { i++; continue; }
                    const start = b[i + 1] & 0x40, pid = ((b[i + 1] & 31) << 8) | b[i + 2], af = (b[i + 3] >> 4) & 3, end = i + 188; let p = i + 4; i = end;
                    if (af & 2) p += 1 + b[p];
                    if (!(af & 1) || p >= end) continue;
                    if (pid === 0 && start) {
                        p += 1 + b[p];
                        for (let q = p + 8; q + 4 <= end - 4; q += 4) if ((b[q] << 8) | b[q + 1]) { pmt = ((b[q + 2] & 31) << 8) | b[q + 3]; break; }
                    } else if (pid === pmt && start && vPid < 0) {
                        p += 1 + b[p];
                        const stop = Math.min(end, p + 3 + (((b[p + 1] & 15) << 8) | b[p + 2]) - 4);
                        for (let q = p + 12 + (((b[p + 10] & 15) << 8) | b[p + 11]); q + 5 <= stop; q += 5 + (((b[q + 3] & 15) << 8) | b[q + 4])) {
                            const t = b[q], e = ((b[q + 1] & 31) << 8) | b[q + 2];
                            if (vPid < 0 && (t === 0x1b || t === 0x24 || t === 0x02)) { vPid = e; vType = t; }
                            if (aType !== 0x0f && (t === 0x0f || t === 0x03 || t === 0x04 || t === 0x06 || t === 0x81)) { aPid = e; aType = t; }
                        }
                    } else if (pid === vPid || pid === aPid) {
                        const s = pid === vPid ? v : a;
                        if (start) {
                            flush(s, pid === vPid ? onVideo : onAudio);
                            if (!(b[p] === 0 && b[p + 1] === 0 && b[p + 2] === 1)) continue;
                            s.t = (b[p + 7] & 0x80) ? Math.round((((b[p + 9] >> 1) & 7) * 1073741824 + (b[p + 10] << 22) + ((b[p + 11] >> 1) << 15) + (b[p + 12] << 7) + (b[p + 13] >> 1)) / 0.09) : null;
                            p += 9 + b[p + 8];
                        }
                        if (p < end) s.parts.push(b.slice(p, end));
                    }
                }
                rest = b.slice(i);
            }
        };
    }
    const nals = (d) => { const out = []; for (let i = 0; i + 3 < d.length; i++) if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1) { out.push({ t: d[i + 3] & 31, at: i + 3 }); i += 2; } return out; };
    const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

    window.SoftPlay = function (o) {
        const g = o.canvas.getContext('2d'), ctl = new AbortController();
        let over = false, video = [], sound = [], frames = [], dec = null, adec = null, codec = '', anchor = null, shown = 0, waited = 0, gain = null, soundOk = null, timer = null, aConf = '', stamps = [], next = 0;
        const stop = () => {
            if (over) return; over = true; clearInterval(timer); ctl.abort();
            frames.forEach((f) => f.close()); frames = []; video = []; sound = [];
            try { if (dec) dec.close(); } catch (e) { /* closed */ }
            try { if (adec) adec.close(); } catch (e) { /* closed */ }
            try { if (gain) gain.disconnect(); } catch (e) { /* gone */ }
        };
        const fail = (why) => { if (over) return; stop(); o.onFail(why); };
        const told = (ok) => { if (soundOk !== ok) { soundOk = ok; if (o.onSound) o.onSound(ok); } };
        if (o.audio) { gain = o.audio.createGain(); gain.gain.value = o.muted ? 0 : 1; gain.connect(o.audio.destination); }

        function newDecoder() {
            dec = new window.VideoDecoder({
                output: (f) => {
                    if (over) { f.close(); return; }
                    if (f.displayHeight > 720) { f.close(); fail('big'); return; }
                    frames.push(f);
                },
                error: () => { frames.forEach((f) => f.close()); frames = []; dec = null; anchor = null; video = []; }   // starts again at the next full picture
            });
            dec.configure({ codec: codec, hardwareAcceleration: 'prefer-software' });
        }
        function onVideo(d, t) {
            const n = nals(d), key = n.some((x) => x.t === 5);
            if (!video.length && !dec) {                               // the decoder must begin on a full picture with its settings
                const sps = n.find((x) => x.t === 7);
                if (!key || !sps) { if (++waited > 400) fail('nokey'); return; }
                codec = 'avc1.' + [1, 2, 3].map((k) => d[sps.at + k].toString(16).padStart(2, '0')).join('');
                waited = 0;
            }
            video.push({ d: d, t: t, key: key });
        }
        function onAudio(d, t) { if (demuxer.soundType() === 0x0f) { sound.push({ d: d, t: t }); if (sound.length > 800) sound.shift(); } }
        let demuxer = demux(onVideo, onAudio);

        function playSound(a) {
            if (over || !o.audio) { a.close(); return; }
            const buf = o.audio.createBuffer(a.numberOfChannels, a.numberOfFrames, a.sampleRate);
            for (let c = 0; c < a.numberOfChannels; c++) a.copyTo(buf.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
            /* the time is the one that went in: the decoder's own stamps count on from its first frame, so after any gap in
               the stream they lag behind (11 s seen on an LG G5) and every sound would be thrown away as too late */
            const t = stamps.length ? stamps.shift() : a.timestamp; a.close();
            if (!anchor) return;
            const now = o.audio.currentTime;
            let when = now + (anchor.at + (t - anchor.t) / 1000 - performance.now()) / 1000;
            /* join each piece to the one before: the two clocks read unevenly, and placing every piece by the time alone
               leaves tiny gaps and overlaps that crackle. Only a real jump (over 0.15 s) starts afresh */
            if (next > now && Math.abs(when - next) < 0.15) when = next;
            if (when < now - 0.05) return;
            when = Math.max(now, when); next = when + buf.duration;
            const s = o.audio.createBufferSource(); s.buffer = buf; s.connect(gain); s.start(when);
        }
        /* one PES holds several ADTS frames */
        function feedSound(x) {
            const d = x.d; let i = 0, n = 0;
            while (i + 7 < d.length && d[i] === 0xff && (d[i + 1] & 0xf0) === 0xf0) {
                const len = ((d[i + 3] & 3) << 11) | (d[i + 4] << 3) | (d[i + 5] >> 5), rate = RATES[(d[i + 2] >> 2) & 15], ch = ((d[i + 2] & 1) << 2) | (d[i + 3] >> 6), obj = (d[i + 2] >> 6) + 1;
                if (len < 7 || !rate || i + len > d.length) break;
                const conf = obj + ':' + rate + ':' + ch;
                if (!adec || aConf !== conf) {
                    try {
                        if (adec && adec.state !== 'closed') adec.close();
                        stamps = [];
                        adec = new window.AudioDecoder({ output: (a) => { told(true); playSound(a); }, error: () => { adec = null; told(false); } });
                        adec.configure({ codec: 'mp4a.40.' + obj, sampleRate: rate, numberOfChannels: ch || 2 }); aConf = conf;
                    } catch (e) { adec = null; told(false); return; }
                }
                const at = Math.round(x.t + n * 1024e6 / rate);
                try { adec.decode(new window.EncodedAudioChunk({ type: 'key', timestamp: at, data: d.subarray(i, i + len) })); stamps.push(at); } catch (e) { return; }
                if (stamps.length > 100) stamps.shift();
                i += len; n++;
            }
        }

        function tick() {
            if (over) return;
            const now = performance.now();
            if (!anchor) {                                                                 // collect a little first
                if (video.length < 2 && !frames.length) return;
                const have = video.length ? video[video.length - 1].t - video[0].t : 0;
                if (Math.abs(have) < 1500000) return;
                anchor = { t: video[0].t, at: now };
                if (demuxer.soundType() && demuxer.soundType() !== 0x0f) told(false);
            }
            const clock = anchor.t + (now - anchor.at) * 1000;
            /* fallen far behind, or the stream's time jumped: go on from a later full picture */
            if (video.length && (video[video.length - 1].t - clock > 12000000 || Math.abs(video[0].t - clock) > 8000000)) {
                let k = video.length - 1; while (k > 0 && !video[k].key) k--;
                if (video[k].key) { video = video.slice(k); try { dec.close(); } catch (e) { /* closed */ } dec = null; frames.forEach((f) => f.close()); frames = []; anchor = { t: video[0].t, at: now }; return; }
            }
            if (!dec) { while (video.length && !video[0].key) video.shift(); if (!video.length) return; try { newDecoder(); } catch (e) { fail('codec'); return; } }
            while (video.length && dec.decodeQueueSize + frames.length < 8) {
                const u = video.shift();
                try { dec.decode(new window.EncodedVideoChunk({ type: u.key ? 'key' : 'delta', timestamp: u.t, data: u.d })); } catch (e) { try { dec.close(); } catch (x) { /* closed */ } dec = null; return; }
            }
            let f = null;
            while (frames.length && frames[0].timestamp <= clock) { if (f) f.close(); f = frames.shift(); }
            if (f) {
                if (o.canvas.width !== f.displayWidth) { o.canvas.width = f.displayWidth; o.canvas.height = f.displayHeight; }
                g.drawImage(f, 0, 0); f.close();
                if (!shown++ && o.onPlaying) o.onPlaying();
            } else if (!frames.length && !video.length) anchor = null;                     // ran dry: collect again
            while (sound.length && sound[0].t < clock + 800000) { const x = sound.shift(); if (x.t > clock - 200000) feedSound(x); }
        }

        /* read the channel, again each time the provider ends it */
        async function read() {
            let empty = 0;
            while (!over) {
                let got = 0;
                try {
                    const r = await fetch(o.url, { signal: ctl.signal });
                    if (!r.ok) throw new Error('refused');
                    const rd = r.body.getReader();
                    for (;;) {
                        let late = null;
                        const s = await Promise.race([rd.read(), new Promise((ok) => { late = setTimeout(() => ok({ done: true }), 10000); })]);
                        clearTimeout(late);
                        if (s.done || over) { rd.cancel().catch(() => {}); break; }
                        got += s.value.length; demuxer.push(s.value);
                        const t = demuxer.type(); if (t && t !== 0x1b) { fail('codec'); return; }
                        while (video.length > 2000) video.shift();
                        if (!dec && !video.length && got > 6e7) { fail('nokey'); return; }
                    }
                } catch (e) { if (over) return; }
                empty = got > 2e5 ? 0 : empty + 1;
                if (empty >= 3) { fail('net'); return; }
                await new Promise((ok) => setTimeout(ok, 1000));
                demuxer = demux(onVideo, onAudio);
            }
        }
        timer = setInterval(tick, 8);
        read();
        return { stop: stop, shown: () => shown, mute: (m) => { if (gain) gain.gain.value = m ? 0 : 1; } };
    };
})();
