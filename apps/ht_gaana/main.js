'use strict';
/**
 * HT Gaana - your own Gaana account on the centre screen, as a jukebox. The background part (native/ht-gaana) runs
 * Gaana's own web player, signed in as you; this app is its screen and its buttons, brings the sound to the car's
 * speakers (lib/speakers.js) and takes the steering wheel's skip (lib/wheel.js).
 *
 * Pages: juke (posters; the knob or a finger flips them, a press plays), now (large cover, what comes next), home
 * (favourites, Gaana's playlists and albums), list (one of them), search, signin and view (Gaana's page itself, to
 * sign in). While driving: fewer posters, slower movement, no keyboard.
 *
 * Not made by or connected with Gaana. Node 8 only. Every callback goes through guard().
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const FS = require('./kit/fullscreen');
const G = require('./kit/gauges');
const record = require('./kit/record');
const fonts = require('./kit/fonts');
const pack = require('./kit/pack');
const svc = require('./svc');
const { icon } = require('./icons');
const { createPics } = require('./pics');
const { createSpeakers } = require('./speakers');
const WHEEL = require('./wheel');

const VERSION = '0.1.2', W = 1600, H = 520, GLOW = 370, VIEW = 372;
const C = { text: '#ffffff', dim: '#ffffffa8', faint: '#ffffff2e', accent: '#ffb36b', ink: '#33142b', side: '#121019', on: '#2b2536', key: '#1e1a28', bar: '#231427' };
const POSTER = [270, 384], SIDE = [190, 344];
const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + ('0' + t % 60).slice(-2); };
const rgb = (s) => [1, 3, 5].map((i) => parseInt(String(s).slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2)).join('');
const THEME = { accent: '#ffb36b', accent2: '#ffd2a3', sel: '#ffb36b', selText: '#ffffff', bar: '#ffb36b', hang: '#ffb36b', marker: '#ffb36b', stripes: ['#ffb36b'], glow: '#ffb36b40' };
const KEYS = ['1234567890'.split(''), 'QWERTYUIOP'.split(''), 'ASDFGHJKL'.split(''), 'ZXCVBNM'.split('')];

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const guard = (name, fn) => function () { try { return fn.apply(this, arguments); } catch (e) { log.error('error in ' + name + ': ' + (e && e.stack || e)); return undefined; } };
        try {
            let BOLD = 'bold', MED = 'label';
            try {
                const dirs = [path.join(__dirname, 'fonts'), path.join(__dirname, 'data', 'fonts')], src = pack.open(fs.existsSync(dirs[0] + '.pack') || fs.existsSync(dirs[0]) ? dirs[0] : dirs[1]);
                if (fonts.register('cl_bold', src.json('cl_bold.json'))) BOLD = 'cl_bold';
                if (fonts.register('cl_med', src.json('cl_med.json'))) MED = 'cl_med';
            } catch (e) { log.warn('fonts: ' + e.message); }
            const B = { font: BOLD, literal: true }, M = { font: MED, literal: true }, mid = (o) => Object.assign({ align: 'center' }, o), rgt = (o) => Object.assign({ align: 'right' }, o);
            const fit = (cv, s, size, w, o) => {
                s = String(s || ''); if (cv.textWidth(s, size, o) <= w) return s;
                let lo = 0, hi = s.length; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cv.textWidth(s.slice(0, m) + '...', size, o) <= w) lo = m; else hi = m - 1; }
                return s.slice(0, lo).replace(/\s+$/, '') + '...';
            };
            const two = (cv, s, size, w, o) => { const ws = String(s || '').split(' '); let a = '', i = 0; while (i < ws.length && cv.textWidth(a ? a + ' ' + ws[i] : ws[i], size, o) <= w) { a = a ? a + ' ' + ws[i] : ws[i]; i++; } return !a ? [fit(cv, s, size, w, o)] : i < ws.length ? [a, fit(cv, ws.slice(i).join(' '), size, w, o)] : [a]; };

            /* ---------- state ---------- */
            let st = null, err = null, errCode = null, page = 'juke', shownAt = 0, toast = null, busy = null;
            let favs = [], queue = [], qv = -1, cards = [], homeAt = 0, sheet = null;                // sheet: the list page { title, path, songs, busy, error }
            let sel = 0, pos = 0, touchedAt = 0, songs = [], listKey = '';                            // the jukebox: the songs, the one in the middle, where the flip is
            let opened = false, favAt = 0;
            const search = { text: '', asked: '', busy: false, songs: [], cards: [], path: '', error: null };
            const scroll = { home: 0, list: 0, queue: 0, results: 0 }, areas = [];
            const say = (t, ms) => { toast = { t: String(t), until: Date.now() + (ms || 3500) }; };
            const player = () => (st && st.player) || null;
            const at = () => { const p = player(); if (!p) return 0; return Math.min(p.sec || 1e9, p.at + (p.playing && !p.waiting ? (Date.now() - st.got) / 1000 : 0)); };
            const go = (p) => { if (page === 'view' && p !== 'view') svc.ask({ cmd: 'view-close' }).catch(() => {}); page = p; touchedAt = Date.now(); if (p === 'home') loadHome(); if (p === 'juke') sel = Math.max(0, st && st.now >= 0 ? st.now : sel); };
            const same = (a, b) => !!a && !!b && (a.path && b.path ? a.path === b.path : a.title === b.title);

            /* ---------- the car ---------- */
            let speed = null, speedAt = 0;
            const driving = () => speed !== null && Date.now() - speedAt < 20000 && speed > 5;
            const watch = (iface, h, o) => { try { if (ctx.signals && ctx.signals.watch) ctx.signals.watch(iface, '1', h, log, o).catch(() => {}); } catch (e) { log.warn('signals: ' + e.message); } };
            watch('de.bmw.infotainment.vehicle.Vehicle2', { statusCarSpeed2: guard('speed', (v) => { const k = v && v.speedVehicleCentreOfGravity; if (typeof k === 'number' && k !== 65535) { speed = k * 0.015625; speedAt = Date.now(); } }) }, { pollMs: 3000 });
            const wheelH = {}; wheelH[WHEEL.FIELD] = guard('wheel', WHEEL.createWheel({ active: () => settings.get('wheel') !== false && !!(player() && player().playing), skip: (d) => press(d > 0 ? 'next' : 'prev') }));
            watch(WHEEL.IFACE, wheelH);

            /* ---------- the sound ---------- */
            let yielded = false, heldByCar = false, lastPlay = 0;
            const spk = createSpeakers(ctx.signals, log, path.join(ctx.dataDir, 'speakers.json'), {
                lost: guard('lost', () => { yielded = true; heldByCar = false; svc.ask({ cmd: 'pause' }).then(poll, () => {}); say('Paused: the car plays something else'); }),
                held: guard('held', (on) => {
                    if (on && player() && player().playing) { heldByCar = true; svc.ask({ cmd: 'pause' }).catch(() => {}); } else if (!on && heldByCar) { heldByCar = false; if (player() && !player().playing) press('toggle'); }
                }),
            });
            function soundSync() {
                const p = player(), s = spk.state();
                if (p && p.playing) { lastPlay = Date.now(); if (!s.on && !yielded) spk.want(true); } else if (p || !st) yielded = false;
                if (s.on && Date.now() - lastPlay > 5 * 60000 && !busy) spk.want(false);
                const on = s.connected && !s.held;
                if (st && st.sound && st.sound.wanted !== on) svc.ask({ cmd: 'sound', on }).catch(() => {});
            }
            process.once('exit', () => { try { spk.want(false); } catch (e) { /* ending */ } });

            /* ---------- the service ---------- */
            const visible = () => Date.now() - shownAt < 3000;
            let asking = false;
            async function poll() {
                if (asking) return; asking = true;
                try {
                    const v = await svc.ask({ cmd: 'state' }); v.got = Date.now();
                    const was = st; st = v; err = null; errCode = null;
                    if (v.qv !== qv) { const q = await svc.ask({ cmd: 'queue' }); queue = q.songs; qv = q.qv; }
                    if (!favs.length || v.fav !== favAt) { const f = await svc.ask({ cmd: 'favourites' }); favs = f.songs; favAt = v.fav; }
                    if (v.phase === 'signin' && !opened && page !== 'view') page = 'signin';
                    if (v.phase === 'ready') { opened = false; if (page === 'signin' || page === 'view' && was && was.phase === 'signin') { go('juke'); if (was) say('Signed in'); } }
                    line();
                } catch (e) { err = e.message; errCode = e.code || null; }
                asking = false; soundSync();
            }
            setInterval(guard('poll', () => { const p = player(); if (visible() || (p && p.playing) || spk.state().on) poll(); }), 1000);
            /** the jukebox' songs: what plays, else the favourites; the middle follows the song unless a hand moved it a moment ago */
            function line() {
                const l = queue.length ? queue : favs, key = (queue.length ? 'q' : 'f') + l.length + (l[0] ? l[0].path : '') + (l.length ? l[l.length - 1].path : '');
                if (key !== listKey) { const keepSong = songs[sel]; songs = l; listKey = key; const i = l.findIndex((x) => same(x, keepSong)); sel = queue.length && st.now >= 0 ? st.now : Math.max(0, i); pos = Math.max(sel - 3, Math.min(sel + 3, pos)); } else songs = l;
                if (queue.length && st.now >= 0 && Date.now() - touchedAt > 8000) sel = st.now;
                sel = Math.max(0, Math.min(songs.length - 1, sel));
            }
            const fail = (e) => { busy = null; say(e.message); };
            function press(what) { yielded = false; touchedAt = 0; return svc.ask({ cmd: 'press', what }).then(poll, fail); }
            function playFrom(list, song, name) {
                yielded = false; busy = { t: name || (song && song.title) || 'Starting', at: Date.now() }; lastPlay = Date.now(); spk.want(true);
                const my = busy;
                return svc.ask({ cmd: 'play', list, song: song ? song.path : '', i: song ? song.i : 0 }, 60000).then(() => { if (busy === my) busy = null; touchedAt = 0; return poll(); }, (e) => { if (busy === my) fail(e); });
            }
            function playJuke(i) {
                const s = songs[i]; if (!s) return; const p = player();
                if (queue.length) { if (p && st.now === i) return press('toggle'); yielded = false; lastPlay = Date.now(); spk.want(true); busy = { t: s.title, at: Date.now() }; svc.ask({ cmd: 'playqueue', i, song: s.path }).then(() => { busy = null; touchedAt = 0; return poll(); }, fail); } else playFrom('/myfavoritetracks', s);
            }
            function loadHome() { if (Date.now() - homeAt < 60000 && cards.length) return; homeAt = Date.now(); svc.ask({ cmd: 'home' }, 40000).then((r) => { cards = r.cards || []; }, () => { homeAt = 0; }); }
            function openList(c) {
                const s = sheet = { title: c.title, path: c.path, img: c.img, songs: c.songs || [], busy: true, error: null }; scroll.list = 0; go('list');
                const q = c.path === '/myfavoritetracks' ? svc.ask({ cmd: 'favourites', fresh: true }, 30000) : svc.ask({ cmd: 'open', path: c.path }, 40000);
                q.then((r) => { s.songs = r.songs; s.busy = false; if (!r.songs.length) s.error = 'No songs here'; }, (e) => { s.busy = false; s.error = e.message; });
            }
            function find() {
                const q = search.text.trim(); if (!q || search.busy) return;
                search.busy = true; search.asked = q; search.error = null; scroll.results = 0;
                svc.ask({ cmd: 'search', q: q.toLowerCase() }, 45000).then((r) => { search.busy = false; search.songs = r.songs; search.cards = r.cards; search.path = r.path; if (!r.songs.length && !r.cards.length) search.error = 'Nothing found for "' + q + '"'; if (search.text.trim() !== q) find(); }, (e) => { search.busy = false; search.error = e.message; });
            }
            let findTimer = null;
            const typed = (t) => { search.text = t.slice(0, 40); clearTimeout(findTimer); findTimer = setTimeout(guard('find', find), 1200); };
            settings.onChange(guard('settings', (k) => {
                if (k === 'quality') svc.ask({ cmd: 'quality', name: settings.get('quality') }).then(() => say('Sound quality: ' + settings.get('quality')), (e) => say(e.message + '. Play a song and try again'));
                if (k === 'gaana' && settings.get('gaana') === 'open') { settings.set('gaana', 'no'); openView(false); }
                if (k === 'signout' && settings.get('signout') === 'yes') { settings.set('signout', 'no'); svc.ask({ cmd: 'signout' }, 40000).then(() => { favs = []; queue = []; cards = []; homeAt = 0; songs = []; listKey = ''; spk.want(false); say('Signed out: the login is deleted from this car'); return poll(); }, fail); }
            }));

            /* ---------- pictures ---------- */
            const setImage = (id, w, h, px) => record.setImage(id, w, h, px);
            const pics = createPics(svc.ask, setImage, log);
            const poster = (s, k) => pics.get('p|' + s.path + '|' + s.title + '|' + k, { kind: 'poster', img: s.img, title: s.title, artist: s.artist, w: POSTER[0] * k, h: POSTER[1] * k, tw: SIDE[0] * k, th: SIDE[1] * k });
            const cover = (img, size, r, k) => (img ? pics.get('c|' + img + '|' + size, { kind: 'cover', img, w: size * k, h: size * k, r: r * k }) : null);
            function drawCover(cv, img, x, y, size, r, title) {
                const c = cover(img, size, r, cv.k);
                if (c) cv.image(c.ids[0], x, y, size, size); else { cv.roundRect(x, y, size, size, r, C.on); cv.text(String(title || '').charAt(0).toUpperCase(), x + size / 2, y + size * 0.62, size * 0.36, C.dim, mid(B)); }
                return c;
            }
            // the light behind the middle: black everywhere but there, over the cover's colour (made once; a little noise, no steps)
            (function glow() {
                const w = 800, h = 270, px = Buffer.alloc(w * h * 4);
                for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                    const dx = Math.abs(x - 399.5) / 400, dy = (y - h * 0.44) / (h * 0.75), d = Math.min(1, Math.sqrt(dx * dx * 1.25 + dy * dy));
                    px[(y * w + x) * 4 + 3] = Math.max(0, Math.min(236, 40 + 196 * d * d * (3 - 2 * d) + (Math.random() - 0.5) * 2.4));
                }
                setImage(GLOW, w, h, px);
            })();
            let tone = rgb('#7a2550');
            function backdrop(cv, FH, want) {
                const t = rgb(want || '#7a2550'); tone = tone.map((v, i) => v + (t[i] - v) * 0.09);
                cv.bgEdge((e) => e.fillRect(-120, 0, 124, FH, '#09060c')); cv.fillRect(0, 0, W, FH, hex(tone));
                cv.image(GLOW, 0, 0, W, FH);
            }

            /* ---------- touch: scrolling, flipping, the progress line ---------- */
            let drag = null, dragged = 0, scrub = null;
            const inside = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
            if (typeof ctx.onTouch === 'function') ctx.onTouch(guard('touch', (phase, x, y) => {
                if (phase === 1) {
                    const a = areas.filter((r) => inside(r, x, y)).pop();
                    if (a && a.key === 'seek') { scrub = { a, v: (x - a.x0) / a.w0 }; return true; }
                    drag = a ? { a, x, y, s: a.key === 'juke' ? pos : scroll[a.key] || 0, moved: false } : null;
                    return false;
                }
                if (scrub) {
                    scrub.v = Math.max(0, Math.min(1, (x - scrub.a.x0) / scrub.a.w0));
                    if (phase === 3) { const p = player(), v = scrub.v; scrub = null; if (p) { p.at = v * p.sec; st.got = Date.now(); svc.ask({ cmd: 'seek', at: v * p.sec }).then(poll, fail); } }
                    return true;
                }
                if (!drag) return false;
                const d = drag.a.axis === 'y' ? drag.y - y : drag.x - x;
                if (phase === 2) {
                    if (!drag.moved && Math.abs(d) > 14) drag.moved = true;
                    if (!drag.moved) return false;
                    dragged = Date.now();
                    if (drag.a.key === 'juke') { touchedAt = Date.now(); pos = Math.max(-0.4, Math.min(songs.length - 0.6, drag.s + d / 200)); sel = Math.max(0, Math.min(songs.length - 1, Math.round(pos))); } else if (drag.a.key === 'view') { if (Math.abs(d) > 40) { svc.ask({ cmd: 'scroll', by: d * 1.4 }).catch(() => {}); drag.y = y; } } else scroll[drag.a.key] = Math.max(0, Math.min(drag.a.max, drag.s + d));
                    return true;
                }
                const m = drag.moved; drag = null; return m;
            }));
            const btn = (cv, key, x, y, w, h, fn, r) => FS.button(cv, key, x, y, w, h, guard(key, () => { if (Date.now() - dragged < 250) return; touchedAt = Date.now(); fn(); }), { r: r == null ? 16 : r, slop: 4 });

            /* the knob on the jukebox: turning flips, pressing plays; pushed down it goes to the buttons, pushed up it comes back */
            const dsp = ctx.display;
            if (dsp && typeof dsp._ccu === 'function') {
                const kit = dsp._ccu.bind(dsp); let last = null;
                dsp._ccu = (v) => {
                    let took = false;
                    try {
                        const k = Number(v.frontRotaryEncoderOperation), pb = Number(v.frontRotaryEncoderPushButton), df = Number(v.frontRotaryEncoderDeflection), L = last; last = { k, pb };
                        if (page === 'juke' && !dsp.sheet && !dsp.focusKey && songs.length && !(pb === 15 && df === 15)) {
                            let d = L ? ((k - L.k + 32768) & 0xffff) - 32768 : 0; if (Math.abs(d) > 64) d = 0;
                            const down = (x) => x === 1 || x === 2;
                            if (d) { flip(d); took = true; } else if (down(pb) && !(L && down(L.pb))) { playJuke(sel); took = true; }
                        }
                    } catch (e) { log.error('knob: ' + e.message); }
                    if (took) { dsp.ccuLast = last && Object.assign({ df: Number(v.frontRotaryEncoderDeflection) }, last); return undefined; }
                    const was = dsp.focusKey, r = kit(v);
                    // the first push from the posters lands on play; what is above the buttons is the posters
                    if (page === 'juke' && !dsp.sheet && !was && /^tgt:/.test(dsp.focusKey || '')) { const t = (dsp.pageTargets || []).filter((q) => q.key === 'j_play')[0]; if (t) dsp._focus({ k: 'tgt:j_play', tgt: t }); }
                    if (page === 'juke' && /^tgt:juke_/.test(dsp.focusKey || '')) dsp._focus(null);
                    return r;
                };
            }
            const flip = (d) => { touchedAt = Date.now(); sel = Math.max(0, Math.min(songs.length - 1, sel + d)); };

            /* ---------- the pages ---------- */
            function progress(cv, x, y, w) {
                const p = player(), dur = p && p.sec || 0, v = scrub ? scrub.v : dur ? Math.min(1, at() / dur) : 0;
                cv.roundRect(x, y - 4, w, 8, 4, C.faint);
                if (dur) { cv.roundRect(x, y - 4, Math.max(8, w * v), 8, 4, C.accent); cv.circle(x + w * v, y, scrub ? 15 : 12, C.text); areas.push({ key: 'seek', x: x - 16, y: y - 30, w: w + 32, h: 60, x0: x, w0: w }); }
                return [fmt(dur ? v * dur : 0), fmt(dur)];
            }
            function round(cv, key, name, x, y, r, fn, o) {
                o = o || {};
                if (o.fill) cv.circle(x, y, r, o.fill);
                icon(cv, name, x, y, o.size || r * 1.05, o.colour || C.text);
                btn(cv, key, x - r, y - r, 2 * r, 2 * r, fn, r);
            }
            const playName = () => { const p = player(); return p && p.playing ? 'pause' : 'play'; };
            const toggle = () => (player() ? press('toggle') : playJuke(sel));

            function drawJuke(cv, A, FH) {
                const n = driving() ? 2 : 3, k = cv.k, p = player(), cx = W / 2, z = Math.min(1.12, (A.bottom - 100 - A.y) / 386), top = A.y + Math.max(0, (A.bottom - 98 - A.y - POSTER[1] * z) / 2);
                const ease = driving() ? 0.11 : 0.2; if (!(drag && drag.moved && drag.a.key === 'juke')) { pos += (sel - pos) * ease; if (Math.abs(sel - pos) < 0.004) pos = sel; }
                const mid0 = songs[Math.round(Math.max(0, Math.min(songs.length - 1, pos)))], mp = mid0 && poster(mid0, k);
                backdrop(cv, FH, mp && mp.colour);
                areas.push({ key: 'juke', axis: 'x', x: 0, y: top, w: W, h: POSTER[1] * z });
                const show = []; for (let i = Math.max(0, Math.ceil(pos - n - 0.5)); i <= Math.min(songs.length - 1, Math.floor(pos + n + 0.5)); i++) show.push(i);
                show.sort((a, b) => Math.abs(b - pos) - Math.abs(a - pos));
                // asked in this order: the outer ones first, so that the middle is made first
                [sel - n - 1, sel + n + 1].forEach((i) => { if (songs[i]) poster(songs[i], k); });
                show.forEach((i) => {
                    const d = i - pos, a = Math.abs(d), s = songs[i], sx = d < 0 ? -1 : 1, x = cx + sx * (a < 1 ? 262 * a : 262 + (a - 1) * 201) * z, pic = poster(s, k);
                    const front = a < 0.5, f = Math.min(1, a * 2), w = (front ? POSTER[0] - 60 * f : SIDE[0]) * z, h = (front ? POSTER[1] - 40 * f : SIDE[1]) * z, y = top + (POSTER[1] * z - h) / 2;
                    if (pic) cv.image(pic.ids[front ? 0 : d < 0 ? 1 : 2], x - w / 2, y, w, h);
                    else { cv.roundRect(x - w / 2, y, w, h, 14, front ? '#3a2136' : '#26162a'); two(cv, s.title, 22, w - 30, B).forEach((t, j) => cv.text(t, x - w / 2 + 15, y + h - 70 + j * 26, 22, C.dim, B)); }
                    if (front && a < 0.2) {
                        const on = p && queue.length && st.now === i;
                        if (!on || !p.playing) { cv.circle(x, y + w / 2, 44, '#0b0a10b8'); icon(cv, 'play', x + 2, y + w / 2, 50, C.text); }
                    }
                    btn(cv, 'juke_' + i, x - w / 2, y, w, h, () => { if (i === sel && Math.abs(pos - sel) < 0.3) playJuke(i); else flip(i - sel); }, 14);
                });
                if (!songs.length) empty(cv, cx, top + 170);
                const y = A.bottom - 44, x0 = A.x + 20;
                round(cv, 'j_home', 'home', x0 + 24, y, 34, () => go('home'), { size: 38, colour: C.dim });
                round(cv, 'j_search', 'search', x0 + 98, y, 34, () => go('search'), { size: 38, colour: C.dim });
                round(cv, 'j_list', 'list', x0 + 172, y, 34, () => go('now'), { size: 38, colour: C.dim });
                const r = A.right - 20, px = x0 + 306, pw = r - 400 - px, t = progress(cv, px, y, pw);
                cv.text(t[0], px - 20, y + 7, 21, C.dim, rgt(M)); cv.text(t[1], px + pw + 20, y + 7, 21, C.dim, M);
                round(cv, 'j_prev', 'prev', r - 290, y, 36, () => press('prev'), { size: 40 });
                round(cv, 'j_play', playName(), r - 200, y, 40, toggle, { fill: C.text, colour: C.ink, size: 42 });
                round(cv, 'j_next', 'next', r - 110, y, 36, () => press('next'), { size: 40 });
                round(cv, 'j_like', p && p.liked ? 'heart' : 'hearto', r - 24, y, 34, () => press('like'), { size: 38, colour: p && p.liked ? C.accent : C.text });
            }
            function empty(cv, x, y) {
                const ph = st && st.phase;
                const t = err ? [errCode === 'ENOSVC' ? 'The background part is not running' : 'One moment', errCode === 'ENOSVC' ? 'Install "HT Gaana service" from the Store, then restart the head unit once.' : err]
                    : ph === 'offline' ? ['No internet', 'Turn on your phone\'s hotspot. Gaana starts by itself.'] : ph === 'error' ? ['Gaana did not open', st.error || ''] : ph === 'ready' ? ['No liked songs yet', 'Like songs in Gaana, or search for one.'] : ['Starting Gaana...', 'The first start of a drive takes up to a minute.'];
                cv.text(t[0], x, y, 36, C.text, mid(B)); cv.text(fit(cv, t[1], 22, 1100, M), x, y + 42, 22, C.dim, mid(M));
                if (ph === 'error') { cv.roundRect(x - 110, y + 72, 220, 60, 30, C.accent); cv.text('Try again', x, y + 111, 23, C.ink, mid(B)); btn(cv, 'again', x - 110, y + 72, 220, 60, () => svc.ask({ cmd: 'reload' }).then(poll, fail), 30); }
            }
            function drawNow(cv, A, FH) {
                const p = player(), size = Math.min(440, A.bottom - A.y - 12), x = A.x + 14, y = A.y + 6, qx = A.right - 410, mx = x + size + 46, mw = qx - 40 - mx;
                const q = queue[st ? st.now : -1], c = p && cover(p.img || (q && q.img), size, 18, cv.k);
                backdrop(cv, FH, c && c.colour);
                if (!p) { empty(cv, W / 2, A.y + 190); round(cv, 'n_back', 'juke', A.x + 40, A.bottom - 40, 34, () => go('juke'), { size: 38, colour: C.dim }); return; }
                drawCover(cv, p.img || (q && q.img), x, y, size, 18, p.title);
                const T = two(cv, p.title, 46, mw, B); T.forEach((t, i) => cv.text(t, mx, y + 46 + i * 50, 46, C.text, B));
                const b = y + 46 + (T.length - 1) * 50; cv.text(fit(cv, p.artist, 27, mw, M), mx, b + 44, 27, C.dim, M);
                cv.text(fit(cv, p.from ? 'From ' + p.from : '', 20, mw, M), mx, b + 80, 20, C.dim, M);
                const by = y + size - 62, py = by - 118, t = progress(cv, mx, py, mw); cv.text(t[0], mx, py + 38, 21, C.dim, M); cv.text(t[1], mx + mw, py + 38, 21, C.dim, rgt(M));
                const g = (i) => mx + 36 + i * (mw - 72) / 4;
                round(cv, 'n_shuffle', 'shuffle', g(0), by, 40, () => press('shuffle'), { size: 38, colour: p.shuffle ? C.accent : C.dim }); round(cv, 'n_prev', 'prev', g(1), by, 44, () => press('prev'), { size: 48 });
                round(cv, 'n_play', playName(), g(2), by, 58, toggle, { fill: C.text, colour: C.ink, size: 60 }); round(cv, 'n_next', 'next', g(3), by, 44, () => press('next'), { size: 48 });
                round(cv, 'n_like', p.liked ? 'heart' : 'hearto', g(4), by, 40, () => press('like'), { size: 40, colour: p.liked ? C.accent : C.text });
                cv.fillRect(qx - 12, 0, W - qx + 12, FH, '#00000042'); cv.text('Up next', qx + 14, A.y + 34, 24, C.text, B);
                const y0 = A.y + 50, h = A.bottom - 78 - y0, rest = queue.map((s, i) => ({ s, i })).slice((st.now >= 0 ? st.now : -1) + 1), R = 80;
                area(cv, 'queue', qx - 12, y0, A.right - qx + 12, h, rest.length * R);
                rest.forEach((r, j) => { const yy = y0 + j * R - scroll.queue; if (yy < y0 - R || yy > y0 + h) return; row(cv, 'q_' + r.i, r.s, qx + 14, yy, A.right - qx - 20, 62, () => { const s = r.s; yielded = false; svc.ask({ cmd: 'playqueue', i: r.i, song: s.path }).then(poll, fail); }, y0, h); });
                cv.noclip();
                round(cv, 'n_juke', 'juke', qx + 40, A.bottom - 34, 32, () => go('juke'), { size: 38, colour: C.dim }); round(cv, 'n_home', 'home', qx + 120, A.bottom - 34, 32, () => go('home'), { size: 38, colour: C.dim }); round(cv, 'n_search', 'search', qx + 200, A.bottom - 34, 32, () => go('search'), { size: 38, colour: C.dim });
            }
            function area(cv, key, x, y, w, h, full, axis) { const max = Math.max(0, full - (axis === 'x' ? w : h)); scroll[key] = Math.max(0, Math.min(max, scroll[key] || 0)); areas.push({ key, axis: axis || 'y', x, y, w, h, max }); cv.clip(x, y, w, h); }
            /** a song in a list; only what shows whole can be pressed */
            function row(cv, key, s, x, y, w, size, fn, top, h) {
                const on = same(s, player());
                drawCover(cv, s.img, x, y + 5, size, 9, s.title);
                cv.text(fit(cv, s.title, 22, w - size - 24, B), x + size + 16, y + size * 0.45 + 2, 22, on ? C.accent : C.text, B); cv.text(fit(cv, s.artist || '', 18, w - size - 24, M), x + size + 16, y + size * 0.45 + 30, 18, C.dim, M);
                if (y + size / 2 > top && y + size / 2 < top + h) btn(cv, key, x - 6, Math.max(top, y), w, Math.min(size + 10, top + h - y), fn, 12);
            }
            function side(cv, A, FH, on) {
                const x = A.x - 8, w = 104; cv.fillRect(0, 0, W, FH, '#0f0c14'); cv.fillRect(0, 0, x + w, FH, C.side);
                const step = Math.min(104, (A.bottom - A.y) / 5);
                [['juke', 'juke'], ['home', 'home'], ['search', 'search'], ['heart', 'heart'], ['list', 'now']].forEach((i, k) => {
                    const cy = A.y + step * (k + 0.5), sel1 = on === i[1]; if (sel1) cv.roundRect(x + 10, cy - 42, 84, 84, 18, C.on);
                    icon(cv, i[0], x + 52, cy, 40, sel1 ? C.text : C.dim); btn(cv, 's_' + i[0], x + 10, cy - 42, 84, 84, () => (i[0] === 'heart' ? openList({ title: 'Favourites', path: '/myfavoritetracks', songs: favs }) : go(i[1])), 18);
                });
                return x + w;
            }
            function mini(cv, A, x, FH) {
                const p = player(); if (!p) return A.bottom + 6;
                const h = 92, y = A.bottom - h + 4; cv.fillRect(x, y, W - x, FH - y, C.bar);
                if (p.sec) cv.fillRect(x, y, (W - x) * Math.min(1, at() / p.sec), 4, C.accent);
                const q = queue[st.now]; drawCover(cv, (q && q.img) || p.img, x + 20, y + 13, 68, 10, p.title);
                cv.text(fit(cv, p.title, 24, 560, B), x + 108, y + 43, 24, C.text, B); cv.text(fit(cv, p.artist, 19, 560, M), x + 108, y + 71, 19, C.dim, M);
                btn(cv, 'm_open', x + 12, y + 8, 860, h - 14, () => go('now'), 12);
                const r = A.right - 30, cy = y + 47; round(cv, 'm_prev', 'prev', r - 190, cy, 36, () => press('prev'), { size: 38 }); round(cv, 'm_play', playName(), r - 98, cy, 38, toggle, { fill: C.text, colour: C.ink, size: 40 }); round(cv, 'm_next', 'next', r - 8, cy, 36, () => press('next'), { size: 38 });
                return y;
            }
            function card(cv, key, x, y, s, c, fn, top) {
                if (c.fav) { cv.roundRect(x, y, s, s, 14, C.accent); icon(cv, 'heart', x + s / 2, y + s / 2, s * 0.46, C.ink); } else drawCover(cv, c.img, x, y, s, 14, c.title);
                two(cv, c.title, 21, s, B).slice(0, 2).forEach((t, i) => cv.text(t, x, y + s + 30 + i * 25, 21, C.text, B));
                btn(cv, key, x, y, s, s + 60, fn, 14);
            }
            function drawHome(cv, A, FH) {
                const x = side(cv, A, FH, 'home') + 32, yb = mini(cv, A, x - 32, FH);
                cv.text('Your music', x, A.y + 38, 31, C.text, B);
                const all = [{ fav: true, title: 'Favourites', path: '/myfavoritetracks', songs: favs }].concat(cards), y = A.y + 62, s = Math.min(240, yb - y - 76), step = s + 26;
                area(cv, 'home', x, y, W - x, yb - y, all.length * step, 'x');
                all.forEach((c, i) => { const xx = x + i * step - scroll.home; if (xx < x - s || xx > W) return; card(cv, 'h_' + i, xx, y, s, c, () => openList(c)); });
                cv.noclip();
                if (!cards.length) cv.text(st && st.phase === 'ready' ? 'Loading Gaana\'s playlists...' : 'Playlists show when Gaana is open', x + step + 10, y + s / 2, 21, C.dim, M);
            }
            function drawList(cv, A, FH) {
                const x = side(cv, A, FH, 'list') + 32, yb = mini(cv, A, x - 32, FH), s = sheet || { songs: [] };
                round(cv, 'l_back', 'back', x + 14, A.y + 28, 30, () => go('home'), { size: 34 });
                cv.text(fit(cv, s.title, 31, 800, B), x + 56, A.y + 38, 31, C.text, B);
                if (s.songs.length) { cv.roundRect(A.right - 200, A.y, 190, 54, 27, C.accent); icon(cv, 'play', A.right - 160, A.y + 27, 26, C.ink); cv.text('Play all', A.right - 138, A.y + 35, 22, C.ink, B); btn(cv, 'l_all', A.right - 200, A.y, 190, 54, () => { playFrom(s.path, s.songs[0], s.title); go('juke'); }, 27); }
                const y = A.y + 68, R = 82, cw = (A.right - x) / 2, h = yb - y - 4;
                if (!s.songs.length) { cv.text(s.busy ? 'Loading...' : s.error || '', x, y + 60, 24, C.dim, M); return; }
                area(cv, 'list', x - 10, y, W - x, h, Math.ceil(s.songs.length / 2) * R);
                s.songs.forEach((t, i) => { const yy = y + Math.floor(i / 2) * R - scroll.list; if (yy < y - R || yy > y + h) return; row(cv, 'l_' + i, t, x + (i % 2) * cw, yy, cw - 24, 64, () => { playFrom(s.path, t); go('juke'); }, y, h); });
                cv.noclip();
            }
            function drawKeys(cv, x, y, w, h, key, back, done) {
                const rh = h / 5, kw = w / 10;
                KEYS.forEach((r, j) => r.forEach((c, i) => { const ox = x + (j === 2 ? kw / 2 : j === 3 ? kw * 0.5 : 0) + i * kw, oy = y + j * rh; cv.roundRect(ox + 3, oy + 3, kw - 6, rh - 6, 10, C.key); cv.text(c, ox + kw / 2, oy + rh / 2 + 9, 25, C.text, mid(B)); btn(cv, 'k_' + c, ox + 3, oy + 3, kw - 6, rh - 6, () => key(c), 10); }));
                const oy = y + 3 * rh, bx = x + 7.5 * kw; cv.roundRect(bx + 3, oy + 3, kw * 2.5 - 6, rh - 6, 10, C.key); icon(cv, 'del', bx + kw * 1.25, oy + rh / 2, 30, C.text); btn(cv, 'k_del', bx + 3, oy + 3, kw * 2.5 - 6, rh - 6, back, 10);
                const ey = y + 4 * rh; [['@', 0, 1], ['.', 1, 1], ['Space', 2, 5.5], [done[0], 7.5, 2.5]].forEach((q) => { const last = q[1] === 7.5; cv.roundRect(x + q[1] * kw + 3, ey + 3, q[2] * kw - 6, rh - 6, 10, last ? C.accent : C.key); cv.text(q[0], x + (q[1] + q[2] / 2) * kw, ey + rh / 2 + 8, 22, last ? C.ink : C.text, mid(B)); btn(cv, 'k_' + q[0], x + q[1] * kw + 3, ey + 3, q[2] * kw - 6, rh - 6, () => (last ? done[1]() : key(q[0] === 'Space' ? ' ' : q[0])), 10); });
            }
            function drawSearch(cv, A, FH) {
                const x = side(cv, A, FH, 'search') + 28, yb = mini(cv, A, x - 28, FH), kw = 740, rx = x + kw + 34, rw = A.right - rx;
                cv.roundRect(x, A.y, kw, 62, 14, C.on); icon(cv, 'search', x + 34, A.y + 31, 30, C.dim); cv.text(search.text ? fit(cv, search.text, 27, kw - 150, B) : 'Song, singer or album', x + 66, A.y + 41, 27, search.text ? C.text : C.dim, search.text ? B : M);
                if (search.text) round(cv, 'k_x', 'x', x + kw - 34, A.y + 31, 26, () => { search.text = ''; search.songs = []; search.cards = []; search.error = null; search.asked = ''; }, { size: 28, colour: C.dim });
                const ky = A.y + 70, kh = yb - ky - 6;
                if (driving()) { cv.text('The keyboard is off while driving.', x, ky + 60, 24, C.dim, M); cv.text('Your favourites and the jukebox work as always.', x, ky + 94, 24, C.dim, M); } else drawKeys(cv, x, ky, kw, kh, (c) => typed(search.text + c.toLowerCase()), () => typed(search.text.slice(0, -1)), ['Search', () => { clearTimeout(findTimer); find(); }]);
                const all = search.songs.map((s) => ({ s })).concat(search.cards.map((c) => ({ c }))), y = A.y, h = yb - y - 4, R = 80;
                if (search.busy || search.error || (!all.length && !driving())) cv.text(fit(cv, search.busy ? 'Searching...' : search.error || (st && st.phase !== 'ready' ? 'Search works when Gaana is open' : 'Results show here'), 22, rw, M), rx, y + 40, 22, C.dim, M);
                if (search.busy || !all.length) return;
                area(cv, 'results', rx - 8, y, W - rx + 8, h, all.length * R);
                all.forEach((r, i) => { const yy = y + i * R - scroll.results; if (yy < y - R || yy > y + h) return; const t = r.s || Object.assign({ artist: r.c.kind.charAt(0).toUpperCase() + r.c.kind.slice(1) }, r.c); row(cv, 'r_' + i, t, rx, yy, rw, 64, () => { if (r.s) { playFrom(search.path, r.s); go('juke'); } else openList(r.c); }, y, h); });
                cv.noclip();
            }
            function drawSignin(cv, A, FH) {
                backdrop(cv, FH, '#7a2550'); const x = A.x + 40;
                cv.text('Sign in to Gaana', x, A.y + 90, 46, C.text, B);
                ['Gaana\'s own sign-in page opens here. Scan its code with the Gaana app on your phone.', 'You do this once. The login stays in this car and goes only to Gaana.'].forEach((t, i) => cv.text(t, x, A.y + 146 + i * 34, 23, C.dim, M));
                cv.roundRect(x, A.y + 220, 280, 72, 36, C.accent); cv.text('Open sign-in', x + 140, A.y + 265, 26, C.ink, mid(B)); btn(cv, 'open', x, A.y + 220, 280, 72, () => openView(true), 36);
                cv.text('HT Gaana is not made by or connected with Gaana. You need your own Gaana account.', x, A.bottom - 20, 18, C.dim, M);
            }
            let view = { id: null, ready: false, busy: false, keys: false, vw: 0, vh: 0 };
            function openView(signin) { opened = true; view = { id: null, ready: false, busy: false, keys: false, vw: 0, vh: 0 }; go('view'); if (signin) { say('Opening the code to scan...', 60000); svc.ask({ cmd: 'signin' }, 60000).then((r) => { if (!r.qr) say('Tap "Sign in via QR"', 6000); else toast = null; view.at = 0; }, (e) => say(e.message)); } }
            function drawView(cv, A, FH) {
                cv.fillRect(0, 0, W, FH, '#0f0c14');
                const x = A.x + 92, w = A.right - x, y = A.y, h = A.bottom - y, k = Math.min(cv.k, 1000 / (w / 2));
                round(cv, 'v_x', 'x', A.x + 40, y + 40, 36, () => go(st && st.phase === 'ready' ? 'juke' : 'signin'), { size: 40 });
                if (!driving()) round(cv, 'v_keys', 'keys', A.x + 40, y + 130, 36, () => { view.keys = !view.keys; }, { size: 42, colour: view.keys ? C.accent : C.text });
                if (!view.busy && Date.now() - (view.at || 0) > 600) {
                    const v = view; v.busy = true;
                    svc.ask({ cmd: 'view', w: w * k, h: h * k, had: v.id }).then((r) => { if (!r.same) { r.parts.forEach((p, i) => setImage(VIEW + i, p.w, p.h, Buffer.from(p.px, 'base64'))); v.id = r.id; v.ready = true; } }, (e) => { v.error = e.message; }).then(() => { v.busy = false; v.at = Date.now(); });
                }
                if (view.ready) { cv.image(VIEW, x, y, w / 2 + 1, h); cv.image(VIEW + 1, x + w / 2, y, w / 2, h); } else cv.text('Opening Gaana\'s page...', x + w / 2, y + h / 2, 26, C.dim, mid(M));
                const T = view.tap && Date.now() - view.tap.at; if (view.tap && T < 1500) { cv.ring ? cv.ring(view.tap.x, view.tap.y, 26, 5, C.accent) : cv.arc(view.tap.x, view.tap.y, 22, 27, 0, 360, C.accent); }
                view.x = x; view.y = y; view.w = w; view.h = h;
                if (view.keys && !driving()) { const kh = 290; cv.fillRect(x, A.bottom - kh, w, kh + 40, '#0f0c14f5'); drawKeys(cv, x + (w - 900) / 2, A.bottom - kh + 6, 900, kh - 6, (c) => svc.ask({ cmd: 'type', text: c.toLowerCase() }).catch(() => {}), () => svc.ask({ cmd: 'key', key: 'Backspace' }).catch(() => {}), ['Enter', () => svc.ask({ cmd: 'key', key: 'Enter' }).catch(() => {})]); } else areas.push({ key: 'view', axis: 'y', x, y, w, h, max: 0 });
            }
            ctx.onTap(guard('tap', (x, y) => { if (page === 'view' && view.ready && inside(view, x, y) && !(view.keys && y > view.y + view.h - 290) && Date.now() - dragged > 250) { view.tap = { x, y, at: Date.now() }; svc.ask({ cmd: 'tap', x: (x - view.x) / view.w, y: (y - view.y) / view.w }).then(() => { view.at = 0; }, (e) => say(e.message)); } }));
            if (typeof ctx.onBack === 'function') ctx.onBack(guard('back', () => { if (page === 'juke' || page === 'signin') return false; go(page === 'list' ? 'home' : 'juke'); return true; }));

            // the kit's own parts (header, the knob's mark) in this app's colour
            // (read once, before it is replaced: ctx.theme() gives the replacement from then on)
            const colours = Object.assign({}, ctx.theme(), THEME); if (typeof ctx.setTheme === 'function') ctx.setTheme(() => colours);
            FS.setup(ctx);
            ui.onClick('BTN_PLAY', guard('play', toggle)); ui.onClick('BTN_NEXT', guard('next', () => press('next'))); ui.onClick('BTN_PREV', guard('prev', () => press('prev')));
            ui.onClick('BTN_JUKE', guard('juke', () => go('juke'))); ui.onClick('BTN_HOME', guard('home', () => go('home')));
            ctx.loop('MAIN', 12, guard('draw', async () => {
                if (Date.now() - shownAt > 3000) { shownAt = Date.now(); poll(); }
                shownAt = Date.now();
                const cv = ctx.canvas(W, H), A = FS.area(cv), FH = H + (cv.extra || 0); cv.k = A.scale || 1;
                if (cv.chrome) G.frame(cv, ctx.theme(), ['HT Gaana'], 0, []);
                areas.length = 0;
                const f = { juke: drawJuke, now: drawNow, home: drawHome, list: drawList, search: drawSearch, signin: drawSignin, view: drawView }[page] || drawJuke;
                f(cv, A, FH);
                const s = spk.state(), p = player(); let note = toast && Date.now() < toast.until ? toast.t : null;
                if (!note && busy && Date.now() - busy.at > 700) note = 'Starting ' + busy.t;
                if (!note && p && p.playing && Date.now() - lastPlay < 60000 && s.error) note = 'No sound: ' + s.error;
                if (!note && p && p.playing && st.sound && st.sound.wanted && !st.sound.open && st.sound.error) note = 'No sound yet: another app holds the car\'s sound input';
                if (!note && p && p.waiting && p.playing) note = 'Waiting for the internet';
                if (note) {
                    // never over a name or a button: on the cover, in the free part of the mini player, else at the top
                    const lib = page === 'home' || page === 'list' || page === 'search', max = page === 'now' ? 410 : lib && p ? 440 : 1000, size = max < 500 ? 18 : 21;
                    const T = two(cv, note, size, max - 40, B), w = Math.max.apply(null, T.map((t) => cv.textWidth(t, size, B))) + 44, h = T.length * (size + 6) + 22;
                    const x = page === 'now' && p ? A.x + 234 : lib && p ? A.right - 270 - max / 2 : (A.x + A.right) / 2, y = page === 'now' && p ? A.y + 416 - h : lib && p ? A.bottom - 42 - h / 2 : A.y + 6;
                    cv.roundRect(x - w / 2, y, w, h, Math.min(24, h / 2), '#100c16f0'); T.forEach((t, i) => cv.text(t, x, y + 11 + size + i * (size + 6), size, C.text, mid(B)));
                }
                await ui.image('MAIN_GFX', cv);
            }));
            log.info('started ' + VERSION);
        } catch (e) { log.error('start: ' + (e && e.stack || e)); }
    },
});
