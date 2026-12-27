'use strict';
/**
 * HT IPTV Pro (ht_iptv_pro), from HT IPTV: the live channels of your own Xtream Codes account on the centre screen, in the style of UHF.
 *
 * The IPTV service (native/ht-iptv, a root tool from the same repository) holds the account, talks to the provider
 * and plays a channel: tvh-player decodes it on the GPU into /dev/shm/mgu-video-ht-iptv and plays its sound into
 * SmartXbar's CarLife input. This app is the screen: it asks the service (lib/svc.js), draws the pages, shows the
 * video file through the kit's renderer connection (Recorder.video), routes the sound to the speakers
 * (lib/car_audio.js) and changes the channel on the steering wheel's skip (lib/wheel.js).
 *
 * Pages (a rail on the left, as UHF's tab bar turned on its side for the wide screen):
 *   home      the playlist pill and search, Favourites (logo plates, what is on now, a progress line), TV Guide rows
 *   live      every category on the left, its channels on the right
 *   search    an on-screen keyboard (lib/keyboard.js) and the results
 *   player    the picture full screen; a tap shows the channel, the programme, the next, and Guide / Channels /
 *             Favourite / Stop over it for 6 s
 *   signin    the QR code of the service's sign-in page (on the car Wi-Fi): the login goes from the phone to the
 *             head unit, never through this app
 *   movies, series  the account's films and series: posters by category, a detail page (play, resume, start over;
 *             a series' seasons and episodes); they play on the same player screen, with a film's own bar
 *
 * The picture shows only while parked (lib/parkgate.js: under 1 km/h and in P): the driver can see this screen, so
 * there is no setting that changes that. The sound plays either way. Favourites are kept in the app's data folder (favourites.json).
 *
 * Node 8 only: no ?. ?? object spread, class fields or optional catch binding. Every callback goes through guard().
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
const park = require('./parkgate');
const { createCarAudio } = require('./car_audio');
const { createFullView } = require('./fullview');
const LANGS = require('./langs');
const { RenderClient } = require('./kit/renderd');
const WHEEL = require('./wheel');
const LOGO = require('./logos');
const KB = require('./keyboard');
const LT = require('./localtime');
const qrcodegen = require('./qrcodegen');

const VERSION = '0.6.0';
// the Updates page: the last four versions
const RELEASES = [
    { v: '0.6.0', date: '27 Dec 2026', notes: ['Audio: choose the language of a live channel that has several, from the buttons while watching. The choice is kept per channel.', 'Under the preview in Favourites: the picture size and tags such as 4K, DOLBY and MULTI AUDIO.', 'Movies and Series: tap a title to read about it on the right, tap again to open it. Continue watching is the first row.'] },
    { v: '0.5.1', date: '27 Dec 2026', notes: ['Films and episodes are in Continue watching after 10 seconds instead of 30.'] },
    { v: '0.5.0', date: '25 Dec 2026', notes: ['A new, calmer opening animation.', 'Favourites: a live preview top right and a clock. Tap a channel to watch it there, tap again for full screen.', 'The version button in Favourites opens this Updates page.'] },
    { v: '0.4.1', date: '25 Dec 2026', notes: ['Black, white and the logo red.'] },
    { v: '0.4.0', date: '25 Dec 2026', notes: ['For you: suggestions from what you watch.', 'The highlighted film or series raised, with its description.'] },
];
const BUFFER_S = 5;               // seconds of live TV the service holds, so a dropped connection does not stop the picture
const SMART_S = 10;               // with Smart buffer on: the most the installed service holds; the channel starts that much later
const QUALITY = ['all', '4K', 'FHD', 'HD', 'SD'], SOUNDS = ['all', 'dolby'];
const W = 1600, H = 520;
const VID = 7, VIDEO_FILE = '/dev/shm/mgu-video-ht-iptv';
const C = {
    bg: '#000000', card: '#141417', pill: '#1f1f24', rail: '#000000', text: '#ffffff', grey: '#98989f', dim: '#636366',
    accent: '#e0142c', accentDim: '#4a0710',      // the logo's red, as in the living-room app
    navy: '#262626', navyText: '#bfbfbf', green: '#ffffff', amber: '#ffffff', red: '#ff453a',
};
const PLATE = { card: [264, 126], guide: [150, 70], fav: [86, 48], player: [190, 104] };
const LOGO_SLOTS = 40, LOGO_ID0 = 200;   // mgu-render: 64 pictures per app at most, the kit's own among them
const POSTER = { shelf: [200, 300], grid: [200, 300], detail: [200, 300], player: [72, 108], result: [64, 96] };
/** 1:02:03 or 42:05 */
const hms = (t) => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + x).slice(-2); };
/** 1 h 42 min, or 42 min */
const dur = (t) => { const m = Math.round((t || 0) / 60); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
const PLAYING = ['loading', 'playing', 'buffering'];

const A_ = (c, a) => { const s = String(c).replace('#', '').slice(0, 6); return '#' + s + ('0' + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16)).slice(-2); };
const mix = (a, b, f) => {
    const p = (c) => [0, 2, 4].map((k) => parseInt(String(c).replace('#', '').slice(k, k + 2), 16));
    const x = p(a), y = p(b);
    return '#' + x.map((v, i) => ('0' + Math.round(v + (y[i] - v) * f).toString(16)).slice(-2)).join('');
};
const hhmm = (t) => { const d = new Date(t * 1000); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
/** a channel's name without the panel's country prefix ("CAF  TVA GATINEAU" -> "TVA GATINEAU") */
const short = (n) => String(n || '').replace(/^\s*[A-Z]{2,4}\s*[|:-]?\s+(?=\S)/, '').replace(/\s+/g, ' ').trim();
/** a category's name as shown ("CA  QUEBEC" -> "CA · QUEBEC") */
const catName = (n) => String(n || '').replace(/^\s*([A-Z]{2,4})\s*[|:\-]?\s+/, '$1 · ').replace(/\s+/g, ' ').trim();

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const guard = (name, fn) => function () {
            try { return fn.apply(this, arguments); } catch (e) { log.error('error in ' + name + ': ' + (e && e.stack || e)); return undefined; }
        };
        try {
            /* ---------- fonts: Inter (OFL), as HUD Lyrics ---------- */
            let F_BOLD = 'bold', F_MED = 'label';
            try {
                const dirs = [path.join(__dirname, 'fonts'), path.join(__dirname, 'data', 'fonts')];
                const src = pack.open(fs.existsSync(dirs[0] + '.pack') || fs.existsSync(dirs[0]) ? dirs[0] : dirs[1]);
                if (fonts.register('cl_bold', src.json('cl_bold.json'))) F_BOLD = 'cl_bold';
                if (fonts.register('cl_med', src.json('cl_med.json'))) F_MED = 'cl_med';
            } catch (e) { log.warn('fonts: ' + e.message); }
            const B = { font: F_BOLD, literal: true }, M = { font: F_MED, literal: true };
            const fit = (cv, s, size, w, o) => {
                s = String(s || '');
                const opt = o || M;
                if (cv.textWidth(s, size, opt) <= w) return s;
                let lo = 0, hi = s.length;
                while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cv.textWidth(s.slice(0, mid) + '...', size, opt) <= w) lo = mid; else hi = mid - 1; }
                return s.slice(0, lo).replace(/\s+$/, '') + '...';
            };

            /* ---------- state ---------- */
            let st = null, svcErr = null, svcErrCode = null;        // the service's status, or why there is none
            let cats = [], catsAt = 0, catSel = null;
            const lists = {};                                       // cat id -> { at, channels } | { error }
            let phoneSince = 0;                                     // when the QR page was asked for while already signed in
            const now = {};                                         // stream id -> { now, next } (from the service)
            const wantNow = new Set();
            let page = 'home', toast = null, overlayUntil = 0, panel = null, guideFor = null;
            let playingCh = null, zapList = [], playFrom = 'home', nerd = false;
            const scroll = { edc: 0, ed: 0, home: 0, shelves: 0, fgrid: 0, cats: 0, chans: 0, favs: 0, results: 0, guide: 0, vcats: 0, vgrid: 0, eps: 0 };
            // films and series (declared here: the first status poll already reads them)
            let detail = null, playingFilm = null;
            const isFilm = () => !!(st && st.playback && st.playback.kind === 'film');
            // where each film and episode stopped (resume), kept on the head unit with the app's data
            let HIST_FILE = path.join(ctx.dataDir, 'history.json'), watched = [];
            const readHist = () => { try { const l = JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')); watched = Array.isArray(l) ? l : []; } catch (e) { watched = []; } };
            readHist();
            let rec = { sig: '', movies: [], series: [], busy: false, err: null };
            let RESUME_FILE = path.join(ctx.dataDir, 'resume.json');
            let resume = {}, resumeSaved = 0;
            try { resume = JSON.parse(fs.readFileSync(RESUME_FILE, 'utf8')) || {}; } catch (e) { /* none yet */ }
            const say = (text, ms) => { toast = { text, until: Date.now() + (ms || 3000) }; };
            const settingsGet = (k) => settings.get(k);
            // the languages the owner keeps (setting 'langs'): a category in another is not shown anywhere
            const langSet = () => settingsGet('langs') || 'efa';
            // 0.6.4: Hindi / Bollywood / India categories are never filtered out by the language setting (they also sort first in Movies and Series)
            const isHi = (n) => /hindi|bollywood|india|^[^a-z0-9]*in[^a-z0-9]/i.test(String(n || ''));
            const langOK = (name) => isHi(name) || LANGS.kept(name, langSet());

            /* favourites: the app's data folder */
            let FAV_FILE = path.join(ctx.dataDir, 'favourites.json');
            let favs = [];
            try { favs = JSON.parse(fs.readFileSync(FAV_FILE, 'utf8')).filter((c) => c && c.id); } catch (e) { favs = []; }
            const isFav = (id) => favs.some((c) => c.id === id);
            // Live TV: favourites first, in the order of the favourites list
            const favFirst = (list) => { const rank = {}; favs.forEach((c, i) => { rank[c.id] = i + 1; }); return list.map((c, i) => [c, rank[c.id] || 100000 + i]).sort((a, b) => a[1] - b[1]).map((a) => a[0]); };
            // a long title on two lines
            const titleLines = (cv, text, size, w, font) => {
                const words = String(text || '').split(' '); let one = '', i = 0;
                while (i < words.length && cv.textWidth(one ? one + ' ' + words[i] : words[i], size, font) <= w) { one = one ? one + ' ' + words[i] : words[i]; i++; }
                if (!one) return [fit(cv, String(text || ''), size, w, font)];
                return i < words.length ? [one, fit(cv, words.slice(i).join(' '), size, w, font)] : [one];
            };
            function toggleFav(c) {
                if (!c) return;
                if (isFav(c.id)) { favs = favs.filter((x) => x.id !== c.id); say('Removed from favourites'); }
                else { favs.push({ id: c.id, name: c.name, icon: c.icon || '', cat: c.cat || '' }); say('Added to favourites'); }
                try { fs.writeFileSync(FAV_FILE, JSON.stringify(favs)); } catch (e) { log.warn('favourites: ' + e.message); }
            }

            // 0.3.0: favourite films and series (the channels' list above is for channels only), kept with the app's data
            let VFAV_FILE = path.join(ctx.dataDir, 'favourites_vod.json');
            let vfavs = [], favTab = 'live', favEdit = false, renaming = null, held = null, holding = false;
            try { vfavs = JSON.parse(fs.readFileSync(VFAV_FILE, 'utf8')).filter((f) => f && f.id != null && (f.kind === 'movies' || f.kind === 'series')); } catch (e) { vfavs = []; }
            const isVFav = (kind, id) => vfavs.some((f) => f.kind === kind && String(f.id) === String(id));
            function toggleVFav(kind, it) {
                if (!it) return;
                if (isVFav(kind, it.id)) { vfavs = vfavs.filter((f) => !(f.kind === kind && String(f.id) === String(it.id))); say('Removed from favourites'); }
                else { vfavs.push({ kind, id: it.id, name: it.name, poster: it.poster || '', year: it.year || '', rating: it.rating || '', ext: it.ext || '', hevc: !!it.hevc }); say('Added to favourites'); }
                try { fs.writeFileSync(VFAV_FILE, JSON.stringify(vfavs)); } catch (e) { log.warn('favourites: ' + e.message); }
            }

            // 0.5.0: what to show: categories switched off here are left out of Live TV, Movies and Series (set once, kept)
            let HIDE_FILE = path.join(ctx.dataDir, 'hidden.json');
            let hidden = { live: [], movies: [], series: [], ch: [] };
            try { const h = JSON.parse(fs.readFileSync(HIDE_FILE, 'utf8')); ['live', 'movies', 'series', 'ch'].forEach((k) => { if (Array.isArray(h[k])) hidden[k] = h[k].map(String); }); } catch (e) { /* none yet */ }
            const isHidden = (kind, id) => hidden[kind].indexOf(String(id)) >= 0;
            function setHidden(kind, id, off) {
                const k = String(id), l = hidden[kind].filter((x) => x !== k);
                if (off) l.push(k);
                hidden[kind] = l;
                try { fs.writeFileSync(HIDE_FILE, JSON.stringify(hidden)); } catch (e) { log.warn('hidden: ' + e.message); }
            }
            // 0.6.0: single channels can be switched off as well (left out of the Live TV page and the channel list while playing)
            const isChHidden = (id) => hidden.ch.indexOf(String(id)) >= 0;
            const chOK = (list) => list.filter((c) => !isChHidden(c.id));
            // 0.7.0: the order of the categories, set in Customise (up / down), kept per Live TV, Movies, Series; what is not listed follows in the provider's order
            let ORDER_FILE = path.join(ctx.dataDir, 'order.json');
            let order = { live: [], movies: [], series: [] };
            try { const o = JSON.parse(fs.readFileSync(ORDER_FILE, 'utf8')); ['live', 'movies', 'series'].forEach((k) => { if (Array.isArray(o[k])) order[k] = o[k].map(String); }); } catch (e) { /* none yet */ }
            function byOrder(kind, list) {
                const o = order[kind];
                if (!o || !o.length) return list;
                const pos = {}; o.forEach((id, i) => { pos[id] = i; });
                return list.map((c, i) => ({ c, i, p: pos[String(c.id)] !== undefined ? pos[String(c.id)] : 1e6 })).sort((a, b) => a.p - b.p || a.i - b.i).map((x) => x.c);
            }
            function moveCat(kind, list, id, dir) {
                const ids = list.map((c) => String(c.id)), i = ids.indexOf(String(id)), j = i + dir;
                if (i < 0 || j < 0 || j >= ids.length) return;
                const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
                order[kind] = ids;
                try { fs.writeFileSync(ORDER_FILE, JSON.stringify(order)); } catch (e) { log.warn('order: ' + e.message); }
            }
            let edKind = 'live', edFrom = 'home', edMode = 'cats', edCat = null, edSel = null, edFollow = false;

            /* each profile keeps its own favourites, resume places, hidden categories and order; the first ('p0') keeps the plain names */
            const startPage = () => { if (!favs.length && !vfavs.length) return 'home'; if (!favs.length) favTab = vfavs[0].kind; return 'favs'; };
            let curProfile = null, removing = null;
            function loadProfile(pid) {
                const tail = !pid || pid === 'p0' ? '' : '_' + String(pid).replace(/[^a-z0-9]/gi, '');
                const at = (n) => path.join(ctx.dataDir, n + tail + '.json');
                const read = (f, otherwise) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || otherwise; } catch (e) { return otherwise; } };
                HIST_FILE = at('history'); RESUME_FILE = at('resume'); FAV_FILE = at('favourites'); VFAV_FILE = at('favourites_vod'); HIDE_FILE = at('hidden'); ORDER_FILE = at('order');
                resume = read(RESUME_FILE, {});
                readHist(); rec = { sig: '', movies: [], series: [], busy: false, err: null };
                const f = read(FAV_FILE, []), v = read(VFAV_FILE, []), h = read(HIDE_FILE, {}), o = read(ORDER_FILE, {});
                favs = Array.isArray(f) ? f.filter((c) => c && c.id) : [];
                vfavs = Array.isArray(v) ? v.filter((x) => x && x.id != null && (x.kind === 'movies' || x.kind === 'series')) : [];
                ['live', 'movies', 'series', 'ch'].forEach((k) => { hidden[k] = Array.isArray(h[k]) ? h[k].map(String) : []; });
                ['live', 'movies', 'series'].forEach((k) => { order[k] = Array.isArray(o[k]) ? o[k].map(String) : []; });
            }
            function drawProfiles(cv, A, x0) {
                const right = A.right, list = (st && st.profiles) || [];
                cv.text('Profiles', x0 + 8, A.y + 42, 36, C.text, B);
                list.slice(0, 5).forEach((p, i) => {
                    const y = A.y + 68 + i * 66, on = st.profile === p.id, w = right - x0;
                    cv.roundRect(x0, y, w, 58, 18, on ? C.accentDim : C.card);
                    cv.text(fit(cv, p.user, 22, w - 420, B), x0 + 22, y + 26, 22, C.text, B);
                    cv.text(fit(cv, p.host, 16, w - 420, M), x0 + 22, y + 49, 16, C.grey, M);
                    cv.roundRect(right - 340, y + 8, 150, 42, 21, on ? C.accent : C.pill);
                    cv.text(on ? 'In use' : 'Use', right - 265, y + 36, 19, C.text, Object.assign({ align: 'center' }, B));
                    if (!on) btn(cv, 'prof_use_' + p.id, right - 340, y + 8, 150, 42, () => svc.ask({ cmd: 'profile-use', id: p.id }).then(poll, (e) => say(e.message)), 21);
                    const sure = removing && removing.id === p.id && Date.now() - removing.at < 4000;
                    cv.roundRect(right - 176, y + 8, 160, 42, 21, sure ? C.red : C.pill);
                    cv.text(sure ? 'Press again' : 'Remove', right - 96, y + 36, 19, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'prof_del_' + p.id, right - 176, y + 8, 160, 42, () => {
                        if (!(removing && removing.id === p.id && Date.now() - removing.at < 4000)) { removing = { id: p.id, at: Date.now() }; return; }
                        removing = null;
                        svc.ask({ cmd: 'profile-remove', id: p.id }).then(poll, (e) => say(e.message));
                    }, 21);
                });
                const by = A.y + 68 + Math.min(5, list.length) * 66 + 6;
                if (list.length < 5) {
                    cv.roundRect(x0, by, 320, 52, 26, C.accent);
                    cv.text('Add a profile (QR code)', x0 + 160, by + 34, 21, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'prof_add', x0, by, 320, 52, phoneSignIn, 26);
                } else cv.text('5 profiles at most. Remove one to add another.', x0 + 8, by + 30, 18, C.grey, M);
            }

            /* ---------- the service ---------- */
            const signedIn = () => !!(st && st.account);
            const playing = () => !!(st && st.playback && PLAYING.indexOf(st.playback.state) >= 0);
            let polling = false;
            async function poll() {
                if (polling) return;
                polling = true;
                try {
                    st = await svc.ask({ cmd: 'status' });
                    trackResume();
                    svcErr = null; svcErrCode = null;
                    if (signedIn() && st.client && st.client.state === 'connected' && (!cats.length || (st.categories && st.categories.at !== catsAt))) {
                        const r = await svc.ask({ cmd: 'categories' });
                        cats = r.categories || []; catsAt = r.at;
                        if (catSel === null && cats.length) { const o = orderedCats(); catSel = (favs.length ? o[0] : cats.filter((c) => /qu[eé]bec/i.test(c.name))[0] || o[0]).id; }
                    }
                    if (!signedIn() && page !== 'signin' && page !== 'soon') page = 'signin';
                    // another profile in use: its own favourites and the rest, and nothing of the other's on the screen
                    if (signedIn() && (st.profile || null) !== curProfile) {
                        const first = curProfile === null;
                        curProfile = st.profile || null;
                        loadProfile(curProfile);
                        if (first && page === 'home') page = startPage();
                        if (!first) forget();
                    }
                    // signed in already: the QR page stays until the phone has sent a login that worked
                    const fresh = !!(phoneSince && st.lastSignIn && st.lastSignIn.ok && st.lastSignIn.at >= phoneSince);
                    if (fresh) forget();
                    if (signedIn() && page === 'signin' && (fresh || !phoneSince)) { phoneSince = 0; page = 'home'; say('Signed in'); }
                } catch (e) {
                    svcErr = e.message; svcErrCode = e.code || null;
                }
                polling = false;
                audioSync();
            }
            /* another account: nothing of the old one stays on the screen */
            function forget() {
                Object.keys(logos).forEach((k) => { delete logos[k]; }); logoQueue.length = 0; slotUse.length = 0;
                Object.keys(now).forEach((k) => { delete now[k]; });
                playingCh = null; playingFilm = null; detail = null; zapList = []; search.results = null; search.asked = '';
                cats = []; catsAt = 0; catSel = null; Object.keys(lists).forEach((k) => { delete lists[k]; });
                picked.movies = picked.series = null; Object.keys(told).forEach((k) => { delete told[k]; });
                Object.keys(vod).forEach((k) => { vod[k].cats = null; vod[k].sel = null; vod[k].lists = {}; });
            }
            function phoneSignIn() {
                phoneSince = signedIn() ? Date.now() : 0;
                go('signin');
                svc.ask({ cmd: 'signin-open' }).then(poll, (e) => say(e.message));
            }
            setInterval(guard('poll', poll), 1500);
            poll();
            // what the service plays: sound and picture settings
            const sendPrefs = () => svc.ask({ cmd: 'prefs', gain: Number(settingsGet('gain')) || 0, subs: true, even: false }).catch(() => {});
            setTimeout(sendPrefs, 1500);
            settings.onChange(guard('settings', (k) => {
                if (k === 'gain') sendPrefs();
                if (k === 'signout' && settingsGet('signout') === 'yes') {
                    settings.set('signout', 'no');
                    svc.ask({ cmd: 'stop' }).then(() => svc.ask({ cmd: 'signout' })).then(() => { cats = []; Object.keys(lists).forEach((k2) => { delete lists[k2]; }); page = 'signin'; say('Signed out: the login is deleted from this car'); }, () => {});
                }
            }));

            /** the categories your favourites come from first, then the provider's order */
            function orderedCats() {
                const mine = {};
                favs.forEach((f) => { mine[String(f.cat)] = true; });
                const shown = byOrder('live', cats).filter((c) => langOK(c.name) && !isHidden('live', c.id));
                if (order.live.length) return shown;   // your own order rules
                return shown.filter((c) => mine[String(c.id)]).concat(shown.filter((c) => !mine[String(c.id)]));
            }
            let catsPlaced = false;
            function loadList(cat) {
                if (!cat || (lists[cat] && (lists[cat].loading || Date.now() - lists[cat].at < 10 * 60000))) return;
                lists[cat] = { loading: true, at: Date.now(), channels: (lists[cat] && lists[cat].channels) || [] };
                svc.ask({ cmd: 'channels', cat }, 40000).then((r) => {
                    lists[cat] = r.error ? { at: Date.now(), error: r.error, channels: [] } : { at: Date.now(), channels: r.channels || [] };
                }, (e) => { lists[cat] = { at: Date.now(), error: e.message, channels: [] }; });
            }
            const shownList = (list) => (settingsGet('hevc') !== false ? list : list.filter((c) => !c.hevc));
            // films and series: no 3D release (two pictures side by side) while the language filter is on
            const vodShown = (list) => (langSet() === 'all' ? list : list.filter((it) => !LANGS.is3D(it.name)));
            // what is on now: the ids drawn this frame, asked in one go every 1.5 s
            let nowBusy = false;
            setInterval(guard('now', () => {
                if (nowBusy || !signedIn()) return;
                const t = Date.now() / 1000;
                const ids = Array.from(wantNow).filter((id) => { const v = now[id]; return !v || (v.now && v.now.stop < t) || (!v.now && Date.now() - (v.at || 0) > 600000); }).slice(0, 24);
                wantNow.clear();
                if (!ids.length) return;
                nowBusy = true;
                svc.ask({ cmd: 'now', ids }, 40000).then((r) => {
                    ids.forEach((id) => { const v = (r.now || {})[id]; now[id] = Object.assign({ at: Date.now() }, v || { now: null, next: null }); });
                }, () => {}).then(() => { nowBusy = false; });
            }), 1500);
            const nowOf = (id) => { wantNow.add(id); return now[id] || null; };

            /* ---------- logos: fetched by the service, made into plates here ---------- */
            const logos = {};          // key "id|w" -> { slot, plate, at } | { none } | { loading }
            const slotUse = [];        // slot -> key (least recently drawn reused)
            const logoQueue = [];
            let logoBusy = 0;
            function logoOf(c, size) {
                if (!c) return null;
                const key = c.id + '|' + size[0];
                const e = logos[key];
                if (e) { if (e.slot != null) e.at = Date.now(); return e.slot != null ? e : null; }
                logos[key] = { loading: true };
                logoQueue.push({ c, size, key });
                pumpLogos();
                return null;
            }
            function pumpLogos() {
                while (logoBusy < 2 && logoQueue.length) {
                    const q = logoQueue.shift();
                    if (!q.c.icon) { logos[q.key] = { none: true }; continue; }
                    logoBusy++;
                    svc.ask({ cmd: 'logo', id: q.c.id, icon: q.c.icon }, 30000).then((r) => {
                        const pic = r && r.img ? (q.c.cover ? LOGO.poster : LOGO.make)(Buffer.from(r.img, 'base64'), q.size[0], q.size[1]) : null;
                        if (!pic) { logos[q.key] = { none: true }; return; }
                        // a slot: a free one, or the least recently drawn
                        let slot = slotUse.length < LOGO_SLOTS ? slotUse.length : -1;
                        if (slot < 0) {
                            let oldest = Infinity;
                            slotUse.forEach((k, i) => { const e = logos[k]; const at = e && e.at || 0; if (at < oldest) { oldest = at; slot = i; } });
                            const old = slotUse[slot]; if (old) delete logos[old];
                        }
                        slotUse[slot] = q.key;
                        record.setImage(LOGO_ID0 + slot, pic.w, pic.h, pic.rgba);
                        logos[q.key] = { slot, id: LOGO_ID0 + slot, plate: pic.plate, colour: pic.colour, at: Date.now() };
                    }, () => { logos[q.key] = { none: true }; }).then(() => { logoBusy--; pumpLogos(); });
                }
            }

            /* ---------- what each watched channel turned out to be, for the tags and the filters ---------- */
            const SEEN_FILE = path.join(ctx.dataDir, 'seen.json');
            let seen = {};
            try { seen = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) || {}; } catch (e) { seen = {}; }
            const resOf = (w, h) => (w >= 3200 || h >= 2000 ? '4K' : w >= 1800 || h >= 1000 ? 'FHD' : w >= 1200 || h >= 700 ? 'HD' : 'SD');
            /* films ('m:' id) and series ('s:' id): kept from watching, else what the name says */
            function learnVod() {
                const pb = st && st.playback, f = playingFilm;
                if (!pb || pb.state !== 'playing' || pb.kind !== 'film' || !f || !pb.film || !pb.video || !(pb.video.w >= 16 && pb.video.h >= 16)) return;
                const id = f.kind === 'series' ? f.series : f.id;
                if (id == null || String(pb.film.id) !== String(f.id)) return;
                const key = (f.kind === 'series' ? 's:' : 'm:') + id, a = String((pb.audio && pb.audio.codec) || ''), old = seen[key] || {};
                const res = resOf(pb.video.w, pb.video.h), sound = /e-?ac-?3|ec-3/i.test(a) ? 'DOLBY+' : /ac-?3/i.test(a) ? 'DOLBY' : old.sound || '';
                if (old.res === res && old.sound === sound) return;
                seen[key] = { res, sound };
                try { fs.writeFileSync(SEEN_FILE, JSON.stringify(seen)); } catch (e) { /* kept for this run */ }
            }
            function vodTags(cv, kind, it, x, y) {
                const t = seen[(kind === 'series' ? 's:' : 'm:') + it.id] || {}, n = String(it.name || '');
                const res = t.res || (/\b(4k|uhd)\b/i.test(n) ? '4K' : /\b(fhd|1080p?)\b/i.test(n) ? 'FHD' : /\b(hd|720p?)\b/i.test(n) ? 'HD' : /\bsd\b/i.test(n) ? 'SD' : '');
                const sound = t.sound || (/atmos/i.test(n) ? 'ATMOS' : /dolby|\bdd\+?\b/i.test(n) ? 'DOLBY' : /\b5\.1\b/.test(n) ? '5.1' : '');
                let tx = x + 6, ty = y + 6;
                [res, sound].forEach((label) => {
                    if (!label) return;
                    const w = cv.textWidth(label, 15, B) + 14;
                    if (tx + w > x + 100 && tx > x + 6) { tx = x + 6; ty += 28; }
                    cv.roundRect(tx, ty, w, 24, 6, '#ffd60a');
                    cv.text(label, tx + w / 2, ty + 18, 15, '#000000', Object.assign({ align: 'center' }, B));
                    tx += w + 6;
                });
            }
            function learnChannel() {
                const pb = st && st.playback;
                if (!pb || pb.state !== 'playing' || pb.kind === 'film' || !playingCh || !pb.channel || String(pb.channel.uuid) !== String(playingCh.id)) return;
                const v = pb.video, a = String(pb.audioCodec || '');
                if (!v || !(v.w >= 16 && v.h >= 16)) return;
                const res = resOf(v.w, v.h), sound = /e-?ac-?3|ec-3/i.test(a) ? 'DOLBY+' : /ac-?3/i.test(a) ? 'DOLBY' : '', old = seen[playingCh.id];
                if (old && old.res === res && old.sound === sound) return;
                seen[playingCh.id] = { res, sound };
                try { fs.writeFileSync(SEEN_FILE, JSON.stringify(seen)); } catch (e) { /* kept for this run */ }
            }
            /* ---------- the sound tracks of the live channel, and the one chosen for it before ---------- */
            const TRACK_FILE = path.join(ctx.dataDir, 'tracks.json');
            let trackOf = {};
            try { trackOf = JSON.parse(fs.readFileSync(TRACK_FILE, 'utf8')) || {}; } catch (e) { trackOf = {}; }
            const LANGUAGES = { eng: 'English', dut: 'Dutch', nld: 'Dutch', hin: 'Hindi', ger: 'German', deu: 'German', fre: 'French', fra: 'French', spa: 'Spanish', ita: 'Italian', por: 'Portuguese', pol: 'Polish', tur: 'Turkish', ara: 'Arabic', pan: 'Punjabi', urd: 'Urdu', tam: 'Tamil', tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada', ben: 'Bengali', mar: 'Marathi', guj: 'Gujarati', rus: 'Russian', swe: 'Swedish', nor: 'Norwegian', dan: 'Danish' };
            /** [{ name, kind, on }] of the channel playing; [] before the stream has said so */
            function soundTracks() {
                const pb = st && st.playback;
                if (!pb || pb.kind === 'film' || !playingCh || !pb.channel || String(pb.channel.uuid) !== String(playingCh.id) || !Array.isArray(pb.tracks)) return [];
                const at = pb.track >= 0 && pb.track < pb.tracks.length ? pb.track : 0;
                return pb.tracks.map((t, i) => {
                    const l = String(t.lang || '').toLowerCase();
                    return { name: LANGUAGES[l] || (/^[a-z]{3}$/.test(l) && l !== 'und' ? l.toUpperCase() : 'Track ' + (i + 1)), kind: String(t.kind || '').replace(/ \(.*$/, ''), on: i === at };
                });
            }
            function chooseTrack(i) {
                const t = soundTracks();
                if (!t[i] || !playingCh) return;
                panel = null;
                if (t[i].on) return;
                trackOf[playingCh.id] = i;
                try { fs.writeFileSync(TRACK_FILE, JSON.stringify(trackOf)); } catch (e) { log.warn('sound track: ' + e.message); }
                say('Sound: ' + t[i].name);
                const back = playFrom;
                play(playingCh, null);                         // the channel is opened again with that track
                playFrom = back;
            }
            const fQuality = () => settingsGet('quality') || 'all', fSound = () => settingsGet('sound') || 'all';
            const filtering = () => fQuality() !== 'all' || fSound() !== 'all';
            // a watched channel goes by what it turned out to be; one not watched yet by what its name says
            function passes(c) {
                const q = fQuality(), snd = fSound(), t = seen[c.id], n = String(c.name || '');
                if (q !== 'all') {
                    const res = t ? t.res : /\b(4k|uhd)\b/i.test(n) ? '4K' : /\b(fhd|1080p?)\b/i.test(n) ? 'FHD' : /\b(hd|720p?)\b/i.test(n) ? 'HD' : /\bsd\b/i.test(n) ? 'SD' : '';
                    if (res !== q) return false;
                }
                if (snd === 'dolby' && !(t ? !!t.sound : /dolby|atmos|5\.1|\bdd\+?\b/i.test(n))) return false;
                return true;
            }
            const filt = (list) => (filtering() ? list.filter(passes) : list);
            function filterPills(cv, x, y) {
                const pill = (key, label, on, fn, px) => {
                    cv.roundRect(px, y, 164, 52, 26, on ? C.accent : C.pill);
                    cv.text(label, px + 82, y + 34, 19, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, key, px, y, 164, 52, fn, 26);
                };
                const next = (all, v) => all[(all.indexOf(v) + 1) % all.length];
                const again = () => { scroll.chans = 0; scroll.results = 0; Object.keys(scroll).forEach((k) => { if (k.indexOf('lsh_') === 0) scroll[k] = 0; }); };
                pill('f_quality', 'Quality: ' + (fQuality() === 'all' ? 'All' : fQuality()), fQuality() !== 'all', () => { settings.set('quality', next(QUALITY, fQuality())); again(); }, x);
                pill('f_sound', 'Sound: ' + (fSound() === 'all' ? 'All' : 'Dolby'), fSound() !== 'all', () => { settings.set('sound', next(SOUNDS, fSound())); again(); }, x + 174);
            }
            function tags(cv, c, x, y) {
                const t = seen[c.id];
                if (!t) return;
                let tx = x + 10;
                [t.res, t.sound].forEach((label) => {
                    if (!label) return;
                    const w = cv.textWidth(label, 15, B) + 14;
                    cv.roundRect(tx, y + 10, w, 24, 6, '#ffd60a');
                    cv.text(label, tx + w / 2, y + 28, 15, '#000000', Object.assign({ align: 'center' }, B));
                    tx += w + 6;
                });
            }

            /* ---------- Exit and the start-up picture ---------- */
            let splashAt = null;
            function exitApp() {
                stopPlay();
                splashAt = null; page = startPage(); favEdit = false; renaming = null;
                Promise.resolve(ui.close('MAIN')).catch((e) => log.warn('exit: ' + e));
            }
            // the living-room app's opening (0.5.0), silent here: ten strings light one after another and gather, the tile
            // comes, then the arrow, then the letters, and the mark glides to the top left as the first page appears.
            // The times are those of the TV app's start-up tone. Drawn last, on top
            const STRINGS = [0.09, 0.15, 0.22, 0.28, 0.35, 0.41, 0.48, 0.54, 0.61, 0.67];
            const ease = (p) => { p = Math.max(0, Math.min(1, p)); return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
            function drawSplash(cv, fullH) {
                if (splashAt === null) splashAt = Date.now();
                const t = (Date.now() - splashAt) / 1000;
                if (t >= 3.45) return;
                const cx = W / 2, cy = fullH / 2;
                cv.fillRect(0, 0, W, fullH, A_('#000000', 1 - (t - 3.02) / 0.4));
                // the glow: up with each bell, gone by the time the mark leaves
                const bell = [0.84, 1.18, 1.54].filter((b) => t >= b).pop();
                const glow = bell ? Math.max(0, 0.45 + 0.55 * Math.max(0, 1 - (t - bell) / 0.3)) * Math.max(0, Math.min(1, (2.9 - t) / 0.9)) : 0;
                if (glow > 0) for (let r = 340; r >= 130; r -= 15) cv.circle(cx, cy, r, A_('#e0142c', 0.018 * glow));
                if (t < 0.85) STRINGS.forEach((at, i) => {
                    if (t < at) return;
                    const g = ease((t - 0.74) / 0.11), fresh = Math.max(0, 1 - (t - at) / 0.22), h = (90 + i * 20) * (1 - 0.4 * g);
                    const x = cx + (i - 4.5) * 36 * (1 - g) + Math.sin(fresh * 9) * 5 * fresh;
                    cv.fillRect(x - 2 - 3 * fresh, cy - h / 2, 4 + 6 * fresh, h, A_('#e0142c', (0.55 + 0.45 * fresh) * (1 - g)));
                });
                if (t < 0.83) return;
                const m = ease((t - 2.2) / 1), al = 1 - Math.max(0, (t - 3.15) / 0.3);
                const z = (190 * (0.78 + 0.22 * Math.min(1, (t - 0.83) / 0.16))) * (1 - 0.66 * m), u = z / 130;
                const px = cx + (84 - cx) * m, py = cy + (64 - cy) * m, x = px - z / 2, y = py - z / 2;
                cv.roundRect(x, y, z, z, 30 * u, A_('#e0203a', al));
                if (t >= 1.17) {
                    const k = 1 + 0.35 * Math.max(0, 1 - (t - 1.17) / 0.12), tx = (v) => px + (v - 65) * u * k, ty = (v) => py + (v - 65) * u * k;
                    cv.quad([[tx(34), ty(27)], [tx(112), ty(64)], [tx(112), ty(66)], [tx(34), ty(103)]], A_('#111114', al));
                }
                if (t >= 1.53) cv.text('HT', x + 55 * u, y + 75 * u, Math.max(8, Math.round(29 * u)), A_('#ffffff', al * Math.min(1, (t - 1.53) / 0.1)), Object.assign({ align: 'center' }, B));
            }

            /* ---------- playing ---------- */
            const audio = createCarAudio(ctx.signals, log, path.join(ctx.dataDir, 'audio.json'));
            function audioSync() { audio.want(playing()); }
            process.once('exit', () => { try { audio.want(false); } catch (e) { /* ending */ } });
            function play(c, list) {
                if (!c) return;
                playingCh = { id: c.id, name: (favs.filter((f) => f.id === c.id)[0] || {}).alias || c.name, icon: c.icon || '', cat: c.cat || '' };
                playingFilm = null;
                if (list) zapList = list;
                if (page !== 'player') playFrom = page;   // 0.6.0: the page the channel was started from, where the arrow and Stop return
                page = 'player'; panel = null; overlayUntil = Date.now() + 6000;
                svc.ask({ cmd: 'play', id: c.id, name: c.name, track: trackOf[c.id] || 0, buffer: settingsGet('smart') ? SMART_S : BUFFER_S }).then(poll, (e) => say(e.message));
            }
            const backPage = () => (playFrom === 'detail' && !detail) || !playFrom || playFrom === 'player' ? 'home' : playFrom;   // 0.6.0
            function stopPlay() {
                trackResume(); saveResume(true);
                svc.ask({ cmd: 'stop' }).then(poll, () => {});
                const wasFilm = !!playingFilm;
                playingCh = null; playingFilm = null;
                if (page === 'player') page = backPage();
            }
            function zap(dir) {
                if (isFilm()) { skip(dir * 30); return; }   // a film: the steering wheel's skip moves 30 s
                if (!playingCh || !zapList.length) return;
                const i = zapList.findIndex((c) => c.id === playingCh.id);
                const n = zapList[((i < 0 ? 0 : i) + dir + zapList.length) % zapList.length];
                if (n) { play(n, null); say((dir > 0 ? 'Next: ' : 'Previous: ') + short(n.name)); }
            }
            const wheel = WHEEL.createWheel({ zap: guard('zap', zap), active: () => !!settingsGet('wheel') && playing() });
            if (ctx.signals && ctx.signals.watch) {
                const h = {}; h[WHEEL.FIELD] = guard('wheel', (v) => wheel.onSwitch(v));
                ctx.signals.watch(WHEEL.IFACE, '1', h, log).catch(() => {});
            }
            try { park.start(ctx.signals, log); } catch (e) { log.warn('park: ' + e.message); }
            const pictureAllowed = () => park.isParked();
            // the video file named to the renderer once it can show video and the player has made the file, and named again
            // whenever the file is another one (renderd.js names it again after a reconnect). The renderer keeps the file
            // it opened: the service deletes the file when a channel ends (native/ht-iptv/player.js) and the next
            // channel's player makes a new one, so a channel change left the first channel's last picture on screen
            let videoIno = null;
            const gpuVideo = () => { const g = ctx.display && ctx.display.gpu; return !!(g && g.ready && g.native && g.info && g.info.video); };
            function videoReady() {
                const g = ctx.display && ctx.display.gpu;
                if (!g || !g.ready || !g.native || !g.info || !g.info.video) return false;
                let ino = null;
                try { ino = fs.statSync(VIDEO_FILE).ino; } catch (e) { /* not made yet, or between two channels */ }
                if (ino == null) return false;
                if (ino !== videoIno) {
                    g.video(VID, VIDEO_FILE); fv.video(VID, VIDEO_FILE); videoIno = ino;
                    log.info('video: ' + VIDEO_FILE + ' (inode ' + ino + ') named to the renderer');
                }
                return true;
            }

            /* ---------- scrolling (a finger dragged on a list) ---------- */
            let drag = null, dragged = 0, scrub = null;   // scrub: a finger on a film's progress bar { r, pos }
            const regions = [];          // drawn each frame: { key, x, y, w, h, max (px) }
            const onDrag = guard('touch', (phase, x, y) => {
                // a film's progress bar: the whole gesture is the bar's, the picture goes where the finger lifts
                if (scrub || phase === 1) {
                    const sr = scrub ? scrub.r : regions.filter((g) => g.seek && x >= g.x && x < g.x + g.w && y >= g.y && y < g.y + g.h)[0];
                    if (sr) {
                        const s = sr.seek, p = Math.max(0, Math.min(s.d - 5, (x - s.x) / s.w * s.d));
                        if (phase === 3) { scrub = null; filmCmd('film-seek', { pos: Math.floor(p) }); }
                        else scrub = { r: sr, pos: p };
                        overlayUntil = Date.now() + 6000;
                        return true;
                    }
                }
                if (phase === 1) {
                    // 0.4.0: every scroll region under the finger; the first move says which one (a shelf goes sideways, the page up and down)
                    const hits = regions.filter((g) => !g.seek && x >= g.x && x < g.x + g.w && y >= g.y && y < g.y + g.h);
                    clearTimeout(held); if (holding) { holding = false; dragged = 0; }
                    if (page === 'favs' && favTab === 'live' && !favEdit && !renaming && hits.some((r) => r.key === 'fgrid')) {
                        held = setTimeout(() => { if (page === 'favs' && !(drag && drag.moved)) { favEdit = true; holding = true; dragged = Date.now() + 3600000; } }, 700);
                    }
                    drag = hits.length ? { c: hits.map((r) => ({ key: r.key, max: r.max, s0: scroll[r.key] || 0, axis: r.axis === 'x' ? 'x' : 'y' })), x0: x, y0: y, pick: null, moved: false } : null;
                    return false;
                }
                if (phase === 3) { clearTimeout(held); if (holding) { holding = false; dragged = Date.now(); drag = null; return true; } }
                if (!drag) return false;
                if (phase === 2) {
                    const dx = drag.x0 - x, dy = drag.y0 - y;
                    if (!drag.pick && Math.max(Math.abs(dx), Math.abs(dy)) > 12) {
                        drag.pick = drag.c.filter((r) => r.axis === (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'))[0] || false;
                        drag.moved = !!drag.pick; clearTimeout(held);
                    }
                    if (drag.pick) { scroll[drag.pick.key] = Math.max(0, Math.min(drag.pick.max, drag.pick.s0 + (drag.pick.axis === 'x' ? dx : dy))); dragged = Date.now(); }
                    return drag.moved;
                }
                const took = drag.moved;
                drag = null;
                return took;
            });
            // over the full view, the kit's page (claimed first, under it) gets the touches: they go to the full view,
            // from the page's logical px to the screen's (as mgu-render places it) and on to the view's
            if (typeof ctx.onTouch === 'function') ctx.onTouch(guard('touch', (phase, x, y) => {
                const pl = ctx.display && ctx.display.place;
                if (!fv.shown() || !pl) return onDrag(phase, x, y);
                const sx = (pl.x || 0) + (pl.ox || 0) + x * pl.scale, sy = (pl.y || 0) + (pl.oy || 0) + y * pl.scale;
                fv.touch(phase, sx / fv.scale, sy / fv.scale);
                return true;
            }));
            const tap = (fn) => () => { if (Date.now() - dragged < 250) return; fn(); };
            // on the full view (lib/fullview.js) the targets are its own; on the page, the kit's
            const btn = (cv, key, x, y, w, h, fn, r) => cv.fv ? (cv.fv.push({ key, x: x - 4, y: y - 4, w: w + 8, h: h + 8, run: guard(key, tap(fn)) }), cv)
                : FS.button(cv, key, x, y, w, h, guard(key, tap(fn)), { r: r != null ? r : 16, slop: 4 });

            /* ---------- the player over the whole screen (lib/fullview.js) ---------- */
            const fv = createFullView({ RenderClient, Recorder: record.Recorder, appId: 'ht_iptv', log, W, off: 'MGU_EMU_CLOSED' in process.env,
                onTouch: onDrag, onCcu: () => { overlayUntil = Date.now() + 6000; } });
            // the player page, the app's page shown and in front (not under Settings, not left with HOME)
            // full screen or the app's page: the player's toggle (its top bar), kept across runs
            const FULL_FILE = path.join(ctx.dataDir, 'fullscreen.json');
            let fullOn = true;
            try { fullOn = JSON.parse(fs.readFileSync(FULL_FILE, 'utf8')).on !== false; } catch (e) { /* first run: full screen */ }
            function setFull(on) { fullOn = !!on; try { fs.writeFileSync(FULL_FILE, JSON.stringify({ on: fullOn })); } catch (e) { /* kept for this run */ } }
            // 0.2.0: the picture's shape on the 1920 x 720 screen: 'fit' (the whole picture, black bars at the sides), 'zoom' (half way: less bar, a little cut off
            // at the top and bottom), 'fill' (the screen is filled, the picture is cut at the top and bottom). Kept between runs; a button on the player's top row.
            const SHAPE_FILE = path.join(ctx.dataDir, 'shape.json');
            let shape = 'fill';
            try { const m = JSON.parse(fs.readFileSync(SHAPE_FILE, 'utf8')).mode; if (m === 'orig' || m === 'fit' || m === 'zoom' || m === 'fill') shape = m; } catch (e) { /* first run */ }
            fullOn = shape !== 'orig';
            function setShape(m) { shape = m; setFull(m !== 'orig'); try { fs.writeFileSync(SHAPE_FILE, JSON.stringify({ mode: m })); } catch (e) { /* kept for this run */ } }
            // the player's frame size, from its frame file's header (mgu-render PROTOCOL.md "Video": magic, version, w, h), read once per file
            let picDim = null, picIno = null, picAt = 0;
            function picSize() {
                // 0.2.4: read again every half second: the frame file's inode can come back for the next film (tmpfs), which kept the first film's size
                const nowT = Date.now();
                if (picDim && picIno === videoIno && nowT - picAt < 500) return picDim;
                picAt = nowT;
                try {
                    const fd = fs.openSync(VIDEO_FILE, 'r'), b = Buffer.alloc(16);
                    try { fs.readSync(fd, b, 0, 16, 0); } finally { fs.closeSync(fd); }
                    if (b.readUInt32LE(0) === 0x4656474d) {
                        const w = b.readUInt32LE(8), h = b.readUInt32LE(12);
                        if (w >= 16 && h >= 16 && w <= 4096 && h <= 4096) { picDim = { w, h }; picIno = videoIno; return picDim; }
                    }
                } catch (e) { /* the frame file is 0600 and the player's (nobody): this app cannot read it */ }
                // 0.2.5: so the size the service reports for the stream (the picture keeps that shape)
                const sv = srcVideo;
                if (sv && sv.w >= 16 && sv.h >= 16) return { w: sv.w, h: sv.h };
                return null;
            }
            let srcVideo = null;
            // where the video goes in the area w x h: the renderer keeps the picture's shape inside the rect, so a rect of the shape wanted, centred, does it
            function videoRect(w, h) {
                const d = picSize();
                if (!d || shape === 'fit' || shape === 'orig') return { x: 0, y: 0, w, h };
                const sFit = Math.min(w / d.w, h / d.h), sFill = Math.max(w / d.w, h / d.h);
                const s = shape === 'fill' ? sFill : (sFit + sFill) / 2;
                const rw = d.w * s, rh = d.h * s;
                return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
            }
            const fvWanted = () => fullOn && page === 'player' && ui.isVisible('MAIN') && !ui.isVisible('SETTINGS') && (!ui.hasFocus || ui.hasFocus('MAIN'));
            // while the full view is up the page's own layer is hidden: mgu-render puts a layer on top when its connection
            // makes it, and the page's reconnects (the kit app sent back and forth) put it back over the picture, black,
            // with the kit's header; hidden, it also claims no touch. The kit shows it again on its own events only, so
            // it is shown again here once the full view goes
            let pageHidden = false;
            function syncFull() {
                fv.update(fvWanted());
                const g = ctx.display && ctx.display.gpu;
                if (!g) return;
                const hide = fv.shown();
                if (hide && g.visible) { g.show(false); pageHidden = true; }
                else if (!hide && pageHidden) {
                    pageHidden = false;
                    if (typeof ctx.display._syncVisible === 'function') ctx.display._syncVisible(); else g.show(true);
                }
            }
            ui.onVisible(guard('fullview', syncFull));
            setInterval(guard('fullview', syncFull), 500);

            /* ---------- drawing pieces ---------- */
            function glass(cv, x, y, w, h, r, fill) { cv.roundRect(x, y, w, h, r, fill || C.card); }
            function plate(cv, c, x, y, size, r, corners) {
                const lg = logoOf(c, size);
                if (lg) {
                    cv.image(lg.id, x, y, size[0], size[1]);
                    // the kit draws pictures square: each corner given back to the page, then rounded in the plate's colour
                    const rr = r || 14, w = size[0], h = size[1];
                    const cs = corners === 'top' ? [[x, y, 270], [x + w - rr, y, 0]] : corners === 'all'
                        ? [[x, y, 270], [x + w - rr, y, 0], [x + w - rr, y + h - rr, 90], [x, y + h - rr, 180]] : [];
                    cs.forEach((k) => {
                        cv.fillRect(k[0], k[1], rr, rr, C.bg);
                        const cx = k[2] === 270 || k[2] === 180 ? k[0] + rr : k[0], cy = k[2] === 270 || k[2] === 0 ? k[1] + rr : k[1];
                        cv.arc(cx, cy, 0, rr, k[2], k[2] + 90, lg.plate);
                    });
                    return lg;
                }
                cv.roundRect(x, y, size[0], size[1], r || 14, '#2c2c30');
                cv.text(fit(cv, short(c.name), 18, size[0] - 20, B), x + size[0] / 2, y + size[1] / 2 + 7, 18, C.grey, Object.assign({ align: 'center' }, B));
                return null;
            }
            function progress(cv, x, y, w, n) {
                const t = Date.now() / 1000;
                if (!n || !n.now) return;
                const f = Math.max(0, Math.min(1, (t - n.now.start) / Math.max(1, n.now.stop - n.now.start)));
                cv.fillRect(x, y, w, 4, '#46464c');
                cv.fillRect(x, y, Math.round(w * f), 4, C.text);
            }
            /* ---------- films and series (the service's film.js plays them) ---------- */
            const vod = { movies: { cats: null, sel: null, lists: {}, err: null, errAt: 0, busy: false },
                series: { cats: null, sel: null, lists: {}, err: null, errAt: 0, busy: false } };
            function saveResume(force) {
                if (!force && Date.now() - resumeSaved < 10000) return;
                resumeSaved = Date.now();
                const keep = {};
                Object.keys(resume).sort((a, b) => resume[b].at - resume[a].at).slice(0, 200).forEach((k) => { keep[k] = resume[k]; });
                resume = keep;
                try { fs.writeFileSync(RESUME_FILE, JSON.stringify(resume)); } catch (e) { log.warn('resume: ' + e.message); }
            }
            function trackResume() {
                const pb = st && st.playback;
                if (!playingFilm || !pb || pb.kind !== 'film') return;
                const d = pb.duration || playingFilm.duration || 0;
                if (pb.state === 'ended' || (d && pb.pos > d - 60)) { if (resume[playingFilm.key]) { delete resume[playingFilm.key]; saveResume(true); } return; }
                if (pb.pos > 10 && (pb.state === 'playing' || pb.state === 'paused')) {
                    if (pb.pos > 60) noteWatched(playingFilm);
                    resume[playingFilm.key] = { pos: Math.floor(pb.pos), dur: Math.floor(d), at: Date.now(),
                        f: { kind: playingFilm.kind, id: playingFilm.id, ext: playingFilm.ext, name: playingFilm.name, duration: playingFilm.duration || d || null, key: playingFilm.key, series: playingFilm.series, poster: playingFilm.poster } };
                    saveResume(pb.state === 'paused');
                }
            }
            const VC = { movies: ['film-cats', 'films'], series: ['series-cats', 'series'] };
            /* ---------- For you: five films and five series picked in the car from what was watched and saved ---------- */
            function noteWatched(f) {
                const kind = f.kind === 'series' ? 'series' : 'movies', id = kind === 'series' ? (f.series || f.id) : f.id;
                if (watched[0] && watched[0].kind === kind && String(watched[0].id) === String(id)) return;
                watched = [{ kind, id, name: String(f.name || '').replace(/\s+S\d+ E.*$/, '') }].concat(watched.filter((x) => !(x.kind === kind && String(x.id) === String(id)))).slice(0, 100);
                try { fs.writeFileSync(HIST_FILE, JSON.stringify(watched)); } catch (e) { log.warn('history: ' + e.message); }
            }
            function seeds(kind) {
                const out = [], had = {};
                const add = (x) => { if (x.id != null && !had[x.id]) { had[x.id] = 1; out.push({ kind, id: x.id, name: x.name }); } };
                watched.filter((x) => x.kind === kind).forEach(add);
                Object.keys(resume).map((k) => resume[k]).filter((r) => r && r.f && (r.f.kind === 'series') === (kind === 'series')).sort((a, b) => b.at - a.at)
                    .forEach((r) => add({ id: kind === 'series' ? (r.f.series || r.f.id) : r.f.id, name: String(r.f.name || '').replace(/\s+S\d+ E.*$/, '') }));
                vfavs.filter((f) => f.kind === kind).forEach(add);
                return out;
            }
            const baseName = (n) => String(n || '').toLowerCase().replace(/^\s*[a-z]{2,3}\s*[|:-]\s*/, '').replace(/[([].*$/, '').replace(/\b(4k|uhd|fhd|hd)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
            const words = (v) => String(v || '').toLowerCase().split(/[,\/|&]+/).map((x) => x.trim()).filter(Boolean);
            const infoOf = (kind, id) => svc.ask({ cmd: kind === 'movies' ? 'film-info' : 'series-info', id }, 35000).then((r) => r.info || {}, () => ({}));
            async function pick(kind, taste) {
                const cr = await svc.ask({ cmd: VC[kind][0] }, 70000);
                const cats = (cr.categories || []).filter((c) => langOK(c.name) && !isHidden(kind, c.id)).map((c, i) => ({ c, i, h: isHi(c.name) ? 0 : 1 })).sort((a, b) => a.h - b.h || a.i - b.i).map((x) => x.c);
                const mine = seeds(kind), mineId = {}, seen = {}, pool = [];
                mine.forEach((m) => { mineId[m.id] = m.name; seen[baseName(m.name)] = 1; });
                for (const c of byOrder(kind, cats).slice(0, 8)) {                  // the first shown categories, one at a time
                    const r = await svc.ask({ cmd: VC[kind][1], cat: c.id }, 130000).catch(() => ({}));
                    const items = r[VC[kind][1]] || [], own = items.filter((x) => mineId[x.id] !== undefined);
                    items.forEach((x) => pool.push({ x, w: own.length, like: own.length ? mineId[own[0].id] : '' }));
                }
                const first = (p) => p.w * 10 + (Number(p.x.rating) || 0) + (Number(p.x.year) || 2000) / 10 - 200;
                const had = {}, top = [];
                pool.sort((a, b) => first(b) - first(a)).some((p) => { const n = baseName(p.x.name); if (mineId[p.x.id] === undefined && !seen[n] && !had[n]) { had[n] = 1; top.push(p); } return top.length >= 16; });
                for (const p of top) {
                    const f = await infoOf(kind, p.x.id); p.score = first(p) / 4; let best = 0;
                    taste.forEach((t) => { const n = words(f.genre).filter((g) => t.genre.indexOf(g) >= 0).length * 3; p.score += n; if (n > best) { best = n; p.like = t.name; } });
                }
                return top.sort((a, b) => b.score - a.score).slice(0, 5).map((p) => Object.assign({}, p.x, { like: p.like }));
            }
            function buildRec(force) {
                const sm = seeds('movies'), ss = seeds('series');
                const sig = new Date().toDateString() + '|' + sm.concat(ss).map((m) => m.kind + m.id).join(',');
                if (rec.busy || (!force && rec.sig === sig) || (!sm.length && !ss.length)) return;
                rec.busy = true; rec.err = null;
                (async () => {
                    const taste = [];
                    for (const m of sm.slice(0, 4).concat(ss.slice(0, 4))) { const f = await infoOf(m.kind, m.id); taste.push({ name: m.name, genre: words(f.genre) }); }
                    const movies = await pick('movies', taste), series = await pick('series', taste);
                    rec = { sig, movies, series, busy: false, err: null };
                })().catch((e) => { rec.busy = false; rec.err = e.message; });
            }
            function loadVodCats(kind) {
                const v = vod[kind];
                if (v.cats || v.busy || (v.err && Date.now() - v.errAt < 15000)) return;
                v.busy = true;
                svc.ask({ cmd: VC[kind][0] }, 70000).then((r) => {
                    if (r.error && !(r.categories || []).length) { v.err = r.error; v.errAt = Date.now(); return; }
                    // 0.6.4: the Hindi categories first (Movies and Series, and so the Home rows), the provider's order kept inside each group
                    v.cats = (r.categories || []).map((c, i) => ({ c, i, h: isHi(c.name) ? 0 : 1 })).sort((a, b) => a.h - b.h || a.i - b.i).map((x) => x.c); v.err = null;
                    const first = v.cats.filter((c) => langOK(c.name))[0];
                    if (v.sel === null && first) v.sel = first.id;
                }, (e) => { v.err = e.message; v.errAt = Date.now(); }).then(() => { v.busy = false; });
            }
            const byYear = (list) => list.slice().sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || (Number(b.added) || 0) - (Number(a.added) || 0));
            /* search results under their category, the categories in the order their best match came */
            function grouped(list, nameOf, rowH) {
                const names = [], by = {}, out = [];
                list.forEach((x) => { const n = nameOf(x) || 'Other'; if (!by['.' + n]) { by['.' + n] = []; names.push(n); } by['.' + n].push(x); });
                let y = 0;
                names.forEach((n) => {
                    out.push({ title: n + '  (' + by['.' + n].length + ')', y, h: 34 }); y += 34;
                    by['.' + n].forEach((x) => { out.push({ it: x, y, h: rowH }); y += rowH; });
                });
                return { rows: out, height: y };
            }
            function loadVodList(kind, cat) {
                const v = vod[kind];
                if (cat == null) return null;
                const L = v.lists[cat];
                if (L && (L.loading || (!L.error && Date.now() - L.at < 600000) || (L.error && Date.now() - L.at < 15000))) return L;
                v.lists[cat] = { loading: true, at: Date.now(), items: L ? L.items : [] };
                svc.ask({ cmd: VC[kind][1], cat }, 130000).then((r) => { v.lists[cat] = { at: Date.now(), items: byYear(r[VC[kind][1]] || []), error: r.error || null }; },
                    (e) => { v.lists[cat] = { at: Date.now(), items: [], error: e.message }; });
                return v.lists[cat];
            }
            function openDetail(kind, item) {
                const d = detail = { kind, item, info: null, error: null, season: null, from: (page === 'rec' || page === 'favs' || page === 'home' || page === 'search') ? page : kind };
                page = 'detail'; scroll.eps = 0;
                svc.ask({ cmd: kind === 'movies' ? 'film-info' : 'series-info', id: item.id }, 35000).then((r) => {
                    if (detail !== d) return;
                    if (r.error) d.error = r.error;
                    else { d.info = r.info; if (kind === 'series' && r.info.seasons && r.info.seasons.length) d.season = r.info.seasons[0].n; }
                }, (e) => { if (detail === d) d.error = e.message; });
            }
            function playFilm(f, start) {
                playingFilm = f; playingCh = null; panel = null;
                if (page !== 'player') playFrom = page;
                page = 'player'; overlayUntil = Date.now() + 6000;
                svc.ask({ cmd: 'film-play', kind: f.kind, id: f.id, ext: f.ext, name: f.name, start: Math.floor(start || 0), duration: f.duration || 0 }).then(poll, (e) => say(e.message));
            }
            function filmCmd(cmd, extra) { svc.ask(Object.assign({ cmd }, extra || {})).then(poll, (e) => say(e.message)); }
            function skip(dt) {
                const pb = st && st.playback;
                if (!isFilm() || !pb) return;
                const d = pb.duration || 0;
                let t = (pb.pos || 0) + dt;
                if (d) t = Math.min(t, d - 5);
                filmCmd('film-seek', { pos: Math.max(0, Math.floor(t)) });
            }
            function posterAt(cv, kind, it, x, y, size) {
                const lg = it.poster ? logoOf({ id: (kind === 'series' ? 's' : 'f') + it.id, icon: it.poster, cover: true }, size) : null;
                if (lg) cv.image(lg.id, x, y, size[0], size[1]);
                else {
                    cv.roundRect(x, y, size[0], size[1], 10, '#2c2c30');
                    cv.text(fit(cv, short(it.name || ''), 15, size[0] - 16, B), x + size[0] / 2, y + size[1] / 2 + 6, 15, C.grey, Object.assign({ align: 'center' }, B));
                }
                if (size[0] >= 100) vodTags(cv, kind, it, x, y);
            }
            /** 0.6.2: a heart on a poster's top right corner: a tap adds / removes the film or series as a favourite (registered before the poster's own tap) */
            function posterHeart(cv, kind, it, x, y, pw) {
                const on = isVFav(kind, it.id), hx = x + pw - 42, hy = y + 6, cx = hx + 18, cy = hy + 17, hc = on ? C.accent : '#ffffff';
                cv.circle(cx, cy + 1, 18, A_('#000000', 0.55));
                cv.circle(cx - 4.5, cy - 2, 5.5, hc); cv.circle(cx + 4.5, cy - 2, 5.5, hc);
                cv.line(cx - 9, cy, cx, cy + 9, 5.5, hc); cv.line(cx + 9, cy, cx, cy + 9, 5.5, hc);
                if (!on) { cv.circle(cx - 4.5, cy - 2, 2.6, '#202024'); cv.circle(cx + 4.5, cy - 2, 2.6, '#202024'); }
                btn(cv, 'pheart_' + kind + it.id, hx - 6, hy - 6, 48, 48, () => toggleVFav(kind, it), 20);
            }
            /** text cut into lines that fit w, at most n (the last one ends with ...) */
            function wrapText(cv, text, size, w, o, n) {
                const words = String(text || '').replace(/\s+/g, ' ').trim().split(' '), out = [];
                let line = '';
                for (let i = 0; i < words.length && out.length < n; i++) {
                    const t = line ? line + ' ' + words[i] : words[i];
                    if (cv.textWidth(t, size, o) <= w || !line) { line = t; continue; }
                    out.push(line); line = words[i];
                }
                if (line && out.length < n) out.push(line);
                else if (line && out.length) out[n - 1] = fit(cv, out[n - 1] + ' ' + line, size, w, o);
                return out.filter(Boolean);
            }
            /** what was started and not finished, newest first */
            const unfinished = (kind) => Object.keys(resume).map((k) => resume[k]).filter((r) => r && r.f && r.pos > 10 && r.dur && r.pos < r.dur - 60 && (!kind || (r.f.kind === 'series') === (kind === 'series'))).sort((a, b) => b.at - a.at).slice(0, 12);
            /* 0.6.0: the title tapped, told about on the right 30% of Movies and Series: the first tap shows it, the second opens it */
            const picked = { movies: null, series: null }, told = {};
            const contItem = (r) => ({ id: r.f.series || r.f.id, name: r.f.series ? String(r.f.name || '').replace(/\s+S\d+ E\d+$/, '') : r.f.name, poster: r.f.poster || '', ext: r.f.ext });
            const isPicked = (kind, it, row) => { const p = picked[kind]; return !!p && String(p.it.id) === String(it.id) && p.row === row; };
            function pickTitle(kind, it, row, res) { picked[kind] = { it, row, res: res || null }; }
            function tellOf(kind, id) {
                const k = kind + id, t = told[k];
                if (t && (t.info || t.loading || Date.now() - t.at < 20000)) return t;
                const n = told[k] = { at: Date.now(), loading: true, info: null, error: null };
                svc.ask({ cmd: kind === 'movies' ? 'film-info' : 'series-info', id }, 35000).then((x) => { n.loading = false; n.at = Date.now(); if (x.error) n.error = x.error; else n.info = x.info || {}; }, (e) => { n.loading = false; n.at = Date.now(); n.error = e.message; });
                const all = Object.keys(told); if (all.length > 60) delete told[all[0]];
                return n;
            }
            const sideWidth = (gw) => Math.round(gw * 0.3);
            function drawSide(cv, A, x, y, w, kind) {
                const p = picked[kind], h = A.bottom - y;
                cv.roundRect(x, y, w, h, 18, '#141416');
                if (!p) { cv.text('Tap a title to read about it', x + w / 2, y + h / 2, 18, C.grey, Object.assign({ align: 'center' }, M)); return; }
                const it = p.it, t = tellOf(kind, it.id), info = t.info || {}, tx = x + 22, tw = w - 44, by = A.bottom - 68;
                let ty = y + 38;
                wrapText(cv, info.name || it.name, 25, tw, B, 2).forEach((l) => { cv.text(l, tx, ty, 25, C.text, B); ty += 31; });
                const rating = info.rating || it.rating, facts = [info.year || it.year, info.duration ? dur(info.duration) : null, rating && Number(rating) ? 'Rating ' + Number(rating).toFixed(1) : null].filter(Boolean).join('  ·  ');
                if (facts) { cv.text(fit(cv, facts, 17, tw, M), tx, ty, 17, '#c8c8cc', M); ty += 26; }
                if (info.genre) { cv.text(fit(cv, info.genre, 16, tw, M), tx, ty, 16, C.grey, M); ty += 26; }
                ty += 6;
                const room = Math.max(1, Math.floor((by - 12 - ty) / 25) + 1);
                if (t.info) wrapText(cv, info.plot || 'No description from your provider.', 17, tw, M, room).forEach((l) => { cv.text(l, tx, ty + 6, 17, '#dcdce0', M); ty += 25; });
                else cv.text(fit(cv, t.error ? 'Could not load the description' : 'Loading...', 17, tw, M), tx, ty + 6, 17, C.grey, M);
                // Play or Resume, and the page with everything about it
                const movie = kind === 'movies', f = movie ? { kind: 'movie', id: it.id, ext: info.ext || it.ext, name: info.name || it.name, duration: info.duration || null, key: 'movie:' + it.id, poster: it.poster || info.poster } : null;
                const res = p.res ? resume[p.res.f.key] || p.res : movie ? resume['movie:' + it.id] : unfinished('series').filter((q) => String(q.f.series) === String(it.id))[0];
                const go2 = res && res.pos > 10 ? ['Resume ' + hms(res.pos), () => playFilm(res.f || f, res.pos)] : movie ? ['Play', () => playFilm(f, 0)] : null;
                const list = (go2 ? [go2.concat(true)] : []).concat([[movie ? 'Details' : 'Episodes', () => openDetail(kind, it), !go2]]);
                const bw = (tw - (list.length - 1) * 10) / list.length;
                list.forEach((b, i) => {
                    const bx = tx + i * (bw + 10);
                    cv.roundRect(bx, by, bw, 52, 26, b[2] ? C.accent : A_('#ffffff', 0.16));
                    cv.text(fit(cv, b[0], 18, bw - 20, B), bx + bw / 2, by + 33, 18, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'side_' + kind + i, bx, by, bw, 52, b[1], 26);
                });
            }
            /** 0.4.0: the assortment as shelves (Apple TV): a row of posters per category, the rows scroll sideways, the page up and down */
            function drawShelves(cv, A, x0, kind) {
                const v = vod[kind];
                loadVodCats(kind);
                cv.text(kind === 'movies' ? 'Movies' : 'Series', x0 + 8, A.y + 38, 32, C.text, B);
                const spx = x0 + 250, spw = Math.min(460, A.right - spx);
                cv.roundRect(spx, A.y + 4, spw, 46, 23, C.pill);
                icon(cv, 'search', spx + 28, A.y + 27, C.grey);
                cv.text('Search channels, movies, series', spx + 54, A.y + 35, 20, '#7a7a82', M);
                btn(cv, 'vsearch_' + kind, spx, A.y + 4, spw, 46, () => { setSearchMode(kind); go('search'); }, 23);
                const top = A.y + 66, all = A.right - x0, sideW = sideWidth(all), gw = all - sideW - 22, R = x0 + gw, [pw, ph] = POSTER.shelf, gap = 16, shH = 38 + ph + 69 + 12;
                const cl = byOrder(kind, v.cats || []).filter((c) => langOK(c.name) && !isHidden(kind, c.id));
                customisePill(cv, A.right - 154, A.y + 4, 154, 46, kind);
                // movies or series asked from the provider again, categories and lists
                cv.roundRect(A.right - 298, A.y + 4, 130, 46, 23, C.pill);
                cv.text(v.busy ? 'Loading...' : 'Refresh', A.right - 233, A.y + 34, 19, C.text, Object.assign({ align: 'center' }, B));
                btn(cv, 'vrefresh_' + kind, A.right - 298, A.y + 4, 130, 46, () => {
                    if (v.busy) return;
                    v.cats = null; v.lists = {}; v.err = null; scroll.shelves = 0;
                    say('Getting the latest ' + (kind === 'movies' ? 'movies' : 'series'));
                    loadVodCats(kind);
                }, 23);
                if (!cl.length) { cv.text(fit(cv, v.err ? 'Could not load: ' + v.err : 'Loading...', 18, gw, M), x0 + 8, top + 40, 18, v.err ? C.red : C.grey, M); return; }
                // what was started comes first, as on the TV
                const cont = unfinished(kind);
                if (cont.length) cl.unshift({ id: '_cont', name: 'Continue watching' });
                if (!picked[kind]) {
                    const L0 = !cont.length && loadVodList(kind, cl[0].id), it0 = cont.length ? contItem(cont[0]) : L0 && vodShown(L0.items)[0];
                    if (it0) pickTitle(kind, it0, cl[0].id, cont[0]);
                }
                const maxS = Math.max(0, cl.length * shH - (A.bottom - top));
                scroll.shelves = Math.min(scroll.shelves || 0, maxS);
                regions.push({ key: 'shelves', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                const i0 = Math.floor(scroll.shelves / shH);
                for (let i = i0; i < Math.min(cl.length, i0 + Math.ceil((A.bottom - top) / shH) + 1); i++) {
                    const c = cl[i], y = top + i * shH - scroll.shelves, isCont = c.id === '_cont';
                    cv.clip(x0, top, gw, A.bottom - top);
                    cv.text(fit(cv, isCont ? c.name : catName(c.name), 28, gw - 140, B), x0 + 8, y + 28, 28, C.text, B);
                    if (!isCont) cv.text('See all  >', R - 4, y + 28, 19, C.accent, Object.assign({ align: 'right' }, B));
                    if (!isCont) btn(cv, 'sh_all_' + c.id, R - 110, y, 110, 36, () => { v.sel = c.id; v.view = 'grid'; scroll.vgrid = 0; picked[kind] = null; }, 12);
                    cv.noclip();
                    if (y + 36 >= A.bottom || y + shH <= top) continue;
                    const L = isCont ? { items: cont } : loadVodList(kind, c.id), items = isCont ? cont : L ? vodShown(L.items) : [];
                    const key = 'sh_' + kind + c.id, cw = pw + gap, maxX = Math.max(0, items.length * cw - gap - gw);
                    scroll[key] = Math.min(scroll[key] || 0, maxX);
                    const ry = y + 38, cy0 = Math.max(ry, top), cy1 = Math.min(ry + ph + 69, A.bottom);
                    if (!L || (L.loading && !items.length)) { cv.text('Loading...', x0 + 8, ry + 40, 18, C.grey, M); continue; }
                    if (L.error && !items.length) { cv.text(fit(cv, 'Could not load: ' + L.error, 17, gw, M), x0 + 8, ry + 40, 17, C.red, M); continue; }
                    regions.push({ key, axis: 'x', x: x0, y: cy0, w: gw, h: Math.max(0, cy1 - cy0), max: maxX });
                    if (cy1 <= cy0) continue;
                    cv.clip(x0, cy0, gw, cy1 - cy0);
                    const f0 = Math.floor(scroll[key] / cw);
                    for (let k = f0; k < Math.min(items.length, f0 + Math.ceil(gw / cw) + 2); k++) {
                        const res = isCont ? items[k] : null, it = res ? contItem(res) : items[k], x = x0 + k * cw - scroll[key], on = isPicked(kind, it, c.id);
                        if (x >= R) continue;
                        posterAt(cv, kind, it, x, ry, POSTER.shelf); if (x + pw <= R) posterHeart(cv, kind, it, x, ry, pw);
                        if (on) cv.strokeRoundRect(x + 2, ry + 2, pw - 4, ph - 4, 10, 4, C.accent);
                        const rk = res || (kind === 'movies' && resume['movie:' + it.id]);
                        if (rk && rk.dur) { cv.fillRect(x + 8, ry + ph - 12, pw - 16, 4, A_('#000000', 0.6)); cv.fillRect(x + 8, ry + ph - 12, Math.max(4, Math.round((pw - 16) * Math.min(1, rk.pos / rk.dur))), 4, C.accent); }
                        const tl = titleLines(cv, it.name, 16, pw, B); tl.forEach((t, n) => cv.text(t, x, ry + ph + 24 + n * 19, 16, C.text, B));
                        const sub = res ? (res.f.series ? (/S\d+ E\d+$/.exec(res.f.name || '') || [''])[0] + '  ·  ' : '') + hms(res.pos) + ' of ' + hms(res.dur) : [it.year, it.rating ? Number(it.rating).toFixed(1) : null, it.hevc ? '4K' : null].filter(Boolean).join('  ·  ');
                        if (sub) cv.text(fit(cv, sub, 14, pw, M), x, ry + ph + 25 + tl.length * 19, 14, C.grey, M);
                        btn(cv, 'shp_' + kind + c.id + '_' + it.id, x, ry, Math.min(pw, R - x), ph + 48, () => { if (!isPicked(kind, it, c.id)) pickTitle(kind, it, c.id, res); else if (res) playFilm(res.f, res.pos); else openDetail(kind, it); }, 12);
                    }
                    cv.noclip();
                    if (maxX > 0) {
                        if (scroll[key] > 0) arrowBtn(cv, 'shl_' + kind + c.id, x0 - 2, ry + ph / 2 - 22, -1, () => { scroll[key] = Math.max(0, scroll[key] - cw * 4); });
                        if (scroll[key] < maxX) arrowBtn(cv, 'shr_' + kind + c.id, R - 46, ry + ph / 2 - 22, 1, () => { scroll[key] = Math.min(maxX, scroll[key] + cw * 4); });
                    }
                }
                // last, over whatever sticks out of the rows; the rows' own taps stop at its edge
                cv.fillRect(R, top, A.right - R + 20, A.bottom - top + 40, C.bg || '#000000');
                drawSide(cv, A, R + 22, top, sideW, kind);
            }
            function drawVod(cv, A, x0, kind) {
                const v = vod[kind];
                loadVodCats(kind);
                const colW = 260, rowH = 46, top = A.y + 64;
                cv.text('<  ' + (kind === 'movies' ? 'Movies' : 'Series'), x0 + 8, A.y + 38, 32, C.text, B);
                btn(cv, 'vgrid_back', x0, A.y, colW, 56, () => { v.view = 'shelves'; picked[kind] = null; }, 20);
                const spx = x0 + colW + 18, spw = Math.min(460, A.right - spx);
                cv.roundRect(spx, A.y + 4, spw, 46, 23, C.pill);
                icon(cv, 'search', spx + 28, A.y + 27, C.grey);
                cv.text('Search channels, movies, series', spx + 54, A.y + 35, 20, '#7a7a82', M);
                btn(cv, 'vsearch_' + kind, spx, A.y + 4, spw, 46, () => { setSearchMode(kind); go('search'); }, 23);
                glass(cv, x0, top, colW, A.bottom - top, 18, C.rail);
                const cl = byOrder(kind, v.cats || []).filter((c) => langOK(c.name) && !isHidden(kind, c.id)), visRows = Math.floor((A.bottom - top - 16) / rowH), maxC = Math.max(0, (cl.length - visRows) * rowH);
                scroll.vcats = Math.min(scroll.vcats, maxC);
                if (cl.length && !cl.some((c) => c.id === v.sel)) { v.sel = cl[0].id; scroll.vgrid = 0; }   // the languages changed
                regions.push({ key: 'vcats', x: x0, y: top, w: colW, h: A.bottom - top, max: maxC });
                cv.clip(x0, top + 6, colW, A.bottom - top - 12);
                if (!cl.length) cv.text(fit(cv, v.err ? 'Could not load: ' + v.err : 'Loading...', 17, colW - 40, M), x0 + 20, top + 40, 17, v.err ? C.red : C.grey, M);
                const first = Math.floor(scroll.vcats / rowH);
                cl.slice(first, first + visRows + 2).forEach((c, i) => {
                    const y = top + 8 + (first + i) * rowH - scroll.vcats, on = c.id === v.sel;
                    if (on) cv.roundRect(x0 + 8, y, colW - 16, rowH - 6, 12, C.accentDim);
                    cv.text(fit(cv, catName(c.name), 18, colW - 44, on ? B : M), x0 + 22, y + 28, 18, on ? C.accent : '#e8e8ec', on ? B : M);
                    btn(cv, 'vcat_' + c.id, x0 + 8, y, colW - 16, rowH - 6, () => { v.sel = c.id; scroll.vgrid = 0; }, 12);
                });
                cv.noclip();
                // the category's posters
                const gx = x0 + colW + 18, sideW = sideWidth(A.right - x0), gw = A.right - gx - sideW - 22, pw = POSTER.grid[0], ph = POSTER.grid[1];
                const L = loadVodList(kind, v.sel), items = L ? vodShown(L.items) : [];
                const cw = pw + 18, chH = ph + 77, cols = Math.max(1, Math.floor((gw + 18) / cw));
                const rowsV = Math.ceil((A.bottom - top) / chH) + 1, maxS = Math.max(0, Math.ceil(items.length / cols) * chH - (A.bottom - top));
                scroll.vgrid = Math.min(scroll.vgrid, maxS);
                regions.push({ key: 'vgrid', x: gx, y: top, w: gw, h: A.bottom - top, max: maxS });
                if (v.sel != null && (!L || (L.loading && !items.length))) cv.text('Loading...', gx, top + 40, 20, C.grey, M);
                else if (L && L.error && !items.length) cv.text(fit(cv, 'Could not load this category: ' + L.error, 18, gw, M), gx, top + 40, 18, C.red, M);
                else if (L && !items.length) cv.text('Nothing in this category.', gx, top + 40, 18, C.grey, M);
                if (items.length && (!picked[kind] || picked[kind].row !== v.sel)) pickTitle(kind, items[0], v.sel);
                drawSide(cv, A, gx + gw + 22, top, sideW, kind);
                cv.clip(gx, top, gw, A.bottom - top);
                const r0 = Math.floor(scroll.vgrid / chH);
                for (let r = r0; r < r0 + rowsV; r++) {
                    for (let k = 0; k < cols; k++) {
                        const it = items[r * cols + k];
                        if (!it) continue;
                        const x = gx + k * cw, y = top + r * chH - scroll.vgrid;
                        posterAt(cv, kind, it, x, y, POSTER.grid); posterHeart(cv, kind, it, x, y, pw);
                        if (isPicked(kind, it, v.sel)) cv.strokeRoundRect(x + 2, y + 2, pw - 4, ph - 4, 10, 4, C.accent);
                        const rk = kind === 'movies' && resume['movie:' + it.id];
                        if (rk && rk.dur) { cv.fillRect(x, y + ph - 6, pw, 6, A_('#000000', 0.6)); cv.fillRect(x, y + ph - 6, Math.max(4, Math.round(pw * Math.min(1, rk.pos / rk.dur))), 6, C.accent); }
                        const tl = titleLines(cv, it.name, 16, pw, B); tl.forEach((t, n) => cv.text(t, x, y + ph + 24 + n * 19, 16, C.text, B));
                        const sub = [it.year, it.rating ? Number(it.rating).toFixed(1) : null, it.hevc ? '4K / HEVC' : null].filter(Boolean).join('  ·  ');
                        if (sub) cv.text(fit(cv, sub, 14, pw, M), x, y + ph + 25 + tl.length * 19, 14, C.grey, M);
                        btn(cv, 'vod_' + it.id, x, y, pw, ph + 48, () => { if (isPicked(kind, it, v.sel)) openDetail(kind, it); else pickTitle(kind, it, v.sel); }, 10);
                    }
                }
                cv.noclip();
            }
            function drawDetail(cv, A, x0) {
                const d = detail;
                if (!d) { page = 'home'; return; }
                const it = d.item, info = d.info || {}, pw = POSTER.detail[0];
                cv.roundRect(x0, A.y, 56, 56, 28, A_('#ffffff', 0.12));
                cv.line(x0 + 33, A.y + 16, x0 + 21, A.y + 28, 3.5, C.text); cv.line(x0 + 21, A.y + 28, x0 + 33, A.y + 40, 3.5, C.text);
                btn(cv, 'd_back', x0, A.y, 56, 56, () => { page = d.from || d.kind; detail = null; }, 28);
                {   // 0.3.0: the favourite heart, top right
                    const on = isVFav(d.kind, it.id), lab = on ? 'In favourites' : 'Add to favourites', fw = cv.textWidth(lab, 19, B) + 72, fx = A.right - fw;
                    cv.roundRect(fx, A.y, fw, 56, 28, on ? C.accentDim : A_('#ffffff', 0.16));
                    cv.circle(fx + 28, A.y + 24, 6, on ? C.accent : '#e8e8ec'); cv.circle(fx + 40, A.y + 24, 6, on ? C.accent : '#e8e8ec');
                    cv.line(fx + 23, A.y + 27, fx + 34, A.y + 39, 4, on ? C.accent : '#e8e8ec'); cv.line(fx + 45, A.y + 27, fx + 34, A.y + 39, 4, on ? C.accent : '#e8e8ec');
                    cv.text(lab, fx + 58, A.y + 36, 19, on ? C.accent : C.text, B);
                    btn(cv, 'd_fav', fx, A.y, fw, 56, () => toggleVFav(d.kind, Object.assign({}, it, { poster: it.poster || (d.info && d.info.poster), name: (d.info && d.info.name) || it.name, year: it.year || (d.info && d.info.year), rating: it.rating || (d.info && d.info.rating), ext: it.ext || (d.info && d.info.ext), hevc: it.hevc || (d.info && d.info.hevc) })), 28);
                }
                const py = A.y + 72;
                posterAt(cv, d.kind, { id: it.id, poster: it.poster || info.poster, name: it.name }, x0, py, POSTER.detail);
                const tx = x0 + pw + 36, tw = A.right - tx;
                cv.text(fit(cv, info.name || it.name, 34, tw, B), tx, A.y + 40, 34, C.text, B);
                const rating = info.rating || it.rating;
                const facts = [info.year || it.year, info.genre, info.duration ? dur(info.duration) : null, rating ? 'Rating ' + Number(rating).toFixed(1) : null].filter(Boolean).join('   ·   ');
                if (facts) cv.text(fit(cv, facts, 18, tw, M), tx, py + 20, 18, C.grey, M);
                if (d.error) { cv.text(fit(cv, 'Could not load the details: ' + d.error, 18, tw, M), tx, py + 62, 18, C.red, M); return; }
                if (!d.info) { cv.text('Loading...', tx, py + 62, 18, C.grey, M); return; }
                const lines = wrapText(cv, info.plot || '', 19, tw, M, d.kind === 'movies' ? 6 : 3);
                lines.forEach((l, i) => cv.text(l, tx, py + 60 + i * 28, 19, '#dcdce0', M));
                const by = py + 60 + lines.length * 28 + 10;
                if (d.kind === 'movies') {
                    drawPlayRow(cv, { kind: 'movie', id: it.id, ext: info.ext || it.ext, name: info.name || it.name, duration: info.duration || null,
                        key: 'movie:' + it.id, poster: it.poster || info.poster }, info.hevc || it.hevc, tx, by);
                } else drawEpisodes(cv, A, d, tx, by);
            }
            function drawPlayRow(cv, f, hevc, x, y) {
                // HEVC plays on the unit's HEVC decoder (IPTV service 0.3.0); a 10-bit (HDR) one may not: the player says so
                if (hevc) cv.text('4K / HEVC', x, y - 10, 16, C.amber, B);
                const r = resume[f.key];
                const list = r && r.pos > 10 ? [['Resume from ' + hms(r.pos), () => playFilm(f, r.pos), true], ['Start over', () => playFilm(f, 0), false]]
                    : [['Play', () => playFilm(f, 0), true]];
                let bx = x;
                list.forEach((b, i) => {
                    const w = cv.textWidth(b[0], 20, B) + 72;
                    cv.roundRect(bx, y, w, 56, 28, b[2] ? C.accent : A_('#ffffff', 0.16));
                    cv.text(b[0], bx + w / 2, y + 36, 20, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'playrow_' + i, bx, y, w, 56, b[1], 28);
                    bx += w + 16;
                });
            }
            function drawEpisodes(cv, A, d, x, y) {
                const seasons = d.info.seasons || [];
                if (!seasons.length) { cv.text('No episodes.', x, y + 24, 18, C.grey, M); return; }
                let sx = x;
                seasons.forEach((s) => {
                    const label = 'Season ' + s.n, w = cv.textWidth(label, 17, B) + 36, on = s.n === d.season;
                    if (sx + w > A.right) return;
                    cv.roundRect(sx, y, w, 40, 20, on ? C.accent : A_('#ffffff', 0.12));
                    cv.text(label, sx + w / 2, y + 27, 17, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'season_' + s.n, sx, y, w, 40, () => { d.season = s.n; scroll.eps = 0; }, 20);
                    sx += w + 10;
                });
                const season = seasons.filter((s) => s.n === d.season)[0] || seasons[0];
                const ly = y + 54, lh = A.bottom - ly, rowH = 66, w = A.right - x;
                const maxS = Math.max(0, season.episodes.length * rowH - lh);
                scroll.eps = Math.min(scroll.eps, maxS);
                regions.push({ key: 'eps', x, y: ly, w, h: lh, max: maxS });
                cv.clip(x, ly, w, lh);
                const f0 = Math.floor(scroll.eps / rowH), sname = d.info.name || d.item.name;
                season.episodes.slice(f0, f0 + Math.ceil(lh / rowH) + 1).forEach((e, i) => {
                    const yy = ly + (f0 + i) * rowH - scroll.eps, key = 'episode:' + e.id, r = resume[key], n = e.n != null ? e.n : f0 + i + 1;
                    cv.roundRect(x, yy, w, rowH - 8, 14, A_('#ffffff', 0.06));
                    cv.text(String(n), x + 34, yy + 36, 20, C.accent, Object.assign({ align: 'center' }, B));
                    cv.text(fit(cv, e.title || 'Episode ' + n, 19, w - 120, B), x + 70, yy + 26, 19, C.text, B);
                    const sub = [e.duration ? dur(e.duration) : null, e.hevc ? '4K / HEVC' : null, r && r.pos > 10 ? 'stopped at ' + hms(r.pos) : null].filter(Boolean).join('   ·   ');
                    if (sub) cv.text(fit(cv, sub, 15, w - 120, M), x + 70, yy + 48, 15, e.hevc ? C.amber : C.grey, M);
                    {
                        const f = { kind: 'series', id: e.id, ext: e.ext, name: sname + '  S' + season.n + ' E' + n, duration: e.duration || null, key, series: d.item.id, poster: d.item.poster };
                        btn(cv, 'ep_' + e.id, x, yy, w, rowH - 8, () => playFilm(f, r && r.pos > 10 ? r.pos : 0), 14);
                    }
                });
                cv.noclip();
            }
            /** a film's bar on the player: its title, the progress bar (a tap jumps there), the time, the buttons */
            function drawFilmBar(cv, A, fullH, film, pb) {
                const by = fullH - 200;
                cv.gradientRect(0, by - 60, W, fullH - by + 60, [[0, A_('#000000', 0)], [0.45, A_('#000000', 0.7)], [1, A_('#000000', 0.88)]]);
                let tx = A.x;
                if (film.poster) {
                    posterAt(cv, film.kind === 'series' ? 'series' : 'movies', { id: film.kind === 'series' ? film.series : film.id, poster: film.poster, name: film.name }, A.x, by - 4, POSTER.player);
                    tx = A.x + POSTER.player[0] + 22;
                }
                cv.text(fit(cv, film.name, 30, A.right - tx, B), tx, by + 28, 30, C.text, B);
                const d = pb.duration || film.duration || 0, pos = pb.pos || 0, bw = A.right - tx, barY = by + 56;
                cv.roundRect(tx, barY, bw, 8, 4, A_('#ffffff', 0.3));
                if (d) {
                    const at = scrub ? scrub.pos : pos, kx = tx + Math.round(bw * Math.min(1, at / d));
                    cv.roundRect(tx, barY, Math.max(8, kx - tx), 8, 4, C.accent);
                    cv.circle(kx, barY + 4, scrub ? 14 : 9, C.text);
                    if (scrub) {
                        const lw = cv.textWidth(hms(at), 22, B) + 28;
                        cv.roundRect(Math.max(tx, Math.min(A.right - lw, kx - lw / 2)), barY - 52, lw, 38, 19, A_('#000000', 0.8));
                        cv.text(hms(at), Math.max(tx + lw / 2, Math.min(A.right - lw / 2, kx)), barY - 26, 22, C.text, Object.assign({ align: 'center' }, B));
                    }
                    // a finger along it (onDrag: the region's seek), or a tap on one of 20 steps where the kit has no drag
                    regions.push({ key: 'seek', x: tx - 10, y: barY - 26, w: bw + 20, h: 60, max: 0, seek: { x: tx, w: bw, d } });
                    for (let i = 0; i < 20; i++) btn(cv, 'seek_' + i, tx + i * bw / 20, barY - 16, bw / 20, 40, () => filmCmd('film-seek', { pos: Math.floor(d * (i + 0.5) / 20) }), 0);
                    cv.text('-' + hms(Math.max(0, d - at)), A.right, barY + 32, 17, '#c8c8cc', Object.assign({ align: 'right' }, M));
                }
                cv.text(hms(scrub ? scrub.pos : pos), tx, barY + 32, 17, '#c8c8cc', M);
                const held = pb.state === 'paused' || pb.state === 'ended' || pb.state === 'error';
                const acts = [['-30', () => skip(-30)], ['-10', () => skip(-10)], [held ? 'Play' : 'Pause', () => filmCmd(held ? 'film-resume' : 'film-pause')],
                    ['+10', () => skip(10)], ['+30', () => skip(30)], ['Info', () => { nerd = !nerd; }, nerd], ['Stop', () => stopPlay()]];
                const w = 116, gap = 14;
                let ax = tx;
                acts.forEach((a) => {
                    const main = a[0] === 'Play' || a[0] === 'Pause' || a[2] === true;
                    cv.roundRect(ax, by + 112, w, 50, 25, main ? C.accent : A_('#ffffff', 0.2));
                    cv.text(a[0], ax + w / 2, by + 144, 19, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'fact_' + a[0], ax, by + 112, w, 50, () => { a[1](); overlayUntil = Date.now() + 6000; }, 25);
                    ax += w + gap;
                });
            }
            function rail(cv, A) {
                const x = A.x, w = 108;
                cv.roundRect(x, A.y, w, A.h, 28, C.rail);
                const items = [['home', 'Home'], ['rec', 'For you'], ['favs', 'Favourites'], ['live', 'Live TV'], ['series', 'Series'], ['movies', 'Movies'], ['profiles', 'Profiles'], ['exit', 'Exit']];
                const step = Math.min(96, (A.h - 40) / items.length);
                items.forEach((it, i) => {
                    const cy = A.y + 24 + i * step + step / 2;
                    const on = page === it[0] || (page === 'detail' && detail && detail.kind === it[0]);
                    if (on) cv.roundRect(x + 8, cy - step / 2 + 6, w - 16, step - 12, 20, C.accentDim);
                    const col = on ? C.accent : '#e8e8ec';
                    icon(cv, it[0], x + w / 2, cy - 12, col);
                    cv.text(it[1], x + w / 2, cy + 26, 15, col, Object.assign({ align: 'center' }, on ? B : M));
                    btn(cv, 'rail_' + it[0], x + 6, cy - step / 2 + 4, w - 12, step - 8, () => (it[0] === 'exit' ? exitApp() : go(it[0])), 20);
                });
            }
            let soonWhat = '';
            let liveView = 'grid';   // 0.7.2: Live TV as shelves (a row of channels per category), "See all" opens the category as a grid
            function go(p) {
                panel = null; favEdit = false; renaming = null;
                if (p !== 'signin' && phoneSince) { phoneSince = 0; svc.ask({ cmd: 'signin-close' }).catch(() => {}); }
                
                if (p === 'rec') { buildRec(); scroll.rec = 0; }
                if (p === 'series' || p === 'movies') { loadVodCats(p); if (page === p) vod[p].view = 'shelves'; }
                page = p;
                if (p === 'search') { search.kb = search.kb || new KB.Keyboard('abc'); }
            }
            function icon(cv, kind, cx, cy, col) {
                if (kind === 'rec') {                                       // a star
                    const pt = (i) => { const a = -Math.PI / 2 + i * Math.PI * 2 / 5; return [cx + Math.cos(a) * 13, cy + Math.sin(a) * 13]; };
                    [0, 2, 4, 1, 3].forEach((i, n, o) => { const a = pt(i), b = pt(o[(n + 1) % 5]); cv.line(a[0], a[1], b[0], b[1], 2.5, col); });
                    return;
                }
                if (kind === 'exit') {                                      // a power switch
                    cv.arc(cx, cy + 1, 9.5, 13.5, 35, 325, col); cv.line(cx, cy - 15, cx, cy + 1, 4, col);
                } else if (kind === 'profiles') {                                  // a person
                    cv.circle(cx, cy - 8, 7, col); cv.arc(cx, cy + 14, 10, 13.5, -90, 90, col);
                } else if (kind === 'home') {
                    cv.line(cx - 15, cy + 1, cx, cy - 13, 3.5, col); cv.line(cx, cy - 13, cx + 15, cy + 1, 3.5, col);
                    cv.strokeRoundRect(cx - 11, cy - 2, 22, 17, 3, 3.5, col); cv.fillRect(cx - 3, cy + 6, 6, 9, col);
                } else if (kind === 'favs') {
                    cv.circle(cx - 6, cy - 5, 8, col); cv.circle(cx + 6, cy - 5, 8, col);
                    cv.line(cx - 13, cy - 1, cx, cy + 14, 5, col); cv.line(cx + 13, cy - 1, cx, cy + 14, 5, col);
                } else if (kind === 'live') {
                    cv.circle(cx, cy - 2, 3.5, col);
                    cv.arc(cx, cy - 2, 9, 12.5, 210, 330, col); cv.arc(cx, cy - 2, 16, 19.5, 210, 330, col);
                    cv.line(cx, cy + 2, cx, cy + 15, 3.5, col);
                } else if (kind === 'search') {
                    cv.arc(cx - 3, cy - 3, 9, 12.5, 0, 360, col); cv.line(cx + 5, cy + 5, cx + 14, cy + 14, 4, col);
                } else if (kind === 'series') {
                    cv.strokeRoundRect(cx - 16, cy - 12, 32, 21, 4, 3.5, col); cv.line(cx - 8, cy + 15, cx + 8, cy + 15, 3.5, col);
                } else if (kind === 'movies') {
                    cv.strokeRoundRect(cx - 16, cy - 13, 32, 27, 4, 3.5, col); cv.line(cx - 8, cy - 13, cx - 8, cy + 14, 3, col); cv.line(cx + 8, cy - 13, cx + 8, cy + 14, 3, col);
                }
            }
            function topBar(cv, A, x0, reserve) {
                const y = A.y, h = 52;
                // 0.4.0: no title pill (UHF's named the playlist; the car's header names the app): the search first
                const sx = x0, sw = Math.min(560, A.right - sx - 10 - (reserve || 0));
                cv.roundRect(sx, y, sw, h, h / 2, C.pill);
                icon(cv, 'search', sx + 30, y + h / 2, C.grey);
                cv.text('Search channels, movies, series', sx + 56, y + h / 2 + 8, 22, '#7a7a82', M);
                btn(cv, 'top_search', sx, y, sw, h, () => go('search'), h / 2);
                if (playing() && (playingCh || playingFilm) && page !== 'player') {
                    const bx = sx + sw + 18, bw = A.right - bx - (reserve || 0);
                    if (bw > 220) {
                        cv.roundRect(bx, y, bw, h, h / 2, C.accentDim);
                        cv.circle(bx + 24, y + h / 2, 6, C.accent);
                        cv.text(fit(cv, 'Now playing  ' + short((playingCh || playingFilm).name), 20, bw - 150, B), bx + 40, y + h / 2 + 7, 20, C.text, B);
                        cv.text('Watch', bx + bw - 24, y + h / 2 + 7, 20, C.accent, Object.assign({ align: 'right' }, B));
                        btn(cv, 'top_watch', bx, y, bw, h, () => { page = 'player'; overlayUntil = Date.now() + 6000; }, h / 2);
                    }
                }
            }
            function section(cv, x, y, title, right, more) {
                cv.text(title, x, y, 24, '#aeaeb4', B);
                if (more) { cv.text('view all', right, y, 19, C.text, Object.assign({ align: 'right' }, B)); btn(cv, 'more_' + title, right - 90, y - 24, 90, 32, more, 8); }
            }
            /** a channel card: the plate, a progress line, what is on now, the channel */
            function card(cv, c, x, y, list) {
                const [pw, ph] = PLATE.card, n = nowOf(c.id);
                glass(cv, x, y, pw, ph + 70, 18);
                plate(cv, c, x, y, PLATE.card, 18, 'top');
                cv.fillRect(x, y + ph - 8, pw, 8, C.card);
                progress(cv, x, y + ph - 4, pw, n);
                cv.text(fit(cv, n && n.now ? n.now.title : c.alias || short(c.name), 19, pw - 30, B), x + 16, y + ph + 30, 19, C.text, B);
                cv.text(fit(cv, c.alias || short(c.name), 16, pw - 30, M), x + 16, y + ph + 56, 16, C.grey, M);
                // 0.6.1: a heart on every channel card: a tap adds or removes the favourite (registered first, so it wins the tap over the card)
                const hx = x + pw - 48, hy = y + 6, on = isFav(c.id);
                cv.circle(hx + 20, hy + 20, 20, A_('#000000', 0.55));
                const hcx = hx + 20, hcy = hy + 19, hc = on ? C.accent : '#ffffff';
                cv.circle(hcx - 5, hcy - 3, 6, hc); cv.circle(hcx + 5, hcy - 3, 6, hc);
                cv.line(hcx - 10, hcy - 1, hcx, hcy + 10, 6, hc); cv.line(hcx + 10, hcy - 1, hcx, hcy + 10, 6, hc);
                if (!on) { cv.circle(hcx - 5, hcy - 3, 3, '#202024'); cv.circle(hcx + 5, hcy - 3, 3, '#202024'); }
                btn(cv, 'cardfav_' + c.id, hx - 4, hy - 4, 48, 48, () => toggleFav(c), 22);
                btn(cv, 'card_' + c.id, x, y, pw, ph + 70, () => play(c, list), 18);
                tags(cv, c, x, y);
            }
            /** a TV guide row: the plate, the bar tinted by the logo's colour (what has played lighter), the next in navy */
            function guideRow(cv, c, x, y, w, list) {
                const [pw, ph] = PLATE.guide, n = nowOf(c.id), lg = plate(cv, c, x, y, PLATE.guide, 16, 'all');
                const col = lg && lg.colour ? lg.colour : '#5a5a62';
                const bar = mix(mix(col, '#5a5a60', 0.35), '#000000', 0.74), lit = mix(mix(col, '#5a5a60', 0.35), '#000000', 0.58);
                const bx = x + pw + 10, nextW = Math.min(360, Math.round(w * 0.28)), bw = w - pw - 10 - nextW - 10;
                cv.roundRect(bx, y, bw, ph, 16, bar);
                const t = Date.now() / 1000;
                if (n && n.now) {
                    const f = Math.max(0, Math.min(1, (t - n.now.start) / Math.max(1, n.now.stop - n.now.start)));
                    if (f > 0.02) cv.roundRect(bx, y, Math.max(32, Math.round(bw * f)), ph, 16, lit);
                }
                cv.text(fit(cv, short(c.name).toUpperCase() + (n && n.now ? '   ' + hhmm(n.now.start) : ''), 15, bw - 40, M), bx + 22, y + 26, 15, '#cdcdd2', M);
                cv.text(fit(cv, n && n.now ? n.now.title : (n ? 'No guide for this channel' : '...'), 22, bw - 90, B), bx + 22, y + 56, 22, C.text, B);
                if (n && n.now && n.now.isNew) cv.text('NEW', bx + bw - 18, y + 56, 13, '#e6e6ea', Object.assign({ align: 'right' }, B));
                const nx = bx + bw + 10;
                cv.roundRect(nx, y, nextW, ph, 16, C.navy);
                if (n && n.next) {
                    cv.text(hhmm(n.next.start), nx + 20, y + 26, 15, C.navyText, M);
                    cv.text(fit(cv, n.next.title, 20, nextW - 40, B), nx + 20, y + 56, 20, C.text, B);
                }
                btn(cv, 'row_' + c.id, x, y, w, ph, () => play(c, list), 16);
            }

            /* ---------- pages ---------- */
            /** 0.5.0: the home screen as Apple TV's: rows of what is yours, one under the other (swipe a row sideways, the page up and down) */
            function drawHome(cv, A, x0) {
                topBar(cv, A, x0);
                const top = A.y + 66, gw = A.right - x0, gap = 16;
                const cont = unfinished();
                const fm = vfavs.filter((f) => f.kind === 'movies'), fsr = vfavs.filter((f) => f.kind === 'series');
                const [pw, ph] = POSTER.shelf, [cw0, ch0] = PLATE.card;
                const posterItem = (it, kind, x, y, sub, onTap, key) => {
                    posterAt(cv, kind, it, x, y, POSTER.shelf); posterHeart(cv, kind, it, x, y, pw);
                    const tl = titleLines(cv, it.name, 16, pw, B); tl.forEach((t, n) => cv.text(t, x, y + ph + 24 + n * 19, 16, C.text, B));
                    if (sub) cv.text(fit(cv, sub, 14, pw, M), x, y + ph + 25 + tl.length * 19, 14, C.grey, M);
                    btn(cv, key, x, y, pw, ph + 48, onTap, 12);
                };
                const rows = [];
                if (cont.length) rows.push({ id: 'cont', title: 'Continue watching', n: cont.length, iw: pw, ih: ph + 50, draw: (i, x, y) => {
                    const r = cont[i], f = r.f, kind = f.kind === 'series' ? 'series' : 'movies';
                    posterAt(cv, kind, { id: f.series || f.id, poster: f.poster, name: f.name }, x, y, POSTER.shelf);
                    cv.fillRect(x + 8, y + ph - 12, pw - 16, 4, A_('#000000', 0.6)); cv.fillRect(x + 8, y + ph - 12, Math.max(4, Math.round((pw - 16) * Math.min(1, r.pos / r.dur))), 4, C.accent);
                    cv.text(fit(cv, f.name, 16, pw, B), x, y + ph + 24, 16, C.text, B);
                    cv.text('Resume ' + hms(r.pos), x, y + ph + 44, 14, C.grey, M);
                    btn(cv, 'hc_' + f.key, x, y, pw, ph + 48, () => playFilm(f, r.pos), 12);
                } });
                if (favs.length) rows.push({ id: 'chan', title: 'Favourite channels', n: favs.length, iw: cw0, ih: ch0 + 70, more: () => { favTab = 'live'; go('favs'); }, draw: (i, x, y) => card(cv, favs[i], x, y, favs) });
                if (fm.length) rows.push({ id: 'mov', title: 'Favourite movies', n: fm.length, iw: pw, ih: ph + 50, more: () => { favTab = 'movies'; go('favs'); },
                    draw: (i, x, y) => posterItem(fm[i], 'movies', x, y, [fm[i].year, fm[i].rating ? Number(fm[i].rating).toFixed(1) : null].filter(Boolean).join('  ·  '), () => openDetail('movies', fm[i]), 'hm_' + fm[i].id) });
                if (fsr.length) rows.push({ id: 'ser', title: 'Favourite series', n: fsr.length, iw: pw, ih: ph + 50, more: () => { favTab = 'series'; go('favs'); },
                    draw: (i, x, y) => posterItem(fsr[i], 'series', x, y, [fsr[i].year, fsr[i].rating ? Number(fsr[i].rating).toFixed(1) : null].filter(Boolean).join('  ·  '), () => openDetail('series', fsr[i]), 'hs_' + fsr[i].id) });
                // 0.5.0: the latest films and series, from the first categories shown: what is left of the page after your own rows
                const latest = (kind) => {
                    const v = vod[kind]; loadVodCats(kind);
                    const cl = byOrder(kind, v.cats || []).filter((c) => langOK(c.name) && !isHidden(kind, c.id)).slice(0, 2), seen = {}, all = [];
                    cl.forEach((c) => { const L = loadVodList(kind, c.id); if (L) vodShown(L.items || []).forEach((it) => { if (!seen[it.id]) { seen[it.id] = 1; all.push(it); } }); });
                    all.sort((a, b) => (Number(b.added) || 0) - (Number(a.added) || 0) || (Number(b.year) || 0) - (Number(a.year) || 0));
                    return all.slice(0, 24);
                };
                [['movies', 'Latest movies'], ['series', 'Latest series']].forEach((k) => {
                    const items = latest(k[0]);
                    if (!items.length) return;
                    rows.push({ id: 'new_' + k[0], title: k[1], n: items.length, iw: pw, ih: ph + 50, more: () => go(k[0]),
                        draw: (i, x, y) => posterItem(items[i], k[0], x, y, [items[i].year, items[i].rating ? Number(items[i].rating).toFixed(1) : null, items[i].hevc ? '4K' : null].filter(Boolean).join('  ·  '), () => openDetail(k[0], items[i]), 'hn_' + k[0] + items[i].id) });
                });
                // the TV guide under them: the favourites, else the chosen category's first channels
                const gsrc = favs.length ? favs : chOK(shownList((lists[catSel] || { channels: [] }).channels));
                if (!favs.length) loadList(catSel);
                const gRows = Math.min(4, gsrc.length);
                rows.push({ id: 'guide', title: 'TV Guide', guide: true, h: gRows * (PLATE.guide[1] + 10), more: () => go('live') });
                if (!rows.some((r) => r.id !== 'guide')) rows.unshift({ id: 'hint', title: 'Favourites', hint: true, h: 120 });
                const hOf = (r) => 38 + (r.h || r.ih) + 14;
                const total = rows.reduce((t, r) => t + hOf(r), 0), maxS = Math.max(0, total - (A.bottom - top));
                scroll.home = Math.min(scroll.home || 0, maxS);
                regions.push({ key: 'home', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                let y = top - scroll.home;
                rows.forEach((r) => {
                    const h = hOf(r), ry = y + 38;
                    y += h;
                    if (ry > A.bottom || ry + h < top) return;
                    cv.clip(x0, top, gw, A.bottom - top);
                    cv.text(r.title, x0 + 8, ry - 12, 24, C.text, B);
                    if (r.more) { cv.text(r.guide ? 'view all' : 'See all', A.right - 4, ry - 12, 18, C.accent, Object.assign({ align: 'right' }, B)); btn(cv, 'hmore_' + r.id, A.right - 110, ry - 38, 110, 36, r.more, 12); }
                    if (r.hint) {
                        glass(cv, x0, ry, gw, 120, 18);
                        cv.text('No favourites yet', x0 + 28, ry + 52, 24, C.text, B);
                        cv.text('Play a channel, tap the picture, then Favourite. Open a film or series and tap Add to favourites.', x0 + 28, ry + 88, 18, C.grey, M);
                    } else if (r.guide) {
                        gsrc.slice(0, gRows).forEach((c, i) => guideRow(cv, c, x0, ry + i * (PLATE.guide[1] + 10), gw, gsrc));
                    }
                    cv.noclip();
                    if (r.hint || r.guide) return;
                    const key = 'hs_row_' + r.id, cw = r.iw + gap, maxX = Math.max(0, r.n * cw - gap - gw);
                    scroll[key] = Math.min(scroll[key] || 0, maxX);
                    const cy0 = Math.max(ry, top), cy1 = Math.min(ry + r.ih, A.bottom);
                    if (cy1 <= cy0) return;
                    regions.push({ key, axis: 'x', x: x0, y: cy0, w: gw, h: cy1 - cy0, max: maxX });
                    cv.clip(x0, cy0, gw, cy1 - cy0);
                    const f0 = Math.floor(scroll[key] / cw);
                    for (let k = f0; k < Math.min(r.n, f0 + Math.ceil(gw / cw) + 2); k++) r.draw(k, x0 + k * cw - scroll[key], ry);
                    cv.noclip();
                    if (maxX > 0) {
                        if (scroll[key] > 0) arrowBtn(cv, 'hl_' + r.id, x0 - 2, ry + r.ih / 2 - 44, -1, () => { scroll[key] = Math.max(0, scroll[key] - cw * 4); });
                        if (scroll[key] < maxX) arrowBtn(cv, 'hr_' + r.id, A.right - 46, ry + r.ih / 2 - 44, 1, () => { scroll[key] = Math.min(maxX, scroll[key] + cw * 4); });
                    }
                });
            }
            function drawUpdates(cv, A, x0) {
                cv.text('Updates', x0 + 8, A.y + 38, 32, C.text, B);
                const w = (A.right - x0 - 20) / 2, h = (A.bottom - A.y - 70 - 16) / 2;
                RELEASES.forEach((r, i) => {
                    const x = x0 + (i % 2) * (w + 20), y = A.y + 64 + Math.floor(i / 2) * (h + 16);
                    glass(cv, x, y, w, h, 18);
                    cv.text('Version ' + r.v + (i === 0 ? '   (this one)' : '') + '   ' + r.date, x + 22, y + 34, 20, i === 0 ? C.accent : C.text, B);
                    let ly = y + 66;
                    r.notes.forEach((n) => wrapText(cv, n, 17, w - 44, M, 3).forEach((l) => { if (ly < y + h - 8) cv.text(l, x + 22, ly, 17, C.grey, M); ly += 24; }));
                });
            }
            /** the channel playing, small, top right of Favourites: a tap on it (or on its row again) is the full screen.
             *  The picture only while parked, as everywhere */
            const previewOn = () => settingsGet('preview') !== false && favTab === 'live' && !favEdit && !renaming && favs.length > 0;
            function drawPreview(cv, x, y, w, h) {
                const pb = (st && st.playback) || {}, ch = !isFilm() && playingCh;
                cv.fillRect(x, y, w, h, '#000000');
                let msg = 'Tap a channel to watch it here';
                if (ch) {
                    const pic = videoReady() && typeof cv.video === 'function';
                    if (!pictureAllowed()) msg = 'The picture shows while parked';
                    else if (pb.state === 'playing' && pic) { srcVideo = pb.video || null; cv.video(VID, x, y, w, h); msg = ''; }
                    else msg = pb.state === 'error' ? 'This channel did not play' : 'Starting...';
                }
                if (msg) cv.text(fit(cv, msg, 17, w - 24, M), x + w / 2, y + h / 2 + 6, 17, C.grey, Object.assign({ align: 'center' }, M));
                cv.strokeRoundRect(x, y, w, h, 4, 2, ch ? C.accent : A_('#ffffff', 0.2));
                if (!ch) return;
                const n = nowOf(ch.id);
                cv.text(fit(cv, ch.name, 20, w, B), x, y + h + 32, 20, C.text, B);
                // the picture's size and what the channel turned out to be, as on the TV
                const t = seen[ch.id] || {}, multi = soundTracks().length > 1, v = pb.state === 'playing' && pb.video && pb.video.w >= 16 ? pb.video : null;
                let gx = x;
                [t.res, t.sound, multi ? 'MULTI AUDIO' : ''].forEach((l) => {
                    if (!l) return;
                    const lw = cv.textWidth(l, 15, B) + 14;
                    cv.roundRect(gx, y + h + 46, lw, 25, 6, '#ffd60a'); cv.text(l, gx + lw / 2, y + h + 65, 15, '#000000', Object.assign({ align: 'center' }, B));
                    gx += lw + 8;
                });
                if (v) { cv.text(v.w + ' x ' + v.h, gx + 2, y + h + 66, 19, C.text, B); gx += 1; }
                if (n && n.now) cv.text(fit(cv, n.now.title, 16, w, M), x, y + h + (gx > x ? 100 : 60), 16, C.grey, M);
                btn(cv, 'preview', x, y, w, h, () => { playFrom = 'favs'; page = 'player'; panel = null; overlayUntil = Date.now() + 6000; }, 4);
            }
            /** the favourite channels: a numbered list, three across (two beside the preview); "Edit list" (or a long press) moves, renames and removes */
            function saveFavs() { try { fs.writeFileSync(FAV_FILE, JSON.stringify(favs)); } catch (e) { log.warn('favourites: ' + e.message); } }
            function moveFav(i, d) { const j = i + d; if (j < 0 || j >= favs.length) return; favs.splice(j, 0, favs.splice(i, 1)[0]); saveFavs(); }
            function startRename(c) {
                const v = c.alias || short(c.name);
                renaming = { id: c.id, kb: new KB.Keyboard('abc'), field: { value: v, caret: v.length, mask: false, max: 60 } };
            }
            function endRename(name) {
                const c = renaming && favs.filter((f) => f.id === renaming.id)[0];
                if (c) { const t = String(name || '').trim(); if (t && t !== short(c.name)) c.alias = t; else delete c.alias; saveFavs(); }
                renaming = null;
            }
            function drawRename(cv, A, x0, top, gw) {
                const h = 52, bw = 150;
                cv.roundRect(x0, top, gw - 3 * (bw + 8), h, h / 2, C.pill);
                cv.text(fit(cv, renaming.field.value, 24, gw - 3 * (bw + 8) - 60, B) + (Math.floor(Date.now() / 500) % 2 ? '|' : ''), x0 + 26, top + h / 2 + 9, 24, C.text, B);
                [['Save', () => endRename(renaming.field.value)], ['Original', () => endRename('')], ['Cancel', () => { renaming = null; }]].forEach((b, i) => {
                    const x = A.right - (3 - i) * (bw + 8) + 8;
                    cv.roundRect(x, top, bw, h, h / 2, i ? C.pill : C.accent);
                    cv.text(b[0], x + bw / 2, top + h / 2 + 7, 19, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'ren_' + i, x, top, bw, h, b[1], h / 2);
                });
                drawKeyboard(cv, A, renaming.kb, x0, top + h + 18, Math.min(900, gw), renaming.field, () => endRename(renaming.field.value));
            }
            function favChannels(cv, A, x0, top, gw) {
                if (renaming) { drawRename(cv, A, x0, top, gw); return; }
                if (previewOn()) {
                    const pw = Math.round(gw * 0.36);
                    drawPreview(cv, x0 + gw - pw, top, pw, Math.round(pw * 9 / 16));
                    gw -= pw + 18;
                }
                const cols = favEdit ? 1 : previewOn() ? 2 : 3, rh = 64, step = rh + 8, w = (gw - (cols - 1) * 12) / cols, perCol = Math.max(1, Math.ceil(favs.length / cols));
                const maxS = Math.max(0, perCol * step - (A.bottom - top));
                scroll.fgrid = Math.min(scroll.fgrid, maxS);
                regions.push({ key: 'fgrid', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                cv.clip(x0, top, gw, A.bottom - top);
                favs.forEach((c, i) => {                                       // numbered down the columns
                    const x = x0 + Math.floor(i / perCol) * (w + 12), y = top + (i % perCol) * step - scroll.fgrid;
                    if (y + rh < top || y > A.bottom) return;
                    chanRow(cv, c, i, x, y, w, rh, favEdit ? 4 * 92 + 4 : 0);
                    if (!favEdit) { btn(cv, 'fav_' + c.id, x, y, w, rh, () => {
                        if (!previewOn()) { play(c, favs); return; }
                        const again = playingCh && !isFilm() && playingCh.id === c.id && playing();
                        play(c, favs);
                        if (!again) page = 'favs';            // first tap: in the preview; a second one: full screen
                    }, 16); return; }
                    [['up', i > 0, () => moveFav(i, -1)], ['down', i < favs.length - 1, () => moveFav(i, 1)], ['Rename', true, () => startRename(c)], ['Remove', true, () => toggleFav(c)]].forEach((b, k) => {
                        const bx = x + w - (4 - k) * 92 - 2, by = y + 6, cx = bx + 42, cy = by + 26;
                        cv.roundRect(bx, by, 84, 52, 14, A_('#ffffff', b[1] ? 0.16 : 0.05));
                        const col = b[1] ? C.text : C.grey;
                        if (k === 0) { cv.line(cx - 10, cy + 5, cx, cy - 6, 4, col); cv.line(cx, cy - 6, cx + 10, cy + 5, 4, col); }
                        else if (k === 1) { cv.line(cx - 10, cy - 5, cx, cy + 6, 4, col); cv.line(cx, cy + 6, cx + 10, cy - 5, 4, col); }
                        else cv.text(b[0], cx, cy + 6, 16, col, Object.assign({ align: 'center' }, B));
                        if (b[1]) btn(cv, 'f' + b[0] + '_' + c.id, bx, by, 84, 52, b[2], 14);
                    });
                });
                cv.noclip();
            }
            /** a channel as a row button: number, logo, name and tags, what is on. "keep" px at the right stay free */
            function chanRow(cv, c, i, x, y, w, rh, keep) {
                const on = playingCh && playingCh.id === c.id, n = nowOf(c.id), name0 = c.alias || (favs.filter((f) => f.id === c.id)[0] || {}).alias || short(c.name);
                glass(cv, x, y, w, rh, 16);
                if (on) cv.strokeRoundRect(x, y, w, rh, 16, 2, C.accent);
                cv.text(String(i + 1), x + 38, y + rh / 2 + 6, 18, C.grey, Object.assign({ align: 'right' }, M));
                plate(cv, c, x + 44, y + 8, PLATE.fav, 10, 'all');
                const tx = x + 44 + PLATE.fav[0] + 12, right = x + w - (keep || 14);
                const t = seen[c.id], tl = t ? [t.res, t.sound].filter(Boolean) : [], tagW = tl.reduce((sum, l) => sum + cv.textWidth(l, 14, B) + 18, 0);
                const name = fit(cv, name0, 20, right - tx - tagW - 8, B);
                cv.text(name, tx, y + 29, 20, C.text, B);
                let gx = tx + cv.textWidth(name, 20, B) + 8;
                tl.forEach((l) => {
                    const lw = cv.textWidth(l, 14, B) + 12;
                    cv.roundRect(gx, y + 12, lw, 22, 6, '#ffd60a'); cv.text(l, gx + lw / 2, y + 29, 14, '#000000', Object.assign({ align: 'center' }, B));
                    gx += lw + 6;
                });
                cv.text(fit(cv, n && n.now ? n.now.title : '', 15, right - tx, M), tx, y + 52, 15, C.grey, M);
            }
            /** 0.3.0: the favourites, a grid that scrolls up and down, three tabs on top: Live TV, Movies, Series */
            function drawRec(cv, A, x0) {
                cv.text('For you', x0 + 8, A.y + 38, 32, C.text, B);
                cv.roundRect(A.right - 130, A.y + 4, 130, 46, 23, C.pill);
                cv.text(rec.busy ? 'Picking...' : 'Refresh', A.right - 65, A.y + 34, 19, C.text, Object.assign({ align: 'center' }, B));
                btn(cv, 'rec_refresh', A.right - 130, A.y + 4, 130, 46, () => buildRec(true), 23);
                const top = A.y + 66, gw = A.right - x0, [pw, ph] = POSTER.shelf, shH = 38 + ph + 69 + 12;
                if (!seeds('movies').length && !seeds('series').length) { cv.text('Watch a film or series, or add one to your favourites, and suggestions appear here.', x0 + 8, top + 40, 18, C.grey, M); return; }
                if (!rec.movies.length && !rec.series.length) { cv.text(fit(cv, rec.busy ? 'Picking titles for you...' : rec.err ? 'Could not load: ' + rec.err : 'Nothing to suggest yet.', 18, gw, M), x0 + 8, top + 40, 18, C.grey, M); return; }
                const maxS = Math.max(0, 2 * shH - (A.bottom - top));
                scroll.rec = Math.min(scroll.rec || 0, maxS);
                regions.push({ key: 'rec', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                cv.clip(x0, top, gw, A.bottom - top);
                [['movies', 'Movies for you'], ['series', 'Series for you']].forEach((k, r) => {
                    const y = top + r * shH - scroll.rec, kind = k[0];
                    cv.text(k[1], x0 + 8, y + 28, 28, C.text, B);
                    rec[kind].forEach((it, i) => {
                        const x = x0 + i * (pw + 16), ry = y + 38;
                        if (ry >= A.bottom || ry + ph + 69 <= top || x + pw > A.right) return;
                        posterAt(cv, kind, it, x, ry, POSTER.shelf); posterHeart(cv, kind, it, x, ry, pw);
                        const tl = titleLines(cv, it.name, 16, pw, B); tl.forEach((t, n) => cv.text(t, x, ry + ph + 24 + n * 19, 16, C.text, B));
                        if (it.like) cv.text(fit(cv, 'Like ' + it.like, 14, pw, M), x, ry + ph + 25 + tl.length * 19, 14, C.grey, M);
                        const cy = Math.max(ry, top), ch = Math.min(ry + ph + 48, A.bottom) - cy;
                        if (ch > 20) btn(cv, 'rec_' + kind + '_' + it.id, x, cy, pw, ch, () => openDetail(kind, it), 12);
                    });
                });
                cv.noclip();
            }
            function drawFavs(cv, A, x0) {
                cv.text('Favourites', x0 + 8, A.y + 38, 32, C.text, B);
                // the car's clock runs on UTC: localtime.js gives Dutch time
                cv.text(LT.hhmm(Date.now()), A.right - (favTab === 'live' && favs.length && !renaming ? cv.textWidth(favEdit ? 'Done' : 'Edit list', 20, B) + 76 : 8), A.y + 36, 24, C.grey, Object.assign({ align: 'right' }, M));
                const tabs = [['live', 'Live TV', favs.length], ['movies', 'Movies', vfavs.filter((f) => f.kind === 'movies').length], ['series', 'Series', vfavs.filter((f) => f.kind === 'series').length]];
                let tx = x0 + cv.textWidth('Favourites', 32, B) + 40;
                tabs.forEach((t) => {
                    const lab = t[1] + (t[2] ? '  ' + t[2] : ''), w = cv.textWidth(lab, 20, B) + 52, on = favTab === t[0];
                    cv.roundRect(tx, A.y + 4, w, 46, 23, on ? C.accent : A_('#ffffff', 0.14));
                    cv.text(lab, tx + w / 2, A.y + 34, 20, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'ftab_' + t[0], tx, A.y + 4, w, 46, () => { if (favTab !== t[0]) { favTab = t[0]; scroll.fgrid = 0; favEdit = false; renaming = null; } }, 23);
                    tx += w + 12;
                });
                {   // the Updates page, from a small button after the tabs: the side bar has no room for one more
                    const lab = 'v' + VERSION, uw = cv.textWidth(lab, 18, M) + 36;
                    cv.strokeRoundRect(tx + 8, A.y + 8, uw, 38, 19, 1.5, A_('#ffffff', 0.25));
                    cv.text(lab, tx + 8 + uw / 2, A.y + 33, 18, C.grey, Object.assign({ align: 'center' }, M));
                    btn(cv, 'updates', tx + 8, A.y + 4, uw, 46, () => go('updates'), 23);
                }
                if (favTab === 'live' && favs.length && !renaming) {
                    const lab = favEdit ? 'Done' : 'Edit list', w = cv.textWidth(lab, 20, B) + 52;
                    cv.roundRect(A.right - w, A.y + 4, w, 46, 23, favEdit ? C.accent : A_('#ffffff', 0.14));
                    cv.text(lab, A.right - w / 2, A.y + 34, 20, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'fedit', A.right - w, A.y + 4, w, 46, () => { favEdit = !favEdit; renaming = null; }, 23);
                }
                const top = A.y + 70, gw = A.right - x0, live = favTab === 'live';
                const items = live ? favs : vfavs.filter((f) => f.kind === favTab);
                if (!items.length) {
                    glass(cv, x0, top, gw, 120, 18);
                    cv.text('No favourite ' + (live ? 'channels' : favTab === 'movies' ? 'movies' : 'series') + ' yet', x0 + 28, top + 52, 24, C.text, B);
                    cv.text(live ? 'Play a channel, tap the picture, then Favourite.' : 'Open one and tap Add to favourites.', x0 + 28, top + 88, 18, C.grey, M);
                    return;
                }
                if (live) { favChannels(cv, A, x0, top, gw); return; }
                const pw = POSTER.shelf[0], ph = POSTER.shelf[1];
                const cw = pw + 16, chH = ph + 64, cols = Math.max(1, Math.floor((gw + 18) / cw));
                const maxS = Math.max(0, Math.ceil(items.length / cols) * chH - (A.bottom - top));
                scroll.fgrid = Math.min(scroll.fgrid, maxS);
                regions.push({ key: 'fgrid', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                cv.clip(x0, top, gw, A.bottom - top);
                const r0 = Math.floor(scroll.fgrid / chH), rowsV = Math.ceil((A.bottom - top) / chH) + 1;
                for (let r = r0; r < r0 + rowsV; r++) {
                    for (let k = 0; k < cols; k++) {
                        const it = items[r * cols + k];
                        if (!it) continue;
                        const x = x0 + k * cw, y = top + r * chH - scroll.fgrid;
                        posterAt(cv, favTab, it, x, y, POSTER.shelf); posterHeart(cv, favTab, it, x, y, pw);
                        const tl = titleLines(cv, it.name, 16, pw, B); tl.forEach((t, n) => cv.text(t, x, y + ph + 24 + n * 19, 16, C.text, B));
                        const sub = [it.year, it.rating ? Number(it.rating).toFixed(1) : null].filter(Boolean).join('  ·  ');
                        if (sub) cv.text(fit(cv, sub, 14, pw, M), x, y + ph + 25 + tl.length * 19, 14, C.grey, M);
                        btn(cv, 'ffav_' + favTab + it.id, x, y, pw, ph + 48, () => openDetail(favTab, it), 12);
                    }
                }
                cv.noclip();
            }
            function arrowBtn(cv, key, x, y, dir, fn) {
                cv.circle(x + 22, y + 22, 22, A_('#000000', 0.7));
                cv.strokeRoundRect(x, y, 44, 44, 22, 1.5, A_('#ffffff', 0.3));
                const cx = x + 22, cy = y + 22;
                if (dir > 0) { cv.line(cx - 4, cy - 8, cx + 5, cy, 3, C.text); cv.line(cx + 5, cy, cx - 4, cy + 8, 3, C.text); }
                else { cv.line(cx + 4, cy - 8, cx - 5, cy, 3, C.text); cv.line(cx - 5, cy, cx + 4, cy + 8, 3, C.text); }
                btn(cv, key, x, y, 44, 44, fn, 22);
            }
            /** the "Customise" pill: opens the page where categories are switched on and off */
            function customisePill(cv, x, y, w, h, kind) {
                cv.roundRect(x, y, w, h, h / 2, A_('#ffffff', 0.12));
                cv.text('Customise', x + w / 2, y + 30, 19, C.text, Object.assign({ align: 'center' }, B));
                btn(cv, 'custom_' + kind, x, y, w, h, () => { edKind = kind; edFrom = page; if (kind !== 'live') loadVodCats(kind); page = 'mycats'; scroll.ed = 0; }, h / 2);
            }
            /** the page that says what to show: every category a switch, per Live TV, Movies, Series */
            function drawCustomise(cv, A, x0) {
                cv.roundRect(x0, A.y, 56, 56, 28, A_('#ffffff', 0.12));
                cv.line(x0 + 33, A.y + 16, x0 + 21, A.y + 28, 3.5, C.text); cv.line(x0 + 21, A.y + 28, x0 + 33, A.y + 40, 3.5, C.text);
                btn(cv, 'ed_back', x0, A.y, 56, 56, () => { page = edFrom || 'home'; }, 28);
                cv.text('What to show', x0 + 72, A.y + 40, 32, C.text, B);
                let tx = x0 + 72 + cv.textWidth('What to show', 32, B) + 36;
                [['live', 'Live TV'], ['movies', 'Movies'], ['series', 'Series']].forEach((t) => {
                    const w = cv.textWidth(t[1], 20, B) + 52, on = edKind === t[0];
                    cv.roundRect(tx, A.y + 4, w, 46, 23, on ? C.accent : A_('#ffffff', 0.14));
                    cv.text(t[1], tx + w / 2, A.y + 34, 20, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'edtab_' + t[0], tx, A.y + 4, w, 46, () => { edKind = t[0]; scroll.ed = 0; if (t[0] !== 'live') loadVodCats(t[0]); }, 23);
                    tx += w + 12;
                });
                const chMode = edKind === 'live' && edMode === 'chans';
                let top = A.y + 70;
                // Live TV: switch between whole categories and single channels
                if (edKind === 'live') {
                    let mx = x0;
                    [['cats', 'Categories'], ['chans', 'Channels']].forEach((m) => {
                        const w = cv.textWidth(m[1], 19, B) + 44, on = edMode === m[0];
                        cv.roundRect(mx, top, w, 42, 21, on ? C.accentDim : A_('#ffffff', 0.1));
                        cv.text(m[1], mx + w / 2, top + 29, 19, on ? C.accent : C.text, Object.assign({ align: 'center' }, B));
                        btn(cv, 'edmode_' + m[0], mx, top, w, 42, () => { edMode = m[0]; scroll.ed = 0; }, 21);
                        mx += w + 12;
                    });
                    top += 52;
                }
                const catList = byOrder(edKind, edKind === 'live' ? cats : (vod[edKind].cats || [])).filter((c) => langOK(c.name));
                let list = catList;
                if (chMode) {
                    if (!catList.some((c) => c.id === edCat)) edCat = catList.length ? catList[0].id : null;
                    // the category to pick channels from: a swipeable row of pills
                    const chips = catList.map((c) => { const label = fit(cv, catName(c.name), 18, 240, B); return { c, label, w: cv.textWidth(label, 18, B) + 36 }; });
                    const totalW = chips.reduce((t, k) => t + k.w + 8, 0), viewW = A.right - x0, maxC = Math.max(0, totalW - viewW);
                    scroll.edc = Math.min(scroll.edc || 0, maxC);
                    regions.push({ key: 'edc', axis: 'x', x: x0, y: top, w: viewW, h: 42, max: maxC });
                    cv.clip(x0, top - 2, viewW, 46);
                    let chx = x0 - scroll.edc;
                    chips.forEach((k) => {
                        const on = k.c.id === edCat;
                        if (chx + k.w > x0 - 40 && chx < A.right + 40) {
                            cv.roundRect(chx, top, k.w, 42, 21, on ? C.accent : A_('#ffffff', 0.1));
                            cv.text(k.label, chx + k.w / 2, top + 28, 18, C.text, Object.assign({ align: 'center' }, B));
                            const t0 = Math.max(chx, x0), t1 = Math.min(chx + k.w, A.right);
                            if (t1 - t0 > 12) btn(cv, 'edcat_' + k.c.id, t0, top, t1 - t0, 42, () => { edCat = k.c.id; scroll.ed = 0; }, 21);
                        }
                        chx += k.w + 8;
                    });
                    cv.noclip();
                    top += 54;
                    if (edCat !== null) loadList(edCat);
                    const L = edCat !== null ? lists[edCat] : null;
                    list = L ? shownList(L.channels) : [];
                }
                const offOf = (c) => chMode ? isChHidden(c.id) : isHidden(edKind, c.id);
                const setOff = (c, v) => { if (chMode) setHidden('ch', c.id, v); else setHidden(edKind, c.id, v); };
                // all on / all off, top right
                {
                    const bs = [['Hide all', () => list.forEach((c) => setOff(c, true))], ['Show all', () => list.forEach((c) => setOff(c, false))]];
                    let bx = A.right;
                    for (let i = bs.length - 1; i >= 0; i--) {
                        const w = cv.textWidth(bs[i][0], 18, B) + 40;
                        bx -= w;
                        cv.roundRect(bx, A.y + 6, w, 42, 21, A_('#ffffff', 0.12));
                        cv.text(bs[i][0], bx + w / 2, A.y + 33, 18, C.text, Object.assign({ align: 'center' }, B));
                        btn(cv, 'ed_all_' + i, bx, A.y + 6, w, 42, bs[i][1], 21);
                        bx -= 12;
                    }
                }
                if (!list.length) {
                    const L = chMode && edCat !== null ? lists[edCat] : null;
                    cv.text(chMode ? (L && L.error ? 'Could not load: ' + L.error : L && !L.loading ? 'No channels here.' : 'Loading the channels...') : (edKind !== 'live' && vod[edKind].err ? 'Could not load: ' + vod[edKind].err : 'Loading...'), x0 + 8, top + 40, 18, C.grey, M);
                    return;
                }
                if (!chMode) {
                    // 0.7.3: the order as one list: tap a row to select it, then the big arrows at the side move it
                    const lw = A.right - x0 - 130, rh2 = 60, rx = A.right - 112;
                    if (edSel === null || !list.some((c) => String(c.id) === String(edSel))) edSel = list[0].id;
                    const si = list.findIndex((c) => String(c.id) === String(edSel));
                    const maxS2 = Math.max(0, list.length * rh2 - (A.bottom - top));
                    if (edFollow) { edFollow = false; const ry = si * rh2; if (ry < (scroll.ed || 0)) scroll.ed = ry; else if (ry + rh2 > (scroll.ed || 0) + A.bottom - top) scroll.ed = ry + rh2 - (A.bottom - top); }
                    scroll.ed = Math.max(0, Math.min(scroll.ed || 0, maxS2));
                    regions.push({ key: 'ed', x: x0, y: top, w: lw, h: A.bottom - top, max: maxS2 });
                    // the arrows first: they win the tap
                    const mv = (d) => () => { moveCat(edKind, list, edSel, d); edFollow = true; };
                    [[-1, top + 8, 'Up'], [1, top + 8 + 124, 'Down']].forEach((a) => {
                        const can = a[0] < 0 ? si > 0 : si < list.length - 1, ay = a[1], cx2 = rx + 52;
                        cv.roundRect(rx, ay, 104, 112, 26, can ? C.accent : A_('#ffffff', 0.08));
                        const d = a[0], cyy = ay + 44, col = can ? C.text : A_('#ffffff', 0.3);
                        cv.line(cx2 - 20, cyy - 8 * d, cx2, cyy + 10 * d, 6, col); cv.line(cx2 + 20, cyy - 8 * d, cx2, cyy + 10 * d, 6, col);
                        cv.text(a[2], cx2, ay + 96, 18, col, Object.assign({ align: 'center' }, B));
                        if (can) btn(cv, 'edmv_' + a[2], rx, ay, 104, 112, mv(a[0]), 26);
                    });
                    cv.text('Tap a name,', rx + 52, top + 270, 15, C.grey, Object.assign({ align: 'center' }, M));
                    cv.text('then move it', rx + 52, top + 292, 15, C.grey, Object.assign({ align: 'center' }, M));
                    cv.clip(x0, top, lw, A.bottom - top);
                    const r0b = Math.floor(scroll.ed / rh2);
                    for (let i = r0b; i < Math.min(list.length, r0b + Math.ceil((A.bottom - top) / rh2) + 1); i++) {
                        const c = list[i], y = top + i * rh2 - scroll.ed, off = offOf(c), sel = i === si, hh = rh2 - 8;
                        cv.roundRect(x0, y, lw, hh, 16, sel ? C.accentDim : A_('#ffffff', 0.07));
                        if (sel) cv.strokeRoundRect(x0, y, lw, hh, 16, 3, C.accent);
                        cv.text(String(i + 1), x0 + 34, y + hh / 2 + 7, 19, C.grey, Object.assign({ align: 'center' }, M));
                        cv.text(fit(cv, catName(c.name), 21, lw - 250, off ? M : B), x0 + 70, y + hh / 2 + 8, 21, off ? C.grey : C.text, off ? M : B);
                        // show / hide switch on the right of the row (registered first, wins its own taps)
                        const tw = 120, tx = x0 + lw - tw - 10, ty = y + 7;
                        cv.roundRect(tx, ty, tw, hh - 14, (hh - 14) / 2, off ? A_('#ffffff', 0.12) : C.accent);
                        cv.text(off ? 'Hidden' : 'Shown', tx + tw / 2, ty + (hh - 14) / 2 + 7, 17, C.text, Object.assign({ align: 'center' }, B));
                        btn(cv, 'edt_' + edKind + c.id, tx, y, tw + 10, hh, () => setOff(c, !off), 20);
                        btn(cv, 'edsel_' + edKind + c.id, x0, y, lw - tw - 10, hh, () => { edSel = c.id; }, 16);
                    }
                    cv.noclip();
                    return;
                }
                const gw = A.right - x0, cols = 3, cwid = Math.floor((gw - 14 * (cols - 1)) / cols), rh = 54;
                const rowsN = Math.ceil(list.length / cols), maxS = Math.max(0, rowsN * rh - (A.bottom - top));
                scroll.ed = Math.min(scroll.ed || 0, maxS);
                regions.push({ key: 'ed', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                cv.clip(x0, top, gw, A.bottom - top);
                const r0 = Math.floor(scroll.ed / rh);
                for (let r = r0; r < Math.min(rowsN, r0 + Math.ceil((A.bottom - top) / rh) + 1); r++) {
                    for (let k = 0; k < cols; k++) {
                        const c = list[r * cols + k];
                        if (!c) continue;
                        const x = x0 + k * (cwid + 14), y = top + r * rh - scroll.ed, off = offOf(c);
                        cv.roundRect(x, y, cwid, rh - 8, 16, off ? A_('#ffffff', 0.06) : C.accentDim);
                        cv.circle(x + 28, y + (rh - 8) / 2, 11, off ? A_('#ffffff', 0.2) : C.accent);
                        if (!off) { cv.line(x + 22, y + (rh - 8) / 2, x + 27, y + (rh - 8) / 2 + 5, 3, C.text); cv.line(x + 27, y + (rh - 8) / 2 + 5, x + 35, y + (rh - 8) / 2 - 5, 3, C.text); }
                        const ar = chMode ? 0 : 96;   // room for the up / down arrows
                        cv.text(fit(cv, chMode ? short(c.name) : catName(c.name), 19, cwid - 80 - ar, off ? M : B), x + 54, y + (rh - 8) / 2 + 7, 19, off ? C.grey : C.text, off ? M : B);
                        if (!chMode) {
                            // the arrows are registered before the tile, so they win the tap; up = earlier in the feed
                            const ay = y + (rh - 8) / 2;
                            [[-1, x + cwid - 92], [1, x + cwid - 46]].forEach((a) => {
                                cv.circle(a[1] + 20, ay, 19, A_('#ffffff', 0.14));
                                const cx2 = a[1] + 20, d = a[0] < 0 ? -1 : 1;   // a chevron: up (d -1) or down (d 1)
                                cv.line(cx2 - 8, ay - 3 * d, cx2, ay + 5 * d, 3, C.text); cv.line(cx2 + 8, ay - 3 * d, cx2, ay + 5 * d, 3, C.text);
                                btn(cv, 'edmv_' + edKind + c.id + '_' + a[0], a[1] - 2, y, 44, rh - 8, () => moveCat(edKind, catList, c.id, a[0]), 18);
                            });
                        }
                        btn(cv, 'edc_' + (chMode ? 'ch' : edKind) + c.id, x, y, cwid, rh - 8, () => setOff(c, !off), 16);
                    }
                }
                cv.noclip();
            }
            function drawLiveShelves(cv, A, x0) {
                topBar(cv, A, x0, 518);
                customisePill(cv, A.right - 154, A.y, 154, 52, 'live');
                filterPills(cv, A.right - 154 - 348, A.y);
                const oc = orderedCats(), top = A.y + 66, gw = A.right - x0, cw = PLATE.card[0] + 16, cardH = PLATE.card[1] + 70, shH = 38 + cardH + 22;
                if (!oc.length) { cv.text(st && st.client && st.client.state !== 'connected' ? 'Connecting to your provider...' : 'Loading categories...', x0 + 8, top + 40, 18, C.grey, M); return; }
                const maxS = Math.max(0, oc.length * shH - (A.bottom - top));
                scroll.lshelves = Math.min(scroll.lshelves || 0, maxS);
                regions.push({ key: 'lshelves', x: x0, y: top, w: gw, h: A.bottom - top, max: maxS });
                const i0 = Math.floor(scroll.lshelves / shH);
                for (let i = i0; i < Math.min(oc.length, i0 + Math.ceil((A.bottom - top) / shH) + 1); i++) {
                    const c = oc[i], y = top + i * shH - scroll.lshelves;
                    cv.clip(x0, top, gw, A.bottom - top);
                    cv.text(fit(cv, catName(c.name), 28, gw - 260, B), x0 + 8, y + 28, 28, C.text, B);
                    cv.text('See all  >', A.right - 4, y + 28, 19, C.accent, Object.assign({ align: 'right' }, B));
                    btn(cv, 'lsh_all_' + c.id, A.right - 130, y, 130, 36, () => { catSel = c.id; liveView = 'grid'; scroll.chans = 0; catsPlaced = false; }, 12);
                    cv.noclip();
                    if (y + 36 >= A.bottom || y + shH <= top) continue;
                    loadList(c.id);
                    const L = lists[c.id], items = favFirst(filt(chOK(shownList(L ? L.channels : []))));
                    const key = 'lsh_' + c.id, maxX = Math.max(0, items.length * cw - 16 - gw);
                    scroll[key] = Math.min(scroll[key] || 0, maxX);
                    const ry = y + 42, cy0 = Math.max(ry, top), cy1 = Math.min(ry + cardH, A.bottom);
                    if (!L || (L.loading && !items.length)) { cv.text('Loading...', x0 + 8, ry + 40, 18, C.grey, M); continue; }
                    if (L.error && !items.length) { cv.text(fit(cv, 'Could not load: ' + L.error, 17, gw, M), x0 + 8, ry + 40, 17, C.red, M); continue; }
                    if (!items.length) { cv.text(filtering() ? 'No channel with this quality or sound here.' : 'No channel the head unit can play here.', x0 + 8, ry + 40, 17, C.grey, M); continue; }
                    regions.push({ key, axis: 'x', x: x0, y: cy0, w: gw, h: Math.max(0, cy1 - cy0), max: maxX });
                    if (cy1 <= cy0) continue;
                    cv.clip(x0, cy0, gw, cy1 - cy0);
                    const f0 = Math.floor(scroll[key] / cw);
                    for (let k = f0; k < Math.min(items.length, f0 + Math.ceil(gw / cw) + 2); k++) card(cv, items[k], x0 + k * cw - scroll[key], ry, items);
                    cv.noclip();
                    if (maxX > 0) {
                        if (scroll[key] > 0) arrowBtn(cv, 'lshl_' + c.id, x0 - 2, ry + cardH / 2 - 22, -1, () => { scroll[key] = Math.max(0, scroll[key] - cw * 3); });
                        if (scroll[key] < maxX) arrowBtn(cv, 'lshr_' + c.id, A.right - 46, ry + cardH / 2 - 22, 1, () => { scroll[key] = Math.min(maxX, scroll[key] + cw * 3); });
                    }
                }
            }
            function drawLive(cv, A, x0) {
                if (liveView === 'shelves') { drawLiveShelves(cv, A, x0); return; }
                topBar(cv, A, x0, 518);
                filterPills(cv, A.right - 154 - 348, A.y);
                const oc = orderedCats();
                if (oc.length && !oc.some((c) => c.id === catSel)) { catSel = oc[0].id; scroll.chans = 0; }
                // 0.4.0: the categories as a row of pills (swipe it sideways), the channels below get the whole width
                const cy = A.y + 64, chipH = 44, y0 = cy + chipH + 14;
                if (!cats.length) cv.text(st && st.client && st.client.state !== 'connected' ? 'Connecting to your provider...' : 'Loading categories...', x0 + 8, cy + 30, 18, C.grey, M);
                customisePill(cv, A.right - 154, A.y, 154, 52, 'live');
                const px0 = x0;
                const chips = oc.map((c) => { const label = fit(cv, catName(c.name), 19, 260, B); return { c, label, w: cv.textWidth(label, 19, B) + 44 }; });
                const totalW = chips.reduce((t, k) => t + k.w + 10, 0), viewW = A.right - px0, maxC = Math.max(0, totalW - viewW);
                if (!catsPlaced && chips.length) {
                    catsPlaced = true;
                    let px = 0; for (const k of chips) { if (k.c.id === catSel) break; px += k.w + 10; }
                    scroll.cats = Math.max(0, Math.min(maxC, px - 60));
                }
                scroll.cats = Math.min(scroll.cats, maxC);
                regions.push({ key: 'cats', axis: 'x', x: px0, y: cy, w: viewW, h: chipH, max: maxC });
                cv.clip(px0, cy - 2, viewW, chipH + 4);
                let chx = px0 - scroll.cats;
                chips.forEach((k) => {
                    const on = k.c.id === catSel;
                    if (chx + k.w > px0 - 40 && chx < A.right + 40) {
                        cv.roundRect(chx, cy, k.w, chipH, chipH / 2, on ? C.accent : A_('#ffffff', 0.12));
                        cv.text(k.label, chx + k.w / 2, cy + 30, 19, C.text, Object.assign({ align: 'center' }, on ? B : M));
                        // the touch target stops where the row does
                        const t0 = Math.max(chx, px0), t1 = Math.min(chx + k.w, px0 + viewW);
                        if (t1 - t0 > 12) btn(cv, 'cat_' + k.c.id, t0, cy, t1 - t0, chipH, () => { catSel = k.c.id; scroll.chans = 0; }, chipH / 2);
                    }
                    chx += k.w + 10;
                });
                cv.noclip();
                // the category's channels: rows three across, numbered down the columns
                const gx = x0, gw = A.right - gx;
                loadList(catSel);
                const L = lists[catSel], list = favFirst(filt(chOK(shownList(L ? L.channels : []))));
                const rh = 64, step = rh + 8, w = (gw - 24) / 3, perCol = Math.max(1, Math.ceil(list.length / 3));
                const maxS = Math.max(0, perCol * step - (A.bottom - y0));
                scroll.chans = Math.min(scroll.chans, maxS);
                regions.push({ key: 'chans', x: gx, y: y0, w: gw, h: A.bottom - y0, max: maxS });
                if (!L || L.loading && !list.length) cv.text('Loading the channels...', gx, y0 + 40, 20, C.grey, M);
                else if (L.error) cv.text(fit(cv, 'Could not load this category: ' + L.error, 18, gw, M), gx, y0 + 40, 18, C.red, M);
                else if (!list.length) cv.text(filtering() ? 'No channel with this quality or sound in this category.' : 'No channel the head unit can play in this category.', gx, y0 + 40, 18, C.grey, M);
                cv.clip(gx, y0, gw, A.bottom - y0);
                const r0 = Math.floor(scroll.chans / step), rowsV = Math.ceil((A.bottom - y0) / step) + 1;
                for (let r = r0; r < Math.min(perCol, r0 + rowsV); r++) {
                    for (let k = 0; k < 3; k++) {
                        const i = k * perCol + r, c = list[i];
                        if (!c) continue;
                        const x = gx + k * (w + 12), y = y0 + r * step - scroll.chans, hx = x + w - 30, hy = y + rh / 2 - 2, fav = isFav(c.id), hc = fav ? C.accent : A_('#ffffff', 0.35);
                        chanRow(cv, c, i, x, y, w, rh, 60);
                        cv.circle(hx - 5, hy - 3, 6, hc); cv.circle(hx + 5, hy - 3, 6, hc);
                        cv.line(hx - 10, hy - 1, hx, hy + 10, 6, hc); cv.line(hx + 10, hy - 1, hx, hy + 10, 6, hc);
                        btn(cv, 'rowfav_' + c.id, x + w - 58, y, 58, rh, () => toggleFav(c), 16);      // first, so it wins the tap over the row
                        btn(cv, 'row_' + c.id, x, y, w, rh, () => play(c, list), 16);
                    }
                }
                cv.noclip();
            }
            const search = { kb: null, field: { value: '', caret: 0, mask: false, max: 60 }, results: null, busy: false, at: 0, asked: '' };
            Object.defineProperty(search, 'text', { get: () => search.field.value });
            search.mode = 'channels';
            function setSearchMode(m) { if (search.mode === m) return; search.mode = m; search.results = null; search.asked = ''; search.at = 0; scroll.results = 0; }
            function runSearch() {
                const q = search.text.trim(), mode = search.mode;
                if (q.length < 2 || q === search.asked || search.busy) return;
                search.busy = true; search.asked = q; scroll.results = 0;
                const ask = mode === 'channels' ? svc.ask({ cmd: 'search', q }, 130000) : svc.ask({ cmd: 'vod-search', kind: mode, q, langs: langSet() }, 130000);
                ask.then((r) => {
                    search.busy = false;
                    if (search.text.trim() !== q || search.mode !== mode) { search.asked = ''; return; }
                    search.results = r.error ? { error: r.error, channels: [], items: [] } : { channels: r.channels || [], items: r.items || [],
                        progress: r.complete === false ? { done: r.done || 0, total: r.total || 0 } : null };
                    // films and series are indexed category by category: ask again until the index is complete
                    if (r.complete === false) { search.asked = ''; search.at = Date.now() + 800; }
                }, (e) => { search.busy = false; search.results = { error: e.message, channels: [], items: [] }; });
            }
            setInterval(guard('search', () => { if (page === 'search' && Date.now() - search.at > 700) runSearch(); }), 300);
            function drawSearch(cv, A, x0) {
                const kb = search.kb || (search.kb = new KB.Keyboard('abc'));
                const y = A.y, h = 52, right = A.right;
                // what is searched: channels, movies or series
                const modes = [['channels', 'Channels'], ['movies', 'Movies'], ['series', 'Series']], mw = 124;
                let mx = right - modes.length * (mw + 8) + 8;
                modes.forEach((md) => {
                    const on = search.mode === md[0];
                    cv.roundRect(mx, y, mw, h, h / 2, on ? C.accent : C.pill);
                    cv.text(md[1], mx + mw / 2, y + h / 2 + 7, 19, C.text, Object.assign({ align: 'center' }, on ? B : M));
                    btn(cv, 'smode_' + md[0], mx, y, mw, h, () => setSearchMode(md[0]), h / 2);
                    mx += mw + 8;
                });
                const fw = right - modes.length * (mw + 8) - 8 - x0;
                cv.roundRect(x0, y, fw, h, h / 2, C.pill);
                icon(cv, 'search', x0 + 30, y + h / 2, C.text);
                const hint = { channels: 'Type a channel name', movies: 'Type a movie title', series: 'Type a series title' }[search.mode];
                cv.text(search.text ? fit(cv, search.text, 24, fw - 120, B) + (Math.floor(Date.now() / 500) % 2 ? '|' : '') : hint, x0 + 56, y + h / 2 + 9, 24, search.text ? C.text : '#7a7a82', search.text ? B : M);
                // the results, beside the keyboard
                const kbW = Math.min(720, Math.round((right - x0) * 0.52)), rx = x0 + kbW + 20, rw = right - rx, ry = y + h + 18;
                const res = search.results, vodMode = search.mode !== 'channels';
                const catOK = (c) => { const k = cats.filter((x) => x.id === c.cat)[0]; return !k || langOK(k.name); };
                const list = res ? (vodMode ? vodShown(res.items) : filt(shownList(res.channels).filter(catOK))) : [];
                const what = { channels: 'channel', movies: 'movie', series: 'series' }[search.mode];
                const prog = res && res.progress;
                if (search.busy && !(res && res.items && res.items.length)) cv.text(prog ? 'Searching...' : 'Searching every ' + what + '...', rx, ry + 30, 18, C.grey, M);
                else if (res && res.error) cv.text(fit(cv, res.error, 18, rw, M), rx, ry + 30, 18, C.red, M);
                else if (res && !list.length && !prog) cv.text('No ' + what + ' found.', rx, ry + 30, 18, C.grey, M);
                else if (res && !list.length) cv.text('Nothing yet...', rx, ry + 30, 18, C.grey, M);
                else if (!res) cv.text('Results show here as you type.', rx, ry + 30, 18, C.grey, M);
                if (vodMode) {
                    // the first search of a while indexes the account's categories: say how far, results come as they are found
                    if (prog && prog.total) {
                        cv.text(fit(cv, 'Looking through your ' + (search.mode === 'series' ? 'series' : 'movies') + ': ' + prog.done + ' of ' + prog.total + ' categories', 16, rw, M), rx, A.bottom - 6, 16, C.amber, M);
                    }
                    drawVodResults(cv, A, list, rx, list.length ? ry : ry + 50, rw, prog ? 26 : 0);
                    drawKeyboard(cv, A, kb, x0, ry, kbW);
                    return;
                }
                const rowH = PLATE.guide[1] + 10;
                const g = grouped(list, (c) => catName((cats.filter((k) => k.id === c.cat)[0] || {}).name || ''), rowH);
                const maxS = Math.max(0, g.height - (A.bottom - ry));
                scroll.results = Math.min(scroll.results, maxS);
                regions.push({ key: 'results', x: rx, y: ry, w: rw, h: A.bottom - ry, max: maxS });
                cv.clip(rx, ry, rw, A.bottom - ry);
                g.rows.forEach((row) => {
                    const yy = ry + row.y - scroll.results;
                    if (yy + row.h < ry || yy > A.bottom) return;
                    if (!row.it) { cv.text(fit(cv, row.title, 17, rw - 8, B), rx + 4, yy + 23, 17, C.accent, B); return; }
                    const c = row.it, n = nowOf(c.id);
                    plate(cv, c, rx, yy, PLATE.guide, 14, 'all');
                    glass(cv, rx + PLATE.guide[0] + 10, yy, rw - PLATE.guide[0] - 10, PLATE.guide[1], 14);
                    cv.text(fit(cv, short(c.name), 20, rw - PLATE.guide[0] - 50, B), rx + PLATE.guide[0] + 30, yy + 30, 20, C.text, B);
                    cv.text(fit(cv, n && n.now ? n.now.title : '', 16, rw - PLATE.guide[0] - 50, M), rx + PLATE.guide[0] + 30, yy + 56, 16, C.grey, M);
                    btn(cv, 'res_' + c.id, rx, yy, rw, PLATE.guide[1], () => play(c, list), 14);
                });
                cv.noclip();
                drawKeyboard(cv, A, kb, x0, ry, kbW);
            }
            /** a film's or a series' search results: poster, title, year; a tap opens its page */
            function drawVodResults(cv, A, list, rx, ry, rw, foot) {
                const kind = search.mode, [pw, ph] = POSTER.result, rowH = ph + 12, bottom = A.bottom - (foot || 0);
                const g = grouped(list, (it) => catName(it.group), rowH);
                const maxS = Math.max(0, g.height - (bottom - ry));
                scroll.results = Math.min(scroll.results, maxS);
                regions.push({ key: 'results', x: rx, y: ry, w: rw, h: bottom - ry, max: maxS });
                cv.clip(rx, ry, rw, bottom - ry);
                g.rows.forEach((row) => {
                    const yy = ry + row.y - scroll.results;
                    if (yy + row.h < ry || yy > bottom) return;
                    if (!row.it) { cv.text(fit(cv, row.title, 17, rw - 8, B), rx + 4, yy + 23, 17, C.accent, B); return; }
                    const it = row.it;
                    posterAt(cv, kind, it, rx, yy, POSTER.result); posterHeart(cv, kind, it, rx, yy, pw);
                    glass(cv, rx + pw + 10, yy, rw - pw - 10, ph, 14);
                    cv.text(fit(cv, it.name, 20, rw - pw - 50, B), rx + pw + 30, yy + 40, 20, C.text, B);
                    const sub = [it.year, it.rating ? Number(it.rating).toFixed(1) : null, it.hevc ? '4K / HEVC' : null].filter(Boolean).join('  ·  ');
                    if (sub) cv.text(sub, rx + pw + 30, yy + 68, 16, C.grey, M);
                    btn(cv, 'vres_' + it.id, rx, yy, rw, ph, () => openDetail(kind, it), 14);
                });
                cv.noclip();
            }
            function drawKeyboard(cv, A, kb, x0, ry, kbW, field, done) {
                const rows = kb.rows(), ky = ry, kh = Math.min(64, Math.floor((A.bottom - ky - 3 * 8) / 4)), gap = 8;
                rows.forEach((row, r) => {
                    const units = row.reduce((s, id) => s + (id === '#space' ? 4 : /^#/.test(id) ? 1.5 : 1), 0);
                    const kw = (kbW - gap * (row.length - 1)) / units;
                    let x = x0;
                    row.forEach((id) => {
                        const w = kw * (id === '#space' ? 4 : /^#/.test(id) ? 1.5 : 1), yy = ky + r * (kh + gap);
                        const label = { '#shift': kb.layer === 'ABC' ? 'abc' : 'ABC', '#layer': kb.layer === '123' ? 'abc' : '123', '#back': 'Del', '#space': 'Space', '#enter': 'Done', '#left': '<', '#right': '>', '#clear': 'Clear' }[id] || id;
                        cv.roundRect(x, yy, w - 0.5, kh, 12, /^#/.test(id) ? '#3a3a40' : C.pill);
                        cv.text(label, x + w / 2, yy + kh / 2 + 8, /^#/.test(id) ? 18 : 24, C.text, Object.assign({ align: 'center' }, /^#/.test(id) ? M : B));
                        btn(cv, 'key_' + r + '_' + id + '_' + x, x, yy, w, kh, () => {
                            const res2 = kb.apply(id, field || search.field);
                            if (field) { if (res2 && res2.action === 'enter') done(); return; }
                            if (res2 && res2.action === 'enter') { search.at = 0; runSearch(); } else search.at = Date.now();
                        }, 12);
                        x += w + gap;
                    });
                });
            }
            /** a heart: filled when it is a favourite */
            function heartBtn(cv, key, x, y, on, fn) {
                cv.roundRect(x, y, 56, 56, 28, on ? C.accent : A_('#ffffff', 0.2));
                const cx = x + 28, cy = y + 26, col = '#ffffff';
                cv.circle(cx - 7, cy - 4, 8, col); cv.circle(cx + 7, cy - 4, 8, col);
                cv.line(cx - 14, cy - 1, cx, cy + 14, 8, col); cv.line(cx + 14, cy - 1, cx, cy + 14, 8, col);
                if (!on) { cv.circle(cx - 7, cy - 4, 4.5, A_('#2a2a2e', 1)); cv.circle(cx + 7, cy - 4, 4.5, A_('#2a2a2e', 1)); }
                btn(cv, key, x, y, 56, 56, () => { fn(); overlayUntil = Date.now() + 6000; }, 28);
            }
            /** the playing film or series as a favourite item: the open detail page's item, or what the film itself carries */
            function filmFavItem(f) {
                const kind = f.kind === 'series' ? 'series' : 'movies', fid = kind === 'series' ? f.series : f.id;
                if (detail && detail.kind === kind && detail.item && String(detail.item.id) === String(fid)) {
                    const it = detail.item, inf = detail.info || {};
                    return { kind, it: Object.assign({}, it, { poster: it.poster || inf.poster || f.poster, name: inf.name || it.name, year: it.year || inf.year, rating: it.rating || inf.rating, ext: it.ext || inf.ext, hevc: it.hevc || inf.hevc }) };
                }
                return { kind, it: { id: fid, name: f.name, poster: f.poster || '', ext: f.ext || '' } };
            }
            /** the stream's facts, to see why a picture is bad: what it is, what the decoder says of it */
            function drawInfoPanel(cv, A, by, pb, film) {
                const v = pb.video || {}, rows = [];
                const kv = (a, b) => rows.push([a, String(b)]);
                kv('Video', (v.codec ? String(v.codec).toUpperCase() : '?') + ' ' + (v.w || '?') + 'x' + (v.h || '?') + (v.fps ? ' ' + Math.round(v.fps * 10) / 10 + ' fps' : '') + (v.profile ? ' ' + v.profile : ''));
                kv('Interlaced', pb.interlaced || v.interlaced ? 'yes' + (pb.fields ? ' (' + pb.fields + ' fields)' : '') : 'no');
                if (pb.fmo === 0) kv('Structure', (pb.mbaff ? 'MBAFF' : pb.paff ? 'field pairs ' + pb.paff : 'interlaced frames') + (pb.di ? ', deinterlaced' : ', not deinterlaced'));
                if (pb.audioCodec) kv('Audio', String(pb.audioCodec).toUpperCase());
                if (!film) kv('Profile', (pb.profile || '?') + (pb.lowered ? ' (lowered)' : ''));
                kv('Buffer', pb.buffered != null ? Number(pb.buffered).toFixed(1) + ' s' : '-');
                kv('Received', pb.kbytes ? (pb.kbytes >= 1024 ? (pb.kbytes / 1024).toFixed(1) + ' MB' : pb.kbytes + ' KB') : '-');
                if (!film) kv('Reconnects', pb.reconnects || 0);
                if (!film) kv('Buffer held', pb.cushion != null ? pb.cushion.toFixed(1) + ' s' : '-');
                kv('Pictures shown', pb.shown != null ? pb.shown : '-');
                kv('Failed decodes', pb.decerr != null ? pb.decerr : '-');
                {   // 0.6.4: the pictures the decoder flagged as built from missing or broken data (the smear); from player 0.2.0
                    const cf = pb.cflags || 0, names = [];
                    if (cf & 1) names.push('minor'); if (cf & 2) names.push('major'); if (cf & 16) names.push('ref frame'); if (cf & 32) names.push('ref list'); if (cf & 12) names.push('field');
                    kv('Corrupted pictures', pb.corrupt != null ? pb.corrupt + (pb.corrupt && names.length ? ' (' + names.join(', ') + ')' : '') : '-');
                }
                if (!film) kv('Lost packets', pb.tsLost != null ? pb.tsLost + (pb.tsHeals ? ', restarted ' + pb.tsHeals + 'x' : '') : '-');   // 0.7.5: stream packets that never arrived (service 0.1.6)
                kv('Late', pb.late != null ? pb.late : '-');
                const extra = Object.keys(v).filter((k) => ['codec', 'w', 'h', 'fps', 'profile', 'interlaced'].indexOf(k) < 0 && typeof v[k] !== 'object').slice(0, 3);
                extra.forEach((k) => kv(k, v[k]));
                // 0.6.3: a "stats for nerds" overlay on the picture's top left, on while Info is lit, also when the controls are hidden
                const nr = Math.ceil(rows.length / 2), rh = 25, pw2 = 700, ph2 = 22 + nr * rh, px = A.x + 70, py = A.y + 4;
                cv.roundRect(px, py, pw2, ph2, 16, A_('#000000', 0.72));
                rows.forEach((r, i) => {
                    const col = Math.floor(i / nr), ry = py + 28 + (i % nr) * rh, cx = px + 18 + col * 345;
                    const hot = (r[0] === 'Failed decodes' || r[0] === 'Corrupted pictures' || r[0] === 'Lost packets') && parseInt(r[1], 10) > 0;
                    cv.text(r[0], cx, ry, 16, '#b0b0b8', M);
                    cv.text(fit(cv, r[1], 16, 170, B), cx + 165, ry, 16, hot ? C.amber : C.text, B);
                });
            }
            let sizeFor = null, sizeUntil = 0;
            function drawPlayer(cv, A, fullH) {
                cv.fillRect(0, 0, W, fullH, '#000000');
                const pb = (st && st.playback) || {};
                const film = pb.kind === 'film' ? (playingFilm || { kind: 'movie', name: (pb.film && pb.film.name) || 'Film' }) : null;
                const ch = film ? null : playingCh, subject = film || ch;
                const pic = videoReady() && typeof cv.video === 'function';
                const allowed = pictureAllowed();
                if (subject && pic && allowed && pb.state !== 'idle') { srcVideo = pb.video || null; const vr = videoRect(W, fullH); cv.video(VID, vr.x, vr.y, vr.w, vr.h); }
                // the picture's size, top middle, for five seconds once something new starts
                if (subject && allowed && pb.state === 'playing') {
                    const size = picSize(), key = (film ? 'f' : 'c') + subject.id;
                    if (size && key !== sizeFor) { sizeFor = key; sizeUntil = Date.now() + 5000; }
                    if (size && Date.now() < sizeUntil) {
                        const name = size.w >= 3200 || size.h >= 2000 ? '4K Ultra HD' : size.w >= 1800 || size.h >= 1000 ? 'Full HD' : size.w >= 1200 || size.h >= 700 ? 'HD' : 'SD';
                        const t = name + '  ·  ' + size.w + ' x ' + size.h, tw = cv.textWidth(t, 20, B) + 48;
                        cv.roundRect((W - tw) / 2, A.y + 8, tw, 40, 20, A_('#000000', 0.7));
                        cv.text(t, W / 2, A.y + 35, 20, C.text, Object.assign({ align: 'center' }, B));
                    }
                }
                // what the picture cannot say: loading, an error, the park rule
                const mid = fullH / 2;
                let msg = null, sub = null;
                if (!subject || pb.state === 'idle') { msg = 'Nothing playing'; sub = 'Choose a channel, a film or a series.'; }
                else if (pb.state === 'error') { msg = film ? 'This one did not play' : 'This channel did not play'; sub = pb.error || ''; }
                // 0.3.8: a 4K HDR film the car cannot show: the service looks for its HD version in the account
                else if (pb.state === 'finding') { msg = 'Finding the HD version...'; sub = pb.note || '4K HDR does not play in this car.'; }
                else if (pb.state === 'loading') { msg = (film ? 'Starting ' : 'Tuning ') + short((pb.note && pb.film && pb.film.name) || subject.name) + '...'; sub = pb.error ? 'Reconnecting: ' + pb.error : pb.note || ''; }
                else if (pb.state === 'ended') { msg = 'The end'; sub = 'Play starts it again; the arrow goes back.'; }
                else if (!allowed) { msg = 'The picture shows while parked'; sub = 'The sound goes on.'; }
                else if (!pic && gpuVideo()) { msg = 'Starting the picture...'; sub = ''; }
                else if (!pic) { msg = 'Waiting for the GPU renderer'; sub = 'Install a renderer from the Store (mgu-render), then restart the head unit.'; }
                if (msg && !panel) {
                    cv.text(msg, W / 2, mid - 10, 34, C.text, Object.assign({ align: 'center' }, B));
                    if (sub) cv.text(fit(cv, sub, 19, W - 200, M), W / 2, mid + 30, 19, C.grey, Object.assign({ align: 'center' }, M));
                    // nothing plays where something was asked for, or it failed: the service's last words (a photo of them says why)
                    if ((!subject || pb.state === 'idle' || pb.state === 'error') && st && Array.isArray(st.log) && (playingFilm || playingCh)) {
                        st.log.slice(-4).forEach((l, i) => cv.text(fit(cv, String(l), 15, W - 240, M), W / 2, mid + 70 + i * 22, 15, '#8a8a92', Object.assign({ align: 'center' }, M)));
                    }
                }
                if (nerd && subject) drawInfoPanel(cv, A, 0, pb, film);
                // the controls (the arrow among them) only after a tap: the picture, or the message, stays clean otherwise
                const show = Date.now() < overlayUntil || panel;
                // why there is no sound, or no picture, said over the picture
                // 0.3.8: the HD version playing instead of the 4K one: said for 10 s at the top
                if (pb.note && pb.note !== noteSeen) { noteSeen = pb.note; noteUntil = Date.now() + 10000; }
                const snd = soundProblem(pb) || pictureProblem(pb) || (pb.note && Date.now() < noteUntil && pb.state === 'playing' ? pb.note : null);
                if (snd && !msg) {
                    // 0.3.3: up to three lines (the decoder's own error is long: it names each 10-bit try)
                    const rows = wrapText(cv, snd, 19, W - 400, M, 3);
                    const sw = Math.max.apply(null, rows.map((r) => cv.textWidth(r, 19, M))) + 52, sh = 18 + rows.length * 26;
                    cv.roundRect((W - sw) / 2, A.y + 6, sw, sh, Math.min(21, sh / 2), A_('#000000', 0.7));
                    rows.forEach((r, k) => cv.text(r, W / 2, A.y + 34 + k * 26, 19, C.amber, Object.assign({ align: 'center' }, M)));
                }
                // a tap anywhere else shows the controls (or hides them): drawn last, since the kit gives a tap to the
                // first target under the finger and this one, drawn first, took every tap (the back arrow, the actions)
                const picBtn = () => btn(cv, 'pic', 0, A.y, W, fullH - A.y, () => { if (Date.now() < overlayUntil && !panel) overlayUntil = 0; else overlayUntil = Date.now() + 6000; panel = null; }, 0);
                // the back arrow: a tap shows it on every screen, nothing playing included (0.2.2 in the car: a dead end)
                const backArrow = () => {
                    cv.roundRect(A.x, A.y, 56, 56, 28, A_('#ffffff', 0.18));
                    cv.line(A.x + 33, A.y + 16, A.x + 21, A.y + 28, 3.5, C.text); cv.line(A.x + 21, A.y + 28, A.x + 33, A.y + 40, 3.5, C.text);
                    btn(cv, 'p_back', A.x, A.y, 56, 56, () => { page = backPage(); panel = null; }, 28);
                };
                if (!show || !subject) { if (show) backArrow(); picBtn(); return; }
                // the top: back, LIVE
                cv.gradientRect(0, 0, W, 140, [[0, A_('#000000', 0.6)], [1, A_('#000000', 0)]]);
                backArrow();
                // LIVE, or a film's time
                const tag = film ? hms(pb.pos || 0) + (pb.duration ? ' / ' + hms(pb.duration) : '') : 'LIVE';
                const tw = film ? cv.textWidth(tag, 20, B) + 40 : 92;
                cv.roundRect(A.right - tw - 4, A.y + 6, tw, 42, 21, film ? A_('#ffffff', 0.18) : C.accent);
                cv.text(tag, A.right - 4 - tw / 2, A.y + 35, 20, C.text, Object.assign({ align: 'center' }, B));
                // the picture's shape, one button (0.2.2): ORIGINAL = the app's page as it was; FIT / ZOOM / FILL = full screen, each with its shape
                const sw2 = 150, sx = A.right - tw - 4 - 16 - sw2, fy = A.y;
                cv.roundRect(sx, fy, sw2, 56, 28, A_('#ffffff', 0.18));
                cv.text(shape === 'orig' ? 'ORIGINAL' : shape === 'fit' ? 'FIT' : shape === 'zoom' ? 'ZOOM' : 'FILL', sx + sw2 / 2, fy + 36, 22, C.text, Object.assign({ align: 'center' }, B));
                btn(cv, 'p_shape', sx, fy, sw2, 56, () => { setShape(shape === 'orig' ? 'fit' : shape === 'fit' ? 'zoom' : shape === 'zoom' ? 'fill' : 'orig'); overlayUntil = Date.now() + 6000; }, 28);
                if (film) {
                    drawFilmBar(cv, A, fullH, film, pb);
                    const fi = filmFavItem(film);
                    heartBtn(cv, 'p_heart', A.x, fullH - 200 - 74, isVFav(fi.kind, fi.it.id), () => toggleVFav(fi.kind, fi.it));
                    picBtn(); return;
                }
                // the bottom: the channel, the programme, the next, the actions
                const by = fullH - 200;
                cv.gradientRect(0, by - 60, W, fullH - by + 60, [[0, A_('#000000', 0)], [0.45, A_('#000000', 0.7)], [1, A_('#000000', 0.88)]]);
                const n = nowOf(ch.id);
                plate(cv, ch, A.x, by, PLATE.player, 18);
                heartBtn(cv, 'p_heart', A.x, by - 74, isFav(ch.id), () => toggleFav(ch));
                const tx = A.x + PLATE.player[0] + 26;
                cv.text(short(ch.name).toUpperCase(), tx, by + 26, 17, '#d2d2d6', B);
                cv.text(fit(cv, n && n.now ? n.now.title : short(ch.name), 36, 820, B), tx, by + 68, 36, C.text, B);
                if (n && n.now) cv.text(hhmm(n.now.start) + ' - ' + hhmm(n.now.stop), tx, by + 98, 18, '#c8c8cc', M);
                const multi = soundTracks(), pw = A.right - (multi.length > 1 ? 7 : 6) * 150 - A.x - 30;
                cv.roundRect(A.x, by + 130, pw, 6, 3, A_('#ffffff', 0.3));
                if (n && n.now) {
                    const f = Math.max(0, Math.min(1, (Date.now() / 1000 - n.now.start) / Math.max(1, n.now.stop - n.now.start)));
                    cv.roundRect(A.x, by + 130, Math.max(6, Math.round(pw * f)), 6, 3, C.accent);
                }
                if (n && n.next) cv.text(fit(cv, 'Next   ' + hhmm(n.next.start) + '   ' + n.next.title, 19, pw, M), A.x, by + 172, 19, '#dcdce0', M);
                const acts = [['Stop', () => stopPlay(), false], ['Info', () => { nerd = !nerd; }, nerd], ['Guide', () => { panel = panel === 'guide' ? null : 'guide'; loadGuide(ch.id); }, panel === 'guide'],
                    ['Channels', () => { panel = panel === 'channels' ? null : 'channels'; }, panel === 'channels'], ['Favourite', () => toggleFav(ch), isFav(ch.id)],
                    ['Smart buffer', () => { settings.set('smart', !settingsGet('smart')); say('Smart buffer ' + (settingsGet('smart') ? 'on' : 'off')); play(playingCh, null); }, !!settingsGet('smart')]];
                if (multi.length > 1) acts.push(['Audio', () => { panel = panel === 'audio' ? null : 'audio'; }, panel === 'audio']);
                let ax = A.right;
                acts.forEach((a) => {
                    const w = 150; ax -= w;
                    cv.roundRect(ax, by + 112, w - 12, 50, 25, a[2] ? C.accent : A_('#ffffff', 0.2));
                    cv.text(a[0], ax + (w - 12) / 2, by + 144, 19, C.text, Object.assign({ align: 'center' }, B));
                    btn(cv, 'act_' + a[0], ax, by + 112, w - 12, 50, () => { a[1](); overlayUntil = Date.now() + 6000; }, 25);
                });
                if (panel === 'guide') drawGuidePanel(cv, A, ch, by);
                if (panel === 'channels') drawChannelsPanel(cv, A, by);
                if (panel === 'audio') drawAudioPanel(cv, A, by, multi);
                picBtn();
            }
            // what keeps a playing film's picture away (sound playing): the decoder's refusal, or no picture decoded in 8 s
            let blindSince = 0, noteSeen = null, noteUntil = 0;
            function pictureProblem(pb) {
                if (!pb || pb.kind !== 'film' || pb.state !== 'playing') { blindSince = 0; return null; }
                const v = pb.video || {}, what = (v.codec || '?').toUpperCase() + ' ' + (v.w || '?') + 'x' + (v.h || '?');
                if (pb.shown > 0) { blindSince = 0; return null; }      // 0.3.3: a picture showing outranks an earlier start error
                if (pb.videoError) return 'No picture (' + what + '): ' + pb.videoError;
                if (!blindSince) blindSince = Date.now();
                return Date.now() - blindSince > 8000 ? 'No picture (' + what + '): nothing decoded, ' + (pb.decerr || 0) + ' decode errors' : null;
            }
            // what keeps a playing channel silent, or null
            let silentSince = 0;
            function soundProblem(pb) {
                if (!pb || pb.state !== 'playing') { silentSince = 0; return null; }
                const a = audio.state();
                if (pb.audioError) return 'No sound: ' + pb.audioError;
                if (a.taken) return 'No sound: another app (AirPlay, TVH Player) has the car\'s speakers';
                if (a.error) return 'No sound: ' + a.error;
                if (a.connected) { silentSince = 0; return null; }
                if (!silentSince) silentSince = Date.now();
                return Date.now() - silentSince > 6000 ? 'No sound: the speakers did not connect (car audio)' : null;
            }
            const guides = {};
            function loadGuide(id) {
                if (guides[id] && Date.now() - guides[id].at < 180000) return;
                guides[id] = { at: Date.now(), loading: true, events: [] };
                svc.ask({ cmd: 'epg', id }, 30000).then((r) => { guides[id] = { at: Date.now(), events: r.events || [], error: r.error }; }, (e) => { guides[id] = { at: Date.now(), events: [], error: e.message }; });
            }
            function drawGuidePanel(cv, A, ch, by) {
                const x = A.right - 620, y = A.y + 70, w = 616, h = by - y - 20;
                cv.roundRect(x, y, w, h, 22, A_('#111114', 0.94));
                cv.text('Guide  ·  ' + short(ch.name), x + 24, y + 38, 20, C.text, B);
                const g = guides[ch.id];
                if (!g || g.loading) { cv.text('Loading...', x + 24, y + 80, 18, C.grey, M); return; }
                if (!g.events.length) { cv.text(g.error || 'No guide for this channel.', x + 24, y + 80, 18, C.grey, M); return; }
                const rowH = 44, vis = Math.floor((h - 60) / rowH), maxS = Math.max(0, (g.events.length - vis) * rowH);
                scroll.guide = Math.min(scroll.guide, maxS);
                regions.push({ key: 'guide', x, y: y + 54, w, h: h - 54, max: maxS });
                cv.clip(x, y + 54, w, h - 60);
                const t = Date.now() / 1000;
                g.events.forEach((e, i) => {
                    const yy = y + 60 + i * rowH - scroll.guide;
                    if (yy < y + 30 || yy > y + h) return;
                    const on = e.start <= t && e.stop > t;
                    cv.text(hhmm(e.start), x + 24, yy + 24, 17, on ? C.accent : C.grey, on ? B : M);
                    cv.text(fit(cv, e.title, 19, w - 130, on ? B : M), x + 100, yy + 24, 19, C.text, on ? B : M);
                });
                cv.noclip();
            }
            function drawChannelsPanel(cv, A, by) {
                const x = A.right - 620, y = A.y + 70, w = 616, h = by - y - 20;
                cv.roundRect(x, y, w, h, 22, A_('#111114', 0.94));
                cv.text('Channels', x + 24, y + 38, 20, C.text, B);
                const list = zapList, rowH = PLATE.guide[1] / 1.4 + 10, ph = Math.round(PLATE.guide[1] / 1.4);
                const vis = Math.floor((h - 60) / rowH), maxS = Math.max(0, (list.length - vis) * rowH);
                scroll.guide = Math.min(scroll.guide, maxS);
                regions.push({ key: 'guide', x, y: y + 54, w, h: h - 54, max: maxS });
                cv.clip(x, y + 54, w, h - 60);
                const f0 = Math.floor(scroll.guide / rowH);
                list.slice(f0, f0 + vis + 2).forEach((c, i) => {
                    const yy = y + 60 + (f0 + i) * rowH - scroll.guide, on = playingCh && c.id === playingCh.id, n = nowOf(c.id);
                    if (on) cv.roundRect(x + 10, yy - 4, w - 20, ph + 8, 12, C.accentDim);
                    cv.text(fit(cv, short(c.name), 19, w - 60, B), x + 24, yy + 22, 19, on ? C.accent : C.text, B);
                    cv.text(fit(cv, n && n.now ? n.now.title : '', 15, w - 60, M), x + 24, yy + 44, 15, C.grey, M);
                    btn(cv, 'zap_' + c.id, x + 10, yy - 4, w - 20, ph + 8, () => { play(c, null); panel = 'channels'; }, 12);
                });
                cv.noclip();
            }
            /** the channel's sound tracks: a tap chooses one. Two columns when there are many, whole rows only */
            function drawAudioPanel(cv, A, by, list) {
                const rowH = 50, y = A.y + 64, vis = Math.max(1, Math.floor((by - 14 - y - 48) / rowH)), cols = Math.min(3, Math.ceil(list.length / vis)), cw = cols > 2 ? 290 : 330;
                const w = cols * cw + 20, x = A.right - w - 4, rows = Math.ceil(list.length / cols), shown = Math.min(rows, vis), h = 52 + shown * rowH;
                cv.roundRect(x, y, w, h, 22, '#111114');
                cv.text('Sound', x + 26, y + 33, 20, C.text, B);
                scroll.audio = Math.min(scroll.audio || 0, (rows - shown) * rowH);
                regions.push({ key: 'audio', x, y: y + 46, w, h: h - 46, max: (rows - shown) * rowH });
                const r0 = Math.round(scroll.audio / rowH);
                list.forEach((t, i) => {
                    const r1 = Math.floor(i / cols) - r0, xx = x + 10 + (i % cols) * cw, yy = y + 46 + r1 * rowH;
                    if (r1 < 0 || r1 >= shown) return;
                    if (t.on) cv.roundRect(xx, yy, cw - 6, rowH - 6, 12, C.accent);
                    cv.text(fit(cv, t.name, 20, cw - 120, B), xx + 16, yy + 29, 20, C.text, B);
                    cv.text(t.kind, xx + cw - 22, yy + 29, 15, t.on ? C.text : C.grey, Object.assign({ align: 'right' }, M));
                    btn(cv, 'aud_' + i, xx, yy, cw - 6, rowH - 6, () => chooseTrack(i), 12);
                });
            }
            function drawSignin(cv, A, x0) {
                const right = A.right, cx = x0 + (right - x0) / 2;
                if (svcErrCode === 'ENOSVC') {
                    cv.text('The IPTV service is not installed', cx, A.y + 150, 32, C.text, Object.assign({ align: 'center' }, B));
                    cv.text('In the Store, install "IPTV service" from this source, then restart the head unit once.', cx, A.y + 194, 20, C.grey, Object.assign({ align: 'center' }, M));
                    return;
                }
                if (svcErr) {
                    cv.text('Cannot reach the IPTV service', cx, A.y + 150, 32, C.text, Object.assign({ align: 'center' }, B));
                    cv.text(fit(cv, svcErr, 20, right - x0 - 80, M), cx, A.y + 194, 20, C.grey, Object.assign({ align: 'center' }, M));
                    return;
                }
                const pg = st && st.page;
                const lx = x0 + 20, tw = Math.round((right - x0) * 0.55);
                cv.text(signedIn() ? 'Add a profile' : 'Sign in to your IPTV', lx, A.y + 60, 36, C.text, B);
                const lines = ['Your login goes from your phone to this car only.',
                    'It is never stored in the app or sent anywhere else.', '',
                    '1.  Connect the iPhone to the car with wireless CarPlay (the car Wi-Fi).',
                    '2.  Tap Sign in, then scan the code with the phone\'s camera.',
                    '3.  Enter your server, user name and password, or paste your M3U link.'];
                lines.forEach((l, i) => cv.text(fit(cv, l, 19, tw, M), lx, A.y + 110 + i * 32, 19, i < 2 ? C.grey : C.text, M));
                const by = A.y + 110 + lines.length * 32 + 20;
                cv.roundRect(lx, by, 220, 56, 28, C.accent);
                cv.text(pg && pg.open ? 'Code shown' : 'Sign in', lx + 110, by + 37, 22, C.text, Object.assign({ align: 'center' }, B));
                btn(cv, 'signin', lx, by, 220, 56, () => svc.ask({ cmd: 'signin-open' }).then(poll, (e) => say(e.message)), 28);
                if (st && st.client && st.client.state === 'refused') cv.text(fit(cv, st.client.error || '', 18, tw, M), lx + 240, by + 34, 18, C.red, M);
                ['HT IPTV Pro is only a player. It provides no channels, films or series.', 'You are responsible for making sure the streams you use are legal for you.']
                    .forEach((l, i) => cv.text(fit(cv, l, 16, tw + 80, M), lx, by + 86 + i * 22, 16, C.dim, M));
                // the QR code
                const qx = right - 360, qy = A.y + 20, qs = 320;
                cv.roundRect(qx, qy, qs, qs, 24, pg && pg.open && pg.url ? '#ffffff' : '#1c1c1e');
                if (pg && pg.open && pg.url) {
                    const qr = qrOf(pg.url), n = qr.size + 6, m = (qs - 24) / n;
                    for (let y = 0; y < qr.size; y++) {
                        for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) cv.fillRect(qx + 12 + (x + 3) * m, qy + 12 + (y + 3) * m, m + 0.6, m + 0.6, '#000000');
                    }
                    cv.text('Open with the phone\'s camera  ·  ' + Math.ceil((pg.left || 0) / 60) + ' min left', qx + qs / 2, qy + qs + 30, 16, C.grey, Object.assign({ align: 'center' }, M));
                } else if (pg && pg.open) {
                    cv.text('No car Wi-Fi yet', qx + qs / 2, qy + qs / 2 - 6, 22, C.text, Object.assign({ align: 'center' }, B));
                    cv.text('Connect wireless CarPlay', qx + qs / 2, qy + qs / 2 + 24, 17, C.grey, Object.assign({ align: 'center' }, M));
                } else {
                    cv.text('The code shows here', qx + qs / 2, qy + qs / 2 + 6, 20, C.grey, Object.assign({ align: 'center' }, M));
                }
            }
            let qrMemo = null;
            function qrOf(url) { if (!qrMemo || qrMemo.url !== url) qrMemo = { url, qr: qrcodegen.QrCode.encodeText(url, qrcodegen.QrCode.Ecc.MEDIUM) }; return qrMemo.qr; }
            function drawSoon(cv, A, x0) {
                topBar(cv, A, x0);
                const cx = x0 + (A.right - x0) / 2;
                cv.text(soonWhat === 'series' ? 'Series' : 'Movies', cx, A.y + 200, 36, C.text, Object.assign({ align: 'center' }, B));
                cv.text('Coming in a later version: films and series need a player that opens their file types.', cx, A.y + 244, 20, C.grey, Object.assign({ align: 'center' }, M));
            }

            /* ---------- the frame ---------- */
            FS.setup(ctx);
            ui.onClick('BTN_HOME', guard('home', () => go('home')));
            ui.onClick('BTN_LIVE', guard('live', () => go('live')));
            ui.onClick('BTN_WATCH', guard('watch', () => { if (playingCh) { page = 'player'; overlayUntil = Date.now() + 6000; } }));
            ui.onClick('BTN_STOP', guard('stop', stopPlay));
            ui.onClick('BTN_SIGNIN', guard('signin', phoneSignIn));
            ctx.loop('MAIN', 10, guard('draw', async () => {
                const cv = ctx.canvas(W, H), A = FS.area(cv), fullH = H + (cv.extra || 0);
                if (cv.chrome) G.frame(cv, ctx.theme(), ['IPTV Pro'], 0, []);
                regions.length = 0;
                syncFull();
                // under the full view the page draws nothing: its layer stays clear, so the full view shows whichever of
                // the two the renderer puts in front (the newest shown is; on the car the page came back over it, black)
                if (!(page === 'player' && fv.shown())) cv.fillRect(0, 0, W, fullH, C.bg);
                if (page === 'player' && fv.shown()) {
                    fv.draw((rec, FH) => drawPlayer(rec, { x: 96, y: 24, right: W - 40, bottom: FH - 20, w: W - 136, h: FH - 44, own: true }, FH));
                } else if (page === 'player') drawPlayer(cv, A, fullH);
                else {
                    rail(cv, A);
                    const x0 = A.x + 128;
                    if (page === 'signin' || (!signedIn() && page !== 'soon')) drawSignin(cv, A, x0);
                    else if (page === 'home') drawHome(cv, A, x0);
                    else if (page === 'profiles') drawProfiles(cv, A, x0);
                    else if (page === 'updates') drawUpdates(cv, A, x0);
                    else if (page === 'mycats') drawCustomise(cv, A, x0);
                    else if (page === 'favs') drawFavs(cv, A, x0);
                    else if (page === 'rec') drawRec(cv, A, x0);
                    else if (page === 'live') drawLive(cv, A, x0);
                    else if (page === 'search') drawSearch(cv, A, x0);
                    else if (page === 'movies' || page === 'series') (vod[page].view === 'grid' ? drawVod : drawShelves)(cv, A, x0, page);
                    else if (page === 'detail') drawDetail(cv, A, x0);
                    else drawSoon(cv, A, x0);
                }
                if (toast && Date.now() < toast.until) {
                    const s = fit(cv, toast.text, 19, 800, B), tw = cv.textWidth(s, 19, B) + 52;
                    cv.roundRect((W - tw) / 2, A.bottom - 64, tw, 46, 23, A_('#2c2c30', 0.96));
                    cv.text(s, W / 2, A.bottom - 34, 19, C.text, Object.assign({ align: 'center' }, B));
                }
                learnChannel();
                learnVod();
                drawSplash(cv, fullH);
                await ui.image('MAIN_GFX', cv);
            }));
            log.info('started ' + VERSION + ', fonts ' + F_BOLD + '/' + F_MED);
        } catch (e) {
            log.error('start: ' + (e && e.stack || e));
        }
    },
});
