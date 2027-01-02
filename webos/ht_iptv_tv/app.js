/* HT IPTV for LG webOS - an Xtream IPTV client for the TV's remote control.
 * Plain HTML / JS: the TV's own player decodes the video (H.264, HEVC, 4K, HDR, E-AC3). Written for webOS 5 and newer (2020 TVs and later).
 * The login is kept only in this app's storage on the TV; nothing is sent anywhere but your IPTV server.
 * (LG: favourites get schedules from a public TV guide; the whole guide of a country is fetched, never which channels you have.) */
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const UA_HINT = 'HT-IPTV-webOS';

    /* ---------- storage ---------- */
    const S = {
        get(k, d) { try { const v = localStorage.getItem('ht.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
        set(k, v) { try { localStorage.setItem('ht.' + k, JSON.stringify(v)); } catch (e) { /* storage full or off */ } },
        del(k) { try { localStorage.removeItem('ht.' + k); } catch (e) { /* ignore */ } }
    };
    /* playlists (profiles): { id, name, type: 'xc', server, user, password } or { id, name, type: 'm3u', url }. 'acc' is the one in use.
       Favourites, watch progress and hidden categories belong to a playlist; the first one ('p0') keeps the plain key names. */
    let acc = S.get('acc', null), lists = S.get('lists', null);
    const hostOf = (u) => String(u || '').replace(/^https?:\/\//i, '').split(/[\/?#]/)[0].replace(/^[^@]*@/, '');
    if (!lists) { lists = acc && acc.server ? [Object.assign({ id: 'p0', type: 'xc', name: hostOf(acc.server) }, acc)] : []; if (lists.length) S.set('lists', lists); }
    acc = lists.filter((l) => acc && l.id === acc.id)[0] || lists[0] || null;
    if (acc) S.set('acc', acc);
    const own = (k) => (acc && acc.id !== 'p0' ? k + '.' + acc.id : k);
    let favs, resume, catPref;
    let seen = {};
    let dead = {};          // channels that did not play the last time they were tried
    let opts = S.get('opts', {});
    // a TV that already had a playlist before these two settings existed keeps what it did; a new install starts neutral
    if (acc) { if (opts.hindi === undefined) opts.hindi = true; }
    opts = Object.assign({ fit: 'cover', live: 'ts', buf: 30, hindi: false, hide4k: false, hide3d: false, statsOn: false, smart: false, quality: '', sound: '', langs: {} }, opts);
    S.set('opts', opts);
    /* Smart buffer is for Google TV only: LG's buffer already keeps all the provider sends, so waiting first added nothing there */
    const smart = () => !!window.HTAndroid && opts.smart;
    /* ---------- adult channels, films and series ----------
       The Google Play version never shows them. Elsewhere Settings has a switch. What counts: the provider's own mark, the
       category, or the name. Favourites that are hidden are set aside, not deleted: they come back when the switch is changed. */
    const STORE = !!(window.HTNative && window.HTNative.store && window.HTNative.store());
    const hiding = () => STORE || opts.adult === 'hide';
    const plain = (t) => { let v = String(t || ''); try { v = v.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* an old engine: as it is */ } return v.toLowerCase(); };
    const NOT_ADULT = /adult swim|young adults?|adult (contemporary|animation|education)|\bno[nt]?[\s-]*(adults?|xxx|18\s*\+)|super ?bowl x+|wrestlemania x+|kids? ?\+ ?adults?/g;
    const ADULT_ANY = /(^|[^a-z0-9])(x[\s._*-]?x[\s._*-]?x+|porn[a-z]*|erot(ic|ik|iq|is|yk|ismo)[a-z]*|hentai|nsfw|x-rated|onlyfans|milfs?|softcore|brazzers|bang ?bros|xhamster|xvideos)([^a-z0-9]|$)|(^|[^0-9])18\s*(\+|plus([^a-z]|$))|\+\s*18([^0-9]|$)/;
    const ADULT_LIST = /(^|[^a-z0-9])(adult(s|e|es|o|os|i|a|as|en)?|erwachsene[a-z]*|volwassen[a-z]*|yetiskin[a-z]*|doros[l\u0142][a-z]*|sex|sexy|nudes?|fetish|bdsm|playboy|hustler|dorcel|penthouse|red ?light|vivid tv|private tv|spice tv|reality kings|naughty america|evil angel|babes tv)([^a-z0-9]|$)/;
    const ADULT_WORDS = ['\u0432\u0437\u0440\u043e\u0441\u043b', '\u044d\u0440\u043e\u0442\u0438', '\u043f\u043e\u0440\u043d\u043e', '\u0445\u0445\u0445', '\u0644\u0644\u0643\u0628\u0627\u0631', '\u0625\u0628\u0627\u062d', '\u090f\u0921\u0932\u094d\u091f', '\u6210\u4eba', '\u30a2\u30c0\u30eb\u30c8', '\uc131\uc778', '\u03b5\u03bd\u03b7\u03bb\u03b9\u03ba', '\ud83d\udd1e'].map(plain);
    const adultName = (t, list) => { const v = plain(t).replace(NOT_ADULT, ' '); return ADULT_ANY.test(v) || ADULT_WORDS.some((w) => v.indexOf(w) >= 0) || (!!list && ADULT_LIST.test(v)); };
    const marked = (x) => x.is_adult === true || String(x.is_adult) === '1';
    let aside = { ch: [], movie: [], series: [] };       // hidden favourites, with the place they had
    const adultKnown = (l) => S.get(!l || l.id === 'p0' ? 'adult' : 'adult.' + l.id, {});       // saved things that turned out to be in an adult category
    const isAdult = (kind, id, name, l) => hiding() && (adultName(name, kind === 'ch') || !!(adultKnown(l || acc)[kind] || {})[id]);
    const adultItem = (m) => !!m && (m.kind === 'episode' ? isAdult('series', m.seriesId, m.name) : isAdult(m.kind === 'series' ? 'series' : 'movie', m.id, m.name));
    function setAside() {
        ['ch', 'movie', 'series'].forEach((k) => {
            favs[k] = (favs[k] || []).filter((x, i) => { if (!isAdult(k, x.id, x.name + ' ' + (x.alias || ''))) return true; aside[k].push({ i: i, x: x }); return false; });
        });
    }
    function saveFavs() {
        const all = Object.assign({}, favs);
        ['ch', 'movie', 'series'].forEach((k) => { all[k] = favs[k].slice(); aside[k].forEach((a) => all[k].splice(Math.min(a.i, all[k].length), 0, a.x)); });
        S.set(own('favs'), all); guideSoon(5000);
    }
    function loadProfile() {
        favs = S.get(own('favs'), { ch: [], movie: [], series: [] }); aside = { ch: [], movie: [], series: [] }; setAside();
        resume = S.get(own('resume'), {});             // key -> { pos, dur, at, item }
        seen = S.get(own('seen'), {});                 // channel id -> { res, sound, hdr }, as last watched
        dead = S.get(own('dead'), {});
        catPref = S.get(own('catpref'), { live: { order: [], hidden: {} }, movie: { order: [], hidden: {} }, series: { order: [], hidden: {} } });
    }
    loadProfile();

    /* ---------- helpers ---------- */
    function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
    function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); return e; }
    function toast(t, ms) { const e = $('toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), ms || 2600); }
    const isHi = (n) => /hindi|bollywood|india|^[^a-z0-9]*in[^a-z0-9]/i.test(String(n || ''));
    const clean = (s) => String(s || '').replace(/[ᴺᵉʷᵂ]+/g, '').replace(/\s+/g, ' ').trim();
    const b64 = (s) => { try { return decodeURIComponent(escape(atob(String(s || '')))); } catch (e) { return String(s || ''); } };
    const mmss = (s) => { s = Math.max(0, Math.floor(s || 0)); const hh = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
        return (hh ? hh + ':' + String(m).padStart(2, '0') : m) + ':' + String(ss).padStart(2, '0'); };
    const hm = (t) => { const d = new Date(t * 1000); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    function hindiFirst(list, nameOf) {
        if (!opts.hindi) return list;
        const a = [], b = [];
        list.forEach((x) => (isHi(nameOf(x)) ? a : b).push(x));
        return a.concat(b);
    }
    const heartOn = (kind, id) => favs[kind].some((x) => String(x.id) === String(id));
    /* every heart for this title, wherever it is on screen, also behind the player */
    function paintHearts(kind, id) {
        const on = heartOn(kind, id), key = kind + ':' + id;
        document.querySelectorAll('[data-fav]').forEach((e) => {
            if (e.dataset.fav !== key) return;
            if (e.classList.contains('btn')) { e.textContent = on ? '♥ In favourites' : '♡ Add to favourites'; return; }
            const hh = e.querySelector('.heart'); if (hh) { hh.className = 'heart' + (on ? ' on' : ''); hh.textContent = on ? '♥' : '♡'; }
        });
    }
    function toggleFav(kind, item) {
        const i = favs[kind].findIndex((x) => String(x.id) === String(item.id));
        if (i >= 0) { favs[kind].splice(i, 1); toast('Removed from favourites'); } else { if (kind === 'ch') favs.ch.push(item); else favs[kind].unshift(item); toast('Added to favourites'); }
        saveFavs();
        paintHearts(kind, item.id);
    }

    /* A channel that would not play gets a small red dot wherever it is listed; playing it again takes the dot away. */
    function setDead(id, on) {
        if (id === undefined || !!dead[id] === on || (on && navigator.onLine === false)) return;       // no network says nothing about the channel
        if (on) dead[id] = 1; else delete dead[id];
        S.set(own('dead'), dead);
        document.querySelectorAll('[data-fav="ch:' + id + '"]').forEach((e) => e.classList.toggle('dead', on));
    }

    /* ---------- Xtream ---------- */
    const cache = {};
    function ctl(ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms || 25000); return { signal: c.signal, done: () => clearTimeout(t) }; }
    async function apiAt(server, user, password, params, ms) {
        const q = new URLSearchParams(Object.assign({ username: user, password: password }, params || {}));
        const c = ctl(ms);
        try {
            const r = await fetch(server + '/player_api.php?' + q.toString(), { signal: c.signal });
            if (r.status === 401 || r.status === 403) { const e = new Error('The server refused the user name or password'); e.auth = true; throw e; }
            if (!r.ok) throw new Error('The server answered HTTP ' + r.status);
            return await r.json();
        } catch (e) {
            if (e.auth || /^The server/.test(e.message)) throw e;
            throw new Error(e.name === 'AbortError' ? 'No answer from the server' : 'Could not reach the server (' + (e.message || 'network') + ')');
        } finally { c.done(); }
    }
    let m3u = null;                                    // the loaded playlist when the one in use is an M3U
    const isM3u = () => !!acc && acc.type === 'm3u';
    async function loadM3u(url) {
        const c = ctl(180000);
        let text;
        try {
            const r = await fetch(url, { signal: c.signal });
            if (!r.ok) throw new Error('The server answered HTTP ' + r.status);
            text = await r.text();
        } catch (e) {
            if (/^The server/.test(e.message)) throw e;
            throw new Error(e.name === 'AbortError' ? 'No answer from the server' : 'Could not reach the playlist (' + (e.message || 'network') + ')');
        } finally { c.done(); }
        const d = window.M3U.parse(text);
        if (!d.count) throw new Error('No channels found: is this an M3U playlist link?');
        return d;
    }
    const api = (params, ms) => family(acc, params, rawApi(params, ms));
    async function rawApi(params, ms) {
        if (!isM3u()) return apiAt(acc.server, acc.user, acc.password, params, ms);
        if (!m3u) { const id = acc.id, d = await loadM3u(acc.url); if (!acc || acc.id !== id) throw new Error('The playlist was changed'); m3u = d; }
        return window.M3U.api(m3u, params);
    }
    /* every list the provider gives passes here, so what is hidden is hidden in every page, in search and in Multiview.
       When the categories cannot be read nothing is shown, rather than something that should be hidden. */
    const LISTED = { get_live_categories: ['ch', 0], get_vod_categories: ['movie', 0], get_series_categories: ['series', 0], get_live_streams: ['ch', 1], get_vod_streams: ['movie', 1], get_series: ['series', 1] };
    const CATS = { ch: 'get_live_categories', movie: 'get_vod_categories', series: 'get_series_categories' }, STREAMS = { ch: 'get_live_streams', movie: 'get_vod_streams', series: 'get_series' };
    const rawFor = (l, params, ms) => (inUse(l) ? rawApi(params, ms) : l.type !== 'm3u' ? apiAt(l.server, l.user, l.password, params, ms || 60000) : m3uFor(l).then((d) => window.M3U.api(d, params)));
    const adultCats = (l, kind) => cached('ad:' + l.id + ':' + kind, async () => {
        const all = arr(await rawFor(l, { action: CATS[kind] }, 60000)).filter(Boolean), ids = {};
        all.forEach((c) => { if (marked(c) || adultName(c.category_name, true)) ids[c.category_id] = 1; });
        all.forEach((c) => { if (Number(c.parent_id) && ids[c.parent_id]) ids[c.category_id] = 1; });
        return ids;
    });
    async function family(l, params, answer) {
        const j = await answer, a = params && params.action, t = LISTED[a];
        if (!hiding() || !l) return j;
        if (a === 'get_vod_info' || a === 'get_series_info') {
            const i = (j && j.info) || {}, d = (j && j.movie_data) || {}, bad = await adultCats(l, a === 'get_vod_info' ? 'movie' : 'series');
            if (marked(i) || marked(d) || adultName(i.genre, true) || adultName(i.name || d.name) || bad[d.category_id] || bad[i.category_id]) throw new Error('Adult titles are not shown here.');
            return j;
        }
        if (!t || !Array.isArray(j)) return j;
        const kind = t[0], bad = await adultCats(l, kind);
        if (!t[1]) return j.filter((c) => c && !bad[c.category_id]);
        if (bad[params.category_id]) return [];
        return j.filter((x) => {
            if (!x) return false;
            const id = kind === 'series' ? x.series_id : x.stream_id;
            if (!marked(x) && !bad[x.category_id] && !arr(x.category_ids).some((c) => bad[c]) && !adultName(x.name, kind === 'ch')) return true;
            if (inUse(l) && isSaved(kind, id)) knowAdult(l, kind, id);
            return false;
        });
    }
    /* favourites and half watched titles carry no category: look them up in the adult categories, once per start */
    const isSaved = (kind, id) => favs[kind].some((x) => String(x.id) === String(id)) || (kind !== 'ch' && (Object.keys(resume).some((k) => { const m = resume[k].item || {}; return String(kind === 'series' ? m.seriesId : m.kind === 'movie' ? m.id : '') === String(id); })
        || S.get(own('history'), []).some((x) => x.kind === kind && String(x.id) === String(id))));
    function knowAdult(l, kind, id) {
        const k = keyOf(l, 'adult'), m = S.get(k, {}); if ((m[kind] || {})[id]) return;
        (m[kind] = m[kind] || {})[id] = 1; S.set(k, m); S.del(own('rec'));
        const had = favs[kind].length; loadProfile();
        if (had !== favs[kind].length && here && here.view === 'favs' && !P && !moving && !menuEl) { stopPreview(); open(home()); }
    }
    async function checkSaved() {
        const l = acc; if (!l || !hiding()) return;
        for (const kind of ['ch', 'movie', 'series']) {
            if (kind === 'ch' ? !favs.ch.length : !favs[kind].length && !Object.keys(resume).length && !S.get(own('history'), []).length) continue;
            try {
                for (const c of Object.keys(await adultCats(l, kind))) {
                    const all = arr(await rawFor(l, { action: STREAMS[kind], category_id: c }, 60000)); if (acc !== l || !hiding()) return;
                    all.forEach((x) => { const id = x && (kind === 'series' ? x.series_id : x.stream_id); if (id && isSaved(kind, id)) knowAdult(l, kind, id); });
                }
            } catch (e) { /* next start */ }
        }
    }
    async function cached(key, fn) { if (!cache[key]) cache[key] = fn().catch((e) => { delete cache[key]; throw e; }); return cache[key]; }
    const arr = (j) => (Array.isArray(j) ? j : []);
    const liveCats = () => cached('lc', async () => arr(await api({ action: 'get_live_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const liveIn = (id) => cached('l' + id, async () => arr(await api({ action: 'get_live_streams', category_id: id }, 60000)).filter((s) => s && s.stream_id)
        .map((s) => ({ id: s.stream_id, name: clean(s.name), icon: /^https?:/i.test(s.stream_icon || '') ? s.stream_icon : '', cat: String(s.category_id || '') })));
    const filmCats = () => cached('vc', async () => arr(await api({ action: 'get_vod_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const seriesCats = () => cached('sc', async () => arr(await api({ action: 'get_series_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const yearOf = (v) => { const m = /\b(19|20)\d\d\b/.exec(String(v || '')); return m ? m[0] : ''; };
    const newest = (a, b) => (Number(b.added || b.last_modified) || 0) - (Number(a.added || a.last_modified) || 0);
    const byYear = (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0);      // same year, or none given: latest added first
    const filmsIn = (id) => cached('v' + id, async () => arr(await api({ action: 'get_vod_streams', category_id: id }, 90000)).filter((v) => v && v.stream_id).sort(newest)
        .map((v) => ({ id: v.stream_id, name: clean(v.name), poster: /^https?:/i.test(v.stream_icon || '') ? v.stream_icon : '', year: yearOf(v.year || v.name),
            ext: /^[a-z0-9]{2,5}$/i.test(v.container_extension || '') ? String(v.container_extension).toLowerCase() : 'mp4', kind: 'movie' })).sort(byYear));
    const seriesIn = (id) => cached('s' + id, async () => arr(await api({ action: 'get_series', category_id: id }, 90000)).filter((v) => v && v.series_id).sort(newest)
        .map((v) => ({ id: v.series_id, name: clean(v.name), poster: /^https?:/i.test(v.cover || '') ? v.cover : '', year: yearOf(v.releaseDate || v.release_date || v.name), kind: 'series' })).sort(byYear));
    const allLive = () => cached('LA', async () => arr(await api({ action: 'get_live_streams' }, 180000)).filter((s) => s && s.stream_id)
        .map((s) => ({ id: s.stream_id, name: clean(s.name), icon: /^https?:/i.test(s.stream_icon || '') ? s.stream_icon : '', cat: String(s.category_id || '') })));
    const allFilms = () => cached('VA', async () => arr(await api({ action: 'get_vod_streams' }, 180000)).filter((v) => v && v.stream_id).sort(newest)
        .map((v) => ({ id: v.stream_id, name: clean(v.name), poster: /^https?:/i.test(v.stream_icon || '') ? v.stream_icon : '', year: yearOf(v.year || v.name),
            ext: /^[a-z0-9]{2,5}$/i.test(v.container_extension || '') ? String(v.container_extension).toLowerCase() : 'mp4', rating: Number(v.rating) || 0, cat: String(v.category_id || ''), kind: 'movie' })).sort(byYear));
    const allSeries = () => cached('SA', async () => arr(await api({ action: 'get_series' }, 180000)).filter((v) => v && v.series_id).sort(newest)
        .map((v) => ({ id: v.series_id, name: clean(v.name), poster: /^https?:/i.test(v.cover || '') ? v.cover : '', year: yearOf(v.releaseDate || v.release_date || v.name), rating: Number(v.rating) || 0, cat: String(v.category_id || ''), kind: 'series' })).sort(byYear));
    const urlLive = (id, ext) => isM3u() ? ((m3u && m3u.urls[id]) || '') : acc.server + '/live/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.password) + '/' + id + '.' + ext;
    /* the live formats this provider allows, asked once per start; unknown means both are tried as before */
    let formats = null;
    function learnFormats() {
        const a = acc; formats = null;
        if (!a || isM3u()) return;
        apiAt(a.server, a.user, a.password, null, 15000).then((j) => {
            const f = j && j.user_info && j.user_info.allowed_output_formats;
            if (acc === a && Array.isArray(f) && f.length) formats = f.map(String);
        }).catch(() => { /* asked again next start */ });
    }
    const noHls = () => !!formats && !isM3u() && formats.indexOf('m3u8') < 0;
    const urlFile = (kind, id, ext) => isM3u() ? ((m3u && m3u.urls[id]) || '') : acc.server + '/' + kind + '/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.password) + '/' + id + '.' + ext;
    async function signIn(text, user, password) {
        let s = String(text || '').trim().replace(/\/+$/, '').replace(/\/(player_api|get|xmltv)\.php.*$/i, '');
        if (!s) throw new Error('Enter the server address');
        if (!user || !password) throw new Error('Enter the user name and the password');
        const list = /^https?:\/\//i.test(s) ? [s] : ['http://' + s, 'https://' + s];
        let last = null;
        for (let i = 0; i < list.length; i++) {
            try {
                const j = await apiAt(list[i], user, password, null, 20000);
                const ui = j && j.user_info;
                if (!ui || Number(ui.auth) !== 1) { const e = new Error('Wrong user name or password'); e.auth = true; throw e; }
                if (ui.status && String(ui.status).toLowerCase() !== 'active') { const e = new Error('The account is ' + ui.status); e.auth = true; throw e; }
                return { server: list[i], user: user, password: password };
            } catch (e) { last = e; if (e.auth) throw e; }
        }
        throw last || new Error('No answer from the server');
    }

    /* ---------- remote control focus ---------- */
    let cur = null;
    function focusables() {
        return Array.prototype.filter.call(document.querySelectorAll('#app .f'), (e) => e.offsetParent !== null);
    }
    let lastIn = null;          // the last thing picked on the screen itself, not in the menu or the search box
    function setFocus(el) {
        if (cur) cur.classList.remove('focus');
        cur = el;
        if (!el) return;
        el.classList.add('focus');
        if (el.closest('#main')) lastIn = el;
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old engine */ }
        showLane(el);
        if (el.tagName === 'INPUT') el.focus(); else if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur();
        if (el._onfocus) el._onfocus();
    }
    /* the whole lane is shown, its title too; the first lane at the very top */
    function showLane(el) {
        const sh = el.closest('.shelves .shelf'); if (!sh) return;
        const box = sh.closest('.shelves'); let first = box.firstElementChild;
        while (first && first !== sh && !first.offsetHeight) first = first.nextElementSibling;       // lanes with nothing in them are not there
        if (first === sh) { box.scrollTop = 0; return; }
        const a = sh.getBoundingClientRect(), b = box.getBoundingClientRect(), end = Math.min(b.bottom, window.innerHeight), k = edge();
        if (a.bottom > end) box.scrollTop += Math.min(a.bottom - end, a.top - b.top) / k;
        else if (a.top < b.top) box.scrollTop -= (b.top - a.top) / k;
    }
    /* a row of categories or seasons keeps the chosen one in view */
    const lastCat = {};
    function showPill(row, p) { if (p) row.scrollLeft += p.getBoundingClientRect().left - row.getBoundingClientRect().left - 300; }
    /* in a screen of lanes, up and down go to the start of the lane above or below */
    function laneMove(dir) {
        const sh = cur.closest('.shelves .shelf'); if (!sh) return null;
        const inRow = cur.parentNode.classList.contains('row'), all = cur.classList.contains('all');
        if (dir === 'right' && all) return cur;                                                               // See all is the end: stay there
        if (dir === 'right') return inRow && !cur.nextElementSibling ? sh.querySelector('.all') || cur : null;    // past the last one: See all
        if ((dir !== 'up' && dir !== 'down') || !(inRow || all)) return null;
        const to = dir === 'up' ? sh.previousElementSibling : all ? sh : sh.nextElementSibling;
        const row = to && to.querySelector('.row'), first = row && row.querySelector('.f');
        if (first) row.scrollLeft = 0;
        return first || null;
    }
    function nearest(dir) {
        const lane = laneMove(dir); if (lane) return lane;
        const updown = dir === 'up' || dir === 'down', inMenu = cur.classList.contains('rb');
        if (inMenu && updown) {                                          // the menu is its own lane, and goes round
            const rbs = focusables().filter((e) => e.classList.contains('rb'));
            return rbs[(rbs.indexOf(cur) + (dir === 'down' ? 1 : rbs.length - 1)) % rbs.length];
        }
        if (inMenu && dir === 'right' && lastIn && lastIn.isConnected && lastIn.offsetParent) return lastIn;      // back to where one was
        if (cur.classList.contains('pill') && (dir === 'left' || dir === 'right')) {   // along the row of categories, also past the screen's edge
            const to = dir === 'left' ? cur.previousElementSibling : cur.nextElementSibling;
            if (to) return to;
            if (dir === 'right') return cur;
        }
        if (dir === 'down' && cur.classList.contains('htop') && !cur.nextElementSibling) return cur;
        if (dir === 'left' && cur.classList.contains('htop')) return document.querySelector('#rail .rb.on') || cur;       // Help: back to its place in the menu
        const list = focusables(), a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
        const area = (dir === 'up' || dir === 'down') && cur.closest('.shelves,.gridwrap,.cust,.eps');       // rows scrolled out of sight come before anything outside the list
        const list_ = cur.closest('.shelves,.gridwrap,.cust,.eps');
        let best = null, bs = 1e12, inside = false;
        list.forEach((e) => {
            if (e === cur) return;
            const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            const menu = e.classList.contains('rb');
            const level = updown ? r.right > a.left + 2 && r.left < a.right - 2 : r.bottom > a.top + 2 && r.top < a.bottom - 2;
            // stay in the lane: up and down never go into the menu, and inside one list left and right never change row
            if (menu && (updown || (dir !== 'left' && !inMenu))) return;
            if (!updown && !level && list_ && list_.contains(e)) return;
            let main, side;
            if (dir === 'right') { if (r.left < a.right - a.width * 0.4 && x <= ax) return; main = x - ax; side = Math.abs(y - ay); if (main <= 4) return; }
            else if (dir === 'left') { main = ax - x; side = Math.abs(y - ay); if (main <= 4) return; }
            else if (dir === 'down') { main = y - ay; side = Math.abs(x - ax); if (main <= 4) return; }
            else { main = ay - y; side = Math.abs(x - ax); if (main <= 4) return; }
            if (updown && level) side = Math.min(side, Math.abs(r.left - a.left));          // buttons of different widths in one column: none is skipped
            const sc = main + side * 2.5 + (level ? 0 : 4000), here_ = !!area && area.contains(e);
            if ((here_ && !inside) || (here_ === inside && sc < bs)) { bs = sc; best = e; inside = here_; }
        });
        if (best && (dir === 'up' || dir === 'down') && best.classList.contains('pill') && best.parentNode !== cur.parentNode) best = best.parentNode.querySelector('.pill.on') || best;
        if (best && !inMenu && best.classList.contains('rb')) best = document.querySelector('#rail .rb.on') || best;    // into the menu: at this page's place
        return best;
    }
    function firstFocus() { const l = focusables().filter((e) => !e.classList.contains('rb') && !e.classList.contains('top')); setFocus(l[0] || focusables()[0] || null); }
    let mouseX = -1, mouseY = -1;
    document.addEventListener('mousemove', (e) => { mouseX = e.clientX; mouseY = e.clientY; });
    function onClick(el, fn) {
        el.classList.add('f'); el._ok = fn;
        el.addEventListener('click', (e) => { e.stopPropagation(); setFocus(el); if (el._ok) el._ok(); });   // Magic Remote pointer
        el.addEventListener('mouseenter', (e) => { if (el !== cur && (e.clientX !== mouseX || e.clientY !== mouseY)) setFocus(el); });       // only when the pointer itself moved, not when the screen changed under it
        return el;
    }
    const prefixOf = (n) => { const m = /^\s*([A-Za-z]{2,3})\s*[|:\-\/]/.exec(String(n || '')); return m ? m[1].toUpperCase() : ''; };
    /* the categories as the person wants them: hidden ones, countries, 4K and 3D filters applied, own order first */
    function shapeCats(kind, cats, all, pref) {
        const cp = pref || catPref[kind] || { order: [], hidden: {} };
        let l = cats.filter((c) => {
            if (all) return true;
            if (cp.hidden[c.id]) return false;
            if (cp.hideNew && cp.seen && !cp.seen[c.id]) return false;           // after Hide all: categories the provider adds later start hidden
            if (opts.hide4k && !(kind === 'live' && opts.quality === '4K') && /\b(4k|uhd|2160)/i.test(c.name)) return false;
            if (opts.hide3d && /\b3d\b/i.test(c.name)) return false;
            const p = prefixOf(c.name); if (p && opts.langs[p] === false) return false;
            return true;
        });
        l = hindiFirst(l, (c) => c.name);
        if (cp.order.length) {
            const rank = {}; cp.order.forEach((id, i) => { rank[id] = i; });
            const known = l.filter((c) => rank[c.id] !== undefined).sort((a, b) => rank[a.id] - rank[b.id]);
            const rest = l.filter((c) => rank[c.id] === undefined);
            l = known.concat(rest);
        }
        return l;
    }

    /* ---------- the favourite channels ---------- */
    let favTab = 'ch', favPicked = false, moving = null, menuEl = null;
    const favName = (x) => x.alias || x.name;
    const favList = () => favs.ch.map((x) => ({ id: x.id, name: favName(x), icon: x.icon }));
    const hasFavs = () => !!(favs.ch.length || favs.movie.length || favs.series.length);
    const home = () => (!acc ? 'lists' : hasFavs() ? 'favs' : 'live');
    /* A channel list: three columns numbered downwards, the highlighted channel playing top
       right. Long lists are built a screenful or two at a time, all columns together. */
    const favRows = () => { const g = main.querySelector('.favrows'); return g ? g._els : []; };
    function placeRows(g) {
        g._rows = Math.max(1, Math.ceil(g._els.length / g._cols));
        g._els.forEach((el, i) => { if (!el) return; el.style.gridRow = String(i % g._rows + 1); el.style.gridColumn = String(Math.floor(i / g._rows) + 1); el.firstChild.textContent = String(i + 1); });
    }
    function channelList(o) {
        const list = o.list, wrap = h('div', 'favwrap ' + o.cls); o.host.appendChild(wrap);
        const box_ = h('div', 'gridwrap favlist'); wrap.appendChild(box_); const g = h('div', 'favrows'); box_.appendChild(g);
        const side = h('div', 'favside'); wrap.appendChild(side);
        const box = h('div', 'pv'), msg = h('div', 'pvmsg', opts.preview === false ? 'Preview is off (Settings)' : ''); box.appendChild(msg); side.appendChild(box);
        const title = h('div', 'pvt'), tagsAt = h('div', 'pvtags'), now = h('div', 'pvn'), bar = h('div', 'pvbar'), fill = h('i'), next = h('div', 'pvx'); bar.appendChild(fill);
        [title, tagsAt, now, bar, next, h('div', 'pvk', o.keys)].forEach((e) => side.appendChild(e));
        const show = (it) => {
            title.textContent = o.name(it);
            sideTags(tagsAt, it.id);
            const l = guideOf(it.id), a = l[0], b = l[1];
            now.textContent = a ? hm(a.s) + ' – ' + hm(a.e) + '   ' + a.t : '';
            bar.style.visibility = a && a.e > a.s ? '' : 'hidden'; if (a && a.e > a.s) fill.style.width = Math.max(0, Math.min(100, (Date.now() / 1000 - a.s) / (a.e - a.s) * 100)) + '%';
            next.textContent = b ? 'Next ' + hm(b.s) + '   ' + b.t : '';
        };
        g._list = list; g._els = new Array(list.length); g._cols = 3; g._rows = Math.max(1, Math.ceil(list.length / g._cols));
        let built = 0;
        const make = (i) => {
            const x = list[i];
            const row = onClick(h('div', 'frow'), () => { if (moving) { endMove(); return; } o.play(g._els.indexOf(row)); });
            row.dataset.fav = 'ch:' + x.id; row._item = x;
            if (dead[x.id]) row.classList.add('dead');
            row.appendChild(h('div', 'num', String(i + 1)));
            const lg = h('div', 'lg'), ini = h('span', '', (o.name(x).replace(/^[^A-Za-z0-9]*[A-Z]{2,3}\s*[:|\-]\s*/, '').charAt(0) || '?').toUpperCase()); lg.appendChild(ini);
            channelLogo(lg, ini, x.icon, x.name);
            row.appendChild(lg);
            row.appendChild(h('div', 'nm', o.name(x)));
            if (o.hearts) { const hh = h('span', 'heart' + (heartOn('ch', x.id) ? ' on' : ''), heartOn('ch', x.id) ? '♥' : '♡'); hh.addEventListener('click', (e) => { e.stopPropagation(); o.hold(row); }); row.appendChild(hh); }   // Magic Remote pointer
            row._onfocus = () => { g._need(g._els.indexOf(row)); show(x); guideFor(x.id, x.name, () => { if (cur === row) show(x); }); if (!moving) previewSoon(box, msg, x.id); };
            row._show = () => { if (cur === row) show(x); };
            row._fav = () => { if (!moving) o.hold(row); };
            row._hold = true;
            row.style.gridRow = String(i % g._rows + 1); row.style.gridColumn = String(Math.floor(i / g._rows) + 1);
            g._els[i] = row; g.appendChild(row);
        };
        /* build far enough down that item i and a screen below it are there */
        g._need = (i) => {
            const upto = Math.min(g._rows, (i % g._rows) + 24);
            for (; built < upto; built++) for (let c = 0; c < g._cols; c++) { const j = c * g._rows + built; if (j < list.length && !g._els[j]) make(j); }
        };
        if (!list.length) return g;
        const at = Math.max(0, Math.min(o.at || 0, list.length - 1));
        g._need(at); if (!g._els[at]) make(at);
        setFocus(g._els[at]);
        return g;
    }
    function favChannels(at) {
        const old = main.querySelector('.favwrap'); if (old) old.remove();
        const last = S.get(own('lastfav'), '');
        channelList({ host: main, cls: 'fav', list: favs.ch, name: favName, at: at !== undefined ? at : favs.ch.findIndex((x) => String(x.id) === String(last)),
            keys: window.HTAndroid ? 'OK: full screen     Hold OK: move, rename, remove' : 'OK: full screen     Hold OK or red: move, rename, remove',
            play: (i) => { S.set(own('lastfav'), favs.ch[i].id); playLive(favList(), i); }, hold: (row) => favMenu(row) });
    }
    /* what is on now and next, asked for the highlighted channel and kept for ten minutes */
    const guide = {};
    const guideOf = (id) => bestOf((guide[id] && guide[id].l) || [], publicOf(id));
    const letters = (t) => plain(t).replace(/[^a-z0-9]/g, '');
    /* The provider sometimes ties a channel to another channel's schedule (BBC World News to '4seven.uk'). A tie whose name
       has nothing in common with the channel's is not shown. Ties that are only a number ('ts72') say nothing either way. */
    function strayTie(tie, name) {
        const m = /^([^.]+)\.[a-z]{2,4}$/i.exec(String(tie || '').trim()); if (!m) return false;
        const a = letters(m[1]).replace(/(hd|channel|tv)+$/, ''), b = letters(String(name || '').replace(/^[^:|]{0,8}[:|]+/, '').replace(/\b(u?hd|fhd|4k)\b/gi, '').replace(/\bsorts\b/i, 'sports').replace(/&/g, 'and').replace(/\+/g, 'plus')); if (a.length < 3 || b.length < 3 || b.indexOf(a) >= 0 || a.indexOf(b) >= 0) return false;
        for (let i = 0; i + 3 <= a.length; i++) if (b.indexOf(a.slice(i, i + 3)) >= 0) return false;
        return true;
    }
    const listings = (j, name) => arr(j && j.epg_listings).filter((e) => !strayTie(e.channel_id, name)).map((e) => ({ s: Number(e.start_timestamp) || 0, e: Number(e.stop_timestamp) || 0, t: clean(b64(e.title)) })).sort((a, b) => a.s - b.s);
    /* the provider's own schedule first; the public guide where that has nothing, or says more about the same programme */
    const VAGUE = /^(sports? programme|no (information|data|programme).*|to be announced|tba|tbc|programme|live)?$/i;
    function bestOf(prov, pub) {
        const t = Date.now() / 1000, rest = (l) => l.filter((x) => x.e > t), a = rest(prov).filter((x) => !VAGUE.test(x.t.trim())), b = rest(pub);
        if (!b.length) return rest(prov);
        if (!a.length || a[0].s > t) return b;
        const out = a.map((x) => b.filter((y) => Math.abs(y.s - x.s) <= 600 && Math.abs(y.e - x.e) <= 600 && y.t.length > x.t.length && letters(y.t).indexOf(letters(x.t)) >= 0)[0] || x);
        return out.length > 1 ? out : out.concat(b.filter((y) => y.s >= out[0].e - 300).slice(0, 1));
    }
    /* The public guide, for favourites only. The TV's helper reads it (guide.js) about twice a day and for a new favourite;
       what it found is kept on the TV. Not in the Google Play version. */
    const canGuide = () => !!window.PalmServiceBridge && !window.HTAndroid;
    const guideKept = () => { const k = S.get(own('guide'), null); return k && k.g ? k : { at: 0, asked: {}, g: {} }; };
    let pub = null, pubOwn = '', pubBusy = false, pubNext = null;
    const pubNow = () => { if (!pub || pubOwn !== own('guide')) { pubOwn = own('guide'); pub = guideKept(); } return pub; };
    const publicOf = (id) => (canGuide() && opts.guide !== false && heartOn('ch', id) && (pubNow().g[id] || {}).l) || [];
    function guideSoon(ms) { if (!canGuide()) return; clearTimeout(pubNext); pubNext = setTimeout(guideFetch, ms); }
    function guideFetch() {
        guideSoon(1800000);
        if (pubBusy || opts.guide === false || !acc || !favs.ch.length) return;
        const k = pubNow(), key = pubOwn, old = Date.now() - k.at > 12 * 3600000, all = favs.ch.map((x) => ({ id: x.id, name: x.name })), list = old ? all : all.filter((x) => k.asked[x.id] !== x.name);
        if (!list.length) return;
        pubBusy = true; const began = Date.now(), stop = () => { pubBusy = false; };
        relayCall('guide', { list }, (r) => {
            if (!r || !r.returnValue) { stop(); return; }
            (function ask() {
                if (Date.now() - began > 900000) { stop(); return; }
                setTimeout(() => relayCall('guideGet', { id: r.id }, (d) => {
                    if (d && d.returnValue && !d.done) { ask(); return; }
                    stop(); if (!d || !d.returnValue) return;
                    const n = { at: old ? Date.now() : k.at, asked: {}, g: {} }, here = {}, missed = (d.bad || []).length > 0; all.forEach((x) => { here[x.id] = 1; });
                    Object.keys(k.g).forEach((id) => { if (here[id]) n.g[id] = k.g[id]; }); Object.keys(d.g || {}).forEach((id) => { n.g[id] = d.g[id]; });
                    if (!old) Object.keys(k.asked).forEach((id) => { if (here[id]) n.asked[id] = k.asked[id]; });
                    if (missed && old) n.at = Date.now() - 11 * 3600000;                      // a country did not answer: again in an hour
                    list.forEach((x) => { if (!missed || n.g[x.id]) n.asked[x.id] = x.name; }); if (missed && old) list.forEach((x) => { n.asked[x.id] = x.name; });
                    S.set(key, n); if (key === own('guide')) { pub = n; pubOwn = key; if (cur && cur._onfocus && cur._item) cur._show && cur._show(); }
                }), 3000);
            }());
        });
    }
    const guideName = () => { if (opts.guide === false) return 'provider only'; const k = pubNow(), n = favs.ch.filter((x) => k.g[x.id]).length; return 'on' + (k.at ? ' (public guide has ' + n + ' of ' + favs.ch.length + ')' : ''); };
    let guideTimer = null;
    function guideFor(id, name, changed) {
        clearTimeout(guideTimer);
        if (guide[id] && Date.now() - guide[id].at < 600000) return;
        guideTimer = setTimeout(async () => {
            try {
                const j = await api({ action: 'get_short_epg', stream_id: String(id), limit: '2' });
                guide[id] = { at: Date.now(), l: listings(j, name) };
            } catch (e) { guide[id] = { at: Date.now(), l: [] }; }
            changed();
        }, 300);
    }
    /* the preview starts once the highlight rests on a channel; it is closed before anything else plays */
    let pvTimer = null, pvVideo = null, pvNative = false, pvId = null, pvRelay = null, pvWatch = null, pvRun = 0, pvBox = null, pvSrc = '', pvOff = null, pvApp = false;
    /* LG: the preview plays in the full screen's own video, laid small over its box, so going full screen only grows it */
    function miniPlayer(on, box) {
        const el = $('player'), r = on && box.getBoundingClientRect();
        el.classList.remove('growing'); el.classList.toggle('mini', on); el.classList.toggle('hidden', !on);
        el.style.left = on ? r.left + 'px' : ''; el.style.top = on ? r.top + 'px' : ''; el.style.width = on ? r.width + 'px' : ''; el.style.height = on ? r.height + 'px' : '';
    }
    function dropPreview() {
        pvRun++; clearInterval(pvWatch); pvWatch = null;
        if (pvRelay) { relayCall('close', { id: pvRelay }); pvRelay = null; }
        if (pvApp) { pvApp = false; killHls(); }
        if (pvVideo) { if (pvOff) pvOff(); pvOff = null; try { pvVideo.pause(); pvVideo.removeAttribute('src'); pvVideo.load(); } catch (e) { /* ignore */ } pvVideo = null; miniPlayer(false); }
        if (pvNative) { pvNative = false; window.HTNative.close(); }
    }
    function stopPreview() { clearTimeout(pvTimer); clearTimeout(pvDead); pvId = null; dropPreview(); }
    /* a dead channel often just never answers: no picture and nothing arriving after this long gets the red dot
       (it is still tried, and the dot goes if it plays after all) */
    const DEAD_AFTER = 8000;
    let pvDead = null, pvSeen = false, pvWhy = '', pvLost = '', pvSince = 0;
    /* Google TV: a preview without sound or picture because of this device says so beside it */
    function previewLimits(s) {
        if (s.why && !/^sound:/.test(s.why) && !pvSeen) { pvWhy = pvWhy && !/^video:/.test(s.why) ? pvWhy : s.why; return; }
        if (s.ready !== 4 || !(s.time > 0)) return;
        if (!pvSince) pvSince = Date.now();
        if (Date.now() - pvSince < 1500) return;
        const m = missing(s.lostPicture, s.why || ''), side = main.querySelector('.favside .pvtags');
        if (m.picture && pvMsg) pvMsg.textContent = m.picture;
        if (m.tag !== pvLost) { pvLost = m.tag; if (side) sideTags(side, pvId); }
    }
    const arriving = () => !!(live && fillTimer && live.queued() > 0);
    window.HTPreviewState = (name, s) => { if (pvNative && pvId !== null && s) previewLimits(s); if (pvNative && pvId !== null && s && s.ready === 4) { previewSize(pvId, s.width, s.height); if (pvMsg && s.time > 0) audioOnly('v' + pvId, pvMsg, !!s.soundOnly); } if (name === 'playing' && pvNative && pvId !== null) { pvSeen = true; if (pvBox) pvMsg.textContent = ''; setDead(pvId, false); } };
    let pvMsg = null;
    function deadWatch(box, msg, id) {
        clearTimeout(pvDead); pvSeen = false; pvMsg = msg; pvWhy = ''; pvLost = ''; pvSince = 0;
        pvDead = setTimeout(() => {
            if (pvId !== id || P || !box.isConnected || document.hidden) return;
            if (window.HTAndroid ? pvSeen : (pvVideo && pvVideo.currentTime > 0) || arriving()) return;
            msg.textContent = whyText(window.HTAndroid ? pvWhy : '') || 'No preview for this channel'; setDead(id, true);
        }, DEAD_AFTER);
    }
    /* what keeps a preview going: started afresh when it ends, fails or stands still */
    function watchPreview(box, msg, id, direct, relay, failed) {
        const v = vid; let last = -1, since = Date.now();
        const playing = () => { msg.textContent = ''; setDead(id, false); }, ended = () => { if (pvVideo === v) playPreview(box, msg, id, !relay); };
        v.addEventListener('playing', playing); v.addEventListener('ended', ended); v.addEventListener('error', failed);
        pvOff = () => { v.removeEventListener('playing', playing); v.removeEventListener('ended', ended); v.removeEventListener('error', failed); };
        pvWatch = setInterval(() => {
            try {                                            // does this channel carry several sound tracks?
                if (pvApp && live) markMulti(id, (live.stats().audio || []).length);
                else if (pvRelay) relayCall('stats', {}, (r) => { if (r && r.returnValue && pvId === id && r.audio) markMulti(id, r.audio.length); });
            } catch (e) { /* not known yet */ }
            if (v.currentTime !== last) { last = v.currentTime; since = Date.now(); return; }
            if (Date.now() - since >= (relay ? 20000 : 10000)) playPreview(box, msg, id, direct);
        }, 2000);
    }
    /* LG: the preview goes the same way as full screen (through the relay, which keeps the stream going), else straight from
       the provider; one that stands still for 10 s is opened again */
    function playPreview(box, msg, id, direct) {
        dropPreview();
        const run = pvRun, ext = opts.live === 'hls' ? 'm3u8' : 'ts', plain = urlLive(id, ext);
        const ts = urlLive(id, 'ts').replace(/\.m3u8(\?.*)?$/, '.ts');
        const tsOk = !(isM3u() && !/\.ts(\?|$)/i.test(ts));
        if (!direct && opts.buf > 0 && appOnly(id) && canBuffer() && !bufOff(id) && tsOk) { previewBuffered(box, msg, id, ts); return; }
        const relay = !direct && opts.buf > 0 && window.PalmServiceBridge && !relayDead && !appOnly(id) && !bufOff(id) && tsOk;
        const v = vid; let tried = false; pvVideo = v; miniPlayer(true, box);
        const go = (src) => { pvSrc = relay ? ts : src; v.src = src; v.load(); const p = v.play(); if (p && p.catch) p.catch(() => { /* OK plays it full screen */ }); };
        const failed = () => {
            if (pvVideo !== v) return;
            if (relay) { const refused = v.error && v.error.code === 4; if (refused) markAppOnly(id); playPreview(box, msg, id, !refused); return; }
            if (!tried && !(ext === 'ts' && noHls())) { tried = true; go(urlLive(id, ext === 'ts' ? 'm3u8' : 'ts')); return; }
            dropPreview(); msg.textContent = 'No preview for this channel'; setDead(id, true);
        };
        watchPreview(box, msg, id, direct, relay, failed);
        if (!relay) { go(plain); return; }
        msg.textContent = 'Opening...';
        relayCall('open', { url: ts, agent: navigator.userAgent, reserve: 0, audio: audioIndex(liveKey(id)) }, (r) => {
            if (run !== pvRun) { if (r && r.id) relayCall('close', { id: r.id }); return; }
            if (!r || !r.returnValue || !r.url) { playPreview(box, msg, id, true); return; }
            pvRelay = r.id; go(r.url);
        });
    }
    /* a channel the TV's player will not take through the relay: the preview uses the app's own buffer, like full screen,
       so it plays evenly and carries on to full screen and back */
    function previewBuffered(box, msg, id, ts) {
        const v = vid, run = pvRun, since = Date.now(); pvVideo = v; pvApp = true; pvSrc = ts; miniPlayer(true, box);
        const plain = () => { if (pvRun === run && pvApp) playPreview(box, msg, id, true); };
        try { live = new window.HTLive.LiveBuf(ts, { maxBytes: 100e6, audio: audioIndex(liveKey(id)) }); live.start(); } catch (e) { plain(); return; }
        msg.textContent = 'Opening...';
        fillTimer = setInterval(() => {
            if (pvRun !== run || !live) return;
            const sec = live.queued(), age = Date.now() - since;
            if (sec >= 6 || (sec >= 2 && age > 8000)) {
                clearInterval(fillTimer); fillTimer = null; msg.textContent = '';
                try { makePlayer((why) => { if (P) plainLive(why); else plain(); }); watchPreview(box, msg, id, false, true, plain); } catch (e) { plain(); }
            } else if (age > 20000) plain();
        }, 200);
    }
    const starting = () => { const s = $('splash'); return !!s && getComputedStyle(s).visibility !== 'hidden'; };
    function previewSoon(box, msg, id) {
        if (opts.preview === false || pvId === id) return;
        stopPreview(); pvId = id; pvBox = box; msg.textContent = '';
        const start = () => {
            if (starting() && performance.now() < 20000) { pvTimer = setTimeout(start, 300); return; }      // not over the start-up screen, however long that takes
            if (P || menuEl || !box.isConnected || document.hidden) { pvId = null; return; }
            deadWatch(box, msg, id);
            if (window.HTAndroid) {                                    // Android's own player, laid over the box
                if (!window.HTNative.preview) return;
                const r = box.getBoundingClientRect(); pvNative = true;
                window.HTNative.preview(urlLive(id, opts.live === 'hls' ? 'm3u8' : 'ts'), r.left / 1920, r.top / 1080, r.width / 1920, r.height / 1080);
                return;
            }
            playPreview(box, msg, id, false);
        };
        pvTimer = setTimeout(start, 900);
    }
    /* the app goes to the background (Google TV: the Home button): everything stops, the channel is noted; coming back it plays again */
    let leftAt = null;
    window.HTLeave = () => {
        leftAt = P && P.type === 'live' ? { list: P.list, idx: P.idx, id: P.id } : null;
        if (P) stopPlayer(!!leftAt);
        stopPreview(); if (multi) stopTiles();
    };
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { stopPreview(); if (multi) stopTiles(); return; }
        const was = leftAt; leftAt = null;
        if (was && !P) { playLive(was.list, was.idx); return; }
        if (multi && !P) { startTiles(500); return; }
        if (!P && cur && cur._hold && cur._onfocus && cur.isConnected) cur._onfocus();      // the preview of the channel it was on
    });
    /* ---------- Multiview (LG): two pictures from two playlists (a provider login usually allows one stream). The TV's own
       player runs one video only, so one picture goes through it and the other is decoded by the app (softplay.js: HD or
       SD, H.264). Sound comes from the highlighted one. If a channel cannot be decoded by the app, the two change places ---------- */
    let multi = null;                                  // { src, slots, tiles, sound, limit, timer, later, full }
    const m3uOf = {};                                  // loaded M3U playlists that are not the one in use
    const inUse = (l) => !!acc && l.id === acc.id;
    const keyOf = (l, k) => (l.id === 'p0' ? k : k + '.' + l.id);
    const listTitle = (l, i) => (l.name && !(l.server && l.name === hostOf(l.server)) ? l.name : 'Playlist ' + (i + 1));
    async function m3uFor(l) { if (!m3uOf[l.id]) m3uOf[l.id] = await loadM3u(l.url); return m3uOf[l.id]; }
    async function apiFor(l, params, ms) {
        return inUse(l) ? api(params, ms) : family(l, params, rawFor(l, params, ms));
    }
    async function urlFor(l, id, ext) {
        if (inUse(l)) return urlLive(id, ext);
        if (l.type === 'm3u') return (await m3uFor(l)).urls[id] || '';
        return l.server + '/live/' + encodeURIComponent(l.user) + '/' + encodeURIComponent(l.password) + '/' + id + '.' + ext;
    }
    const catsFor = async (l) => (inUse(l) ? liveCats() : cached('mc' + l.id, async () => arr(await apiFor(l, { action: 'get_live_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) }))));
    const liveFor = async (l, cat) => (inUse(l) ? liveIn(cat) : cached('ml' + l.id + ':' + cat, async () => arr(await apiFor(l, { action: 'get_live_streams', category_id: cat })).filter((x) => x && x.stream_id)
        .map((x) => ({ id: x.stream_id, name: clean(x.name), icon: /^https?:/i.test(x.stream_icon || '') ? x.stream_icon : '' }))));
    const tileName = (i) => (multi.slots[i] ? favName(multi.slots[i]) : '');
    function tileStop(t) { t.run = (t.run || 0) + 1; t.fmt = null; if (t.native) { t.native = false; window.HTNative.tileStop(t.i); } if (t.sw) { t.sw.stop(); t.sw = null; } if (t.can) { t.can.remove(); t.can = null; } if (t.relay) { relayCall('close', { id: t.relay }); t.relay = null; } if (multi && multi.relayAt === t) multi.relayAt = null; if (t.v) { try { t.v.pause(); t.v.removeAttribute('src'); t.v.load(); } catch (e) { /* ignore */ } t.v.remove(); t.v = null; } }
    function multiStop() { if (!multi) return; clearInterval(multi.timer); multi.later.forEach(clearTimeout); multi.tiles.forEach(tileStop); document.documentElement.classList.remove('mv', 'mvfull'); if (multi.audio) multi.audio.close().catch(() => {}); multi = null; }
    function stopTiles() { multi.later.forEach(clearTimeout); multi.later = []; multi.tiles.forEach(tileStop); }
    /* the TV player's picture first, then the app's own (the account may need a moment to let the last stream go) */
    function startTiles(wait) {
        stopTiles();
        const order = nativeTiles() ? multi.tiles.map((t, i) => i) : [multi.hw, 1 - multi.hw];
        order.forEach((i, n) => { if (multi.slots[i]) multi.later.push(setTimeout(() => { if (multi && !P) tileStart(i); }, wait + n * 1500)); });
    }
    function multiSound(i) { if (!multi) return; multi.sound = i; if (nativeTiles()) window.HTNative.tileSound(i); multi.tiles.forEach((t, j) => { if (t.v) t.v.muted = j !== i; if (t.sw) t.sw.mute(j !== i); t.el.classList.toggle('sound', j === i && !!multi.slots[j]); }); }
    /* again: the same channel once more after it stood still. One picture at a time goes through the relay, as full screen
       does (it keeps a stream going over the provider's breaks); the others come straight from the provider */
    function tileStart(i, again) {
        const t = multi.tiles[i], x = multi.slots[i], l = multi.src[i]; tileStop(t); t.parked = false; if (!x) return;
        if (!again) { t.tries = 0; t.played = false; t.plain = false; }
        if (nativeTiles()) { nativeStart(i, again); return; }
        if (i !== multi.hw) { softStart(i, again); return; }
        const v = h('video'); v.autoplay = true; v.muted = multi.sound !== i; t.v = v; t.last = -1; t.since = t.from = Date.now(); let other = false;
        t.msg.textContent = again ? 'Reconnecting...' : 'Opening...'; t.pic.appendChild(v);
        const go = (u) => { if (t.v !== v) return; v.src = u; v.load(); const p = v.play(); if (p && p.catch) p.catch(() => { /* the watch below reports it */ }); };
        const straight = (ext) => urlFor(l, x.id, ext).then(go).catch(() => { if (t.v === v) tilePark(i); });
        v.addEventListener('playing', () => { if (t.v === v) t.msg.textContent = ''; });
        v.addEventListener('ended', () => { if (t.v === v) tileLost(i); });
        v.addEventListener('error', () => { if (t.v !== v) return; if (!t.relay && !other) { other = true; straight('ts'); return; } tileLost(i); });
        const relay = !t.plain && !multi.relayAt && opts.buf > 0 && window.PalmServiceBridge && !relayDead;
        if (!relay) { straight('m3u8'); return; }
        multi.relayAt = t;
        urlFor(l, x.id, 'ts').then((u) => {
            const ts = u.replace(/\.m3u8(\?.*)?$/, '.ts');
            if (t.v !== v) return;
            if (!/\.ts(\?|$)/i.test(ts)) { multi.relayAt = null; straight('m3u8'); return; }
            relayCall('open', { url: ts, agent: navigator.userAgent, reserve: 0 }, (r) => {
                if (t.v !== v) { if (r && r.id) relayCall('close', { id: r.id }); return; }
                if (!r || !r.returnValue || !r.url) { t.plain = true; tileStart(i, true); return; }
                t.relay = r.id; go(r.url);
            });
        }).catch(() => { if (t.v === v) tilePark(i); });
    }
    /* the picture's box as parts of the screen */
    const partOf = (el) => { const r = el.getBoundingClientRect(); return [r.left / 1920, r.top / 1080, r.width / 1920, r.height / 1080]; };
    function nativeStart(i, again) {
        const t = multi.tiles[i], x = multi.slots[i], l = multi.src[i], run = t.run;
        t.since = t.from = Date.now(); t.last = 0; t.at = 0;
        t.msg.textContent = again ? 'Reconnecting...' : 'Opening...';
        urlFor(l, x.id, 'ts').then((u) => {
            if (!multi || t.run !== run) return;
            const box = multi.full === i ? [0, 0, 1, 1] : partOf(t.pic);
            t.native = true; window.HTNative.tile(i, u.replace(/\.m3u8(\?.*)?$/, '.ts'), box[0], box[1], box[2], box[3]);
            window.HTNative.tileSound(multi.sound);
        }).catch(() => { if (multi && t.run === run) tilePark(i); });
    }
    window.HTTiles = {
        state: (i, s) => { const t = multi && multi.tiles[i]; if (!t || !t.native) return; if (s === 'playing') t.msg.textContent = ''; else tileLost(i); },
        time: (i, at) => { const t = multi && multi.tiles[i]; if (t && t.native) t.at = at; },
        format: (i, w, ht, type, channels, transfer) => {                  // Android: what the picture's player found in the stream
            const t = multi && multi.tiles[i]; if (!t || !t.native) return;
            const kind = /joc/i.test(type) ? 'atmos' : type;
            t.fmt = { w: w, h: ht, sound: soundOf(kind + (channels ? ' ' + channels + ' ch' : '')), hdr: transfer === 6 ? 'HDR' : transfer === 7 ? 'HLG' : '' };
            tileTags(i);
        },
        lost: (i, sound, picture) => {                                      // Android: formats this device cannot play
            const t = multi && multi.tiles[i]; if (!t || !t.native) return;
            t.el.classList.toggle('nosound', !!sound);
            if (picture) t.msg.textContent = 'No picture: this device cannot play ' + picture + ' video.';
            if (sound && multi.sound === i && t.toldSound !== sound) { t.toldSound = sound; toast('No sound: ' + noSoundText(sound), 7000); }
            if (multi.sound !== i) t.toldSound = '';
        }
    };
    function softStart(i, again) {
        const t = multi.tiles[i], x = multi.slots[i], l = multi.src[i], run = t.run;
        const can = h('canvas'); t.can = can; t.pic.appendChild(can); t.since = t.from = Date.now(); t.last = 0; t.mute = false;
        t.msg.textContent = again ? 'Reconnecting...' : 'Opening...';
        urlFor(l, x.id, 'ts').then((u) => {
            if (!multi || t.run !== run) return;
            const ts = u.replace(/\.m3u8(\?.*)?$/, '.ts');
            if (!window.SoftPlay || !window.VideoDecoder || !/\.ts(\?|$)/i.test(ts)) { softFail(i, 'codec'); return; }
            t.sw = window.SoftPlay({ url: ts, canvas: can, audio: multi.audio, muted: multi.sound !== i,
                onPlaying: () => { if (t.run === run) t.msg.textContent = ''; },
                onSound: (ok) => { if (t.run === run) t.el.classList.toggle('nosound', !ok); },
                onFail: (why) => { if (multi && t.run === run) softFail(i, why); } });
        }).catch(() => { if (multi && t.run === run) tilePark(i); });
    }
    /* the app cannot decode this one: the TV's player takes it and the app takes the other, unless it could not take that either */
    function softFail(i, why) {
        const t = multi.tiles[i], other = 1 - i;
        if (why === 'net') { tileLost(i); return; }
        multi.cannot[i] = true;
        if (!multi.slots[other] || !multi.cannot[other]) { multi.hw = i; startTiles(1500); return; }
        tilePark(i); t.msg.textContent = why === 'big' ? 'Too large for the second picture. Press OK to watch this one.' : 'Only the TV player can show this one. Press OK to watch it.';
    }
    /* a picture that stood still or ended is opened again; after three tries in a row it is let go */
    function tileLost(i) {
        const t = multi.tiles[i];
        if (t.relay && !t.played) { t.plain = true; tileStart(i, true); return; }          // the relay cannot open this one
        if (t.played && t.tries < 3) { t.tries++; tileStart(i, true); return; }
        tilePark(i);
    }
    function tilePark(i) {
        const t = multi.tiles[i]; tileStop(t); t.parked = true;
        t.msg.textContent = 'Not playing. Press OK to try again.';
    }
    function multiWatch() {
        if (!multi || P) return;
        const now = Date.now();
        multi.tiles.forEach((t, i) => {
            tileTags(i);
            const at = t.v ? t.v.currentTime : t.sw ? t.sw.shown() : t.native ? t.at : null;
            if (at === null) return;
            if (at !== t.last && at > 0) { t.last = at; t.since = now; t.played = true; if (now - t.from > 60000) t.tries = 0; return; }
            if (now - t.since >= (t.relay || t.sw || t.native ? 20000 : t.played ? 10000 : 14000)) tileLost(i);
        });
    }
    /* the bar's yellow tags: what this picture is playing now, else what was seen before or what the name says */
    function tileTags(i) {
        if (!multi) return;
        const t = multi.tiles[i], x = multi.slots[i];
        let list = [];
        if (x) {
            const known = (inUse(multi.src[i]) && seen[x.id]) || {}, named = nameTags(x.name), f = t.fmt || {};
            const el = t.v || t.can, w = f.w || (el && (el.videoWidth || (t.sw && t.sw.shown() > 0 ? el.width : 0))) || 0, ht = f.h || (el && (el.videoHeight || (t.sw && t.sw.shown() > 0 ? el.height : 0))) || 0;
            list = [resOfSize(w, ht) || known.res || named.res, f.sound || known.sound || named.sound, f.hdr || known.hdr || named.hdr].filter(Boolean);
        }
        if (t.tags.textContent === list.join('')) return;
        clear(t.tags); list.forEach((s) => t.tags.appendChild(h('span', 'tg', s)));
    }
    function tilePaint(i) {
        const t = multi.tiles[i], x = multi.slots[i], l = multi.src[i], who = listTitle(l, i);
        t.name.textContent = who + (x ? '  \u00b7  ' + favName(x) : ''); t.el.classList.toggle('empty', !x); t.msg.textContent = x ? '' : '+  Choose a channel';
        t.fmt = null; tileTags(i);
        if (!x) return;
        apiFor(l, { action: 'get_short_epg', stream_id: String(x.id), limit: '1' }).then((j) => {
            const e = (inUse(l) ? bestOf(listings(j, x.name), publicOf(x.id)) : listings(j, x.name))[0];
            if (e && multi && multi.slots[i] === x) t.name.textContent = who + '  \u00b7  ' + favName(x) + '  \u00b7  ' + e.t;
        }).catch(() => { /* no guide: fine */ });
    }
    function tileSet(i, x) {
        const picks = S.get('multipick', {});
        multi.slots[i] = x ? { id: x.id, name: x.name, alias: x.alias, icon: x.icon } : null; picks[multi.src[i].id] = multi.slots[i]; S.set('multipick', picks);
        tileStop(multi.tiles[i]); tilePaint(i); multi.cannot[i] = false; multi.tiles[i].el.classList.remove('nosound'); multiSound(i);
        if (x) startTiles(1500);
    }
    /* one picture over the whole screen; Back or OK returns */
    function tileFull(i) {
        const t = multi.tiles[i], x = multi.slots[i];
        if (nativeTiles()) {                                            // the running picture is only made larger
            multi.full = i; t.el.classList.add('full'); t.el.parentNode.classList.add('hasfull'); document.documentElement.classList.add('mvfull');
            window.HTNative.tileBox(i, 0, 0, 1, 1, true); multiSound(i); return;
        }
        if (inUse(multi.src[i])) {                                     // the playlist in use: the normal full-screen player
            const list = favs.ch.filter((f) => String(f.id) === String(x.id)).length ? favs.ch : [x];
            multi.back = i; stopTiles(); playLive(list, list.map((f) => String(f.id)).indexOf(String(x.id))); return;
        }
        multi.full = i; multi.wasHw = multi.hw; multi.hw = i; stopTiles(); t.el.classList.add('full'); t.el.parentNode.classList.add('hasfull'); tileStart(i); multiSound(i);
    }
    function tileUnfull() {
        const i = multi.full, t = multi.tiles[i]; multi.full = null;
        if (nativeTiles()) {
            t.el.classList.remove('full'); t.el.parentNode.classList.remove('hasfull'); document.documentElement.classList.remove('mvfull');
            const b = partOf(t.pic); window.HTNative.tileBox(i, b[0], b[1], b[2], b[3], false); setFocus(t.el); return;
        }
        multi.hw = multi.wasHw;
        t.el.classList.remove('full'); t.el.parentNode.classList.remove('hasfull'); setFocus(t.el); startTiles(1500);
    }
    function tileOk(i) {
        const t = multi.tiles[i], x = multi.slots[i];
        if (multi.full !== null) { tileUnfull(); return; }
        if (!x) { picker(i); return; }
        if (t.parked) { multi.cannot = [false, false]; multi.hw = i; startTiles(1500); multiSound(i); return; }
        closeMenu(); menuEl = h('div', 'fmenu'); menuEl.appendChild(h('h2', '', favName(x)));
        const shut = () => { closeMenu(); setFocus(t.el); };
        const add = (label, fn) => menuEl.appendChild(onClick(h('div', 'btn alt', label), fn));
        add('Full screen', () => { closeMenu(); setFocus(t.el); tileFull(i); });
        add('Change channel', () => { closeMenu(); picker(i); });
        add('Remove', () => { closeMenu(); tileSet(i, null); setFocus(t.el); });
        add('Cancel', shut);
        menuEl._back = shut; main.appendChild(menuEl); setFocus(menuEl.querySelector('.f'));
    }
    /* the channel picker: left and right change the group, up and down the channel */
    function picker(i) {
        const t = multi.tiles[i], l = multi.src[i];
        const mine = inUse(l) ? favs.ch : (S.get(keyOf(l, 'favs'), {}).ch || []).filter((x) => !isAdult('ch', x.id, x.name, l));
        const pref = inUse(l) ? catPref.live : (S.get(keyOf(l, 'catpref'), {}).live || { order: [], hidden: {} });
        closeMenu(); const box = h('div', 'mpick'); menuEl = box;
        box.appendChild(h('h2', '', 'Channel from ' + listTitle(l, i)));
        const group = h('div', 'mgroup'), list = h('div', 'mlist'); box.appendChild(group); box.appendChild(list);
        const groups = [{ id: 'fav', name: 'Favourites' }]; let at = mine.length ? 0 : 1, run = 0;
        async function show() {
            const g = groups[at], now = ++run; group.textContent = '\u25c0   ' + g.name + '   \u25b6'; clear(list); list.appendChild(h('div', 'msg', 'Loading...'));
            let items = [];
            try { items = g.id === 'fav' ? mine : await liveFor(l, g.id); } catch (e) { items = []; }
            if (menuEl !== box || now !== run) return;
            clear(list);
            items.slice(0, 400).forEach((x) => list.appendChild(onClick(h('div', 'mrow', favName(x)), () => { closeMenu(); setFocus(t.el); tileSet(i, x); })));
            if (!items.length) list.appendChild(h('div', 'msg', 'No channels here. Press left or right for another group.'));
            const f = list.querySelector('.f'); if (f) setFocus(f); else setFocus(null);
        }
        box._side = (d) => { at = (at + d + groups.length) % groups.length; show(); };
        box._back = () => { closeMenu(); setFocus(t.el); };
        group.addEventListener('click', (e) => { e.stopPropagation(); box._side(1); });
        main.appendChild(box);
        catsFor(l).then((c) => { shapeCats('live', c, false, pref).forEach((x) => groups.push(x)); if (menuEl !== box) return; if (at >= groups.length) at = 0; show(); }).catch(() => { at = 0; show(); });
    }

    /* move, rename, remove */
    function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
    function favMenu(row) {
        const x = row._item, at = favRows().indexOf(row);
        closeMenu(); menuEl = h('div', 'fmenu'); menuEl.appendChild(h('h2', '', favName(x)));
        const back_ = () => { closeMenu(); setFocus(row); };
        const add = (t, fn) => menuEl.appendChild(onClick(h('div', 'btn alt', t), fn));
        add('Move', () => { closeMenu(); moving = row; row.classList.add('moving'); setFocus(row); toast('Arrows move it. OK when done.'); });
        add('Rename', () => {
            clear(menuEl); menuEl.appendChild(h('h2', '', 'New name'));
            const inp = h('input', 'f'); inp.type = 'text'; inp.value = favName(x); menuEl.appendChild(inp);
            const save = () => { const t = inp.value.trim(); if (t && t !== x.name) x.alias = t; else delete x.alias; saveFavs(); closeMenu(); favChannels(at); };
            inp.addEventListener('keydown', (e) => { if (e.keyCode === 13) { e.preventDefault(); e.stopPropagation(); save(); } });
            add('Save', save); add('Original name', () => { delete x.alias; saveFavs(); closeMenu(); favChannels(at); }); add('Cancel', back_);
            setFocus(inp);
        });
        add('Remove from favourites', () => { closeMenu(); toggleFav('ch', x); if (favs.ch.length) favChannels(at); else { stopPreview(); open('favs'); } });
        add('Cancel', back_);
        menuEl._back = back_; main.appendChild(menuEl); setFocus(menuEl.querySelector('.f'));
    }
    function moveBy(d) {
        const g = moving.parentNode, i = g._els.indexOf(moving), j = i + d;
        if (i < 0 || j < 0 || j >= g._els.length) return;
        g._need(j);
        g._els.splice(j, 0, g._els.splice(i, 1)[0]); favs.ch.splice(j, 0, favs.ch.splice(i, 1)[0]); saveFavs();
        placeRows(g); setFocus(moving);
    }
    function endMove() { if (moving) { moving.classList.remove('moving'); moving = null; toast('Order saved'); if (cur && cur._onfocus) cur._onfocus(); } }

    /* ---------- screens ---------- */
    const main = $('main'), rail = $('rail');
    let stack = [], here = null, railKey = 'live';
    const RAIL = [['rec', 'Recommended'], ['favs', 'Favourites'], ['live', 'Live TV'], ['movies', 'Movies'], ['series', 'Series'], ['multi', 'Multiview'], ['lists', 'Playlists'], ['settings', 'Settings'], ['help', 'Help'], ['news', 'Updates']];
    const nativeTiles = () => !!(window.HTNative && window.HTNative.tile);       // Google TV: Android's own player for each picture
    const IC = {
        help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.3a2.8 2.8 0 1 1 3.9 2.6c-.8.4-1.2 1-1.2 1.9v.4"/><path d="M12 17.4h.01"/>',
        home: '<path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
        live: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M9 21h6M12 18v3M8 3l4 3 4-3"/>',
        movies: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4l-2 5M13 4l-2 5M18 4l-2 5"/>',
        series: '<rect x="3" y="7" width="14" height="13" rx="2"/><path d="M7 4h14v13M9 12l3 2-3 2z"/>',
        favs: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
        rec: '<path d="M7 11v9H4v-9zM7 11l4-8c2 0 3 1 2.500 3L13 9h6c1.500 0 2 1 1.700 2.300l-2 7c-.3 1-1 1.700-2.200 1.700H7"/>',
        multi: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M3 12h18"/>',
        search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>',
        settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
        lists: '<path d="M4 6h12M4 12h12M4 18h8M18 14v6l4-3z"/>',
        news: '<path d="M12 3l2.2 5.3 5.8.5-4.4 3.8 1.4 5.6L12 15l-5 3.2 1.4-5.6L4 8.8l5.8-.5z"/>',
        exit: '<path d="M12 3v9M7 6.3a8 8 0 1 0 10 0"/>'
    };
    function drawRail() {
        clear(rail);
        const lg = h('div', 'logo'); lg.innerHTML = '<img src="largeIcon-red.png" alt="HT IPTV">'; rail.appendChild(lg);
        RAIL.filter((r) => r[0] !== 'multi' || ((lists || []).length > 1 && (!window.HTAndroid || nativeTiles()))).forEach((r) => {
            const b = h('div', 'rb' + (r[0] === railKey ? ' on' : '')); b.innerHTML = '<svg viewBox="0 0 24 24">' + IC[r[0]] + '</svg>'; b.appendChild(h('span', '', r[1]));
            onClick(b, () => { stack = []; open(r[0]); });
            rail.appendChild(b);
        });
        const off = h('div', 'rb'); off.innerHTML = '<svg viewBox="0 0 24 24">' + IC.exit + '</svg>'; off.appendChild(h('span', '', 'Exit'));
        onClick(off, exitApp); rail.appendChild(off);
        rail.appendChild(h('div', 'rver', verText || ('v' + APP_VERSION)));
    }
    /* switch the app off: playback stops and the app is closed, not left running in the background */
    function exitApp() { saveResume(); stopPlayer(true); if (window.HTAndroid) window.HTAndroid.exit(); else window.close(); }
    let verText = '';
    /* the search field at the top of every screen */
    const top = $('topsearch');
    let searchRun = null, searchTimer = null;
    function typed(wait) {
        clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (here && here.view === 'search') { if (searchRun) searchRun(); } else if (top.value.trim().length >= 2) open('search', null, true); }, wait);
    }
    top.addEventListener('input', () => typed(700));
    top.addEventListener('keydown', (e) => { if (e.keyCode === 13) typed(150); });
    top.addEventListener('click', (e) => { e.stopPropagation(); setFocus(top); });
    /* show only channels of one picture size or sound: next to the search field and in Settings */
    const QUALITY = ['', '4K', 'FHD', 'HD', 'SD'], SOUND = [['', 'All'], ['dolby', 'Dolby'], ['surround', '5.1 / 7.1']];
    const qualityName = () => opts.quality || 'All';
    const soundName = () => (SOUND.filter((x) => x[0] === opts.sound)[0] || SOUND[0])[1];
    const filtering = () => !!(opts.quality || opts.sound);
    const nextQuality = () => { opts.quality = QUALITY[(QUALITY.indexOf(opts.quality) + 1) % QUALITY.length]; };
    const nextSound = () => { opts.sound = SOUND[(SOUND.findIndex((x) => x[0] === opts.sound) + 1) % SOUND.length][0]; };
    function topFilter(id, label, value, next) {
        const b = h('div', 'btn alt top tfilter'); b.id = id;
        b._paint = () => { b.textContent = label + ': ' + value(); b.classList.toggle('on', value() !== 'All'); };
        onClick(b, () => { next(); S.set('opts', opts); paintFilters(); stack = []; here = null; open('live').then(() => setFocus(b)); });
        document.getElementById('app').appendChild(b); return b;
    }
    const filterBtns = [topFilter('fq', 'Quality', qualityName, nextQuality), topFilter('fs', 'Sound', soundName, nextSound)];
    const paintFilters = () => filterBtns.forEach((b) => b._paint());
    paintFilters();
    /* a quiet 24-hour clock at the top right of the home screen (Favourites, where the app opens) */
    const clock = h('div', 'clock hidden'); clock.id = 'clock'; document.getElementById('app').appendChild(clock);
    setInterval(() => {
        const d = new Date();
        clock.textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        clock.classList.toggle('hidden', !(here && here.view === 'favs'));
    }, 500);
    /* a watched channel goes by what it turned out to be; one not watched yet by what its name says */
    function passes(it) {
        const n = String(it.name), t = seen[it.id];
        if (opts.quality) {
            const res = t ? t.res : /\b(4k|uhd|2160p?)\b/i.test(n) ? '4K' : /\b(fhd|1080[pi]?)\b/i.test(n) ? 'FHD' : /\b(hd|720p?)\b/i.test(n) ? 'HD' : /\bsd\b/i.test(n) ? 'SD' : '';
            if (res !== opts.quality) return false;
        }
        if (opts.sound) {
            const a = t ? t.sound : n;
            if (opts.sound === 'dolby' ? !/dolby|atmos|truehd/i.test(a) : !/\b[57]\.1\b/.test(a)) return false;
        }
        return true;
    }
    function logoOnly() { railKey = ''; clear(rail); const lg = h('div', 'logo'); lg.innerHTML = '<img src="largeIcon-red.png" alt="HT IPTV">'; rail.appendChild(lg); }
    function open(view, arg, keepStack) {
        multiStop(); stopPreview(); closeMenu(); moving = null; if (window.HTPair && view !== 'login') window.HTPair.stop();   // sign-in from a phone
        const bare = view === 'login' || !lists.length;                    // nothing to search or filter before the first playlist
        top.classList.toggle('hidden', bare); filterBtns.forEach((b) => b.classList.toggle('hidden', bare));
        if (here && keepStack) stack.push(leave());                       // with what was typed, before the field is emptied
        if (view !== 'search') top.value = '';
        here = { view: view, arg: arg };
        if (RAIL.some((r) => r[0] === view)) railKey = view;
        drawRail(); if (!lists.length) logoOnly();
        clear(main); main.className = view === 'login' ? 'loginmain' : '';
        const fn = VIEWS[view];
        // an M3U playlist is read once, before the first screen that needs it
        let wait = null;
        if (isM3u() && !m3u && !/^(login|lists|news|settings)$/.test(view)) { const m = h('div', 'msg', 'Loading the playlist...'); main.appendChild(m); wait = api({}).then(() => { if (here && here.view === view) clear(main); }); }
        const at = here;
        return Promise.resolve(wait).then(() => (here === at ? fn(arg) : null)).then(() => { if (!cur || !document.body.contains(cur) || !cur.offsetParent) firstFocus(); }).catch((e) => { if (here === at) fail(e); });
    }
    /* Back returns to the exact spot something was opened from. The screen left behind is kept whole (tiles, scroll
       positions, highlight). Screens whose content may have changed meanwhile are drawn again and the spot is found again. */
    function spot(el) {
        if (!el || !main.contains(el)) return null;
        const sh = el.closest('.shelf'), t = sh && sh.querySelector('h2');
        return { shelf: t ? t.textContent : '', at: sh ? Array.prototype.indexOf.call(sh.querySelectorAll('.f'), el) : -1, fav: el.dataset.fav || '', text: el.textContent };
    }
    function findSpot(k) {
        if (!k) return null;
        const all = Array.prototype.slice.call(main.querySelectorAll('.f'));
        const sh = Array.prototype.filter.call(main.querySelectorAll('.shelf'), (x) => k.shelf && x.querySelector('h2') && x.querySelector('h2').textContent === k.shelf)[0];
        const inShelf = sh ? Array.prototype.slice.call(sh.querySelectorAll('.f')) : [];
        const same = (e) => (k.fav ? e.dataset.fav === k.fav : e.textContent === k.text);
        return inShelf.filter(same)[0] || inShelf[Math.min(k.at, inShelf.length - 1)] || all.filter(same)[0] || null;
    }
    function leave() {
        const from = cur && main.contains(cur) ? cur : lastIn;
        const scroll = Array.prototype.filter.call(main.querySelectorAll('*'), (e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft]);
        return { here: here, rail: railKey, from: from, key: spot(from), q: here && here.view === 'search' ? top.value : '', run: searchRun, cls: main.className, scroll: scroll, nodes: Array.prototype.slice.call(main.childNodes) };
    }
    function redraw(k) {
        return open(here.view, here.arg).then(() => { const e = findSpot(k); if (e) setFocus(e); });
    }
    function back() {
        if (multi && multi.full !== null) { tileUnfull(); return true; }
        /* at the top of a section: first to that section in the menu, the page stays as it is. Once more: Favourites, also in the menu */
        const mine = rail.querySelector('.rb.on');
        if (!stack.length && here && here.view !== home() && mine && cur && !rail.contains(cur)) { setFocus(mine); return true; }
        multiStop();
        if (stack.length) {
            const p = stack.pop(), left = here && here.view;
            if (p.here.view === 'favs' || p.here.view === 'multi' || left === 'custom' || left === 'langs') { here = p.here; redraw(p.key); return true; }
            here = p.here; searchRun = p.run; if (railKey !== p.rail) { railKey = p.rail; drawRail(); }
            clear(main); main.className = p.cls; p.nodes.forEach((n) => main.appendChild(n));
            const bare = here.view === 'login' || !lists.length;
            top.classList.toggle('hidden', bare); filterBtns.forEach((b) => b.classList.toggle('hidden', bare)); top.value = p.q;
            if (!lists.length) logoOnly();
            p.scroll.forEach((x) => { x[0].scrollTop = x[1]; x[0].scrollLeft = x[2]; });
            main.querySelectorAll('.focus').forEach((e) => e.classList.remove('focus'));
            main.querySelectorAll('[data-fav]').forEach((e) => { const i = e.dataset.fav.indexOf(':'); paintHearts(e.dataset.fav.slice(0, i), e.dataset.fav.slice(i + 1)); });
            main.querySelectorAll('.card.po').forEach(drawVodTags);
            if (p.from && main.contains(p.from)) setFocus(p.from); else firstFocus();
            const sv = main.querySelector('.shelves'); if (sv && sv._cont) sv._cont();                 // something may have been watched meanwhile
            return true;
        }
        if (here && here.view !== home()) { open(home()).then(() => { const b = rail.querySelector('.rb.on'); if (b && here && here.view === home()) setFocus(b); }); return true; }
        return false;
    }
    function fail(e) {
        if (e && e.auth) { toast(e.message); open('lists'); return; }
        const m = h('div', 'msg', (e && e.message) || 'Something went wrong'); clear(main).appendChild(m);
        const b = onClick(h('div', 'btn', 'Try again'), () => open(here.view, here.arg)); main.appendChild(b); setFocus(b);
    }

    /* movies or series are asked from the provider again (they are otherwise kept until the app is closed) */
    function refreshList(kind) {
        const mine = kind === 'movie' ? (k) => k[0] === 'v' || k === 'VA' : (k) => k[0] === 's' || k === 'SA';
        if (isM3u()) { m3u = null; for (const k in cache) delete cache[k]; } else Object.keys(cache).filter(mine).forEach((k) => delete cache[k]);
        toast('Getting the latest from your provider...');
        open(here.view, here.arg).then(() => { const b = main.querySelector('.refresh'); if (b) setFocus(b); });
    }
    function pageHead(title, kind) {
        const hd = h('div', 'phead'); hd.appendChild(h('h1', '', title));
        // one row at the top: search, Quality, Sound, Refresh (movies and series), Customise
        if (kind === 'rec') {                                                   // nothing to customise here, only pick again
            hd.classList.add('nor'); hd.appendChild(onClick(h('div', 'btn alt top cus', 'Refresh'), () => { S.del(own('rec')); delete cache.VA; delete cache.SA; open('rec'); }));
            main.appendChild(hd); return;
        }
        if (kind !== 'live') hd.appendChild(onClick(h('div', 'btn alt top refresh', 'Refresh'), () => refreshList(kind)));
        else hd.classList.add('nor');
        hd.appendChild(onClick(h('div', 'btn alt top cus', 'Customise'), () => open('custom', { kind: kind }, true)));
        main.appendChild(hd);
    }
    /* a channel tile's yellow tags: what the stream turned out to be when it was last watched */
    function drawTags(card, id) {
        const t = seen[id];
        const box = card.querySelector('.tags'); if (!box) return;
        box.querySelectorAll('.tg').forEach((n) => n.remove());
        if (t) [t.res, t.sound, t.hdr, t.multi].forEach((x) => { if (x) box.appendChild(h('span', 'tg', x)); });
    }
    /* the line under the preview: the channel's tags, and the size of the picture that is playing there */
    let pvSize = null;
    function sideTags(el, id) {
        clear(el); const t = seen[id];
        if (t) [t.res, t.sound, t.hdr, t.multi].forEach((x) => { if (x) el.appendChild(h('span', '', x)); });
        if (pvSize && pvSize.id === id && pvId === id) el.appendChild(h('b', '', pvSize.w + ' \u00d7 ' + pvSize.h));
        if (pvLost && pvId === id) el.appendChild(h('span', 'warn', pvLost));
    }
    /* the preview knows the picture's size too: the tag is there without having watched full screen */
    function previewSize(id, w, ht) {
        const res = resOfSize(w, ht), old = seen[id], side = main.querySelector('.favside .pvtags');
        if (!res) return;
        if (!pvSize || pvSize.id !== id || pvSize.w !== w || pvSize.h !== ht) { pvSize = { id: id, w: w, h: ht }; if (side) sideTags(side, id); }
        if (old && old.res === res) return;
        seen[id] = Object.assign({ sound: '', hdr: '' }, old, { res: res }); S.set(own('seen'), seen);
        document.querySelectorAll('[data-fav="ch:' + id + '"]').forEach((c) => drawTags(c, id));
        if (side) sideTags(side, id);
    }
    /* notes what is playing: size from the player, sound and HDR from the stream (stereo and SDR get no tag) */
    function noteSeen() {
        if (P && P.type === 'file' && P.mk && vid.currentTime > 0 && vid.videoWidth && !vid.paused) {      // a film or episode: its picture as played
            const series = P.mk.kind === 'episode', sid = series ? P.mk.seriesId : P.mk.id;
            if (sid != null) keepVodTags(series ? 'series' : 'movie', sid, { res: resOfSize(vid.videoWidth, vid.videoHeight), multi: audioTracks().length > 1 ? 'MULTI AUDIO' : '' });
            return;
        }
        if (!P || P.type !== 'live' || !(vid.currentTime > 0) || !vid.videoWidth || vid.paused) return;
        const w = vid.videoWidth, ht = vid.videoHeight, id = P.id, info = streamInfo(), enc = encodingText();
        if (P.relay) relayCall('stats', {}, (r) => { if (r && r.returnValue && P && P.id === id) relayStats = r; });
        const t = { res: w >= 3200 || ht >= 1800 ? '4K' : w >= 1800 || ht >= 1000 ? 'FHD' : w >= 1200 || ht >= 700 ? 'HD' : 'SD' };
        const a = enc + ' ' + (info.audioFrom === 'title' ? '' : info.audio);
        const kind = /atmos/i.test(a) ? 'ATMOS' : /truehd/i.test(a) ? 'TRUEHD' : /digital plus|e-?ac-?3|ec-3/i.test(a) ? 'DOLBY+' : /dolby digital|ac-?3/i.test(a) ? 'DOLBY' : /\bDTS\b/i.test(a) ? 'DTS' : '';
        const sp = /7\.1|\b8 ch/.test(a) ? '7.1' : /5\.1|\b6 ch/.test(a) ? '5.1' : '';
        t.sound = [kind, sp].filter(Boolean).join(' ');
        t.hdr = /dolby vision/i.test(info.range) ? 'DV' : /hdr|hlg/i.test(info.range) && !/^SDR/.test(info.range) ? (/hlg/i.test(info.range) ? 'HLG' : 'HDR') : '';
        const old = seen[id];
        if (old && !t.hdr && P.relay && !(relayStats && relayStats.encoding)) t.hdr = old.hdr;       // not read yet
        // the sound is read a moment after the picture: until then what was known stays
        if (old && (!enc || /reading|not known/.test(enc))) { t.sound = t.sound || old.sound; }
        const tracks = audioTracks().length;
        t.multi = tracks ? (tracks > 1 ? 'MULTI AUDIO' : '') : (old && old.multi) || '';
        if (old && old.res === t.res && old.sound === t.sound && old.hdr === t.hdr && (old.multi || '') === t.multi) return;
        seen[id] = t; S.set(own('seen'), seen);
        document.querySelectorAll('[data-fav="ch:' + id + '"]').forEach((c) => drawTags(c, id));
    }
    /* films and series: the tags kept from watching or from the title's page, else what the name says */
    const vodKey = (kind, id) => (kind === 'movie' ? 'm:' : 's:') + id;
    const resOfSize = (w, ht) => (!w && !ht ? '' : w >= 3200 || ht >= 1800 ? '4K' : w >= 1800 || ht >= 1000 ? 'FHD' : w >= 1200 || ht >= 700 ? 'HD' : 'SD');
    function soundOf(a) {
        const kind = /atmos/i.test(a) ? 'ATMOS' : /truehd/i.test(a) ? 'TRUEHD' : /digital plus|\bddp\b|\bdd\+|e-?ac-?3|ec-3/i.test(a) ? 'DOLBY+' : /dolby|\bac-?3/i.test(a) ? 'DOLBY' : /\bDTS\b/i.test(a) ? 'DTS' : '';
        const sp = /7\.1|\b8 ch/.test(a) ? '7.1' : /5\.1|\b6 ch/.test(a) ? '5.1' : '';
        return [kind, sp].filter(Boolean).join(' ');
    }
    function nameTags(n) {
        n = String(n || '');
        return { res: /\b(4k|uhd|2160p?)\b/i.test(n) ? '4K' : /\b(fhd|1080[pi]?)\b/i.test(n) ? 'FHD' : /\b(hd|720p?)\b/i.test(n) ? 'HD' : /\bsd\b/i.test(n) ? 'SD' : '',
            sound: soundOf(n), hdr: /\b(dv|dovi|dolby[ ._-]?vision)\b/i.test(n) ? 'DV' : /\bhdr/i.test(n) ? 'HDR' : /\bhlg\b/i.test(n) ? 'HLG' : '' };
    }
    function drawVodTags(card) {
        const box = card.querySelector('.tags'), tt = card.querySelector('.tt'); if (!box || !card.dataset.fav) return;
        const i = card.dataset.fav.indexOf(':'), t = seen[vodKey(card.dataset.fav.slice(0, i), card.dataset.fav.slice(i + 1))] || {}, n = nameTags(tt && tt.textContent);
        box.textContent = '';
        ['res', 'sound', 'hdr', 'multi'].forEach((k) => { const x = t[k] || n[k]; if (x) box.appendChild(h('span', 'tg', x)); });
    }
    function keepVodTags(kind, id, t) {
        const key = vodKey(kind, id), old = seen[key] || {};
        const now = { res: t.res || old.res || '', sound: t.sound || old.sound || '', hdr: t.hdr || old.hdr || '', multi: t.multi || old.multi || '' };
        if (!(now.res || now.sound || now.hdr || now.multi) || (now.res === old.res && now.sound === old.sound && now.hdr === old.hdr && now.multi === (old.multi || ''))) return;
        seen[key] = now; S.set(own('seen'), seen);
        document.querySelectorAll('.card.po[data-fav="' + kind + ':' + id + '"]').forEach(drawVodTags);
    }
    /* what the provider says about a file (its title's page) */
    function learnVod(kind, id, v, a) {
        v = v || {}; a = a || {};
        keepVodTags(kind, id, { res: resOfSize(Number(v.width) || 0, Number(v.height) || 0),
            sound: a.codec_name ? soundOf([a.codec_name, a.profile, a.channels ? a.channels + ' ch' : ''].join(' ')) : '',
            hdr: v.color_transfer === 'smpte2084' ? 'HDR' : v.color_transfer === 'arib-std-b67' ? 'HLG' : '' });
    }
    /* a channel without a logo of its own gets one from the public iptv-org list (logos.js), found by its name */
    let logoWaiting = null;
    function withLogos(fn) {
        if (window.HT_LOGOS) { fn(); return; }
        if (logoWaiting) { logoWaiting.push(fn); return; }
        logoWaiting = [fn];
        const s = document.createElement('script');
        s.src = 'logos.js';
        s.onload = () => { const all = logoWaiting; logoWaiting = null; all.forEach((f) => f()); };
        s.onerror = () => { logoWaiting = null; s.remove(); };
        document.head.appendChild(s);
    }
    /* The playlist's names carry a country and quality words around the channel's own ("UK FHD CNBC"). The whole name is
       tried first, then without those, then without a trailing region word */
    const LOGO_CC = /^(UK|GB|US|USA|NL|IN|DE|GER|FR|BE|IT|ES|PT|PL|TR|AR|CA|AU|IE|CH|AT|SE|NO|DK|FI|PK|NED)$/;
    function findLogo(name) {
        const t = window.HT_LOGOS, hit = (k) => (k.length > 1 && Object.prototype.hasOwnProperty.call(t, k) ? t[k] : '');
        const key = (x) => x.toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9+]/g, '');
        let s = String(name || '').normalize('NFKD').trim(), cc = '';
        const whole = hit(key(s)); if (whole) return whole;
        const code = (x) => { const c = x.toLowerCase(); return { gb: 'uk', usa: 'us', ned: 'nl', ger: 'de' }[c] || c; };
        // what stands before a bar or colon is the playlist's own marking ("CH|", "PL-M|", "C+FR|", "[FR]", "CRIC ||")
        s = s.replace(/^[^A-Za-z0-9]+/, '');
        for (let p; (p = s.match(/^([^\s|:┃│‖▎\[\]]{1,7})\s*[\]|:┃│‖▎]+\s*(?=\S)/)); s = s.slice(p[0].length).replace(/^[^A-Za-z0-9]+/, '')) {
            const c = p[1].split(/[^A-Za-z]+/).filter((w) => LOGO_CC.test(w.toUpperCase())).pop();
            if (c) cc = code(c);
        }
        s = s.replace(/[\[(][^\])]*[\])]/g, ' ').replace(/\b(U?HD|FHD|SD|HQ|LQ|4K|8K|HEVC|H\.?26[45]|RAW|HDR|[2356]0 ?FPS|1080[PI]?|720P?|2160P?|BACKUP|VIP)\b/gi, ' ').replace(/([a-z])(4K|UHD)\b/gi, '$1').replace(/^[^A-Za-z0-9]+/, '').trim();
        const m = s.match(/^([A-Za-z]{2,3})(\s*[\-)]+\s*|\s+)(?=\S)/);
        if (m && (m[1] === m[1].toUpperCase() || s === s.toLowerCase()) && (LOGO_CC.test(m[1].toUpperCase()) || m[2].trim())) { cc = code(m[1]); s = s.slice(m[0].length).replace(/^[^A-Za-z0-9]+/, ''); }
        const find = (k) => (k.length > 1 && ((cc && hit(cc + ':' + k)) || hit(k))) || '';
        const look = (w) => { const k = key(w.join(' ')); return find(k) || (/tv$/.test(k) ? find(k.slice(0, -2)) : k && find(k + 'tv')); };
        const words = s.split(/\s+/).filter(Boolean);
        for (;;) {
            const u = look(words) || look(words.filter((w) => !/^live$/i.test(w)));
            if (u) return u;
            // then the family's picture: "Sky Sports F1" takes "Sky Sports", never fewer than two words
            if (words.length < 2 || (words.length === 2 && !/^(europe|asia|international|intl|london|east|west|uk|usa|us|tv|channel|live|\+1)$/i.test(words[1]))) return '';
            words.pop();
        }
    }
    /* Channel pictures are downloaded once, made small and kept on the TV, so a later start shows them without the internet.
       LG: the on-TV service downloads them (imgur refuses the TV's browser). Google TV: the page may download them itself.
       Whatever goes wrong, the picture is shown straight from its address as before. */
    const PIC_W = 320, PIC_H = 208, PIC_DAYS = 30, PIC_MAX = 4000;
    const fetched = new Map(), fetchQueue = [];
    let fetching = 0, picDb = null;
    const canKeep = () => !!(window.PalmServiceBridge || window.HTAndroid);
    /* a smaller copy of the same picture where the site offers one */
    function smallUrl(u) {
        let m = u.match(/^https?:\/\/i\.imgur\.com\/([A-Za-z0-9]{7})\.(png|jpe?g)$/);
        if (m) return 'https://i.imgur.com/' + m[1] + 'm.' + m[2];
        m = u.match(/^(https?:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z-]+\/thumb\/.+\/)(\d+)px-([^\/]+)$/);
        if (m) return Number(m[2]) > 250 ? m[1] + '250px-' + m[3] : u;
        m = u.match(/^(https?:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z-]+)\/([0-9a-f]\/[0-9a-f]{2})\/([^\/?]+\.(png|jpe?g|svg))$/i);
        if (m) return m[1] + '/thumb/' + m[2] + '/' + m[3] + '/250px-' + m[3] + (/svg/i.test(m[4]) ? '.png' : '');
        return u;
    }
    function picStore() {
        if (picDb) return picDb;
        picDb = new Promise((done) => {
            setTimeout(() => done(null), 1500);
            try {
                const q = indexedDB.open('ht-pictures', 1);
                q.onupgradeneeded = () => q.result.createObjectStore('p');
                q.onerror = () => done(null);
                q.onsuccess = () => {
                    const db = q.result, n = db.transaction('p').objectStore('p').count();
                    n.onsuccess = () => { if (n.result > PIC_MAX) db.transaction('p', 'readwrite').objectStore('p').clear(); done(db); };
                    n.onerror = () => done(db);
                };
            } catch (e) { done(null); }
        });
        return picDb;
    }
    const kept = (url) => picStore().then((db) => new Promise((done) => {
        if (!db) { done(null); return; }
        try { const q = db.transaction('p').objectStore('p').get(url); q.onsuccess = () => done(q.result || null); q.onerror = () => done(null); } catch (e) { done(null); }
    }));
    const keep = (url, d) => picStore().then((db) => { if (db) try { db.transaction('p', 'readwrite').objectStore('p').put({ d: d, t: Date.now() }, url); } catch (e) { /* full: it is downloaded again */ } });
    function forgetPictures() { fetched.clear(); picStore().then((db) => { if (db) try { db.transaction('p', 'readwrite').objectStore('p').clear(); } catch (e) { /* gone */ } }); }
    function download(url) {
        if (window.PalmServiceBridge) return new Promise((done) => relayCall('img', { url }, (r) => done((r && r.returnValue && r.data) || '')));
        const c = ctl(6000);
        return fetch(url, { signal: c.signal }).then((r) => (r.ok ? r.blob() : null)).then((b) => (b && /^image\//.test(b.type) && b.size <= 600000 ? new Promise((done) => {
            const f = new FileReader(); f.onload = () => done(String(f.result)); f.onerror = () => done(''); f.readAsDataURL(b);
        }) : '')).catch(() => '').then((d) => { c.done(); return d; });
    }
    /* no bigger than it is ever shown */
    function shrink(data) {
        return new Promise((done) => {
            const im = new Image();
            im.onerror = () => done('');
            im.onload = () => {
                const f = Math.min(PIC_W / (im.naturalWidth || 1), PIC_H / (im.naturalHeight || 1));
                if (!im.naturalWidth || f >= 1) { done(data); return; }
                try {
                    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.naturalWidth * f)); c.height = Math.max(1, Math.round(im.naturalHeight * f));
                    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
                    done(c.toDataURL('image/webp', 0.9));
                } catch (e) { done(data); }
            };
            im.src = data;
        });
    }
    function nextPicture() {
        if (fetching >= 3 || !fetchQueue.length) return;
        const job = fetchQueue.shift(); fetching++;
        const small = smallUrl(job.url);
        download(small).then((d) => (!d && small !== job.url ? download(job.url) : d)).then((d) => (d ? shrink(d) : '')).then((d) => {
            fetching--; job.done(d); nextPicture();
        });
        nextPicture();
    }
    /* the picture as a data address, or '' */
    function picture(url) {
        const had = fetched.get(url);
        if (had !== undefined) return Promise.resolve(had);
        const p = kept(url).then((old) => {
            if (old && Date.now() - old.t < PIC_DAYS * 864e5) return old.d;
            return new Promise((done) => { fetchQueue.push({ url: url, done: done }); nextPicture(); }).then((d) => { if (d) keep(url, d); return d || (old && old.d) || ''; });
        }).then((d) => { if (d) fetched.set(url, d); else fetched.delete(url); return d; });
        fetched.set(url, p);
        return p;
    }
    /* only pictures on or near the screen are asked for */
    const waitingPics = new Map();
    const picWatch = window.IntersectionObserver ? new IntersectionObserver((seenNow) => seenNow.forEach((e) => {
        const go = e.isIntersecting && waitingPics.get(e.target);
        if (go) { picWatch.unobserve(e.target); waitingPics.delete(e.target); go.forEach((f) => f()); }
    }), { rootMargin: '300px' }) : null;
    function whenNear(el, f) {
        if (!picWatch) { f(); return; }
        if (waitingPics.size > 300) waitingPics.forEach((v, k) => { if (!k.isConnected) { picWatch.unobserve(k); waitingPics.delete(k); } });
        const had = waitingPics.get(el);
        if (had) { had.push(f); return; }
        waitingPics.set(el, [f]); picWatch.observe(el);
    }
    function channelLogo(lg, ini, icon, name) {
        const show = (src, failed) => {
            const im = h('img'); im.loading = 'lazy'; im.decoding = 'async'; im.src = src;
            im.onload = () => ini.remove(); im.onerror = () => { im.remove(); if (failed) failed(); };
            lg.appendChild(im);
        };
        const add = (src, failed) => {
            if (!canKeep() || !/^https?:\/\//i.test(src)) { show(src, failed); return; }
            const go = () => picture(src).then((data) => {
                if (data) show(data, failed);
                else if (window.PalmServiceBridge && /^https?:\/\/i\.imgur\.com\//.test(src)) { if (failed) failed(); } else show(src, failed);
            });
            if (fetched.has(src)) go(); else whenNear(lg, go);
        };
        const look = () => withLogos(() => { const u = findLogo(name); if (u && u !== icon) add(u); });
        if (icon) add(icon, look); else look();
    }
    function chCard(item, list, idx) {
        const c = onClick(h('div', 'card ch'), () => playLive(list, idx));
        const lg = h('div', 'lg');
        const ini = h('span', 'ini', (item.name.replace(/^[^A-Za-z0-9]*[A-Z]{2,3}\s*[:|\-]\s*/, '').charAt(0) || '?').toUpperCase()); lg.appendChild(ini);
        channelLogo(lg, ini, item.icon, item.name);
        c.appendChild(lg); c.appendChild(h('div', 'nm', item.name)); const tags = h('div', 'tags'); tags.appendChild(h('span', 'live', 'LIVE')); c.appendChild(tags); drawTags(c, item.id);
        const hh = h('div', 'heart' + (heartOn('ch', item.id) ? ' on' : ''), heartOn('ch', item.id) ? '♥' : '♡'); c.appendChild(hh); c.dataset.fav = 'ch:' + item.id;
        if (dead[item.id]) c.classList.add('dead');
        c._fav = () => { toggleFav('ch', { id: item.id, name: item.name, icon: item.icon }); };
        hh.addEventListener('click', (e) => { e.stopPropagation(); c._fav(); });
        return c;
    }
    /* a playlist that sends no pictures borrows them, by title, from another one */
    const posterKey = (n) => clean(n).toLowerCase();
    const lentPosters = (kind) => cached('bp:' + (acc ? acc.id : '') + kind, async () => {
        const m = {};
        for (const l of lists.filter((x) => !inUse(x) && x.type !== 'm3u')) {
            try {
                arr(await apiFor(l, { action: kind === 'series' ? 'get_series' : 'get_vod_streams' }, 180000)).forEach((v) => {
                    const p = v && (kind === 'series' ? v.cover : v.stream_icon), k = v && posterKey(v.name);
                    if (/^https?:/i.test(p || '') && !m[k]) m[k] = p;
                });
            } catch (e) { /* that one has none to lend today */ }
        }
        return m;
    });
    function poCard(item) {
        const c = onClick(h('div', 'card po'), () => openTitle(item));
        const im = h('div', 'im'), paint = (u) => { im.style.backgroundImage = 'url("' + u.replace(/"/g, '%22') + '")'; };
        if (item.poster) paint(item.poster);
        else if ((lists || []).length > 1 && (item.kind === 'movie' || item.kind === 'series'))
            lentPosters(item.kind).then((m) => { const u = m[posterKey(item.name)]; if (u) { item.poster = u; paint(u); } });
        c.appendChild(im);
        const hh = h('div', 'heart' + (heartOn(item.kind, item.id) ? ' on' : ''), heartOn(item.kind, item.id) ? '♥' : '♡'); im.appendChild(hh); c.dataset.fav = item.kind + ':' + item.id;
        hh.addEventListener('click', (e) => { e.stopPropagation(); c._fav(); });
        c.appendChild(h('div', 'tt', item.name)); c.appendChild(h('div', 'ye', item.year || ' '));
        im.appendChild(h('div', 'tags')); drawVodTags(c);
        c._fav = () => { toggleFav(item.kind, { id: item.id, name: item.name, poster: item.poster, year: item.year, ext: item.ext, kind: item.kind }); };
        return c;
    }
    function openTitle(item) { open(item.kind === 'series' ? 'series-detail' : 'film-detail', item, true); }

    /* movies and series: the highlighted title's description on the right (its poster is raised in the list itself) */
    const titleInfo = {};
    function sidePanel() {
        const box = h('div', 'vside'), name = h('h2', ''), bits = h('div', 'vbits'), plot = h('p', '');
        [name, bits, plot].forEach((e) => box.appendChild(e)); main.appendChild(box);
        let timer = null, want = '';
        return (x) => {
            const key = own(x.kind + ':' + x.id); want = key; clearTimeout(timer);
            name.textContent = x.name;
            const fill = (i) => {
                bits.textContent = [x.year || yearOf(i.releasedate || i.releaseDate), i.genre, i.rating && Number(i.rating) ? '\u2605 ' + Number(i.rating).toFixed(1) : '', i.duration || (Number(i.episode_run_time) ? Number(i.episode_run_time) + ' min per episode' : '')].filter(Boolean).join('   \u00b7   ');
                plot.textContent = String(i.plot || i.description || '');
            };
            if (titleInfo[key]) { fill(titleInfo[key]); return; }
            fill({});
            timer = setTimeout(async () => {                                    // only once the highlight rests on a title
                try {
                    const j = await api(x.kind === 'series' ? { action: 'get_series_info', series_id: String(x.id) } : { action: 'get_vod_info', vod_id: String(x.id) });
                    titleInfo[key] = (j && j.info) || {}; if (want === key) fill(titleInfo[key]);
                } catch (e) { /* the description stays empty */ }
            }, 450);
        };
    }

    /* ---------- recommended: picked on this TV from what was watched and saved, nothing is sent anywhere else ---------- */
    function noteWatched(mk) {
        if (!mk) return;
        const kind = mk.kind === 'movie' ? 'movie' : 'series', id = kind === 'series' ? (mk.seriesId || mk.id) : mk.id;
        const name = kind === 'series' ? String(mk.name).replace(/ - S\d+E.*$/, '') : mk.name;
        const l = S.get(own('history'), []).filter((x) => !(x.kind === kind && String(x.id) === String(id)));
        l.unshift({ kind: kind, id: id, name: name, at: Date.now() }); S.set(own('history'), l.slice(0, 100));
    }
    /* Continue watching: the first row of Movies and of Series. In Customise it moves and hides like any category. */
    const CONT = '_cont';
    const STARTED = 10;                                              // seconds watched before a title counts as started
    const unfinished = (kind) => Object.keys(resume).map((k) => resume[k]).filter((r) => r.item && r.item.kind === (kind === 'movie' ? 'movie' : 'episode') && !adultItem(r.item) && r.pos > STARTED && r.dur && r.pos < r.dur * 0.95).sort((x, y) => y.at - x.at).slice(0, 12);
    function withCont(kind, cats, all) {
        const cp = catPref[kind] || { order: [], hidden: {} }, l = cats.slice(), at = (cp.order || []).indexOf(CONT);
        if (!all && cp.hidden[CONT]) return l;
        const before = at < 0 ? 0 : l.filter((c) => { const i = cp.order.indexOf(c.id); return i >= 0 && i < at; }).length;
        l.splice(before, 0, { id: CONT, name: 'Continue watching' });
        return l;
    }
    /* the same film often appears several times (languages, qualities): one title, one suggestion */
    const baseName = (n) => String(n || '').toLowerCase().replace(/^\s*[a-z]{2,3}\s*[|:-]\s*/, '').replace(/[([].*$/, '').replace(/\b(4k|uhd|fhd|hd)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim() || String(n || '').toLowerCase();
    function seeds(kind) {
        const out = [], had = {};
        const add = (x) => { const k = String(x.id); if (!had[k] && x.id !== undefined) { had[k] = 1; out.push({ kind: kind, id: x.id, name: x.name }); } };
        S.get(own('history'), []).filter((x) => x.kind === kind && !adultItem(x)).forEach(add);
        Object.keys(resume).map((k) => resume[k]).filter((r) => r.item && !adultItem(r.item)).sort((a, b) => b.at - a.at).forEach((r) => {
            const m = r.item;
            if (kind === 'movie' && m.kind === 'movie') add(m);
            if (kind === 'series' && m.kind === 'episode' && m.seriesId) add({ id: m.seriesId, name: String(m.name).replace(/ - S\d+E.*$/, '') });
        });
        favs[kind].forEach(add);
        return out;
    }
    const words = (v) => String(v || '').toLowerCase().split(/[,\/|&]+/).map((x) => x.trim()).filter(Boolean);
    async function infoOf(x) {
        const key = own(x.kind + ':' + x.id);
        if (!titleInfo[key]) {
            try { const j = await api(x.kind === 'series' ? { action: 'get_series_info', series_id: String(x.id) } : { action: 'get_vod_info', vod_id: String(x.id) }); titleInfo[key] = (j && j.info) || {}; }
            catch (e) { if (e.auth) throw e; return {}; }
        }
        return titleInfo[key];
    }
    async function recommend(kind, taste) {
        const mine = seeds(kind), all = await (kind === 'movie' ? allFilms() : allSeries());
        const cats = shapeCats(kind, await (kind === 'movie' ? filmCats() : seriesCats())), shown = {}; cats.forEach((c) => { shown[c.id] = 1; });
        const byId = {}; all.forEach((x) => { byId[String(x.id)] = x; });
        const seenName = {}, catWeight = {}, catFrom = {};
        mine.forEach((s, i) => { seenName[baseName(s.name)] = 1; const x = byId[String(s.id)]; if (x) { seenName[baseName(x.name)] = 1; catWeight[x.cat] = (catWeight[x.cat] || 0) + (i < 6 ? 2 : 1); if (!catFrom[x.cat]) catFrom[x.cat] = s.name; } });
        const first = (x) => (catWeight[x.cat] || 0) * 10 + (x.rating || 0) + (Number(x.year) || 2000) / 10 - 200;
        const pool = [], had = {};
        all.filter((x) => shown[x.cat]).sort((a, b) => first(b) - first(a)).some((x) => {
            const n = baseName(x.name); if (!seenName[n] && !had[n]) { had[n] = 1; pool.push(x); } return pool.length >= 24;
        });
        const scored = [];
        for (let i = 0; i < pool.length; i += 4) {                             // four at a time: easy on the provider
            await Promise.all(pool.slice(i, i + 4).map(async (x) => {
                const f = await infoOf(x); let score = first(x) / 4, why = '';
                taste.forEach((t) => {
                    let p = 0;
                    p += words(f.genre).filter((g) => t.genre.indexOf(g) >= 0).length * 3;
                    p += words(f.director).filter((g) => t.director.indexOf(g) >= 0).length * 6;
                    p += Math.min(3, words(f.cast || f.actors).filter((g) => t.cast.indexOf(g) >= 0).length) * 4;
                    score += p; if (p && (!why || p > why.p)) why = { p: p, name: t.name };
                });
                scored.push({ x: x, score: score, why: why ? why.name : catFrom[x.cat] || '' });
            }));
        }
        return scored.sort((a, b) => b.score - a.score).slice(0, 5).map((s) => Object.assign({}, s.x, { why: s.why }));
    }

    /* chunked grid: draws more cards as the focus nears the end */
    function bigGrid(items, mk, cols, host, from) {                    // from: number of the item to open at
        const g = h('div', 'grid'); g.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
        const wrap = h('div', 'gridwrap'); wrap.appendChild(g); host.appendChild(wrap);
        let n = 0; const CH = cols * 6;
        function more() { const to = Math.min(items.length, n + CH); for (; n < to; n++) { const c = mk(items[n], n); const also = c._onfocus; c._onfocus = () => { if (also) also(); if (n < items.length && g.children.length - Array.prototype.indexOf.call(g.children, c) < cols * 2) more(); }; g.appendChild(c); } }
        more();
        if (from > 0) {
            while (n < items.length && n <= from + cols * 2) more();
            const c = g.children[from]; if (c) { setFocus(c); wrap.scrollTop += (c.getBoundingClientRect().top - wrap.getBoundingClientRect().top) / edge() - 40; }
        }
        if (!items.length) host.appendChild(h('div', 'msg', 'Nothing here.'));
    }

    /* ---------- Help: a topic on the left, its picture (help/*.jpg, made with made-up channels) and a few lines on the right ---------- */
    /* read from the device, so another or newer one gives its own list */
    function deviceText() {
        let d = {}; try { d = JSON.parse(window.HTNative.device()); } catch (e) { /* not known */ }
        const v = d.pictures || [], a = d.sounds || [], names = (l) => l.map((x) => x[0]).join(', '), by = (w) => a.filter((x) => x[1] === w), out = [];
        if (!v.length && !a.length) return ['This device did not say what it can play. The app tries every channel and tells you when something is missing.'];
        out.push('This list comes from ' + (d.model || 'the device') + ' itself. A more capable device plays more, without changing anything.');
        const can = v.filter((x) => x[1]), not = v.filter((x) => !x[1]);
        if (can.length) out.push('Picture, up to (pictures a second): ' + can.map((x) => x[0] + ' ' + x[1]).join(', ') + '.');
        if (not.length) out.push('No picture from: ' + names(not) + '.');
        if (by('yes').length) out.push('Sound: ' + names(by('yes')) + '.');
        if (by('hdmi').length) out.push('Sound played by your TV or sound bar: ' + names(by('hdmi')) + '.');
        if (by('no').length) out.push('No sound from: ' + names(by('no')) + '. If a channel has another sound track, the app plays that one.');
        return out;
    }
    function helpTopics() {
        const tv = !window.HTAndroid, hold = tv ? 'Hold OK (or press the red button)' : 'Hold OK';
        const list = [
            ['signin', 'Getting started', ['Sign in with your provider\u2019s details: Xtream login (server, user name, password) or an M3U link.',
                'Easier: scan the QR code with your phone (same Wi-Fi as the TV) and type there.',
                'Add more under Playlists. Each playlist keeps its own favourites and settings.']],
            ['favs', 'Favourites', ['The app opens here. Rest on a channel to see it playing top right, press OK for full screen.',
                'Channels are numbered down the columns. Movies and Series are on the tabs above; what you started is the first row of the Movies and Series pages.',
                'The clock is top right.']],
            ['live', 'Live TV and adding favourites', ['Pick a category along the top, then a channel.',
                hold + ' on a channel to add it to Favourites, and again to remove it. A heart shows it is saved.',
                'For a film or series, open it and choose Add to favourites.']],
            ['menu', 'Arranging favourites', [hold + ' on a favourite channel for Move, Rename and Remove.',
                'Move: the arrow buttons carry the channel to its new place, then press OK.',
                'Your order and names are kept when the app is updated.']],
            ['player', 'While watching', ['Left / Right: previous or next channel. In a film or series: 10 seconds back or forward.',
                'Down opens the buttons (favourite, picture size, stats' + (tv ? '' : ', smart buffer') + '), Up closes them. Back stops.',
                tv ? 'Info shows stream details; the red button adds a favourite.' : 'Choose Stats for stream details.']],
            ...(tv ? [] : [['', 'What this device can play', deviceText()]]),
            ['buffer', tv ? 'Live buffer' : 'Live buffer and Smart buffer', ['Live buffer (on by default) keeps a few seconds in hand and rejoins a dropped stream. Leave it on.',
                ...(tv ? [] : ['Smart buffer waits until 20 seconds are ready before the picture starts. Only for channels that keep stopping briefly; otherwise leave it off.']),
                'No buffer helps when a channel arrives too slowly from your provider: the app says so. Try another version of the channel, such as HD.']],
            ['movies', 'Movies and Series', ['Highlight a title to read about it on the right; OK opens it.',
                'Play, or Resume where you stopped. A series lists its seasons and episodes.',
                'Refresh (top) fetches newly added titles.']],
            ['rec', 'Recommended', ['Films and series like the ones you watched or saved, with the reason under each poster.',
                'It is worked out on this TV; nothing about you is sent anywhere.',
                'It stays empty until you have watched or saved something.']],
            ['search', 'Search and filters', ['Search at the top finds channels, films and series, grouped by category, hidden ones too.',
                'Quality (4K, FHD, HD, SD) and Sound narrow down the channels.',
                'A channel you have not watched yet is matched by its name.',
                STORE ? 'Adult channels, films and series are left out of this app.' : 'Settings can hide adult channels, films and series everywhere.']],
            ['multi', 'Multiview', ['Appears in the menu when you have two playlists: one picture for each.',
                'OK on a box chooses its channel; OK again offers full screen, change or remove. Sound follows the highlight.',
                tv ? 'On this TV it is not fully supported: the second picture works with many HD and SD channels, not all.' : 'Your provider must allow each playlist to play at the same time.']],
            ['custom', 'Hide and sort categories', ['Settings > Customise Live TV, Movies or Series: show, hide or move categories. Hide all, then switch on only what you want.',
                'Settings > Countries and languages hides a whole country at once.']],
            ['settings', 'Settings and more', ['Picture size, live quality, preview, stats and what to hide.',
                'Updates lists what changed. Exit, at the bottom of the menu, closes the app fully.',
                'HT IPTV is only a player: you are responsible for the streams you add.']]
        ];
        return list;
    }
    const VIEWS = {
        help() {
            main.appendChild(h('h1', '', 'Help'));
            const wrap = h('div', 'helpwrap'), list = h('div', 'hlist'), pane = h('div', 'hpane'); wrap.appendChild(list); wrap.appendChild(pane); main.appendChild(wrap);
            const img = h('img'), title = h('h2'), ul = h('ul'); pane.appendChild(img); pane.appendChild(title); pane.appendChild(ul);
            helpTopics().forEach((t) => {
                const b = onClick(h('div', 'htop', t[1]), () => { /* shown as soon as it is highlighted */ });
                b._onfocus = () => { Array.prototype.forEach.call(list.children, (x) => x.classList.toggle('on', x === b)); img.style.display = t[0] ? '' : 'none'; if (t[0]) img.src = 'help/' + t[0] + '.jpg'; title.textContent = t[1]; clear(ul); t[2].forEach((x) => ul.appendChild(h('li', '', x))); };
                list.appendChild(b);
            });
            setFocus(list.firstChild);
        },
        login(arg) {
            const edit = arg && arg.id ? lists.filter((l) => l.id === arg.id)[0] : null;
            const type = (arg && arg.type) || (edit && edit.type) || 'xc';
            main.appendChild(h('h1', '', edit ? 'Edit playlist' : lists.length ? 'Add a playlist' : 'Sign in'));
            main.appendChild(h('div', 'sub', 'Use OK on a field to type with the on-screen keyboard.'));
            const pills = h('div', 'pills'); main.appendChild(pills);
            [['xc', 'Xtream login'], ['m3u', 'M3U link']].forEach((t) => pills.appendChild(onClick(h('div', 'pill' + (t[0] === type ? ' on' : ''), t[1]), () => { here = null; open('login', { type: t[0], id: arg && arg.id }); })));
            const mk = (label, kind, val) => { const d = h('div', 'field'); d.appendChild(h('label', '', label)); const i = h('input'); i.type = kind; i.value = val || ''; i.classList.add('f'); i.autocomplete = 'off'; i.spellcheck = false; d.appendChild(i); main.appendChild(d); return i; };
            const n = mk('Name (optional)', 'text', edit ? edit.name : '');
            let a, u, p;
            if (type === 'xc') {
                a = mk('Server address (for example example.com:8080)', 'text', edit && edit.server);
                u = mk('User name', 'text', edit && edit.user);
                p = mk(edit && edit.type === 'xc' ? 'Password (leave empty to keep it)' : 'Password', 'password', '');
            } else a = mk(edit && edit.type === 'm3u' ? 'Playlist link (leave empty to keep it)' : 'Playlist link (http://...)', 'password', '');
            const err = h('div', 'err'); main.appendChild(err);
            let busy = false;
            const submit = async (fromPhone) => {
                if (busy) { if (fromPhone) window.HTPair.result('The TV is already signing in.'); return; } busy = true;
                err.textContent = type === 'm3u' ? 'Reading the playlist...' : 'Signing in...';
                try {
                    let l, data = null, note = '';
                    if (type === 'xc') {
                        l = Object.assign({ type: 'xc' }, await signIn(a.value, u.value, p.value || (edit && edit.password) || ''));
                    } else {
                        const link = a.value.trim() || (edit && edit.url) || '';
                        if (!/^https?:\/\//i.test(link)) throw new Error('Enter the link, starting with http:// or https://');
                        // a get.php link is an Xtream login in disguise: signing in that way is faster and has the TV guide
                        const x = /^(https?:\/\/[^?]+)\/get\.php\?(.*)$/i.exec(link), q = x ? new URLSearchParams(x[2]) : null;
                        if (q && q.get('username') && q.get('password')) {
                            try { l = Object.assign({ type: 'xc' }, await signIn(x[1], q.get('username'), q.get('password'))); note = 'Added as an Xtream login: faster, with the TV guide'; } catch (e) { l = null; }
                        }
                        if (!l) { data = await loadM3u(link); l = { type: 'm3u', url: link }; }
                    }
                    l.name = n.value.trim() || hostOf(l.server || l.url);
                    l.id = edit ? edit.id : (lists.length ? 'p' + Date.now().toString(36) : 'p0');
                    const at = edit ? lists.indexOf(edit) : -1;
                    if (at >= 0) lists[at] = l; else lists.push(l);
                    S.set('lists', lists);
                    if (fromPhone) window.HTPair.result('');
                    use(l, data); if (note) toast(note);
                } catch (e) { busy = false; err.textContent = e.message; if (fromPhone) window.HTPair.result(e.message); }
            };
            const go = onClick(h('div', 'btn', edit ? 'Save' : 'Sign in'), () => submit(false));
            main.appendChild(go);
            if (!lists.length) main.appendChild(onClick(h('div', 'btn alt', 'Help'), () => open('help', null, true)));
            if (window.HTPair) {
                const fill = (d) => {
                    n.value = d.name || n.value;
                    if (type === 'xc') { a.value = d.server || ''; u.value = d.user || ''; p.value = d.password || ''; } else a.value = d.link || '';
                    submit(true);
                };
                window.HTPair.show(main, (d) => {
                    const want = d.type === 'm3u' ? 'm3u' : 'xc';
                    if (want === type) fill(d); else { here = null; open('login', { type: want, id: arg && arg.id, phone: d }); }
                });
                if (arg && arg.phone) { const d = arg.phone; delete arg.phone; fill(d); }
            } main.appendChild(h('div', 'disclaimer', 'HT IPTV is only a player. It provides no channels, films or series. You are responsible for making sure the streams you add are legal for you to use.')); setFocus(n);
        },
        lists() {
            main.appendChild(h('h1', '', 'Playlists'));
            main.appendChild(h('div', 'sub', lists.length ? 'Each playlist keeps its own favourites, watch progress and hidden categories.' : 'Add your first playlist to start watching. Help shows how.'));
            const box = h('div', 'cust'); main.appendChild(box);
            let inUse = null;
            lists.forEach((l) => {
                const row = h('div', 'crow'), on = acc && l.id === acc.id;
                row.appendChild(h('span', 'cn', l.name));
                row.appendChild(h('span', 'lhost', hostOf(l.server || l.url)));
                row.appendChild(h('span', 'tbadge', l.type === 'm3u' ? 'M3U' : 'XC'));
                const sw = onClick(h('div', 'cb wide' + (on ? ' on' : ''), on ? 'In use' : 'Use'), () => (on ? open('live') : use(l)));
                row.appendChild(sw);
                row.appendChild(onClick(h('div', 'cb wide', 'Edit'), () => open('login', { id: l.id }, true)));
                let sure = false;
                const del = onClick(h('div', 'cb wide', 'Delete'), () => { if (!sure) { sure = true; del.textContent = 'Press again'; setTimeout(() => { sure = false; del.textContent = 'Delete'; }, 4000); return; } remove(l); });
                row.appendChild(del); box.appendChild(row); if (on) inUse = sw;
            });
            main.appendChild(onClick(h('div', 'btn', 'Add Xtream playlist'), () => open('login', { type: 'xc' }, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Add M3U playlist'), () => open('login', { type: 'm3u' }, true)));
            if (!lists.length) main.appendChild(onClick(h('div', 'btn alt helpfoot', 'Help'), () => open('help', null, true)));
            setFocus(inUse || main.querySelector('.btn'));
        },
        async live(arg) {
            pageHead('Live TV', 'live');
            const at = here, cats = shapeCats('live', await liveCats());
            if (here !== at) return;
            if (!cats.length) { main.appendChild(h('div', 'msg', 'No live categories to show. Check Customise or Settings > Countries.')); return; }
            const favFirst = (list) => { const rank = {}; favs.ch.forEach((c, i) => { rank[c.id] = i + 1; }); return list.map((x, i) => [x, rank[x.id] || 100000 + i]).sort((a, b) => a[1] - b[1]).map((a) => a[0]); };
            const channels = (host, list, at0) => channelList({ host: host, cls: 'tv', list: list, name: (x) => x.name, hearts: true, at: at0,
                keys: window.HTAndroid ? 'OK: full screen     Hold OK: add or remove favourite' : 'OK: full screen     Hold OK or red: add or remove favourite',
                play: (i) => playLive(list, i), hold: (row) => { toggleFav('ch', { id: row._item.id, name: row._item.name, icon: row._item.icon }); } });
            if (filtering()) {                                          // every shown category at once, in their order
                const host = h('div'); main.appendChild(host); host.appendChild(h('div', 'msg', 'Loading channels...'));
                const all = await allLive();
                if (here !== at) return;
                const rank = {}; cats.forEach((c, i) => { rank[c.id] = i; });
                const list = all.filter((x) => rank[x.cat] !== undefined && passes(x)).sort((a, b) => rank[a.cat] - rank[b.cat]);
                clear(host);
                host.appendChild(h('div', 'sub', list.length + ' channels  \u00b7  Quality: ' + qualityName() + '  \u00b7  Sound: ' + soundName() + '.  Channels you have not watched are matched by their name.'));
                channels(host, favFirst(list), 0);
                return;
            }
            const has = (id) => cats.some((c) => c.id === id);
            const sel = (arg && arg.cat) || (has(lastCat[own('live')]) ? lastCat[own('live')] : cats[0].id);       // where you were last
            lastCat[own('live')] = sel;
            const pills = h('div', 'pills'); main.appendChild(pills);
            let selEl = null;
            cats.forEach((c) => { const p = onClick(h('div', 'pill' + (c.id === sel ? ' on' : ''), c.name), () => open('live', { cat: c.id, pill: true })); pills.appendChild(p); if (c.id === sel) selEl = p; });
            showPill(pills, selEl);
            const host = h('div'); main.appendChild(host); host.appendChild(h('div', 'msg', 'Loading channels...'));
            const list = await liveIn(sel);
            if (here !== at) return;
            clear(host);
            channels(host, favFirst(list), 0);
            if (!list.length) host.appendChild(h('div', 'msg', 'No channels in this category.'));
            if (selEl && (!list.length || (arg && arg.pill))) setFocus(selEl);       // a category just chosen: stay on the categories
        },
        async rec() {
            pageHead('For you', 'rec');
            const at = here, sm = seeds('movie'), ss = seeds('series');
            if (!sm.length && !ss.length) { main.appendChild(h('div', 'msg', 'Watch a film or series, or add one to your favourites, and suggestions appear here.')); return; }
            const sig = new Date().toDateString() + '|' + sm.concat(ss).map((s) => s.kind + s.id).join(',');
            let got = S.get(own('rec'), null);
            if (!got || got.sig !== sig) {
                const wait = h('div', 'msg', 'Picking titles for you...'); main.appendChild(wait);
                const taste = [];
                for (const s of sm.slice(0, 5).concat(ss.slice(0, 5))) { const f = await infoOf(s); taste.push({ name: s.name, genre: words(f.genre), director: words(f.director), cast: words(f.cast || f.actors) }); }
                got = { sig: sig, movie: await recommend('movie', taste), series: await recommend('series', taste) };
                S.set(own('rec'), got); if (here !== at) return; wait.remove();
            }
            const show = sidePanel(), sv = h('div', 'shelves narrow rec'); main.appendChild(sv);
            [['movie', 'Movies for you'], ['series', 'Series for you']].forEach((k) => {
                const s = h('div', 'shelf'), hd = h('div', 'sh'); hd.appendChild(h('h2', '', k[1])); s.appendChild(hd);
                const row = h('div', 'row'); s.appendChild(row); sv.appendChild(s);
                got[k[0]].forEach((x) => { const c = poCard(x); if (x.why) c.querySelector('.ye').textContent = 'Like ' + x.why; c._onfocus = () => show(x); row.appendChild(c); });
                if (!got[k[0]].length) row.appendChild(h('div', 'msg', 'Nothing to suggest yet.'));
            });
            const f = sv.querySelector('.card'); if (f) setFocus(f);
        },
        multi() {
            const src = (lists || []).slice(0, nativeTiles() ? 4 : 2);
            main.appendChild(h('h1', '', 'Multiview'));
            if (src.length < 2) { main.appendChild(h('div', 'msg', 'Multiview needs two playlists. Add one under Playlists.')); return; }
            const warn = h('div', 'mwarn', 'Multiview is not fully supported on webOS. The second picture works with many HD and SD channels, not with all.');
            const note = h('div', 'mnote', 'OK: choose or change a channel.  Sound follows the highlight.'), grid = h('div', 'mgrid n' + src.length);
            if (!nativeTiles()) main.appendChild(warn); main.appendChild(note); main.appendChild(grid);
            const picks = S.get('multipick', {});
            multi = { src: src, slots: src.map((l) => (picks[l.id] && !isAdult('ch', picks[l.id].id, picks[l.id].name, l) ? picks[l.id] : null)), tiles: [], sound: 0, later: [], note: note, full: null, hw: 0, cannot: [false, false], audio: !nativeTiles() && window.AudioContext ? new window.AudioContext() : null };
            document.documentElement.classList.add('mv');
            multi.slots.forEach((x, i) => {
                const el = onClick(h('div', 'mtile'), () => tileOk(i)), pic = h('div', 'mpic'), msg = h('div', 'mmsg'), name = h('div', 'mname'), tags = h('div', 'mtags'), bar = h('div', 'mbar');
                bar.appendChild(name); bar.appendChild(tags); bar.appendChild(h('div', 'mspk'));
                el.appendChild(bar); el.appendChild(pic); el.appendChild(msg);
                el._onfocus = () => multiSound(i);
                multi.tiles.push({ i: i, el: el, pic: pic, msg: msg, name: name, tags: tags, v: null }); grid.appendChild(el); tilePaint(i);
            });
            startTiles(300);
            multi.timer = setInterval(multiWatch, 2000);
            setFocus(multi.tiles[0].el);
        },
        movies(arg) { return shelves('movie', arg); },
        series(arg) { return shelves('series', arg); },
        async 'vod-grid'(arg) {
            main.appendChild(h('h1', '', arg.name));
            const at = here, list = await (arg.kind === 'movie' ? filmsIn(arg.cat) : seriesIn(arg.cat));
            if (here !== at) return;
            const show = sidePanel(), host = h('div', 'narrow'); main.appendChild(host);
            bigGrid(list, (it) => { const c = poCard(it); c._onfocus = () => show(it); return c; }, 5, host, arg.from ? list.findIndex((x) => x.id === arg.from) : 0);
        },
        async 'film-detail'(item) {
            const at = here, j = await api({ action: 'get_vod_info', vod_id: String(item.id) });
            if (here !== at) return;
            const i = (j && j.info) || {}, d = (j && j.movie_data) || {};
            const ext = /^[a-z0-9]{2,5}$/i.test(d.container_extension || '') ? String(d.container_extension).toLowerCase() : (item.ext || 'mp4');
            const poster = (/^https?:/i.test(i.movie_image || '') ? i.movie_image : item.poster) || '';
            learnVod('movie', item.id, i.video, i.audio);
            detailShell(item, poster, i, () => {
                const key = 'movie:' + item.id, r = resume[key];
                const mk = { kind: 'movie', id: item.id, ext: ext, name: item.name, poster: poster, year: item.year, probe: { v: i.video || null, a: i.audio || null, br: Number(i.bitrate) || 0 } };
                const w = h('div');
                if (r && r.pos > STARTED && r.dur && r.pos < r.dur * 0.95) w.appendChild(onClick(h('div', 'btn', 'Resume ' + mmss(r.pos)), () => playFile(mk, r.pos)));
                w.appendChild(onClick(h('div', 'btn' + (r ? ' alt' : ''), r ? 'From the start' : 'Play'), () => playFile(mk, 0)));
                const fv = onClick(h('div', 'btn alt', heartOn('movie', item.id) ? '♥ In favourites' : '♡ Add to favourites'), () => { toggleFav('movie', { id: item.id, name: item.name, poster: poster, year: item.year, ext: ext, kind: 'movie' }); }); fv.dataset.fav = 'movie:' + item.id;
                w.appendChild(fv); return w;
            });
        },
        async 'series-detail'(item) {
            const at = here, j = await api({ action: 'get_series_info', series_id: String(item.id) });
            if (here !== at) return;
            const i = (j && j.info) || {}, eps = (j && j.episodes) || {};
            const seasons = Object.keys(eps).map((k) => ({ n: Number(k) || 0, list: arr(eps[k]).filter((e) => e && e.id).sort((a, b) => (Number(a.episode_num) || 0) - (Number(b.episode_num) || 0)) })).filter((x) => x.list.length).sort((a, b) => a.n - b.n);
            const poster = (/^https?:/i.test(i.cover || '') ? i.cover : item.poster) || '';
            let season = (here.arg && here.arg._s) || (seasons[0] && seasons[0].n);
            const first = seasons.reduce((l, x) => l.concat(x.list), []).filter((e) => e.info && (e.info.video || e.info.audio))[0];
            if (first) learnVod('series', item.id, first.info.video, first.info.audio);
            detailShell(item, poster, i, (again) => {
                const w = h('div');
                const fv = onClick(h('div', 'btn alt', heartOn('series', item.id) ? '♥ In favourites' : '♡ Add to favourites'), () => { toggleFav('series', { id: item.id, name: item.name, poster: poster, year: item.year, kind: 'series' }); }); fv.dataset.fav = 'series:' + item.id;
                w.appendChild(fv);
                const pills = h('div', 'pills'); w.appendChild(pills);
                seasons.forEach((s) => pills.appendChild(onClick(h('div', 'pill' + (s.n === season ? ' on' : ''), 'Season ' + s.n), () => { here.arg = Object.assign({}, item, { _s: s.n }); open('series-detail', here.arg); })));
                setTimeout(() => { const on = pills.querySelector('.on'); showPill(pills, on); if (on && !again && here.arg && here.arg._s) setFocus(on); }, 0);       // a season just picked stays picked
                const box = h('div', 'eps'); w.appendChild(box);
                const cur2 = seasons.find((s) => s.n === season) || seasons[0];
                if (cur2) cur2.list.forEach((e, ix) => {
                    const ext = /^[a-z0-9]{2,5}$/i.test(e.container_extension || '') ? String(e.container_extension).toLowerCase() : 'mp4';
                    const mk = (x) => ({ kind: 'episode', id: x.id, ext: /^[a-z0-9]{2,5}$/i.test(x.container_extension || '') ? String(x.container_extension).toLowerCase() : 'mp4',
                        name: item.name + ' - S' + cur2.n + 'E' + (x.episode_num || '?') + (x.title ? ' ' + clean(x.title) : ''), poster: poster, year: item.year, seriesId: item.id,
                        probe: { v: (x.info && x.info.video) || null, a: (x.info && x.info.audio) || null, br: Number(x.info && x.info.bitrate) || 0 } });
                    const key = 'episode:' + e.id, r = resume[key];
                    const row = onClick(h('div', 'ep'), () => playFile(mk(e), r && r.pos > STARTED && r.dur && r.pos < r.dur * 0.95 ? r.pos : 0, cur2.list.slice(ix + 1).map(mk)));
                    row.dataset.ep = String(e.id);
                    row.appendChild(h('span', '', 'E' + (e.episode_num || ix + 1) + '  ' + clean(e.title)));
                    row.appendChild(h('span', 'sub', r && r.dur ? mmss(r.pos) + ' / ' + mmss(r.dur) : ''));
                    box.appendChild(row);
                });
                return w;
            });
        },
        async custom(arg) {
            const kind = arg.kind, title = kind === 'live' ? 'Live TV' : kind === 'movie' ? 'Movies' : 'Series';
            main.appendChild(h('h1', '', 'Customise'));
            main.appendChild(h('div', 'sub', title + ': move a row with the arrows, or hide it. Press Back when you are done.'));
            const all = await (kind === 'live' ? liveCats() : kind === 'movie' ? filmCats() : seriesCats());
            const cp = catPref[kind] = catPref[kind] || { order: [], hidden: {} };
            if (cp.hideNew && cp.seen) all.forEach((c) => { if (!cp.seen[c.id]) { cp.seen[c.id] = 1; cp.hidden[c.id] = true; } });
            let list = shapeCats(kind, all, true);
            if (kind !== 'live') list = withCont(kind, list, true);
            const shownFirst = () => { list = list.filter((c) => !cp.hidden[c.id]).concat(list.filter((c) => cp.hidden[c.id])); };     // shown rows on top, hidden ones below, in the same order
            shownFirst();
            const box = h('div', 'cust'); main.appendChild(box);
            const save = () => { cp.order = list.map((c) => c.id); S.set(own('catpref'), catPref); };
            function draw(focusKey) {
                const at = box.scrollTop; clear(box); let target = null;
                const top = h('div', 'crow');
                const hideAll = onClick(h('div', 'cb wide', 'Hide all'), () => { cp.seen = {}; list.forEach((c) => { cp.hidden[c.id] = true; cp.seen[c.id] = 1; }); cp.hideNew = true; shownFirst(); save(); draw('top:h'); });
                const showAll = onClick(h('div', 'cb wide', 'Show all'), () => { cp.hidden = {}; cp.hideNew = false; save(); draw('top:s'); });
                top.appendChild(h('span', 'cn', 'All categories')); top.appendChild(hideAll); top.appendChild(showAll); box.appendChild(top);
                if (focusKey === 'top:h') target = hideAll; if (focusKey === 'top:s') target = showAll;
                list.forEach((c, i) => {
                    const row = h('div', 'crow'); row.appendChild(h('span', 'cn' + (cp.hidden[c.id] ? ' off' : ''), c.name));
                    const up = onClick(h('div', 'cb', '▲'), () => { if (i > 0) { const t = list[i - 1]; list[i - 1] = list[i]; list[i] = t; save(); draw(c.id + ':u'); } });
                    const dn = onClick(h('div', 'cb', '▼'), () => { if (i < list.length - 1) { const t = list[i + 1]; list[i + 1] = list[i]; list[i] = t; save(); draw(c.id + ':d'); } });
                    const tg = onClick(h('div', 'cb wide', cp.hidden[c.id] ? 'Hidden' : 'Shown'), () => { if (cp.hidden[c.id]) delete cp.hidden[c.id]; else cp.hidden[c.id] = true; const was = !cp.hidden[c.id];       /* it was hidden, and is shown now */ if (cp.seen) cp.seen[c.id] = 1; shownFirst(); save();
                        draw(list[Math.min(list.length - 1, was ? i + 1 : i)].id + ':t'); });          // the highlight stays put, on the next one to do
                    row.appendChild(up); row.appendChild(dn); row.appendChild(tg); box.appendChild(row);
                    if (focusKey === c.id + ':u') target = up; if (focusKey === c.id + ':d') target = dn; if (focusKey === c.id + ':t') target = tg;
                });
                if (!target) target = box.querySelector('.cb'); box.scrollTop = at; if (target) setFocus(target);
            }
            draw(null);
        },
        async langs() {
            main.appendChild(h('h1', '', 'Countries and languages'));
            main.appendChild(h('div', 'sub', 'Hide the categories of a country or language everywhere. The code is the start of the category name, like IN or UK.'));
            const lists = await Promise.all([liveCats(), filmCats(), seriesCats()]);
            const cnt = {}; lists.forEach((l) => l.forEach((c) => { const p = prefixOf(c.name); if (p) cnt[p] = (cnt[p] || 0) + 1; }));
            const keys = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]);
            if (!keys.length) { main.appendChild(h('div', 'msg', 'Your categories have no country codes.')); return; }
            const box = h('div', 'cust'); main.appendChild(box);
            keys.forEach((k) => {
                const row = h('div', 'crow'); row.appendChild(h('span', 'cn', k + '   (' + cnt[k] + ' categories)'));
                const tg = onClick(h('div', 'cb wide', opts.langs[k] === false ? 'Hidden' : 'Shown'), () => { if (opts.langs[k] === false) delete opts.langs[k]; else opts.langs[k] = false; S.set('opts', opts); tg.textContent = opts.langs[k] === false ? 'Hidden' : 'Shown'; });
                row.appendChild(tg); box.appendChild(row);
            });
            const f = box.querySelector('.f'); if (f) setFocus(f);
        },
        /* Favourites. Channels are numbered buttons, three across, with the highlighted one playing top right;
           holding OK (or the red button) on a channel moves, renames or removes it. Films, series and what was
           started are tabs next to it. The order and the names are kept with the favourites on this device. */
        favs() {
            const TABS = [['ch', 'Channels', favs.ch.length], ['movie', 'Movies', favs.movie.length], ['series', 'Series', favs.series.length]];
            // all three tabs are always there; until one is chosen, the first with something in it opens
            if (!favPicked && !favs[favTab].length) favTab = (TABS.filter((t) => t[2])[0] || TABS[0])[0];
            main.appendChild(h('h1', '', 'Favourites'));
            const tabs = h('div', 'ftabs'); main.appendChild(tabs);
            TABS.forEach((t) => tabs.appendChild(onClick(h('div', 'pill' + (t[0] === favTab ? ' on' : ''), t[1]), () => {
                favTab = t[0]; favPicked = true; open('favs').then(() => { const e = main.querySelector('.ftabs .pill.on'); if (e) setFocus(e); });
            })));
            if (!favs[favTab].length) {
                const how = window.HTAndroid ? 'Hold OK' : 'Hold OK or press the red button', what = { ch: 'channels', movie: 'movies', series: 'series' }[favTab], one = { ch: 'channel', movie: 'film', series: 'series' }[favTab];
                main.appendChild(h('div', 'msg', 'No favourite ' + what + ' in this playlist yet. ' + how + ' on a ' + one + ' to add it.' + (lists.length > 1 ? ' Each playlist keeps its own favourites.' : '')));
                return;
            }
            if (favTab === 'ch') { favChannels(); return; }
            const show = sidePanel(), host = h('div', 'narrow'); main.appendChild(host);
            const box = h('div', 'gridwrap favposters'); host.appendChild(box); const g = h('div', 'favpo'); box.appendChild(g);
            const card = (x) => { const c = poCard(x); c._onfocus = () => show(x); g.appendChild(c); return c; };
            favs[favTab].forEach((x) => card(Object.assign({ kind: favTab }, x)));
            const f = g.querySelector('.f'); if (f) setFocus(f);
        },
        search() {
            const kinds = h('div', 'ftabs findin'); main.appendChild(h('h1', '', 'Search')); main.appendChild(kinds);
            const out = h('div', 'shelves'); out.style.height = '800px'; main.appendChild(out);
            /* what to show: all, one kind, or two together; kept for the next search */
            const KINDS = [['series', 'Series'], ['movie', 'Movies'], ['live', 'Channels']], all3 = () => !(opts.find || []).length, shows = (k) => all3() || opts.find.indexOf(k) >= 0;
            const paint = () => Array.prototype.forEach.call(kinds.children, (e) => e.classList.toggle('on', e._k ? !all3() && shows(e._k) : all3()));
            [['', 'All']].concat(KINDS).forEach((x) => {
                const b = onClick(h('div', 'pill', x[1]), () => {
                    const l = (opts.find || []).slice(), at = l.indexOf(x[0]);
                    if (!x[0]) l.length = 0; else if (at >= 0) l.splice(at, 1); else l.push(x[0]);
                    opts.find = l.length === KINDS.length ? [] : l; S.set('opts', opts); paint(); searchRun();
                }); b._k = x[0]; kinds.appendChild(b);
            });
            paint();
            let tok = 0;
            searchRun = async function () {
                const q = top.value.trim().toLowerCase(), my = ++tok; clear(out);
                if (q.length < 2) { out.appendChild(h('div', 'msg', 'Type at least two letters.')); return; }
                out.appendChild(h('div', 'msg', 'Searching...'));
                try {
                    const [ch, fi, se, lc, vc, sc] = await Promise.all([allLive(), allFilms(), allSeries(), liveCats(), filmCats(), seriesCats()]);     // everything, hidden categories too
                    if (my !== tok) return; clear(out);
                    let any = false;
                    // one row for every category that has a match, in the person's own category order
                    const add = (kind, label, all, cats, mk) => {
                        const found = all.filter((x) => x.name.toLowerCase().indexOf(q) >= 0).slice(0, 100); if (!found.length) return; any = true;
                        const by = {}; found.forEach((x) => { (by[x.cat] = by[x.cat] || []).push(x); });
                        const known = shapeCats(kind, cats, true).filter((k) => by[k.id]).map((k) => ({ name: k.name, list: by[k.id] }));
                        const rest = Object.keys(by).filter((id) => !cats.some((k) => k.id === id)).reduce((l, id) => l.concat(by[id]), []);
                        if (rest.length) known.push({ name: 'Other', list: rest });
                        known.forEach((g) => { const sh = h('div', 'shelf'); sh.appendChild(h('h2', '', label + '  \u00b7  ' + g.name + ' (' + g.list.length + ')')); const row = h('div', 'row'); g.list.forEach((x, i) => row.appendChild(mk(x, i, g.list))); sh.appendChild(row); out.appendChild(sh); });
                    };
                    if (shows('series')) add('series', 'Series', se, sc, (x) => poCard(x)); if (shows('movie')) add('movie', 'Movies', fi, vc, (x) => poCard(x)); if (shows('live')) add('live', 'Channels', ch.filter(passes), lc, (x, i, l) => chCard(x, l, i));
                    if (!any) out.appendChild(h('div', 'msg', all3() ? 'No match.' : 'No match in ' + KINDS.filter((k) => shows(k[0])).map((k) => k[1].toLowerCase()).join(' and ') + '. Choose All to look everywhere.'));
                } catch (e) { if (e.auth) fail(e); else { clear(out); out.appendChild(h('div', 'msg', e.message)); } }
            };
            searchRun();
        },
        legal() {
            main.appendChild(h('h1', '', 'Legal'));
            const box = h('div', 'legal'); main.appendChild(box);
            [['Disclaimer', 'HT IPTV is only a player. It provides no channels, films or series. You are responsible for making sure the streams you add are legal for you to use. We have no link with any provider.'],
                ['Kept on this TV', 'Playlist addresses, user names, passwords, favourites, watch progress, hidden categories and settings.'],
                ['Collected by us', 'Nothing. No account, no analytics, no tracking, no advertising.'],
                ['Connections', 'The app connects to the servers in your playlists and to the logo, poster and stream addresses they list. Those providers see your IP address and what you request.' + (canGuide() ? ' Schedules for favourites can come from a public TV guide (epgshare01.online), which sees your IP address and which countries\' guides are fetched, not your channels. It can be switched off in Settings.' : '')],
                ['Delete', 'Remove a playlist on the Playlists screen, or delete the app to remove everything.'],
                ['No guarantee', 'Playback depends on your provider, network and TV. The app is provided as it is. Your legal rights as a consumer are not affected.'],
                ['Credits', window.HTAndroid ? 'Includes AndroidX Media3 (Apache License 2.0).' : 'Includes mpegts.js (Apache License 2.0).']].forEach((x) => { box.appendChild(h('h2', '', x[0])); box.appendChild(h('p', '', x[1])); });
            const ok = onClick(h('div', 'btn alt', 'Back'), () => back()); main.appendChild(ok); setFocus(ok);
        },
        news() {
            main.appendChild(h('h1', '', "What's new"));
            const all = h('div', 'rels'); main.appendChild(all);
            RELEASES.some((r, i) => {
                const b = h('div', 'rel'); b.appendChild(h('h2', '', 'Version ' + r.v + (i === 0 ? '   (this one)' : '') + (r.date ? '   ' + r.date : '')));
                const ul = h('ul'); r.notes.forEach((x) => ul.appendChild(h('li', '', x))); b.appendChild(ul); all.appendChild(b);
                if (i === 0 || b.getBoundingClientRect().bottom - main.getBoundingClientRect().top <= 1056 * edge()) return false;
                b.remove(); return true;                                   // the page is full: nothing to scroll to
            });
        },
        settings() {
            main.appendChild(h('h1', '', 'Settings'));
            const row = (label, get, fn) => { const b = onClick(h('div', 'btn alt', label + ': ' + get()), () => { fn(); S.set('opts', opts); b.textContent = label + ': ' + get(); }); main.appendChild(b); main.appendChild(h('br')); return b; };
            row('Picture size', fitName, () => { cycleFit(); });
            if (window.HTAndroid) row('Screen edges cut off by the TV', () => (edge() === 1 ? 'no' : 'yes, shown at ' + opts.edge + '%'), () => { opts.edge = EDGES[(Math.max(0, EDGES.indexOf(opts.edge)) + 1) % EDGES.length]; applyEdge(); });
            row('Show channels of quality', qualityName, () => { nextQuality(); paintFilters(); });
            row('Show channels with sound', soundName, () => { nextSound(); paintFilters(); });
            row('Live buffer', () => (opts.buf ? 'on (smooth)' : 'off (direct stream)'), () => { opts.buf = opts.buf ? 0 : 30; });
            row('Preview in Favourites', () => (opts.preview === false ? 'off' : 'on'), () => { opts.preview = opts.preview === false; });
            if (window.HTAndroid) row('Smart buffer', () => (opts.smart ? 'on (waits for 20 s first)' : 'off'), () => { opts.smart = !opts.smart; });
            row('Live quality', () => (opts.live === 'hls' ? 'HLS (m3u8, often lower quality)' : 'Original stream (ts)'), () => { opts.live = opts.live === 'hls' ? 'ts' : 'hls'; });
            if (canGuide()) row('TV guide for favourites', guideName, () => { opts.guide = opts.guide === false; if (opts.guide) guideSoon(1000); });
            row('Hindi categories first', () => (opts.hindi ? 'on' : 'off'), () => { opts.hindi = !opts.hindi; });
            row('Hide 4K / UHD categories', () => (opts.hide4k ? 'yes' : 'no'), () => { opts.hide4k = !opts.hide4k; });
            row('Hide 3D categories', () => (opts.hide3d ? 'yes' : 'no'), () => { opts.hide3d = !opts.hide3d; });
            if (!STORE) row('Adult channels and films', () => (hiding() ? 'hidden' : 'shown'), () => {
                opts.adult = hiding() ? 'show' : 'hide'; S.set('opts', opts); S.del(own('rec')); for (const k in cache) delete cache[k]; loadProfile(); checkSaved();
            });
            row('Stream stats always on', () => (opts.statsOn ? 'on' : 'off'), () => { opts.statsOn = !opts.statsOn; });
            main.appendChild(onClick(h('div', 'btn alt', 'Privacy and terms'), () => open('legal', null, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Countries and languages'), () => open('langs', null, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Customise Live TV'), () => open('custom', { kind: 'live' }, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Customise Movies'), () => open('custom', { kind: 'movie' }, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Customise Series'), () => open('custom', { kind: 'series' }, true)));
            main.appendChild(h('br'));
            main.appendChild(h('div', 'sub', ' ')).style.height = '16px';
            main.appendChild(h('div', 'sub', acc ? 'Playlist in use: ' + acc.name + ' (' + (isM3u() ? 'M3U' : 'XC') + ', ' + hostOf(acc.server || acc.url) + ')' : ''));
            main.appendChild(h('br'));
            main.appendChild(onClick(h('div', 'btn alt', 'Playlists'), () => open('lists', null, true)));
            main.appendChild(onClick(h('div', 'btn alt', 'Forget watch progress'), () => { resume = {}; S.set(own('resume'), resume); S.del(own('history')); S.del(own('rec')); toast('Watch progress cleared'); }));
            main.appendChild(h('div', 'sub', window.HTAndroid ? 'Remote keys while watching: left/right change channel or skip 10 seconds, down opens the menu (with Stats), up closes it, holding OK adds a favourite.' : 'Remote keys while watching: OK shows the bar, left/right skip 10 seconds, up/down change channel, Info shows stream details, red adds a favourite.'));
            const list = h('div', 'cust'); while (main.children.length > 1) list.appendChild(main.children[1]); main.appendChild(list);      // longer than the screen: scrolls
        }
    };

    function use(l, data) {
        stopPlayer(true);
        acc = l; S.set('acc', l); loadProfile(); favTab = 'ch'; favPicked = false;
        for (const k in cache) delete cache[k];
        m3u = data || null; stack = []; here = null; learnFormats(); railKey = 'live'; open('live'); checkSaved(); guideSoon(10000);
    }
    function remove(l) {
        lists.splice(lists.indexOf(l), 1); S.set('lists', lists); forgetPictures();
        const sfx = l.id === 'p0' ? '' : '.' + l.id;
        ['favs', 'resume', 'catpref', 'history', 'rec', 'multi', 'adult'].forEach((k) => S.del(k + sfx));
        if (acc && l.id === acc.id) {
            if (lists.length) { use(lists[0]); open('lists'); return; }
            acc = null; S.del('acc'); m3u = null; for (const k in cache) delete cache[k]; stack = []; here = null; open('lists'); return;
        }
        here = null; open('lists');
    }
    async function shelves(kind, arg) {
        pageHead(kind === 'movie' ? 'Movies' : 'Series', kind);
        const at = here, cats = withCont(kind, shapeCats(kind, await (kind === 'movie' ? filmCats() : seriesCats())));
        if (here !== at) return;
        if (!cats.length) { main.appendChild(h('div', 'msg', 'No categories to show. Check Customise or Settings > Countries.')); return; }
        const show = sidePanel(), sv = h('div', 'shelves narrow'); main.appendChild(sv);
        let loaded = 0;
        const holders = cats.map((c) => { const s = h('div', 'shelf'); const hd = h('div', 'sh'); hd.appendChild(h('h2', '', c.name));
            if (c.id !== CONT) hd.appendChild(onClick(h('div', 'all', 'See all  >'), () => open('vod-grid', { kind: kind, cat: c.id, name: c.name, from: s._last }, true))); s.appendChild(hd);
            const row = h('div', 'row'); s.appendChild(row); sv.appendChild(s); return row; });
        function contRow(row) {                              // nothing started: the row is not there
            const list = unfinished(kind);
            clear(row); row.parentNode.style.display = list.length ? '' : 'none';
            list.forEach((r) => {
                const x = Object.assign({}, r.item, { id: r.item.kind === 'episode' ? (r.item.seriesId || r.item.id) : r.item.id, kind: kind });
                const c = poCard(x); c._ok = () => playResume(r); c._fav = null; c._onfocus = () => { show(x); load(cats.findIndex((y) => y.id === CONT) + 4); }; row.appendChild(c);
            });
        }
        /* after playing something from this page the row is brought up to date */
        sv._cont = () => {
            const i = cats.findIndex((c) => c.id === CONT), row = holders[i];
            if (!row) return;
            const had = cur && row.contains(cur);
            contRow(row);
            if (had) { const f = row.querySelector('.f') || sv.querySelector('.row .f'); if (f) setFocus(f); }
        };
        async function load(upto) {
            while (loaded < Math.min(upto, cats.length)) {
                const i = loaded++, row = holders[i];
                if (cats[i].id === CONT) { contRow(row); continue; }
                row.appendChild(h('div', 'msg', 'Loading...'));
                try { const list = (await (kind === 'movie' ? filmsIn(cats[i].id) : seriesIn(cats[i].id))).slice(0, 24); clear(row);
                    list.forEach((x) => { const c = poCard(x); c._onfocus = () => { show(x); row.parentNode._last = x.id; load(i + 4); }; row.appendChild(c); });      // See all opens at the one last stood on
                    if (!list.length) row.appendChild(h('div', 'msg', 'Nothing in this category.'));
                } catch (e) { if (e.auth) { fail(e); return; } clear(row); row.appendChild(h('div', 'msg', e.message)); }
                if (i <= 1) { const f = sv.querySelector('.row .f'); if (f && f.offsetParent && (!cur || !cur.offsetParent || cur.classList.contains('rb'))) setFocus(f); }
            }
        }
        await load(4);
        holders.forEach((row, i) => { const hd = row.parentNode.firstChild.lastChild; hd._onfocus = () => load(i + 4); });
    }
    function detailShell(item, poster, info, actions) {
        if (poster) { const bd = h('div', 'bd'); const b1 = h('div', 'b1'); b1.style.backgroundImage = 'url("' + poster.replace(/"/g, '%22') + '")'; bd.appendChild(b1); bd.appendChild(h('div', 'b2')); main.insertBefore(bd, main.firstChild); }
        const d = h('div', 'detail'); const pp = h('div', 'pp'); if (poster) pp.style.backgroundImage = 'url("' + poster.replace(/"/g, '%22') + '")'; d.appendChild(pp);
        const tx = h('div', 'tx'); tx.appendChild(h('h1', '', item.name));
        const bits = [item.year || yearOf(info.releasedate || info.releaseDate), info.genre, info.rating && Number(info.rating) ? '★ ' + Number(info.rating).toFixed(1) : '', info.duration || ''].filter(Boolean).join('   ·   ');
        tx.appendChild(h('div', 'sub', bits)); tx.appendChild(h('p', '', String(info.plot || info.description || '').slice(0, 700)));
        let now = actions(); tx.appendChild(now); d.appendChild(tx); main.appendChild(d);
        const f = tx.querySelector('.f'); if (f) setFocus(f);
        /* after playing: the buttons and episodes again, with the place just left */
        d._again = (id) => {
            const next = actions(true); tx.replaceChild(next, now); now = next;
            const e = Array.prototype.filter.call(tx.querySelectorAll('.ep'), (x) => x.dataset.ep === String(id))[0] || tx.querySelector('.f'); if (e) setFocus(e);
        };
    }

    /* ---------- player ---------- */
    const FITS = [['cover', 'Fill screen (crops edges)'], ['contain', 'Fit (original shape, black bars)'], ['fill', 'Stretch'], ['zoom', 'Zoom in'], ['none', 'Original size (1:1)']];
    const fitName = () => (FITS.filter((f) => f[0] === opts.fit)[0] || FITS[0])[1];
    function applyFit() { const v = $('video'); v.style.objectFit = opts.fit === 'zoom' ? 'cover' : opts.fit; v.style.transform = opts.fit === 'zoom' ? 'scale(1.15)' : ''; }
    /* Google TV: some TVs cut off the edges of what an HDMI device shows. Everything but the video is then drawn a little smaller. */
    const EDGES = [100, 97, 95, 92, 90];
    const edge = () => (window.HTAndroid && EDGES.indexOf(opts.edge) > 0 ? opts.edge / 100 : 1);
    function applyEdge() { document.body.style.transform = edge() < 1 ? 'scale(' + edge() + ')' : ''; }
    applyEdge();
    function cycleFit() { const i = FITS.findIndex((f) => f[0] === opts.fit); opts.fit = FITS[(i + 1) % FITS.length][0]; S.set('opts', opts); applyFit(); toast('Picture: ' + fitName()); }
    const APP_VERSION = '1.13.9';
    /* versions' notes, newest first: add the new one on top. Updates shows as many as fit on one screen. */
    const RELEASES = [
        { v: '1.13.9', date: '2 Jan 2027', notes: ['A schedule your provider tied to the wrong channel is no longer shown.'].concat(window.HTAndroid ? [] : ['Favourites: channels without a schedule now get one from a public TV guide, when it has the channel.', 'Favourites: sport often says which match is on. Settings has a switch: TV guide for favourites.']) },
        { v: '1.13.8', date: '30 Dec 2026', notes: window.HTAndroid ? ['Small repairs for the LG version; nothing changes on this device.'] : [
            'Live buffer: a channel that arrives in bursts keeps its buffer full. The app fetches the missed part while there is still plenty to play.'] },
        { v: '1.13.7', date: '30 Dec 2026', notes: window.HTAndroid ? ['Small repairs for the LG version; nothing changes on this device.'] : [
            'Live buffer: when a channel arrives slowly, the app connects again before the buffer runs out.',
            'A channel the TV refused once gets its live buffer back later. It used to go without for good, and then kept stopping.'] },
        { v: '1.13.6', date: '29 Dec 2026', notes: ['A film or episode you leave half way: its page shows Resume at once, and it is in Continue watching.', 'A video the provider cuts off half way keeps its place.'].concat(window.HTAndroid ? ['Settings: Screen edges cut off by the TV, for TVs that do not show the edges.'] : []) },
        { v: '1.13.5', date: '29 Dec 2026', notes: ['Movies, Series and Search: going right ends at See all and stays there, instead of jumping to the top.', 'See all opens at the title where you left the row, not at the start again.', 'Back goes to the section you are in, in the menu on the left. Once more is Favourites.'] },
        { v: '1.13.4', date: '29 Dec 2026', notes: window.HTAndroid ? [
            'A channel that keeps stopping because it arrives too slowly now says so.',
            'Help explains when Smart buffer is useful.'] : [
            'A channel that keeps stopping because it arrives too slowly now says so.',
            'Smart buffer is gone: tests showed it made no difference on this TV.',
            'Stats: Frames says when the TV does not report them, instead of 0.'] },
        { v: '1.13.3', date: '28 Dec 2026', notes: STORE ? ['Adult channels, films and series are left out.'] : [
            'Settings has a new switch, Adult channels and films: hidden or shown. Hidden means everywhere, search and Multiview too.'] },
        { v: '1.13.2', date: '27 Dec 2026', notes: [
            'Google TV: a film or episode your provider does not send now says so. It used to say the title was damaged.'] },
        { v: '1.13.1', date: '27 Dec 2026', notes: [
            'Favourites always shows its Movies and Series tabs, also when nothing is saved in this playlist yet.',
            'Search: choose All, Series, Movies, Channels or two together. Channels keep their full width in a long row.',
            'Favourites: three columns again, with the preview as large as in Live TV.',
            'Search, Movies and Series: going back up shows the title of the row again, and holding Up stops at the first row.',
            'A film or episode is in Continue watching, and can be resumed, after 10 seconds instead of 30.'] },
        { v: '1.13.0', date: '27 Dec 2026', notes: [
            'Google TV: the app says what is wrong: no sound or picture because this device cannot play the format, a sound track that is not supported, or a provider that refuses or sends nothing.',
            'Google TV: Help > What this device can play. It is read from the device, so a newer one plays more by itself.',
            'Google TV: MP2 sound plays with the app\u2019s own decoder; Dolby plays when your TV or sound bar accepts it.'] },
        { v: '1.12.2', date: '27 Dec 2026', notes: [
            'Google TV: a channel with faulty time stamps settles faster when the fault comes back.'] },
        { v: '1.12.1', date: '27 Dec 2026', notes: [
            'Google TV: after leaving with Home, the channel you were watching plays again when you come back.',
            'A channel that is too heavy for the device says so.'] },
        { v: '1.12.0', date: '27 Dec 2026', notes: [
            'Google TV: sound keeps playing when a channel changes its sound format while you watch (USA: Fox News does).',
            'Google TV: every new version is tested against broken channels before it is published.',
            'No more black box over the start-up animation: the preview waits until it has finished.'] },
        { v: '1.11.3', date: '27 Dec 2026', notes: [
            'Google TV: when the provider restarts a channel while you watch, it plays on instead of losing its sound or stopping.'] },
        { v: '1.11.2', date: '26 Dec 2026', notes: [
            'Google TV: channels whose time stamps jump several times a second (USA: Fox News at times) now play smoothly.',
            'The preview shows the size of the picture, such as 1280 \u00d7 720, for every channel you move to.'] },
        { v: '1.11.1', date: '26 Dec 2026', notes: [
            'A channel that sends sound without a picture now says "Audio only", in the preview and in full screen.'] },
        { v: '1.11.0', date: '26 Dec 2026', notes: [
            'Google TV: MP2 and Dolby sound on any screen (Dolby until 1.13.0).',
            'The resolution shows again when a preview grows to full screen, and the preview shows its quality tag without watching first.'] },
        { v: '1.10.2', date: '26 Dec 2026', notes: [
            'Google TV: channels whose sound and picture carry different times (such as FOX CRIC 501) now play with Live buffer on.'] },
        { v: '1.10.1', date: '26 Dec 2026', notes: [
            'A channel that does not answer gets its red dot after about 8 seconds, in the preview and in full screen.',
            'Google TV: a sound format the device cannot play is shown as not supported, and no longer stops the channel.'] },
        { v: '1.10.0', date: '26 Dec 2026', notes: [
            'Continue watching moved from Favourites to the first row of Movies and of Series. Customise can move or hide it.',
            'A channel that will not play gets a small red dot; it goes when the channel plays again.'] },
        { v: '1.9.0', date: '26 Dec 2026', notes: [
            'Channel icons are kept on the TV in a smaller size, so later starts show them without downloading again.',
            'A format your provider does not allow is no longer tried, so a dead channel gives up sooner.'] },
        { v: '1.8.11', date: '26 Dec 2026', notes: [
            'Channel icons now load on the LG TV for pictures its browser was refused.',
            'The arrows keep to their column: the left menu goes round from Exit to Recommended.'] },
        { v: '1.8.10', date: '26 Dec 2026', notes: [
            'Many more channel icons are found, also for names that start with marks such as CH| or PL-M|.',
            'The stream statistics no longer show the source address.'] },
        { v: '1.8.9', date: '26 Dec 2026', notes: [
            'MULTI AUDIO shows beside the resolution tag only, no longer in the channel list.'] },
        { v: '1.8.8', date: '26 Dec 2026', notes: [
            'The Audio button shows a list of sound tracks, and your choice is remembered.',
            'A yellow MULTI AUDIO tag marks channels once played or previewed. Smaller buttons while watching.'] },
        { v: '1.8.7', date: '26 Dec 2026', notes: [
            'More channels get a logo, also with names like UK FHD CNBC.',
            'Live TV: moving through and choosing categories keeps you on the categories.',
            'Streams with more than one sound track: choose it with the Audio button (Down while watching).'] },
        { v: '1.8.6', date: '26 Dec 2026', notes: [
            'Some 4K channels: the preview no longer stutters, and the picture carries on to full screen and back.'] },
        { v: '1.8.5', date: '26 Dec 2026', notes: [
            'A new install opens on Playlists, with Help at the bottom.',
            'Channel names are back to the smaller size.',
            'Back from a live channel shrinks the picture into the preview window, still playing.',
            'Channels without a logo get one from a public logo collection, where the name matches.'] },
        { v: '1.8.4', date: '26 Dec 2026', notes: [
            'Favourites: two columns and a much bigger preview.',
            'OK on the channel in the preview grows it to full screen without loading it again (with Smart buffer off).',
            'Updates: the versions are listed one under another, as many as fit on the screen.'] },
        { v: '1.8.3', date: '26 Dec 2026', notes: [
            'Favourites and Live TV: a 20% bigger preview window, with smaller channel names.'] },
        { v: '1.8.2', date: '25 Dec 2026', notes: [
            'Multiview on Google TV: fixes no sound.'] },
        { v: '1.8.1', date: '25 Dec 2026', notes: [
            'Multiview: the channel name with its picture and sound tags now sits in a bar above each picture.'] },
        { v: '1.8.0', date: '25 Dec 2026', notes: [
            'A Help page: how to sign in and use each part of the app, with pictures.'] },
        { v: '1.7.6', date: '25 Dec 2026', notes: [
            'A calmer opening with a new harp start-up tone: the logo appears and glides to its corner.'] },
        { v: '1.7.5', date: '25 Dec 2026', notes: [
            'The opening animation now follows the notes of the start-up tone.',
            'A small 24-hour clock at the top right of Favourites.'] },
        { v: '1.7.4', date: '25 Dec 2026', notes: [
            'New start-up tone and a sharper opening animation.',
            'Updates shows the last four releases again.'] },
        { v: '1.7.3', date: '25 Dec 2026', notes: [
            'Multiview: less crackle in the second picture\'s sound.'] },
        { v: '1.7.2', date: '25 Dec 2026', notes: [
            'Multiview: the second picture now has sound.'] },
        { v: '1.7.1', date: '25 Dec 2026', notes: [
            'New look: black, white and the logo red. What you select and your progress are marked in red.',
            'Google TV: Multiview, using the box\'s own players. Sound comes from the selected picture.'] },
        { v: '1.7.0', date: '25 Dec 2026', notes: [
            'Multiview shows two pictures at once, with sound from the highlighted one.',
            'Not fully supported on webOS: the second picture needs an HD or SD channel.'] },
        { v: '1.6.2', date: '25 Dec 2026', notes: [
            'A playlist that sends no posters borrows them from your other playlist.',
            'Multiview no longer flips between its two pictures.'] },
        { v: '1.6.1', date: '25 Dec 2026', notes: [
            'Multiview shows one picture for each playlist. It appears when you have two or more.'] },
        { v: '1.6.0', date: '25 Dec 2026', notes: [
            'Multiview: up to four channels on one screen, sound from the highlighted one.'] },
        { v: '1.5.0', date: '25 Dec 2026', notes: [
            'Recommended: five films and five series picked from what you have watched and saved.',
            'The highlighted poster is raised, with its description on the right, also in Favourites.'] }
    ];
    (() => { const setV = (t) => { verText = t; const e = rail.querySelector('.rver'); if (e) e.textContent = t; }; try { const x = new XMLHttpRequest(); x.open('GET', 'appinfo.json'); x.onload = () => { try { const j = JSON.parse(x.responseText); if (j.version) setV('v' + j.version); } catch (e) { /* keep */ } }; x.send(); } catch (e) { /* keep */ } })();
    const vid = $('video'), pbar = $('pbar'), pinfo = $('pinfo'), pmsg = $('pmsg');
    let P = null, barTimer = null, saveTimer = null, infoTimer = null;
    function showBar(keep) { pbar.classList.remove('hidden'); clearTimeout(barTimer); barTimer = setTimeout(() => { pbar.classList.add('hidden'); if (P) P.bf = false; }, keep ? 9000 : 5000);
        if (P && P.relay && !window.HTAndroid) { const id = P.id; relayCall('stats', {}, (r) => { if (r && r.returnValue && P && P.id === id && !pbar.classList.contains('hidden')) { relayStats = r; drawBar(); } }); }   // for its sound tracks
        drawBar(); }
    function pbuttons() {
        if (!P) return [];
        const fk = P.type === 'live' ? ['ch', P.list[P.idx].id] : P.mk.kind === 'episode' ? ['series', P.mk.seriesId] : ['movie', P.mk.id];
        const favB = { t: (heartOn(fk[0], fk[1]) ? '♥ Favourite' : '♡ Favourite'), go() { favNow(); drawBar(); } };
        const stB = { t: 'Stats', go() { toggleInfo(); } };
        const fitB = { t: 'Picture: ' + (fitName().split(' (')[0]), go() { cycleFit(); } };
        // on or off while watching: the channel is opened again, so off behaves exactly as without the feature
        const sbB = { t: 'Smart buffer: ' + (opts.smart ? 'on' : 'off'), go() {
            opts.smart = !opts.smart;  S.set('opts', opts);
            const bi = P.bi, bf = P.bf; toast('Smart buffer ' + (opts.smart ? 'on' : 'off'));
            playLive(P.list, P.idx); P.bi = bi; P.bf = bf; showBar(true); } };
        const tracks = audioTracks(), extra = tracks.length > 1 || tracks.some((x) => !x.ok) ? [{ t: 'Audio: ' + (tracks.every((x) => !x.ok) ? 'not supported' : (tracks.find((x) => x.on) || tracks[0]).name), go() { openAudio(); } }] : [];
        if (P.type === 'live') return [{ t: '◀ Prev', go() { zap(-1); } }, { t: 'Next ▶', go() { zap(1); } }, favB, fitB, stB].concat(window.HTAndroid ? [sbB] : [], extra);
        return [{ t: '« 10 s', go() { vid.currentTime = Math.max(0, vid.currentTime - 10); } }, { t: vid.paused ? '▶ Play' : '❚❚ Pause', go() { if (vid.paused) vid.play(); else vid.pause(); } },
            { t: '10 s »', go() { vid.currentTime = Math.min(vid.duration || 1e9, vid.currentTime + 10); } }, favB, fitB, stB].concat(extra);
    }
    function favNow() {
        if (!P) return;
        if (P.type === 'live') { const it = P.list[P.idx]; toggleFav('ch', { id: it.id, name: it.name, icon: it.icon }); }
        else { const m = P.mk, k = m.kind === 'episode' ? 'series' : 'movie', id = m.kind === 'episode' ? m.seriesId : m.id;
            toggleFav(k, { id: id, name: m.kind === 'episode' ? m.name.replace(/ - S\d+E.*$/, '') : m.name, poster: m.poster, year: m.year, ext: m.ext, kind: k }); }
    }
    function drawBar() {
        if (!P) return;
        clear(pbar); { const tt = h('div', 't'); if (P.type === 'live') tt.appendChild(h('span', 'livebadge', 'LIVE')); tt.appendChild(document.createTextNode(P.title)); pbar.appendChild(tt); }
        if (P.type === 'live') pbar.appendChild(h('div', 's', P.epg || ''));
        else {
            const d = vid.duration || 0, t = vid.currentTime || 0;
            pbar.appendChild(h('div', 's', mmss(t) + (d ? ' / ' + mmss(d) : '') + (vid.paused ? '   (paused)' : '')));
            const bar = h('div', 'bar'), i = h('i'); i.style.width = d ? Math.min(100, t / d * 100) + '%' : '0'; bar.appendChild(i); pbar.appendChild(bar);
        }
        const row = h('div', 'pbtns'); P.btns = pbuttons();
        if (P.bi >= P.btns.length) P.bi = 0;
        P.btns.forEach((b, i) => {
            const e = h('div', 'pb' + (P.bf && i === P.bi ? ' focus' : ''), b.t);
            e.addEventListener('click', (ev) => { ev.stopPropagation(); P.bi = i; b.go(); if (!audioBox) showBar(true); });
            row.appendChild(e);
        });
        pbar.appendChild(row);
        const keys = h('div', 'k', P.type === 'live' ? 'Left / Right: change channel     Down: menu     Up: close menu     Info: stats     Red: favourite     Back: stop'
            : 'Left / Right: 10 seconds     Down: menu     Up: close menu     OK: pause     Back: stop');
        if (window.HTAndroid) keys.textContent = keys.textContent.replace('Info: stats     Red: favourite', 'Hold OK: favourite');
        pbar.appendChild(keys);
    }
    /* what the stream is: HDR / Dolby Vision / HLG and Dolby Atmos, from the stream's own list when it is played through the buffer,
       else from what the provider says about the file, else from the title; each answer says where it came from */
    function tagsOf(n) {
        n = String(n || ''); const t = {};
        if (/\b(dv|dovi|dolby[ ._-]?vision)\b/i.test(n)) t.dv = 1;
        if (/\bhdr10\+/i.test(n)) t.hdrp = 1; else if (/\bhdr(10)?\b/i.test(n)) t.hdr = 1;
        if (/\bhlg\b/i.test(n)) t.hlg = 1;
        if (/atmos/i.test(n)) t.atmos = 1;
        if (/\b(ddp|dd\+|e-?ac-?3)\b/i.test(n)) t.ddp = 1;
        if (/truehd/i.test(n)) t.truehd = 1;
        if (/\bdts[ ._-]?(hd|x)\b/i.test(n)) t.dts = 1;
        return t;
    }
    function streamInfo() {
        const r = { range: '', rangeFrom: '', audio: '', audioFrom: '' }, name = P ? (P.type === 'live' ? P.title : P.mk && P.mk.name) : '', tg = tagsOf(name);
        const mi = mp && mp.mediaInfo, lvl = mi || (window.HTAndroid ? window.HTAndroid.mediaInfo() : null);
        const pv = P && P.mk && P.mk.probe && P.mk.probe.v, pa = P && P.mk && P.mk.probe && P.mk.probe.a;
        // picture
        const vc = lvl ? String(lvl.videoCodec || '') : '', vr = lvl ? String(lvl.videoRange || '') : '';
        // read from the stream itself by the live buffer (the LG player keeps it to itself)
        const own = P && P.type === 'live' && !window.HTAndroid ? (P.relay ? relayStats && relayStats.hdr : live ? live.stats().hdr : '') : '';
        if (/^(dvh1|dvhe|dav1)/i.test(vc)) { r.range = 'Dolby Vision'; r.rangeFrom = 'stream'; }
        else if (own) { r.range = own === 'HLG' ? 'HLG HDR' : own; r.rangeFrom = 'stream'; }
        else if (/PQ/i.test(vr)) { r.range = 'HDR10'; r.rangeFrom = 'stream'; }
        else if (/HLG/i.test(vr)) { r.range = 'HLG HDR'; r.rangeFrom = 'stream'; }
        else if (/^(hvc1|hev1)\.2/i.test(vc)) { r.range = '10-bit (likely HDR)'; r.rangeFrom = 'stream'; }
        else if (pv) {
            const tr = String(pv.color_transfer || ''), tag = String(pv.codec_tag_string || '') + ' ' + String(pv.profile || '');
            if (/dvh1|dvhe|dolby/i.test(tag)) { r.range = 'Dolby Vision'; r.rangeFrom = 'file info'; }
            else if (/smpte2084/i.test(tr)) { r.range = 'HDR10'; r.rangeFrom = 'file info'; }
            else if (/arib-std-b67/i.test(tr)) { r.range = 'HLG HDR'; r.rangeFrom = 'file info'; }
            else if (/10/.test(String(pv.pix_fmt || pv.bits_per_raw_sample || ''))) { r.range = '10-bit'; r.rangeFrom = 'file info'; }
        }
        if (!r.range) {
            if (tg.dv) { r.range = 'Dolby Vision'; r.rangeFrom = 'title'; } else if (tg.hdrp) { r.range = 'HDR10+'; r.rangeFrom = 'title'; } else if (tg.hdr) { r.range = 'HDR'; r.rangeFrom = 'title'; } else if (tg.hlg) { r.range = 'HLG HDR'; r.rangeFrom = 'title'; }
        }
        if (!r.range) { r.range = 'SDR (no HDR sign found)'; r.rangeFrom = lvl || pv ? '' : ''; }
        // sound
        const ac = lvl ? String(lvl.audioCodec || '') : '';
        const nameOf = (c) => (/ec-3|eac3/i.test(c) ? 'Dolby Digital Plus' : /ac-3|ac3/i.test(c) ? 'Dolby Digital' : /truehd|mlpa/i.test(c) ? 'Dolby TrueHD' : /dts/i.test(c) ? 'DTS' : /mp4a\.40\.(2|29)|aac/i.test(c) ? 'AAC' : /mp4a\.40\.5/i.test(c) ? 'HE-AAC' : /mp4a\.6b|mp3|mpga/i.test(c) ? 'MP3' : /mp2|mp4a\.69/i.test(c) ? 'MP2' : c);
        if (ac) { r.audio = nameOf(ac) + (lvl && lvl.audioChannelCount ? ' ' + lvl.audioChannelCount + ' ch' : ''); r.audioFrom = 'stream'; }
        else if (pa) {
            const cn = String(pa.codec_name || ''); r.audio = nameOf(cn) + (pa.channels ? ' ' + pa.channels + ' ch' : '') + (/atmos/i.test(String(pa.profile || '')) || tg.atmos ? ' with Dolby Atmos' : ''); r.audioFrom = 'file info';
        }
        if (!r.audio) {
            if (tg.atmos) { r.audio = 'Dolby Atmos'; r.audioFrom = 'title'; } else if (tg.truehd) { r.audio = 'Dolby TrueHD'; r.audioFrom = 'title'; } else if (tg.ddp) { r.audio = 'Dolby Digital Plus'; r.audioFrom = 'title'; } else if (tg.dts) { r.audio = 'DTS'; r.audioFrom = 'title'; }
        }
        if (!r.audio) r.audio = 'not told by the stream';
        if (r.audioFrom === 'title' && tg.atmos && !/Atmos/.test(r.audio)) r.audio += ' (Atmos in the title)';
        return r;
    }
    function netText() {
        if (!P) return '';
        if (window.HTAndroid) return window.HTAndroid.network();
        const out = [];
        if (P.relay) {
            relayCall('stats', {}, (r) => { if (r && r.returnValue) relayStats = r; });
            const st = relayStats; if (!st || !st.on) return 'measuring...';
            return st.mbps.toFixed(1) + ' Mbps coming in' + ', joined ' + st.joins + 'x' + (st.early ? ' (' + st.early + ' early)' : '') + (st.status !== 200 && st.status ? ', provider says ' + st.status : '');
        }
        if (live) {
            const st = live.stats(), br = st.bitrate;
            out.push(st.mbps.toFixed(1) + ' Mbps coming in'); if (br) out.push('stream is ' + br.toFixed(1) + ' Mbps'); if (st.reconnects) out.push('joined ' + st.reconnects + 'x');
            return out.join(', ');
        }
        {
            let be = 0; try { if (vid.buffered.length) be = vid.buffered.end(vid.buffered.length - 1); } catch (e) { /* none */ }
            if (!isFinite(be)) return 'live stream';
            const now = Date.now(), pr = P.net;
            if (pr && now - pr.at >= 3000) {
                const fill = Math.max(0, (be - pr.be) / ((now - pr.at) / 1000) + (vid.paused ? 0 : 1));     // seconds of picture loaded per second
                const br = P.mk && P.mk.probe && P.mk.probe.br ? P.mk.probe.br / 1000 : 0;                 // file bitrate, kbps -> Mbps
                P.netTxt = br ? (fill * br).toFixed(1) + ' Mbps loading (file about ' + br.toFixed(1) + ' Mbps)' : fill.toFixed(1) + 'x real time loading'; P.net = { be: be, at: now };
            } else if (!pr) P.net = { be: be, at: now };
            if (P.netTxt) out.push(P.netTxt);
            const c = navigator.connection; if (c && c.downlink) out.push('line about ' + c.downlink + ' Mbps');
        }
        return out.join(', ') || 'measuring...';
    }
    function encodingText() {
        if (!P) return '-';
        if (window.HTAndroid) return window.HTAndroid.encoding();
        if (P.type === 'file') { const pr = P.mk && P.mk.probe; const v = pr && pr.v && pr.v.codec_name, a = pr && pr.a && pr.a.codec_name; return v || a ? (v || '?') + ' / ' + (a || '?') : 'not told by the provider'; }
        const e = P.relay ? relayStats && relayStats.encoding : live ? live.stats().encoding : '';
        return e || (P.relay || live ? 'reading...' : 'not known on the direct stream');
    }
    /* the TV's own player gives no count: say so instead of 0. The player in this page (mp) does count, so there a 0 is real */
    function framesText(q) {
        if (!q) return 'n/a';
        if (!mp && !window.HTAndroid && !q.totalVideoFrames && !q.droppedVideoFrames && vid.currentTime > 0) return 'not reported by this TV';
        return q.totalVideoFrames + ' shown, ' + q.droppedVideoFrames + ' dropped';
    }
    function stat() {
        if (pinfo.classList.contains('hidden')) return;
        const q = vid.getVideoPlaybackQuality ? vid.getVideoPlaybackQuality() : null; let buf = 0;
        try { if (vid.buffered.length) buf = vid.buffered.end(vid.buffered.length - 1) - vid.currentTime; } catch (e) { /* none */ }
        if (!isFinite(buf) || buf < 0) buf = 0;
        const rows = [['Format', window.HTAndroid ? 'Android player' : P && P.src ? (P.smooth ? P.relay ? 'Smooth (TV player)' : 'Smooth (buffered)' : /\.m3u8/.test(P.src) ? 'HLS (m3u8)' : /\/live\//.test(P.src) ? 'Original (ts)' : 'File') : ''], ['Encoding', encodingText()], ['Video', (vid.videoWidth || '?') + ' x ' + (vid.videoHeight || '?')], ['Dynamic range', (() => { const r = streamInfo(); return r.range + (r.rangeFrom ? ' (' + r.rangeFrom + ')' : ''); })()], ['Audio', (() => { const r = streamInfo(); return r.audio + (r.audioFrom ? ' (' + r.audioFrom + ')' : ''); })()], ['Sound tracks', (() => { const t = audioTracks(); return t.length > 1 ? t.map((x) => (x.on ? '[' + x.label + ']' : x.label)).join(', ') : 'one'; })()], ['Buffer', window.HTAndroid ? (opts.smart && P && P.type === 'live' ? 'smart buffer, ' + Math.round(buf) + ' s ahead' : 'holds up to 30 s ahead') : P && P.type === 'live' ? (P.relay ? 'on (TV player)' + (relayStats && relayStats.on ? (relayStats.reserve ? ', smart buffer ' + Math.round(relayStats.ahead) + ' s' : ', holding ' + relayStats.heldMB.toFixed(0) + ' MB') : '') : P.smooth ? (live ? 'on, holding ' + Math.round(live.queued() + buf) + ' s' : 'filling') : 'off: ' + (P.why || '-')) : '-'], ['Network', netText()], ['This TV', (window.matchMedia && window.matchMedia('(dynamic-range: high)').matches ? 'can show HDR' : 'HDR not reported')], ['Buffer ahead', buf.toFixed(1) + ' s'],
            ['Frames', framesText(q)], ['State', vid.paused ? 'paused' : (vid.readyState < 3 ? 'buffering' : 'playing')], ['Stalls', String(P ? P.stalls || 0 : 0)], ['Auto restarts', String(P ? P.fixes || 0 : 0)]];
        clear(pinfo); rows.forEach((r) => { const d = h('div'); d.appendChild(h('span', '', r[0])); d.appendChild(document.createTextNode(r[1])); pinfo.appendChild(d); });
    }
    function toggleInfo() {
        if (pinfo.classList.contains('hidden')) { pinfo.classList.remove('hidden'); stat(); infoTimer = setInterval(stat, 1000); } else { pinfo.classList.add('hidden'); clearInterval(infoTimer); }
        opts.statsOn = !pinfo.classList.contains('hidden'); S.set('opts', opts);     // stays as chosen: other channels, next time
    }
    /* Live with a cushion. LiveBuf (livebuf.js) reads the stream, reconnects by itself, leaves out what the provider sends
       twice and holds the rest in memory. mpegts.js takes it from there a few seconds ahead of the picture, as one unbroken
       stream. If anything cannot work, the plain stream is played as before, and that channel stays plain for half an hour. */
    let mp = null, live = null, fillTimer = null, frameTimer = null;
    const noBuf = {}, RETRY = 1800e3, REFUSED = 6 * 3600e3;                     // how long a channel goes without the buffer before it is tried again
    const bufOff = (id) => { const n = noBuf[id]; if (n && Date.now() - n.at > RETRY) delete noBuf[id]; return noBuf[id] ? noBuf[id].why : ''; };
    /* First choice: the relay (a small service in this app, ../ht_iptv_relay) does the joining and the TV's own player shows it,
       so every format the TV can play works. Without it, or if it fails, the buffer in this page is used, then the direct stream. */
    let relayId = null, relayTimer = null, relayStats = null, relayDead = localStorage.getItem('ht.relayoff') === '1' ? 'relay off' : '';
    const noRelay = {};
    /* channels and films with more than one sound track: the one chosen is remembered (a series keeps it for all episodes) */
    const liveKey = (id) => 'live:' + id;
    const playKey = () => (!P ? '' : P.type === 'live' ? liveKey(P.id) : P.mk ? (P.mk.kind === 'episode' ? 'series:' + P.mk.seriesId : 'movie:' + P.mk.id) : '');
    const audioKept = (key) => S.get(own('audio'), {})[key];
    const audioIndex = (key) => { const k = audioKept(key); return k ? k.i : undefined; };
    function keepAudio(key, i, lang) { const m = S.get(own('audio'), {}); m[key] = { i: i, lang: lang || '' }; S.set(own('audio'), m); }
    const LANGUAGES = { eng: 'English', dut: 'Dutch', nld: 'Dutch', hin: 'Hindi', ger: 'German', deu: 'German', fre: 'French', fra: 'French', spa: 'Spanish', ita: 'Italian', por: 'Portuguese', pol: 'Polish', tur: 'Turkish', ara: 'Arabic', pan: 'Punjabi', urd: 'Urdu', tam: 'Tamil', tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada', ben: 'Bengali', rus: 'Russian', swe: 'Swedish', nor: 'Norwegian', dan: 'Danish' };
    /* Android gives two letters */
    Object.entries({ en: 'eng', nl: 'dut', hi: 'hin', de: 'ger', fr: 'fre', es: 'spa', it: 'ita', pt: 'por', pl: 'pol', tr: 'tur', ar: 'ara', pa: 'pan', ur: 'urd', ta: 'tam', te: 'tel', ml: 'mal', kn: 'kan', bn: 'ben', ru: 'rus', sv: 'swe', no: 'nor', da: 'dan' }).forEach((x) => { LANGUAGES[x[0]] = LANGUAGES[x[1]]; });
    function audioTracks() {
        let list = [];
        try {
            if (window.HTAndroid) list = window.HTNative.audioTracks ? JSON.parse(window.HTNative.audioTracks()) : [];
            else if (P && P.type === 'live' && (P.relay || live)) {
                const t = (P.relay ? relayStats && relayStats.audio : live.stats().audio) || [], kept = audioIndex(playKey()), on = kept < t.length ? kept : 0;
                list = t.map((x, i) => ({ lang: x.lang, kind: x.kind, on: i === on }));
            } else if (vid.audioTracks) list = Array.from(vid.audioTracks).map((x) => ({ lang: x.language, kind: x.label, on: x.enabled }));
        } catch (e) { list = []; }
        return list.map((x, i) => { const l = String(x.lang || '').toLowerCase(), name = LANGUAGES[l] || (l && l !== 'und' ? l.toUpperCase() : 'Track ' + (i + 1));
            return { name: name, lang: l, kind: x.kind || '', label: name + (x.kind ? ' \u00b7 ' + x.kind : ''), on: !!x.on, ok: x.ok !== false }; });
    }
    /* the track chosen last time, for the players that list the tracks themselves (the buffers are opened with it already) */
    function applyAudio() {
        if (!P || (!window.HTAndroid && P.type === 'live' && (P.relay || live))) return;
        const k = audioKept(playKey()); if (!k) return;
        const t = audioTracks(); if (t.length < 2) return;
        let i = k.lang ? t.findIndex((x) => x.lang === k.lang) : -1; if (i < 0) i = k.i;
        if (i >= t.length || t[i].on || !t[i].ok) return;
        if (window.HTAndroid) window.HTNative.audioPick(i); else Array.from(vid.audioTracks).forEach((x, n) => { x.enabled = n === i; });
    }
    function chooseAudio(i) {
        const t = audioTracks(); if (!t[i]) return;
        if (!t[i].ok) { toast(t[i].name + ' cannot be played: ' + noSoundText(t[i].kind), 7000); return; }       // picking it would stop the channel
        keepAudio(playKey(), i, t[i].lang); toast('Sound: ' + t[i].label);
        if (window.HTAndroid) { window.HTNative.audioPick(i); setTimeout(drawBar, 500); return; }
        if (P.type === 'live' && (P.relay || live)) {                       // the stream is opened again with that track
            if (!t[i].on) { const bi = P.bi, bf = P.bf; startVideo(urlLive(P.id, 'ts')); P.bi = bi; P.bf = bf; }
        } else Array.from(vid.audioTracks).forEach((x, n) => { x.enabled = n === i; });
    }
    /* the list of sound tracks, over the picture: up and down to move, OK to choose, Back to leave */
    let audioBox = null;
    function closeAudio() { if (audioBox) { audioBox.remove(); audioBox = null; } }
    function openAudio() {
        const t = audioTracks(); if (t.length < 2 && !t.some((x) => !x.ok)) return;
        closeAudio(); const box = h('div', 'alist'); box.appendChild(h('h3', '', 'Sound')); audioBox = box;
        let at = Math.max(0, t.findIndex((x) => x.on));
        const rows = t.map((x, i) => {
            const e = h('div', 'ar', (x.on ? '\u2713  ' : '') + x.label + (x.ok ? '' : ' (not supported)'));
            if (!x.ok) e.style.opacity = '.45';
            e.addEventListener('click', (ev) => { ev.stopPropagation(); box._pick(i); });
            box.appendChild(e); return e;
        });
        const paint = () => rows.forEach((e, i) => e.classList.toggle('focus', i === at));
        box._pick = (i) => { closeAudio(); chooseAudio(i); showBar(true); };
        box._key = (k) => {
            if (k === K.UP || k === K.DOWN) { at = Math.max(0, Math.min(rows.length - 1, at + (k === K.UP ? -1 : 1))); paint(); rows[at].scrollIntoView({ block: 'nearest' }); }
            else if (k === K.OK) box._pick(at);
            else if (k === K.BACK || k === K.ESC || k === K.BS || k === K.STOP || k === K.LEFT) { closeAudio(); showBar(true); }
        };
        paint(); $('player').appendChild(box); clearTimeout(barTimer);
    }
    /* a channel found to carry several sound tracks gets a tag on its tile and in the lists */
    function markMulti(id, n) {
        if (!(n > 0)) return;
        const t = seen[id] || { res: '', sound: '', hdr: '' }, m = n > 1 ? 'MULTI AUDIO' : '';
        if ((t.multi || '') === m) return;
        t.multi = m; seen[id] = t; S.set(own('seen'), seen);
        document.querySelectorAll('[data-fav="ch:' + id + '"]').forEach((c) => drawTags(c, id));
        const side = pvId === id && main.querySelector('.favside .pvtags');          // the panel beside the preview
        if (side && m) sideTags(side, id);
    }
    /* channels whose stream the TV's player refused from the relay are remembered for some hours, not for good: a slow start can look like a refusal */
    const lately = (at, ms) => at > 1 && Math.abs(Date.now() - at) < ms;
    const appOnly = (id) => lately(noRelay[id], RETRY) || lately(S.get(own('appbuf'), {})[id], REFUSED);
    function markAppOnly(id) { const m = S.get(own('appbuf'), {}); for (const k in m) if (!lately(m[k], REFUSED)) delete m[k]; m[id] = Date.now(); S.set(own('appbuf'), m); }
    const canBuffer = () => !!(window.mpegts && window.HTLive && window.fetch && window.mpegts.isSupported());
    function relayCall(method, params, done) {
        let bridge = null, timer = null, over = false;
        const end = (r) => { if (over) return; over = true; clearTimeout(timer); if (done) done(r); bridge = null; };
        try {
            bridge = new window.PalmServiceBridge();
            bridge.onservicecallback = (t) => { let r = null; try { r = JSON.parse(t); } catch (e) { /* not an answer */ } end(r); };
            timer = setTimeout(() => end(null), 6000);
            bridge.call('luna://com.harrytech.iptv.relay/' + method, JSON.stringify(params || {}));
        } catch (e) { end(null); }
    }
    function startRelay(ts) {
        const pid = P.id, nth = P.nth = (P.nth || 0) + 1, mine = () => P && P.id === pid && P.nth === nth;
        P.src = ts; P.smooth = true; P.relay = true; relayStats = null;
        pmsg.textContent = 'Opening...'; pmsg.classList.remove('hidden');
        relayCall('open', { url: ts, agent: navigator.userAgent, audio: audioIndex(liveKey(pid)) }, (r) => {
            if (!mine()) { if (r && r.id && !(P && P.relay)) relayCall('close', { id: r.id }); return; }
            if (!r || !r.returnValue || !r.url) { relayDead = 'relay did not start' + (r && r.errorText ? ': ' + r.errorText : ''); startVideo(ts); return; }
            relayId = r.id;
            const play = () => {
                vid.src = r.url; vid.load();
                const p = vid.play(); if (p && p.catch) p.catch(() => { /* the bar shows, OK plays */ });
                relayTimer = setTimeout(() => { if (mine() && !vid.paused && !(vid.currentTime > 0)) relayFail('no picture through the relay'); }, 15000);
            };
            play();
        });
    }
    /* Smart buffer (Google TV): a reserve is collected before the picture starts, which then plays at normal speed that far behind live */
    const TARGET = 20;
    let smartTimer = null;
    /* Google TV: the Android player takes in what the server sends while it is paused */
    function smartAndroid(pid) {
        clearInterval(smartTimer); const since = Date.now(); vid.pause(); pmsg.textContent = 'Building a reserve...'; pmsg.classList.remove('hidden');
        smartTimer = setInterval(() => {
            if (!P || P.id !== pid) { clearInterval(smartTimer); return; }
            const ahead = vid.buffered.length ? vid.buffered.end(0) - vid.currentTime : 0;
            if (ahead < TARGET && Date.now() - since < 45000) { pmsg.textContent = 'Building a reserve... ' + Math.round(ahead) + ' s'; return; }
            clearInterval(smartTimer); pmsg.classList.add('hidden'); const p = vid.play(); if (p && p.catch) p.catch(() => {});
        }, 1000);
    }
    function relayFail(why) { if (!P || !P.relay) return; noRelay[P.id] = Date.now(); startVideo(urlLive(P.id, 'ts')); }
    function killHls() {
        clearInterval(fillTimer); fillTimer = null; clearTimeout(frameTimer); frameTimer = null; clearTimeout(relayTimer); relayTimer = null; clearInterval(smartTimer); smartTimer = null;
        if (relayId) { relayCall('close', { id: relayId }); relayId = null; }
        if (live) { try { live.stop(); } catch (e) { /* gone */ } live = null; }
        if (mp) { try { mp.destroy(); } catch (e) { /* gone */ } mp = null; }
    }
    function frames() { const q = vid.getVideoPlaybackQuality ? vid.getVideoPlaybackQuality() : null; return q ? q.totalVideoFrames : 0; }
    function plainLive(why) { if (!P) return; noBuf[P.id] = { why: why || 'switched off for this channel', at: Date.now() }; P.smooth = false; P.plainFixes = 0; P.why = noBuf[P.id].why; startVideo(urlLive(P.id, 'ts'), true); }
    function startBuffered() {
        if (!P || !P.smooth || !live || mp) return;
        clearInterval(fillTimer); fillTimer = null; pmsg.classList.add('hidden');
        try {
            makePlayer((why) => plainLive(why));
            const from = frames(), nth = P.nth;
            frameTimer = setTimeout(() => { if (P && P.smooth && P.nth === nth && !vid.paused && frames() <= from) plainLive('no picture with the buffer'); }, 15000);
        } catch (e) { plainLive('start: ' + e); }
    }
    function makePlayer(failed) {
            const M = window.mpegts;
            vid.removeAttribute('src'); vid.load();
            mp = M.createPlayer({ type: 'mpegts', isLive: true, url: 'http://local.invalid/live.ts' }, { customLoader: window.HTLive.loaderFor(M, live, vid, 12),
                enableWorker: false, enableStashBuffer: false, lazyLoad: false, liveBufferLatencyChasing: false,
                autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 20, autoCleanupMinBackwardDuration: 10 });
            const made = mp;      // leave the library's own call first, then close the player
            mp.on(M.Events.ERROR, (type, detail) => { try { console.log('mpegts ' + type + ' ' + detail); } catch (e) { /* no console */ } setTimeout(() => { if (mp === made) failed('player: ' + detail); }, 0); });
            mp.attachMediaElement(vid); mp.load();
            const p = vid.play(); if (p && p.catch) p.catch(() => { /* the bar shows, OK plays */ });
    }
    function startVideo(src, plain) {
        if (P && !P.born) P.born = Date.now();                       // the no-answer message counts from here
        P.src = src; pmsg.classList.add('hidden'); killHls(); P.openedAt = Date.now(); P.flow = null;
        const M = window.mpegts, can = !!(M && window.HTLive && window.fetch && M.isSupported());
        const notTs = isM3u() && !/\.ts(\?|$)/i.test(src);
        P.relay = false;
        if (P.type === 'live' && !plain && opts.buf > 0 && window.PalmServiceBridge && !relayDead && !appOnly(P.id) && !bufOff(P.id) && !notTs) { startRelay(src.replace(/\.m3u8(\?.*)?$/, '.ts')); return; }
        if (P.type === 'live' && !plain && opts.buf > 0 && can && !bufOff(P.id) && !notTs) {
            try {
                const ts = src.replace(/\.m3u8(\?.*)?$/, '.ts'), pid = P.id, nth = P.nth = (P.nth || 0) + 1;
                P.src = ts; P.smooth = true;
                live = new window.HTLive.LiveBuf(ts, { maxBytes: 100e6, audio: audioIndex(liveKey(pid)) }); live.start();
                const t0 = Date.now();
                pmsg.textContent = 'Opening...'; pmsg.classList.remove('hidden');
                fillTimer = setInterval(() => {
                    if (!P || P.id !== pid || P.nth !== nth || !live) return;
                    const sec = live.queued(), age = Date.now() - t0;
                    if (sec >= 6 || (sec >= 2 && age > 8000)) startBuffered();
                    else if (age > 20000) plainLive('no data');
                }, 200);
                return;
            } catch (e) { killHls(); P.smooth = false; P.src = src; P.why = 'could not start: ' + (e && e.message ? e.message : e); }
        } else if (P.type === 'live' && !plain) P.why = !(opts.buf > 0) ? 'buffer is off' : !can ? 'TV does not support it' : notTs ? 'this playlist stream is not a .ts stream' : bufOff(P.id) || 'not used';
        P.smooth = false;
        vid.removeAttribute('src'); vid.src = src; vid.load();
        if (P.type === 'live' && smart()) smartAndroid(P.id);
        const p = vid.play(); if (p && p.catch) p.catch(() => { /* autoplay refused: the bar shows, OK plays */ });
    }
    function openPlayer(p) {
        closeAudio(); stopPreview(); stopPlayer(true); clearTimeout(resTimer); $('pres').classList.add('hidden'); P = p; P.bf = false; P.bi = 0; $('player').classList.remove('hidden'); showBar();
        if (opts.statsOn && pinfo.classList.contains('hidden')) toggleInfo();
        pmsg.textContent = 'Opening...'; pmsg.classList.remove('hidden');
    }
    /* OK on the channel that is already playing in the preview: the same stream grows to full screen, nothing is opened
       again. With Smart buffer on it is opened afresh, as the reserve has to be collected first. */
    const GROW = 450;
    function previewGrows(list, idx) {
        const it = list[idx], el = $('player');
        if (smart() || pvId !== it.id) return false;
        const p = { type: 'live', list: list, idx: idx, title: it.name, id: it.id, tried: 0, bf: false, bi: 0, nth: 1, resShown: false };
        if (window.HTAndroid) {
            const url = urlLive(it.id, opts.live === 'hls' ? 'm3u8' : 'ts');
            if (!pvNative || !window.HTNative.canExpand || !window.HTNative.canExpand()) return false;
            pvNative = false; pvId = null; clearTimeout(pvTimer); P = p; P.src = url; P.smooth = false;
            vid.adopt(url); window.HTNative.expand(GROW);
            setTimeout(() => { if (P !== p) return; el.classList.remove('hidden'); grown(p); }, GROW + 30);
            return true;
        }
        if (!pvVideo || pvVideo.paused || !(pvVideo.currentTime > 0)) return false;
        clearTimeout(pvTimer); clearInterval(pvWatch); pvWatch = null; pvRun++; if (pvOff) pvOff(); pvOff = null;
        P = p; P.src = pvSrc; P.relay = !!pvRelay; P.smooth = !!pvRelay || pvApp; if (!P.smooth) P.why = 'carried on from the preview'; pvApp = false;
        relayId = pvRelay; relayStats = null; pvRelay = null; pvVideo = null; pvId = null;
        el.classList.add('growing'); el.classList.remove('mini'); el.style.left = el.style.top = el.style.width = el.style.height = '';
        setTimeout(() => { el.classList.remove('growing'); if (P === p) grown(p); }, GROW + 30);
        return true;
    }
    function grown() { setTimeout(applyAudio, 500); clearTimeout(resTimer); $('pres').classList.add('hidden'); if (P) P.resShown = false; showRes(); showBar(); if (opts.statsOn && pinfo.classList.contains('hidden')) toggleInfo(); }
    /* Back from a live channel to the list it is in: the picture glides into the preview box and keeps playing */
    function shrinksToPreview() {
        const g = main.querySelector('.favrows'), box = main.querySelector('.favwrap .pv'), el = $('player');
        if (!P || P.type !== 'live' || opts.preview === false || !g || !box || !here) return false;
        if (!(here.view === 'live' || (here.view === 'favs' && favTab === 'ch'))) return false;
        const same = g._list === P.list || (here.view === 'favs' && g._list.length === P.list.length && g._list.every((x, i) => x.id === P.list[i].id));
        if (!same) return false;                              // the list changed meanwhile: it is drawn again
        const i = P.idx, id = P.id, msg = box.querySelector('.pvmsg');
        if (window.HTAndroid) {
            if (!window.HTNative.shrink || !window.HTNative.canExpand()) return false;
        } else if ((live && !mp) || vid.paused || !(vid.currentTime > 0)) return false;
        const was = P, r = box.getBoundingClientRect();
        clearTimeout(resTimer); clearTimeout(barTimer); clearInterval(infoTimer); [$('pres'), pinfo, pbar, pmsg].forEach((e) => e.classList.add('hidden'));
        if (here.view === 'favs') S.set(own('lastfav'), id);
        P = null; pvId = id; pvBox = box; msg.textContent = '';
        if (window.HTAndroid) {
            clearInterval(smartTimer); vid.disown(); pvNative = true;
            window.HTNative.shrink(r.left / 1920, r.top / 1080, r.width / 1920, r.height / 1080, GROW);
            setTimeout(() => { if (!P) el.classList.add('hidden'); }, 60);
        } else {
            const relay = was.relay ? relayId : null; if (relay) relayId = null;
            const own2 = !relay && !!mp;               // the app's own buffer goes on as it is
            if (own2) { clearTimeout(frameTimer); frameTimer = null; clearTimeout(relayTimer); relayTimer = null; clearInterval(smartTimer); smartTimer = null; } else killHls();
            pvApp = own2; pvVideo = vid; pvSrc = was.src; pvRelay = relay; const run = ++pvRun;
            watchPreview(box, msg, id, !relay && !own2, relay || own2, () => { if (pvVideo === vid) playPreview(box, msg, id, true); });
            el.classList.add('growing');
            el.style.left = r.left + 'px'; el.style.top = r.top + 'px'; el.style.width = r.width + 'px'; el.style.height = r.height + 'px';
            setTimeout(() => { if (pvVideo === vid && pvRun === run && !P) { el.classList.remove('growing'); el.classList.add('mini'); } }, GROW + 30);
        }
        g._need(i); if (g._els[i]) setFocus(g._els[i]);
        return true;
    }
    async function playLive(list, idx) {
        const it = list[idx]; if (!it) return;
        if (!previewGrows(list, idx)) {
            openPlayer({ type: 'live', list: list, idx: idx, title: it.name, id: it.id, tried: 0 });
            startVideo(urlLive(it.id, opts.live === 'hls' ? 'm3u8' : 'ts'));
        }
        try {
            let got = []; try { got = listings(await api({ action: 'get_short_epg', stream_id: String(it.id), limit: '2' }), it.name); } catch (e) { /* the public guide may have it */ }
            const l = bestOf(got, publicOf(it.id));
            if (P && P.id === it.id && l.length) { P.epg = l.slice(0, 2).map((x, i) => (i ? 'Next ' : 'Now ') + hm(x.s) + '  ' + x.t).join('      '); drawBar(); }
        } catch (e) { /* no guide: fine */ }
    }
    function playFile(mk, from, queue) {
        const key = mk.kind + ':' + mk.id;
        openPlayer({ type: 'file', mk: mk, key: key, title: mk.name, queue: queue || [], from: from || 0 });
        startVideo(urlFile(mk.kind === 'episode' ? 'series' : 'movie', mk.id, mk.ext));
    }
    function playResume(r) { playFile(r.item, r.pos); }
    function saveResume() {
        if (!P || P.type !== 'file' || P.over || !vid.duration || !isFinite(vid.duration)) return;
        const had = resume[P.key];
        if (had && had.pos > STARTED && vid.currentTime <= STARTED) return;                                  // opened and left at once: the place stays
        resume[P.key] = { pos: vid.currentTime, dur: vid.duration, at: Date.now(), item: P.mk }; S.set(own('resume'), resume);
        if (vid.currentTime > 60) noteWatched(P.mk);
    }
    /* the picture size, top middle, for five seconds once something new starts */
    let resTimer = null;
    function showRes() {
        const w = vid.videoWidth, ht = vid.videoHeight;
        if (!P || P.resShown || !w || !ht || !(vid.currentTime > 0)) return;
        P.resShown = true;
        const name = w >= 3200 || ht >= 2000 ? '4K Ultra HD' : w >= 1800 || ht >= 1000 ? 'Full HD' : w >= 1200 || ht >= 700 ? 'HD' : 'SD';
        const el = $('pres'); el.textContent = name + '  \u00b7  ' + w + ' \u00d7 ' + ht; el.classList.remove('hidden');
        clearTimeout(resTimer); resTimer = setTimeout(() => el.classList.add('hidden'), 5000);
    }
    vid.addEventListener('timeupdate', showRes);
    /* more pictures left out than shown for eight seconds: the channel asks more than the device can do, so say it once */
    vid.addEventListener('timeupdate', () => {
        if (!P || P.type !== 'live' || P.heavyTold || !vid.getVideoPlaybackQuality) return;
        const q = vid.getVideoPlaybackQuality(), now = Date.now(), h = P.heavy;
        if (!h || q.totalVideoFrames < h.s || q.droppedVideoFrames < h.d) { P.heavy = { at: now, s: q.totalVideoFrames, d: q.droppedVideoFrames }; return; }
        if (now - h.at < 8000) return;
        if (q.droppedVideoFrames - h.d > 80 && q.droppedVideoFrames - h.d > q.totalVideoFrames - h.s) { P.heavyTold = true; toast('This channel is too heavy for this device to play smoothly. Try an HD version of it.'); }
        P.heavy = { at: now, s: q.totalVideoFrames, d: q.droppedVideoFrames };
    });
    /* Google TV: what this device cannot play is said in words; the player tells which format it is, nothing is guessed per model */
    const SOUNDS = { 'AC-3': 'Dolby Digital', 'E-AC-3': 'Dolby Digital Plus', TrueHD: 'Dolby TrueHD' };
    function noSoundText(kind) {
        const dolby = /AC-3|TrueHD|DTS|AC-4/.test(kind);
        return 'this device cannot play ' + (SOUNDS[kind] || kind || 'this kind of') + ' sound' + (dolby ? '. It needs a TV or sound bar that accepts it.' : '.');
    }
    function whyText(why, title) {
        const it = title ? 'title' : 'channel';
        if (why === '401' || why === '403') return 'Your provider refused this ' + it + ' (' + why + '). It may be in use on another device, or not in your subscription.';
        if (why === '404') return 'Your provider does not have this ' + it + ' right now (404).';
        if (/^\d+$/.test(why)) return 'Your provider has a problem with this ' + it + ' (' + why + ').';
        if (why === 'network') return 'Your provider cannot be reached. Check the internet connection.';
        if (why === 'empty') return 'Your provider sends nothing for this ' + it + ' right now.' + (title ? ' Try again later.' : '');
        if (why === 'format') return 'This ' + it + ' is damaged, or in a format this device cannot play.';
        if (/^video:/.test(why)) return 'This device cannot play the picture of this ' + it + (why.length > 6 ? ' (' + why.slice(6) + ').' : '.');
        return '';
    }
    const NEXT = ' Press left or right for another one.';
    /* what is missing from something that plays: { picture, sound } in words, '' when nothing is */
    function missing(lostPicture, why) {
        const t = audioTracks(), out = { picture: '', sound: '', tag: '' };
        if (lostPicture) out.picture = 'No picture: this device cannot play ' + lostPicture + ' video.';
        if (/^sound:/.test(why)) { out.sound = 'No sound: ' + noSoundText(why.slice(6)); out.tag = 'NO SOUND'; }
        else if (!t.length) { out.sound = 'No sound: none was found in this stream.'; out.tag = 'NO SOUND'; }
        else if (t.every((x) => !x.ok)) { out.sound = 'No sound: ' + noSoundText(t[0].kind); out.tag = 'NO SOUND: ' + (t[0].kind || '?'); }
        return out;
    }
    vid.addEventListener('timeupdate', () => {
        if (!window.HTAndroid || !P || vid.paused || vid.readyState < 3 || !(vid.currentTime > 0)) return;
        if (!P.checkAt) { P.checkAt = Date.now(); return; }
        if (Date.now() - P.checkAt < 2500) return;                    // the tracks are known, and the kept one is chosen, by now
        const m = missing(vid.lostPicture, vid.why), t = audioTracks();
        if (m.picture && pmsg.textContent !== m.picture) { pmsg.textContent = m.picture; pmsg.classList.remove('hidden'); }
        else if (!m.picture && /^No picture:/.test(pmsg.textContent)) { pmsg.textContent = ''; pmsg.classList.add('hidden'); }
        let say = m.sound;
        if (!say) {                                                    // another track plays than the first one, or the one chosen before
            const k = audioKept(playKey()), on = t.find((x) => x.on), want = (k && ((k.lang && t.find((x) => x.lang === k.lang)) || t[k.i])) || t[0];
            if (on && want && !want.ok) say = want.name + (want.kind ? ' (' + want.kind + ')' : '') + ' sound is not supported on this device. You hear ' + on.label + '.';
        }
        if (say === (P.soundSaid || '')) return;
        P.soundSaid = say; if (say) toast(say, 8000);
        if (!pbar.classList.contains('hidden')) drawBar();
    });
    /* a channel that sends sound and no picture says so, instead of a black screen (after 4 s of playing: the picture's size comes a moment late) */
    const AUDIO_ONLY = 'Audio only: this channel sends no picture right now';
    let aoFor = null, aoSince = 0;
    function audioOnly(key, el, none) {
        if (!none) { if (el.textContent === AUDIO_ONLY) { el.textContent = ''; if (el === pmsg) el.classList.add('hidden'); } aoFor = null; return; }
        if (aoFor !== key) { aoFor = key; aoSince = Date.now(); }
        if (Date.now() - aoSince < 4000 || el.textContent === AUDIO_ONLY && !el.classList.contains('hidden')) return;
        el.textContent = AUDIO_ONLY; el.classList.remove('hidden');
    }
    vid.addEventListener('timeupdate', () => {
        if (!(vid.currentTime > 0) || vid.paused || vid.readyState < 3) return;
        const none = window.HTAndroid ? vid.soundOnly : !vid.videoWidth;
        if (P) { if (P.type === 'live') audioOnly('p' + P.id, pmsg, none); }
        else if (pvVideo === vid && pvId !== null && pvMsg) audioOnly('v' + pvId, pvMsg, none);
    });
    vid.addEventListener('timeupdate', () => { if (!P && pvVideo === vid && pvId !== null && vid.currentTime > 0) previewSize(pvId, vid.videoWidth, vid.videoHeight); });
    vid.addEventListener('timeupdate', () => { if (P && Date.now() - (P.seenAt || 0) > 3000) { P.seenAt = Date.now(); noteSeen(); } });
    function stopPlayer(silent) {
        closeAudio();
        if (!silent && shrinksToPreview()) return;
        clearTimeout(resTimer); $('pres').classList.add('hidden'); saveResume(); clearTimeout(barTimer); clearInterval(infoTimer); pinfo.classList.add('hidden');
        killHls(); try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch (e) { /* ignore */ }
        $('player').classList.remove('mini', 'growing'); $('player').style.cssText = '';
        if (!silent && P && P.type === 'live' && here && here.view === 'favs') S.set(own('lastfav'), P.id);
        const was = P;
        P = null; $('player').classList.add('hidden'); pbar.classList.add('hidden'); pmsg.classList.add('hidden');
        if (!silent && was && here && here.view === 'live') {
            const g = main.querySelector('.favrows');
            if (g && g._list === was.list) { g._need(was.idx); if (g._els[was.idx]) setFocus(g._els[was.idx]); }
        }
        if (!silent && here && here.view === 'multi' && multi) {                  // back from full screen: the pictures start again
            startTiles(1500); setFocus(multi.tiles[multi.back || 0].el);
        }
        if (!silent && here && (here.view === 'favs')) redraw(favTab === 'ch' ? null : spot(cur));
        const sv = !silent && main.querySelector('.shelves');
        if (sv && sv._cont) sv._cont();
        const dt = !silent && was && was.type === 'file' && main.querySelector('.detail');
        if (dt && dt._again) dt._again(was.mk.id);
    }
    /* a preview whose box has left the screen (another tab or page) stops at once */
    new MutationObserver(() => { if (pvBox && !pvBox.isConnected && (pvVideo || pvNative)) stopPreview(); }).observe(main, { childList: true, subtree: true });
    vid.addEventListener('loadedmetadata', () => { if (P && P.type === 'file' && P.from > 0) { try { vid.currentTime = P.from; } catch (e) { /* ignore */ } P.from = 0; } pmsg.classList.add('hidden'); });
    vid.addEventListener('playing', () => { pmsg.classList.add('hidden'); setTimeout(applyAudio, 800); if (P) P.fault = ''; if (P && P.type === 'live') { P.played = true; setDead(P.id, false); } });
    vid.addEventListener('waiting', () => { if (P) { P.stalls = (P.stalls || 0) + 1; if (P.type === 'live' && P.played) (P.stops = P.stops || []).push(Date.now()); checkSlow(); pmsg.textContent = waitText(); pmsg.classList.remove('hidden'); } });
    /* a channel that keeps stopping because less than real time arrives: said in words, as no buffer can help. Seconds of
       video received are compared with the clock over the last half minute. A much faster start shows the line itself is quick enough. */
    const SLOW = { every: 2000, span: 24000, keep: 34000 };
    const slowText = () => 'This channel is arriving too slowly' + (P.quick ? ' from your provider.' : P.measured ? '. Check your internet connection.' : '.') + '\nAnother version of it, such as HD, may play better.';
    const waitText = () => (P && P.type === 'live' && P.slow ? 'Buffering...\n' + slowText() : 'Buffering...');
    /* seconds the TV still has to play: the relay connects again in time when that runs low */
    function ahead() { try { const b = vid.buffered, x = b.length ? b.end(b.length - 1) - vid.currentTime : 0; return P.played && isFinite(x) ? Math.max(0, x) : undefined; } catch (e) { return undefined; } }
    function received() {                                         // seconds of video that came in, on any scale
        if (P.relay) { const id = P.id; relayCall('stats', { ahead: ahead() }, (r) => { if (r && r.returnValue && P && P.id === id) relayStats = r; }); return relayStats && relayStats.on ? relayStats.seconds : null; }
        if (live) return live.released() + live.queued();
        try { const e = vid.buffered.length ? vid.buffered.end(vid.buffered.length - 1) : null; return e !== null && isFinite(e) && e > 0 ? e : null; } catch (e) { return null; }
    }
    function checkSlow() {
        const f = P && P.flow; if (!f || f.length < 2) return;
        const a = f[0], z = f[f.length - 1], sec = (z.at - a.at) / 1000, stops = (P.stops || []).filter((x) => x >= a.at);
        if (sec * 1000 < SLOW.span) return;
        const rate = (z.got - a.got) / sec;
        if (rate >= 0.95) P.slow = false;
        else if (rate > 0.05 && rate < 0.88 && stops.length >= 2 && stops[stops.length - 1] - stops[0] >= 5000) P.slow = true;
    }
    setInterval(() => {
        if (!P || P.type !== 'live' || vid.paused) { if (P) P.flow = null; return; }
        const now = Date.now(), got = received(); if (got === null) return;
        const f = P.flow = P.flow || [], last = f[f.length - 1];
        if (!last && P.openedAt) {                                                                              // what came at once on opening
            const at = now - P.openedAt; P.openedAt = 0;
            if (at < 12000) { P.measured = true; if (got - (window.HTAndroid ? vid.currentTime : 0) > Math.max(6, 2.5 * at / 1000)) P.quick = true; }
        }
        if (last && got < last.got - 1) f.length = 0;                                                           // opened again: a new count
        else if (last && got - last.got > 2.5 * (now - last.at) / 1000 && now - last.at > 1000) P.quick = true;
        f.push({ at: now, got: got }); while (f.length > 2 && now - f[0].at > SLOW.keep) f.shift();
        checkSlow(); if (/^Buffering\.\.\./.test(pmsg.textContent) && pmsg.textContent !== waitText()) pmsg.textContent = waitText();
    }, SLOW.every);
    vid.addEventListener('timeupdate', () => { if (P && P.type === 'file' && !pbar.classList.contains('hidden')) drawBar(); });
    vid.addEventListener('ended', () => {
        if (P && P.type === 'live') { P.fixes = (P.fixes || 0) + 1; startVideo(urlLive(P.id, /\.m3u8/.test(P.src) ? 'm3u8' : 'ts')); return; }
        if (!P || P.type !== 'file') return;
        if (vid.duration > 0 && vid.currentTime > STARTED && vid.currentTime < vid.duration * 0.9) { stopPlayer(); toast('The provider stopped sending. Your place is kept.'); return; }     // cut off half way is not watched
        noteWatched(P.mk); P.over = true;                                     // watched to the end: nothing to go on with
        const key = P.key; if (resume[key]) delete resume[key]; S.set(own('resume'), resume);
        if (P.queue.length) { const n = P.queue.shift(), q = P.queue; playFile(n, 0, q); } else stopPlayer();
    });
    vid.addEventListener('error', () => {
        if (!P) return;
        if (vid.why && (!P.fault || /^video:/.test(vid.why))) P.fault = vid.why;                 // the first reason counts, unless the picture is the reason
        if (P.type === 'live' && P.relay) { if (vid.error && vid.error.code === 4 && relayStats && relayStats.pieces >= 2) markAppOnly(P.id); relayFail('the TV player refused the relay stream'); return; }
        if (P.type === 'live' && P.smooth) { plainLive('player: video error'); return; }
        if (P.type === 'live' && P.tried === 0 && !(opts.live !== 'hls' && noHls())) { P.tried = 1; const ext = opts.live === 'hls' ? 'ts' : 'm3u8'; pmsg.textContent = 'Trying the other stream format...'; pmsg.classList.remove('hidden'); startVideo(urlLive(P.id, ext)); return; }
        if (P.type === 'live' && !P.played) setDead(P.id, true);
        const why = whyText(P.fault || vid.why || '', P.type !== 'live');
        pmsg.textContent = P.type === 'live' ? (why || 'This channel will not play.') + NEXT : why || 'This title will not play on the TV (' + P.mk.ext + ').'; pmsg.classList.remove('hidden'); showBar();
    });
    $('player').addEventListener('mousemove', () => { if (P) showBar(P.bf); });
    $('player').addEventListener('click', () => { if (P) showBar(); });
    /* a live channel that stops moving is opened again by itself: after 7 s without progress the same stream again,
       the next time the other format, then back and forth; a film is left alone (it may be paused or buffering on purpose) */
    let wdPos = -1, wdAt = 0;
    setInterval(() => {
        if (!P || P.type !== 'live') { wdPos = -1; return; }
        const t = vid.currentTime, now = Date.now();
        if (!P.born) P.born = now;
        if (!P.played && !(t > 0) && now - P.born >= DEAD_AFTER && !P.deadTold && !arriving()) {
            P.deadTold = true;
            setDead(P.id, true); pmsg.textContent = (whyText(vid.why || P.fault || '') || 'This channel does not answer.') + NEXT; pmsg.classList.remove('hidden'); showBar();
        }
        if (vid.paused && !P.bf && vid.readyState > 2) { wdPos = t; wdAt = now; return; }
        if (mp && P.smooth && t === wdPos && now - wdAt >= 3000) { const b = vid.buffered; for (let i = 0; i < b.length; i++) if (b.start(i) > t + 0.05) { vid.currentTime = b.start(i) + 0.05; return; } }   // step over a hole
        if (t !== wdPos) { if (t > 0 && wdPos >= 0) P.played = true; wdPos = t; wdAt = now; if (P.fixing) { P.fixing = false; pmsg.classList.add('hidden'); } return; }
        if (fillTimer) { wdAt = now; return; }                       // still filling the cushion: not stuck
        if (now - wdAt < (P.smooth || window.HTAndroid ? 20000 : 7000) || P.src === undefined) return;
        wdAt = now; P.fixes = (P.fixes || 0) + 1; P.fixing = true;
        if (!P.played && P.fixes >= 3) setDead(P.id, true);          // it never started, however it was tried
        pmsg.textContent = 'Stream stopped, reconnecting...'; pmsg.classList.remove('hidden');
        if (P.relay && P.fixes % 2 === 0) { P.tried = 1; relayFail('kept stopping through the relay'); return; }
        if (P.smooth && P.fixes % 3 === 0) { P.tried = 1; plainLive('kept stopping with the buffer'); return; }
        if (P.smooth) { startVideo(urlLive(P.id, 'ts')); return; }
        /* straight from the provider it keeps stopping too: back to the buffer */
        P.plainFixes = (P.plainFixes || 0) + 1;
        if (!window.HTAndroid && opts.buf > 0 && P.plainFixes >= 3 && P.played) { P.plainFixes = 0; delete noBuf[P.id]; delete noRelay[P.id]; startVideo(urlLive(P.id, 'ts')); return; }
        const other = /\.m3u8/.test(P.src) || noHls() ? 'ts' : 'm3u8', ext = P.fixes % 3 === 0 ? other : (/\.m3u8/.test(P.src) ? 'm3u8' : 'ts');
        startVideo(urlLive(P.id, ext), true); P.tried = 1;
    }, 2000);
    function zap(d) {
        if (!P || P.type !== 'live') return;
        const n = P.idx + d; if (n < 0 || n >= P.list.length) return; playLive(P.list, n);
    }

    /* ---------- keys ---------- */
    const K = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, BACK: 461, ESC: 27, BS: 8, RED: 403, INFO: 457, PLAY: 415, PAUSE: 19, STOP: 413, FF: 417, RW: 412, CHUP: 427, CHDN: 428 };
    document.addEventListener('keydown', (e) => {
        const k = e.keyCode;
        if (P) {                                                        // watching
            e.preventDefault();
            if (audioBox) { audioBox._key(k); return; }
            if (k === K.BACK || k === K.ESC || k === K.BS || k === K.STOP) { stopPlayer(); return; }
            if (k === K.INFO) { toggleInfo(); return; }
            if (k === K.RED) { favNow(); showBar(); return; }
            if (k === 404) { cycleFit(); showBar(); return; }   // green
            const menu = P.bf && !pbar.classList.contains('hidden');      // the buttons are open
            if (menu) {
                if (k === K.LEFT) { P.bi = (P.bi + P.btns.length - 1) % P.btns.length; showBar(true); return; }
                if (k === K.RIGHT) { P.bi = (P.bi + 1) % P.btns.length; showBar(true); return; }
                if (k === K.OK) { const x = P.btns[P.bi]; if (x) x.go(); if (P && !audioBox) showBar(true); return; }
                if (k === K.DOWN) { showBar(true); return; }
            }
            if (k === K.UP) { P.bf = false; clearTimeout(barTimer); pbar.classList.add('hidden'); return; }      // close the menu
            if (k === K.DOWN) { P.bf = true; P.bi = 0; showBar(true); return; }                                // open the menu
            if (k === K.CHUP) { if (P.type === 'live') zap(-1); return; }
            if (k === K.CHDN) { if (P.type === 'live') zap(1); return; }
            if (P.type === 'live') {
                if (k === K.LEFT) { zap(-1); return; }
                if (k === K.RIGHT) { zap(1); return; }
                if (k === K.OK) { P.bf = true; P.bi = 0; showBar(true); return; }
            } else {
                if (k === K.LEFT || k === K.RW) { vid.currentTime = Math.max(0, vid.currentTime - 10); showBar(); return; }
                if (k === K.RIGHT || k === K.FF) { vid.currentTime = Math.min(vid.duration || 1e9, vid.currentTime + 10); showBar(); return; }
                if (k === K.OK || k === K.PLAY || k === K.PAUSE) { if (k === K.PAUSE || (k === K.OK && !vid.paused)) vid.pause(); else vid.play(); showBar(); return; }
            }
            showBar(); return;
        }
        const inInput = cur && cur.tagName === 'INPUT';
        const isBack = k === K.BACK || k === K.ESC || (k === K.BS && !inInput);
        if (moving) {
            e.preventDefault(); const n = moving.parentNode._rows;
            if (isBack || (k === K.OK && !e.repeat && !okHeld)) endMove(); else if (k === K.UP) moveBy(-1); else if (k === K.DOWN) moveBy(1); else if (k === K.LEFT) moveBy(-n); else if (k === K.RIGHT) moveBy(n);
            return;
        }
        if (menuEl) {                                            // the menu keeps the highlight until it is closed
            if (isBack) { e.preventDefault(); menuEl._back(); return; }
            if (menuEl._side && (k === K.LEFT || k === K.RIGHT)) { e.preventDefault(); menuEl._side(k === K.LEFT ? -1 : 1); return; }
            if (k === K.UP || k === K.DOWN) { e.preventDefault(); const l = Array.prototype.slice.call(menuEl.querySelectorAll('.f')); setFocus(l[Math.max(0, Math.min(l.length - 1, l.indexOf(cur) + (k === K.UP ? -1 : 1)))]); return; }
            if (k === K.OK && cur && !inInput) { e.preventDefault(); if (!e.repeat && !okHeld && cur._ok) cur._ok(); }
            return;
        }
        if (multi && multi.full !== null && !P && (k === K.LEFT || k === K.RIGHT || k === K.UP || k === K.DOWN)) { e.preventDefault(); return; }
        if (cur && cur._hold && (k === K.LEFT || k === K.RIGHT || k === K.UP || k === K.DOWN)) {      // the channel list: numbered down the columns
            const g = cur.parentNode, i = g._els.indexOf(cur), R = g._rows, len = g._els.length;
            const to = (j) => { e.preventDefault(); g._need(j); setFocus(g._els[j]); };
            if (k === K.UP && i % R) { to(i - 1); return; }
            if (k === K.DOWN) { e.preventDefault(); if (i % R < R - 1 && i + 1 < len) to(i + 1); return; }
            if (k === K.LEFT && i >= R) { to(i - R); return; }
            if (k === K.RIGHT) { e.preventDefault(); if (i + R < len) to(i + R); else if (Math.floor(i / R) < Math.floor((len - 1) / R)) to(len - 1); return; }
        }
        if (k === K.OK && cur && cur._hold && !window.HTAndroid) {      // LG: a short press plays, holding opens the menu
            e.preventDefault(); if (e.repeat || okTimer) return;
            const row = cur; okTimer = setTimeout(() => { okTimer = null; okHeld = true; if (cur === row) row._fav(); }, 650); okRow = row; return;
        }
        if (k === K.BACK || k === K.ESC || (k === K.BS && !inInput)) { e.preventDefault(); if (inInput) cur.blur(); if (!back() && k === K.BACK && window.webOS && webOS.platformBack) webOS.platformBack(); return; }
        if (k === K.RED) { if (cur && cur._fav) { e.preventDefault(); cur._fav(); } return; }
        const pastText = inInput && k === K.RIGHT && cur.selectionStart === cur.value.length;     // on to the filters
        if (k === K.UP || k === K.DOWN || pastText || ((k === K.LEFT || k === K.RIGHT) && !inInput)) {
            e.preventDefault(); if (!cur) { firstFocus(); return; }
            const n = nearest(k === K.UP ? 'up' : k === K.DOWN ? 'down' : k === K.LEFT ? 'left' : 'right'); 
            if (n && k === K.UP && e.repeat && cur.closest('.shelves') && !n.closest('.shelves')) return;       // a held Up stops at the first lane; a new press leaves it
            if (n) setFocus(n); return;
        }
        if (k === K.OK && cur && !inInput) { e.preventDefault(); if (cur._ok) cur._ok(); }
    });
    let okTimer = null, okRow = null, okHeld = false;
    document.addEventListener('keyup', (e) => {
        if (e.keyCode !== K.OK) return;
        okHeld = false;
        if (!okTimer) return;
        clearTimeout(okTimer); okTimer = null; if (cur === okRow && okRow._ok) okRow._ok();
    });
    window.addEventListener('beforeunload', () => saveResume());
    setInterval(() => { if (P && P.type === 'file' && !vid.paused) saveResume(); }, 15000);

    /* ---------- start ---------- */
    // the start-up sound plays once; it is taken away when it ends, or at once if something is played before that
    (() => { const s = $('spsnd'); if (!s) return; const off = () => { if (!s.parentNode) return; s.pause(); s.removeAttribute('src'); s.load(); s.parentNode.removeChild(s); };
        s.addEventListener('ended', off); $('video').addEventListener('loadstart', off); })();
    applyFit();
    learnFormats();
    open(home());                     // a new install starts on Playlists
    setTimeout(checkSaved, 3000);
    guideSoon(20000);
})();
