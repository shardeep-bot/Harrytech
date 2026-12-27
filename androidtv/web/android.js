/* Android TV: the page's <video> element is made to speak to the Android player under the page (HTNative), so app.js
   works as it does on the LG TV. Loaded before app.js, only in the Android build. */
(function () {
    'use strict';
    var N = window.HTNative;
    if (!N) return;
    var video = document.getElementById('video'), player = document.getElementById('player');
    var src = '', s = {}, opened = false;
    function reset() { s = { time: 0, duration: 0, paused: false, ready: 0, ahead: 0, width: 0, height: 0, frames: 0, dropped: 0 }; }
    reset();
    function def(name, get, set) { Object.defineProperty(video, name, { configurable: true, get: get, set: set || function () {} }); }
    function fire(name) { video.dispatchEvent(new Event(name)); }
    function setting(name, otherwise) { try { var o = JSON.parse(localStorage.getItem('ht.opts')); return o && o[name] !== undefined ? o[name] : otherwise; } catch (e) { return otherwise; } }

    def('src', function () { return src; }, function (v) { src = String(v || ''); });
    video.removeAttribute = function (name) { if (name === 'src') src = ''; else Element.prototype.removeAttribute.call(video, name); };
    video.load = function () {
        reset(); video.playbackRate = 1;
        if (opened) { N.close(); opened = false; }
        if (!src) return;
        opened = true;
        N.open(src, /\/live\/|\.ts(\?|$)/i.test(src) && setting('buf', 30) > 0);
    };
    /* the preview's player carries on as the full-screen one */
    video.adopt = function (url) { src = String(url); reset(); s.ready = 4; opened = true; };
    /* and the other way: the full-screen player carries on as the preview */
    video.disown = function () { opened = false; src = ''; reset(); };
    video.play = function () { s.paused = false; N.play(true); return Promise.resolve(); };
    video.pause = function () { if (!opened) return; s.paused = true; N.play(false); };
    def('currentTime', function () { return s.time; }, function (v) { s.time = Number(v) || 0; N.seek(s.time); });
    def('duration', function () { return s.duration || NaN; });
    def('paused', function () { return s.paused; });
    def('readyState', function () { return s.ready; });
    def('videoWidth', function () { return s.width; });
    def('soundOnly', function () { return !!s.soundOnly; });                 // the stream itself carries no picture
    def('why', function () { return s.why || ''; });                         // why nothing plays, or why the sound was left out
    def('lostPicture', function () { return s.lostPicture || ''; });         // the picture's format, when this device cannot show it
    def('videoHeight', function () { return s.height; });
    def('buffered', function () {
        var has = s.ready > 0 || s.ahead > 0;
        return { length: has ? 1 : 0, start: function () { return s.time; }, end: function () { return s.time + s.ahead; } };
    });
    var rate = 1;
    def('playbackRate', function () { return rate; }, function (v) { v = Number(v) || 1; if (v !== rate) { rate = v; N.rate(v); } });
    video.getVideoPlaybackQuality = function () { return { totalVideoFrames: s.frames, droppedVideoFrames: s.dropped }; };

    var VIDEO = { 'video/avc': 'H.264', 'video/hevc': 'H.265 (HEVC)', 'video/mpeg2': 'MPEG-2', 'video/av01': 'AV1', 'video/x-vnd.on2.vp9': 'VP9', 'video/dolby-vision': 'Dolby Vision' };
    var AUDIO = { 'audio/mp4a-latm': 'mp4a.40.2', 'audio/ac3': 'ac-3', 'audio/eac3': 'ec-3', 'audio/eac3-joc': 'ec-3', 'audio/true-hd': 'truehd', 'audio/mpeg': 'mp3', 'audio/mpeg-L2': 'mp2' };
    var net = { at: 0, bytes: 0, mbps: 0 };

    window.HTAndroid = {
        tileState: function (i, what) { if (window.HTTiles) window.HTTiles.state(i, what); },
        tileTime: function (i, at) { if (window.HTTiles) window.HTTiles.time(i, at); },
        tileFormat: function (i, w, h, type, channels, transfer) { if (window.HTTiles) window.HTTiles.format(i, w, h, type, channels, transfer); },
        tileLost: function (i, sound, picture) { if (window.HTTiles) window.HTTiles.lost(i, sound, picture); },
        exit: function () { if (opened) { N.close(); opened = false; } N.exit(); },
        on: function (name, state) {
            if (!opened) { if (window.HTPreviewState) window.HTPreviewState(name, state); return; }   // the preview's player, or a late word from a closed stream
            for (var k in state) s[k] = state[k];
            if (s.bytes !== undefined) {
                var now = Date.now();
                if (!net.at || s.bytes < net.bytes) net = { at: now, bytes: s.bytes, mbps: 0 };
                else if (now - net.at >= 3000) net = { at: now, bytes: s.bytes, mbps: (s.bytes - net.bytes) * 8 / (now - net.at) / 1000 };
            }
            fire(name);
        },
        /* for the statistics */
        mediaInfo: function () {
            if (!s.videoType && !s.audioType) return null;
            var vc = s.videoType === 'video/dolby-vision' ? 'dvhe' : s.videoCodec || '';
            return { videoCodec: vc, videoRange: s.range || '', audioCodec: AUDIO[s.audioType] || s.audioType || '', audioChannelCount: s.channels || 0 };
        },
        encoding: function () {
            if (!s.videoType && !s.audioType) return 'reading...';
            return (VIDEO[s.videoType] || s.videoType || '?') + ' / ' + (AUDIO[s.audioType] || s.audioType || '?');
        },
        network: function () {
            if (s.bytes === undefined) return 'loading ' + Math.round(s.ahead) + ' s ahead';
            return (net.mbps ? net.mbps.toFixed(1) + ' Mbps coming in' : 'measuring...') + (s.joins ? ', joined ' + s.joins + 'x' : '');
        },
        key: function (code) {
            if (code === -1) { if (opened) { if (s.paused) video.play(); else video.pause(); } return; }
            var e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
            Object.defineProperty(e, 'keyCode', { get: function () { return code; } });
            var to = document.activeElement || document.body;
            to.dispatchEvent(e);
        },
        leave: function () { if (window.HTLeave) window.HTLeave(); else if (!player.classList.contains('hidden')) this.key(413); }
    };
    /* Back on the first screen leaves the app */
    window.webOS = { platformBack: function () { N.exit(); } };

    /* while something plays, the page is see-through so the picture underneath shows */
    var css = document.createElement('style');
    css.textContent = 'html.playing, html.playing body, html.playing #player, html.playing #video { background: transparent !important; }'
        + 'html.playing #app { visibility: hidden; } #video { opacity: 0; }'
        // Multiview: Android's players lie under the page, so the page is see-through where the pictures are
        + 'html.mv, html.mv body, html.mv .mtile, html.mv .mtile.f.focus { background: transparent !important; } html.mv #main { animation: none; }'
        + 'html.mvfull #app > *:not(#main), html.mvfull #main > *:not(.mgrid) { visibility: hidden; } html.mvfull .mtile:not(.full) { visibility: hidden; }';
    document.head.appendChild(css);
    new MutationObserver(function () { document.documentElement.classList.toggle('playing', !player.classList.contains('hidden')); })
        .observe(player, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(function () { N.fit(/scale/.test(video.style.transform) ? 'zoom' : video.style.objectFit || 'contain'); })
        .observe(video, { attributes: true, attributeFilter: ['style'] });
    function editing() { var a = document.activeElement; N.editing(!!a && a.tagName === 'INPUT'); }
    document.addEventListener('focusin', editing);
    document.addEventListener('focusout', function () { setTimeout(editing, 0); });
}());
