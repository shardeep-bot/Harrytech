/* HT IPTV for LG webOS - an Xtream IPTV client for the TV's remote control.
 * Plain HTML / JS: the TV's own player decodes the video (H.264, HEVC, 4K, HDR, E-AC3). Written for webOS 5 and newer (2020 TVs and later).
 * The login is kept only in this app's storage on the TV; nothing is sent anywhere but your IPTV server. */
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
    let acc = S.get('acc', null);                 // { server, user, password }
    let favs = S.get('favs', { ch: [], movie: [], series: [] });
    let resume = S.get('resume', {});             // key -> { pos, dur, at, item }
    let opts = S.get('opts', { live: 'hls', hindi: true });

    /* ---------- helpers ---------- */
    function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
    function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); return e; }
    function toast(t) { const e = $('toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), 2600); }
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
    function toggleFav(kind, item) {
        const i = favs[kind].findIndex((x) => String(x.id) === String(item.id));
        if (i >= 0) { favs[kind].splice(i, 1); toast('Removed from favourites'); } else { favs[kind].unshift(item); toast('Added to favourites'); }
        S.set('favs', favs);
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
    const api = (params, ms) => apiAt(acc.server, acc.user, acc.password, params, ms);
    async function cached(key, fn) { if (!cache[key]) cache[key] = fn().catch((e) => { delete cache[key]; throw e; }); return cache[key]; }
    const arr = (j) => (Array.isArray(j) ? j : []);
    const liveCats = () => cached('lc', async () => arr(await api({ action: 'get_live_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const liveIn = (id) => cached('l' + id, async () => arr(await api({ action: 'get_live_streams', category_id: id }, 60000)).filter((s) => s && s.stream_id)
        .map((s) => ({ id: s.stream_id, name: clean(s.name), icon: /^https?:/i.test(s.stream_icon || '') ? s.stream_icon : '', cat: String(s.category_id || '') })));
    const filmCats = () => cached('vc', async () => arr(await api({ action: 'get_vod_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const seriesCats = () => cached('sc', async () => arr(await api({ action: 'get_series_categories' })).map((c) => ({ id: String(c.category_id), name: clean(c.category_name) })));
    const yearOf = (v) => { const m = /\b(19|20)\d\d\b/.exec(String(v || '')); return m ? m[0] : ''; };
    const filmsIn = (id) => cached('v' + id, async () => arr(await api({ action: 'get_vod_streams', category_id: id }, 90000)).filter((v) => v && v.stream_id)
        .map((v) => ({ id: v.stream_id, name: clean(v.name), poster: /^https?:/i.test(v.stream_icon || '') ? v.stream_icon : '', year: yearOf(v.year || v.name),
            ext: /^[a-z0-9]{2,5}$/i.test(v.container_extension || '') ? String(v.container_extension).toLowerCase() : 'mp4', kind: 'movie' })));
    const seriesIn = (id) => cached('s' + id, async () => arr(await api({ action: 'get_series', category_id: id }, 90000)).filter((v) => v && v.series_id)
        .map((v) => ({ id: v.series_id, name: clean(v.name), poster: /^https?:/i.test(v.cover || '') ? v.cover : '', year: yearOf(v.releaseDate || v.release_date || v.name), kind: 'series' })));
    const allLive = () => cached('LA', async () => arr(await api({ action: 'get_live_streams' }, 180000)).filter((s) => s && s.stream_id)
        .map((s) => ({ id: s.stream_id, name: clean(s.name), icon: /^https?:/i.test(s.stream_icon || '') ? s.stream_icon : '' })));
    const allFilms = () => cached('VA', async () => arr(await api({ action: 'get_vod_streams' }, 180000)).filter((v) => v && v.stream_id)
        .map((v) => ({ id: v.stream_id, name: clean(v.name), poster: /^https?:/i.test(v.stream_icon || '') ? v.stream_icon : '', year: yearOf(v.year || v.name),
            ext: /^[a-z0-9]{2,5}$/i.test(v.container_extension || '') ? String(v.container_extension).toLowerCase() : 'mp4', kind: 'movie' })));
    const allSeries = () => cached('SA', async () => arr(await api({ action: 'get_series' }, 180000)).filter((v) => v && v.series_id)
        .map((v) => ({ id: v.series_id, name: clean(v.name), poster: /^https?:/i.test(v.cover || '') ? v.cover : '', year: yearOf(v.releaseDate || v.release_date || v.name), kind: 'series' })));
    const urlLive = (id, ext) => acc.server + '/live/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.password) + '/' + id + '.' + ext;
    const urlFile = (kind, id, ext) => acc.server + '/' + kind + '/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.password) + '/' + id + '.' + ext;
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
    function setFocus(el) {
        if (cur) cur.classList.remove('focus');
        cur = el;
        if (!el) return;
        el.classList.add('focus');
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old engine */ }
        if (el.tagName === 'INPUT') el.focus(); else if (document.activeElement && document.activeElement.tagName === 'INPUT') document.activeElement.blur();
        if (el._onfocus) el._onfocus();
    }
    function nearest(dir) {
        const list = focusables(), a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
        let best = null, bs = 1e12;
        list.forEach((e) => {
            if (e === cur) return;
            const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            let main, side;
            if (dir === 'right') { if (r.left < a.right - a.width * 0.4 && x <= ax) return; main = x - ax; side = Math.abs(y - ay); if (main <= 4) return; }
            else if (dir === 'left') { main = ax - x; side = Math.abs(y - ay); if (main <= 4) return; }
            else if (dir === 'down') { main = y - ay; side = Math.abs(x - ax); if (main <= 4) return; }
            else { main = ay - y; side = Math.abs(x - ax); if (main <= 4) return; }
            const sc = main + side * 2.5;
            if (sc < bs) { bs = sc; best = e; }
        });
        return best;
    }
    function firstFocus() { const l = focusables().filter((e) => !e.classList.contains('rb')); setFocus(l[0] || focusables()[0] || null); }
    function onClick(el, fn) { el.classList.add('f'); el._ok = fn; return el; }

    /* ---------- screens ---------- */
    const main = $('main'), rail = $('rail');
    let stack = [], here = null, railKey = 'home';
    const RAIL = [['home', 'Home'], ['live', 'Live TV'], ['movies', 'Movies'], ['series', 'Series'], ['favs', 'Favourites'], ['search', 'Search'], ['settings', 'Settings']];
    function drawRail() {
        clear(rail);
        const lg = h('div', 'logo'); lg.innerHTML = 'HT <b>IPTV</b>'; rail.appendChild(lg);
        RAIL.forEach((r) => {
            const b = h('div', 'rb' + (r[0] === railKey ? ' on' : ''), r[1]);
            onClick(b, () => { stack = []; open(r[0]); });
            rail.appendChild(b);
        });
    }
    function open(view, arg, keepStack) {
        if (here && keepStack) stack.push(here);
        here = { view: view, arg: arg };
        if (RAIL.some((r) => r[0] === view)) railKey = view;
        drawRail();
        clear(main);
        const fn = VIEWS[view];
        Promise.resolve(fn(arg)).then(() => { if (!cur || !document.body.contains(cur) || !cur.offsetParent) firstFocus(); }).catch((e) => fail(e));
    }
    function back() {
        if (stack.length) { const p = stack.pop(); here = null; open(p.view, p.arg); return true; }
        if (here && here.view !== 'home') { open('home'); return true; }
        return false;
    }
    function fail(e) {
        if (e && e.auth) { acc = null; S.del('acc'); open('login'); return; }
        const m = h('div', 'msg', (e && e.message) || 'Something went wrong'); clear(main).appendChild(m);
        const b = onClick(h('div', 'btn', 'Try again'), () => open(here.view, here.arg)); main.appendChild(b); setFocus(b);
    }

    function chCard(item, list, idx) {
        const c = onClick(h('div', 'card ch'), () => playLive(list, idx));
        const lg = h('div', 'lg');
        if (item.icon) { const im = h('img'); im.src = item.icon; im.onerror = () => im.remove(); lg.appendChild(im); }
        c.appendChild(lg); c.appendChild(h('div', 'nm', item.name));
        if (heartOn('ch', item.id)) c.appendChild(h('div', 'heart', '♥'));
        c._fav = () => { toggleFav('ch', { id: item.id, name: item.name, icon: item.icon }); redrawHeart(c, 'ch', item.id); };
        return c;
    }
    function poCard(item) {
        const c = onClick(h('div', 'card po'), () => openTitle(item));
        const im = h('div', 'im'); if (item.poster) im.style.backgroundImage = 'url("' + item.poster.replace(/"/g, '%22') + '")';
        c.appendChild(im);
        if (heartOn(item.kind, item.id)) im.appendChild(h('div', 'heart', '♥'));
        c.appendChild(h('div', 'tt', item.name)); c.appendChild(h('div', 'ye', item.year || ' '));
        c._fav = () => { toggleFav(item.kind, { id: item.id, name: item.name, poster: item.poster, year: item.year, ext: item.ext, kind: item.kind }); redrawHeart(c, item.kind, item.id); };
        return c;
    }
    function redrawHeart(c, kind, id) {
        const host = c.classList.contains('po') ? c.firstChild : c, old = host.querySelector('.heart');
        if (old) old.remove();
        if (heartOn(kind, id)) host.appendChild(h('div', 'heart', '♥'));
    }
    function openTitle(item) { open(item.kind === 'series' ? 'series-detail' : 'film-detail', item, true); }

    /* chunked grid: draws more cards as the focus nears the end */
    function bigGrid(items, mk, cols, host) {
        const g = h('div', 'grid'); g.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
        const wrap = h('div', 'gridwrap'); wrap.appendChild(g); host.appendChild(wrap);
        let n = 0; const CH = cols * 6;
        function more() { const to = Math.min(items.length, n + CH); for (; n < to; n++) { const c = mk(items[n], n); c._onfocus = () => { if (n < items.length && g.children.length - Array.prototype.indexOf.call(g.children, c) < cols * 2) more(); }; g.appendChild(c); } }
        more();
        if (!items.length) host.appendChild(h('div', 'msg', 'Nothing here.'));
    }

    const VIEWS = {
        login() {
            railKey = ''; clear(rail);
            const lg = h('div', 'logo'); lg.innerHTML = 'HT <b>IPTV</b>'; rail.appendChild(lg);
            main.appendChild(h('h1', '', 'Sign in'));
            main.appendChild(h('div', 'sub', 'Your Xtream IPTV login. Use OK on a field to type with the on-screen keyboard.'));
            main.appendChild(h('div', '', ' ')).style.height = '24px';
            const mk = (label, type, val) => { const d = h('div', 'field'); d.appendChild(h('label', '', label)); const i = h('input'); i.type = type; i.value = val || ''; i.classList.add('f'); i.autocomplete = 'off'; i.spellcheck = false; d.appendChild(i); main.appendChild(d); return i; };
            const a = mk('Server address (for example example.com:8080)', 'text', acc ? acc.server : ''), u = mk('User name', 'text', acc ? acc.user : ''), p = mk('Password', 'password', '');
            const err = h('div', 'err'); main.appendChild(err);
            const go = onClick(h('div', 'btn', 'Sign in'), async () => {
                err.textContent = 'Signing in...';
                try { acc = await signIn(a.value, u.value, p.value); S.set('acc', acc); for (const k in cache) delete cache[k]; stack = []; here = null; open('home'); }
                catch (e) { err.textContent = e.message; }
            });
            main.appendChild(go); setFocus(a);
        },
        async home() {
            main.appendChild(h('h1', '', 'Home'));
            const rows = [];
            const cont = Object.keys(resume).map((k) => resume[k]).filter((r) => r.item && r.pos > 30 && r.dur && r.pos < r.dur * 0.95).sort((x, y) => y.at - x.at).slice(0, 12);
            if (cont.length) rows.push(['Continue watching', cont.map((r) => { const c = poCard(Object.assign({}, r.item, { kind: r.item.kind === 'episode' ? 'series' : r.item.kind })); c._ok = () => playResume(r); c._fav = null; return c; })]);
            if (favs.ch.length) rows.push(['Favourite channels', favs.ch.map((x, i) => chCard(x, favs.ch, i))]);
            if (favs.movie.length) rows.push(['Favourite movies', favs.movie.map((x) => poCard(x))]);
            if (favs.series.length) rows.push(['Favourite series', favs.series.map((x) => poCard(x))]);
            if (!rows.length) { main.appendChild(h('div', 'msg', 'Pick Live TV, Movies or Series on the left. Press the red button on a channel or title to add it to your favourites.')); return; }
            const sv = h('div', 'shelves'); main.appendChild(sv);
            rows.forEach((r) => { const s = h('div', 'shelf'); s.appendChild(h('h2', '', r[0])); const row = h('div', 'row'); r[1].forEach((c) => row.appendChild(c)); s.appendChild(row); sv.appendChild(s); });
        },
        async live(arg) {
            main.appendChild(h('h1', '', 'Live TV'));
            const cats = hindiFirst(await liveCats(), (c) => c.name);
            if (!cats.length) { main.appendChild(h('div', 'msg', 'The server has no live categories.')); return; }
            const sel = (arg && arg.cat) || (cats[0] && cats[0].id);
            const pills = h('div', 'pills'); main.appendChild(pills);
            let selEl = null;
            cats.forEach((c) => { const p = onClick(h('div', 'pill' + (c.id === sel ? ' on' : ''), c.name), () => open('live', { cat: c.id })); pills.appendChild(p); if (c.id === sel) selEl = p; });
            const host = h('div'); main.appendChild(host); host.appendChild(h('div', 'msg', 'Loading channels...'));
            const list = await liveIn(sel);
            clear(host);
            bigGrid(list, (it, i) => chCard(it, list, i), 5, host);
            const first = host.querySelector('.f'); if (first) setFocus(first); else if (selEl) setFocus(selEl);
        },
        movies(arg) { return shelves('movie', arg); },
        series(arg) { return shelves('series', arg); },
        async 'vod-grid'(arg) {
            main.appendChild(h('h1', '', arg.name));
            const list = await (arg.kind === 'movie' ? filmsIn(arg.cat) : seriesIn(arg.cat));
            bigGrid(list, (it) => poCard(it), 6, main);
        },
        async 'film-detail'(item) {
            const j = await api({ action: 'get_vod_info', vod_id: String(item.id) });
            const i = (j && j.info) || {}, d = (j && j.movie_data) || {};
            const ext = /^[a-z0-9]{2,5}$/i.test(d.container_extension || '') ? String(d.container_extension).toLowerCase() : (item.ext || 'mp4');
            const poster = (/^https?:/i.test(i.movie_image || '') ? i.movie_image : item.poster) || '';
            detailShell(item, poster, i, () => {
                const key = 'movie:' + item.id, r = resume[key];
                const mk = { kind: 'movie', id: item.id, ext: ext, name: item.name, poster: poster, year: item.year };
                const w = h('div');
                if (r && r.pos > 30 && r.dur && r.pos < r.dur * 0.95) w.appendChild(onClick(h('div', 'btn', 'Resume ' + mmss(r.pos)), () => playFile(mk, r.pos)));
                w.appendChild(onClick(h('div', 'btn' + (r ? ' alt' : ''), r ? 'From the start' : 'Play'), () => playFile(mk, 0)));
                const fv = onClick(h('div', 'btn alt', heartOn('movie', item.id) ? '♥ In favourites' : '♡ Add to favourites'), () => { toggleFav('movie', { id: item.id, name: item.name, poster: poster, year: item.year, ext: ext, kind: 'movie' }); fv.textContent = heartOn('movie', item.id) ? '♥ In favourites' : '♡ Add to favourites'; });
                w.appendChild(fv); return w;
            });
        },
        async 'series-detail'(item) {
            const j = await api({ action: 'get_series_info', series_id: String(item.id) });
            const i = (j && j.info) || {}, eps = (j && j.episodes) || {};
            const seasons = Object.keys(eps).map((k) => ({ n: Number(k) || 0, list: arr(eps[k]).filter((e) => e && e.id).sort((a, b) => (Number(a.episode_num) || 0) - (Number(b.episode_num) || 0)) })).filter((x) => x.list.length).sort((a, b) => a.n - b.n);
            const poster = (/^https?:/i.test(i.cover || '') ? i.cover : item.poster) || '';
            let season = (here.arg && here.arg._s) || (seasons[0] && seasons[0].n);
            detailShell(item, poster, i, () => {
                const w = h('div');
                const fv = onClick(h('div', 'btn alt', heartOn('series', item.id) ? '♥ In favourites' : '♡ Add to favourites'), () => { toggleFav('series', { id: item.id, name: item.name, poster: poster, year: item.year, kind: 'series' }); fv.textContent = heartOn('series', item.id) ? '♥ In favourites' : '♡ Add to favourites'; });
                w.appendChild(fv);
                const pills = h('div', 'pills'); w.appendChild(pills);
                seasons.forEach((s) => pills.appendChild(onClick(h('div', 'pill' + (s.n === season ? ' on' : ''), 'Season ' + s.n), () => { here.arg = Object.assign({}, item, { _s: s.n }); open('series-detail', here.arg); })));
                const box = h('div', 'eps'); w.appendChild(box);
                const cur2 = seasons.find((s) => s.n === season) || seasons[0];
                if (cur2) cur2.list.forEach((e, ix) => {
                    const ext = /^[a-z0-9]{2,5}$/i.test(e.container_extension || '') ? String(e.container_extension).toLowerCase() : 'mp4';
                    const mk = (x) => ({ kind: 'episode', id: x.id, ext: /^[a-z0-9]{2,5}$/i.test(x.container_extension || '') ? String(x.container_extension).toLowerCase() : 'mp4',
                        name: item.name + ' - S' + cur2.n + 'E' + (x.episode_num || '?') + (x.title ? ' ' + clean(x.title) : ''), poster: poster, year: item.year, seriesId: item.id });
                    const key = 'episode:' + e.id, r = resume[key];
                    const row = onClick(h('div', 'ep'), () => playFile(mk(e), r && r.pos > 30 && r.dur && r.pos < r.dur * 0.95 ? r.pos : 0, cur2.list.slice(ix + 1).map(mk)));
                    row.appendChild(h('span', '', 'E' + (e.episode_num || ix + 1) + '  ' + clean(e.title)));
                    row.appendChild(h('span', 'sub', r && r.dur ? mmss(r.pos) + ' / ' + mmss(r.dur) : ''));
                    box.appendChild(row);
                });
                return w;
            });
        },
        favs() {
            main.appendChild(h('h1', '', 'Favourites'));
            const sv = h('div', 'shelves'); main.appendChild(sv); let any = false;
            [['Channels', 'ch'], ['Movies', 'movie'], ['Series', 'series']].forEach((k) => {
                if (!favs[k[1]].length) return; any = true;
                const s = h('div', 'shelf'); s.appendChild(h('h2', '', k[0])); const row = h('div', 'row');
                favs[k[1]].forEach((x, i) => row.appendChild(k[1] === 'ch' ? chCard(x, favs.ch, i) : poCard(x)));
                s.appendChild(row); sv.appendChild(s);
            });
            if (!any) main.appendChild(h('div', 'msg', 'Nothing yet. Press the red button on a channel, a film or a series.'));
        },
        search(arg) {
            main.appendChild(h('h1', '', 'Search'));
            const d = h('div', 'field'); const inp = h('input'); inp.type = 'text'; inp.classList.add('f'); inp.value = (arg && arg.q) || ''; inp.placeholder = 'Channels, movies, series'; d.appendChild(inp); main.appendChild(d);
            const out = h('div', 'shelves'); out.style.height = '700px'; main.appendChild(out);
            let tm = null, tok = 0;
            async function run() {
                const q = inp.value.trim().toLowerCase(), my = ++tok; clear(out);
                if (q.length < 2) { out.appendChild(h('div', 'msg', 'Type at least two letters, then press OK on the field, or wait a moment.')); return; }
                out.appendChild(h('div', 'msg', 'Searching...'));
                try {
                    const [ch, fi, se] = await Promise.all([allLive(), allFilms(), allSeries()]);
                    if (my !== tok) return; clear(out);
                    const hit = (l) => l.filter((x) => x.name.toLowerCase().indexOf(q) >= 0).slice(0, 40);
                    const c = hit(ch), f = hit(fi), s = hit(se);
                    const add = (t, l, mk) => { if (!l.length) return; const sh = h('div', 'shelf'); sh.appendChild(h('h2', '', t + ' (' + l.length + (l.length === 40 ? '+' : '') + ')')); const row = h('div', 'row'); l.forEach((x, i) => row.appendChild(mk(x, i, l))); sh.appendChild(row); out.appendChild(sh); };
                    add('Channels', c, (x, i, l) => chCard(x, l, i)); add('Movies', f, (x) => poCard(x)); add('Series', s, (x) => poCard(x));
                    if (!c.length && !f.length && !s.length) out.appendChild(h('div', 'msg', 'No match.'));
                } catch (e) { if (e.auth) fail(e); else { clear(out); out.appendChild(h('div', 'msg', e.message)); } }
            }
            inp.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(run, 700); });
            inp.addEventListener('keydown', (e) => { if (e.keyCode === 13) { clearTimeout(tm); tm = setTimeout(run, 150); } });
            setFocus(inp); if (inp.value) run();
        },
        settings() {
            main.appendChild(h('h1', '', 'Settings'));
            const row = (label, get, fn) => { const b = onClick(h('div', 'btn alt', label + ': ' + get()), () => { fn(); S.set('opts', opts); b.textContent = label + ': ' + get(); }); main.appendChild(b); main.appendChild(h('br')); return b; };
            row('Live stream format', () => (opts.live === 'hls' ? 'HLS (m3u8)' : 'Transport stream (ts)'), () => { opts.live = opts.live === 'hls' ? 'ts' : 'hls'; });
            row('Hindi categories first', () => (opts.hindi ? 'on' : 'off'), () => { opts.hindi = !opts.hindi; });
            main.appendChild(h('div', 'sub', ' ')).style.height = '16px';
            main.appendChild(h('div', 'sub', acc ? 'Signed in to ' + acc.server.replace(/^https?:\/\//, '') + ' as ' + acc.user : ''));
            main.appendChild(h('br'));
            main.appendChild(onClick(h('div', 'btn alt', 'Sign out'), () => { acc = null; S.del('acc'); for (const k in cache) delete cache[k]; stack = []; here = null; open('login'); }));
            main.appendChild(onClick(h('div', 'btn alt', 'Forget watch progress'), () => { resume = {}; S.set('resume', resume); toast('Watch progress cleared'); }));
            main.appendChild(h('div', 'sub', 'Remote keys while watching: OK shows the bar, left/right skip 10 seconds, up/down change channel, Info shows stream details, red adds a favourite.'));
        }
    };

    async function shelves(kind, arg) {
        main.appendChild(h('h1', '', kind === 'movie' ? 'Movies' : 'Series'));
        const cats = hindiFirst(await (kind === 'movie' ? filmCats() : seriesCats()), (c) => c.name);
        const sv = h('div', 'shelves'); main.appendChild(sv);
        let loaded = 0;
        const holders = cats.map((c) => { const s = h('div', 'shelf'); const hd = h('div', 'sh'); hd.appendChild(h('h2', '', c.name));
            hd.appendChild(onClick(h('div', 'all', 'See all  >'), () => open('vod-grid', { kind: kind, cat: c.id, name: c.name }, true))); s.appendChild(hd);
            const row = h('div', 'row'); s.appendChild(row); sv.appendChild(s); return row; });
        async function load(upto) {
            while (loaded < Math.min(upto, cats.length)) {
                const i = loaded++, row = holders[i];
                row.appendChild(h('div', 'msg', 'Loading...'));
                try { const list = (await (kind === 'movie' ? filmsIn(cats[i].id) : seriesIn(cats[i].id))).slice(0, 24); clear(row);
                    list.forEach((x) => { const c = poCard(x); c._onfocus = () => load(i + 4); row.appendChild(c); });
                    if (!list.length) row.appendChild(h('div', 'msg', 'Nothing in this category.'));
                } catch (e) { if (e.auth) { fail(e); return; } clear(row); row.appendChild(h('div', 'msg', e.message)); }
                if (i === 0) { const f = row.querySelector('.f'); if (f && (!cur || !cur.offsetParent || cur.classList.contains('rb'))) setFocus(f); }
            }
        }
        await load(4);
        holders.forEach((row, i) => { const hd = row.parentNode.firstChild.lastChild; hd._onfocus = () => load(i + 4); });
    }
    function detailShell(item, poster, info, actions) {
        const d = h('div', 'detail'); const pp = h('div', 'pp'); if (poster) pp.style.backgroundImage = 'url("' + poster.replace(/"/g, '%22') + '")'; d.appendChild(pp);
        const tx = h('div', 'tx'); tx.appendChild(h('h1', '', item.name));
        const bits = [item.year || yearOf(info.releasedate || info.releaseDate), info.genre, info.rating && Number(info.rating) ? '★ ' + Number(info.rating).toFixed(1) : '', info.duration || ''].filter(Boolean).join('   ·   ');
        tx.appendChild(h('div', 'sub', bits)); tx.appendChild(h('p', '', String(info.plot || info.description || '').slice(0, 700)));
        tx.appendChild(actions()); d.appendChild(tx); main.appendChild(d);
        const f = tx.querySelector('.f'); if (f) setFocus(f);
    }

    /* ---------- player ---------- */
    const vid = $('video'), pbar = $('pbar'), pinfo = $('pinfo'), pmsg = $('pmsg');
    let P = null, barTimer = null, saveTimer = null, infoTimer = null;
    function showBar() { pbar.classList.remove('hidden'); clearTimeout(barTimer); barTimer = setTimeout(() => pbar.classList.add('hidden'), 5000); drawBar(); }
    function drawBar() {
        if (!P) return;
        clear(pbar); pbar.appendChild(h('div', 't', P.title));
        if (P.type === 'live') {
            pbar.appendChild(h('div', 's', P.epg || ''));
            pbar.appendChild(h('div', 'k', 'Up / Down: change channel     Info: stream details     Red: favourite     Back: stop'));
        } else {
            const d = vid.duration || 0, t = vid.currentTime || 0;
            pbar.appendChild(h('div', 's', mmss(t) + (d ? ' / ' + mmss(d) : '') + (vid.paused ? '   (paused)' : '')));
            const bar = h('div', 'bar'), i = h('i'); i.style.width = d ? Math.min(100, t / d * 100) + '%' : '0'; bar.appendChild(i); pbar.appendChild(bar);
            pbar.appendChild(h('div', 'k', 'OK: pause     Left / Right: 10 seconds     Info: stream details     Back: stop'));
        }
    }
    function stat() {
        if (pinfo.classList.contains('hidden')) return;
        const q = vid.getVideoPlaybackQuality ? vid.getVideoPlaybackQuality() : null; let buf = 0;
        try { if (vid.buffered.length) buf = vid.buffered.end(vid.buffered.length - 1) - vid.currentTime; } catch (e) { /* none */ }
        const rows = [['Video', (vid.videoWidth || '?') + ' x ' + (vid.videoHeight || '?')], ['Source', P ? P.src.replace(/\/\/[^/]+\/(\w+)\/[^/]+\/[^/]+\//, '//server/$1/.../') : ''], ['Buffer ahead', buf.toFixed(1) + ' s'],
            ['Frames', q ? q.totalVideoFrames + ' shown, ' + q.droppedVideoFrames + ' dropped' : 'n/a'], ['State', vid.paused ? 'paused' : (vid.readyState < 3 ? 'buffering' : 'playing')]];
        clear(pinfo); rows.forEach((r) => { const d = h('div'); d.appendChild(h('span', '', r[0])); d.appendChild(document.createTextNode(r[1])); pinfo.appendChild(d); });
    }
    function toggleInfo() {
        if (pinfo.classList.contains('hidden')) { pinfo.classList.remove('hidden'); stat(); infoTimer = setInterval(stat, 1000); } else { pinfo.classList.add('hidden'); clearInterval(infoTimer); }
    }
    function startVideo(src) {
        P.src = src; pmsg.classList.add('hidden');
        vid.removeAttribute('src'); vid.src = src; vid.load();
        const p = vid.play(); if (p && p.catch) p.catch(() => { /* autoplay refused: the bar shows, OK plays */ });
    }
    function openPlayer(p) {
        stopPlayer(true); P = p; $('player').classList.remove('hidden'); showBar();
        pmsg.textContent = 'Opening...'; pmsg.classList.remove('hidden');
    }
    async function playLive(list, idx) {
        const it = list[idx]; if (!it) return;
        openPlayer({ type: 'live', list: list, idx: idx, title: it.name, id: it.id, tried: 0 });
        startVideo(urlLive(it.id, opts.live === 'hls' ? 'm3u8' : 'ts'));
        try {
            const j = await api({ action: 'get_short_epg', stream_id: String(it.id), limit: '2' });
            const l = arr(j && j.epg_listings).map((x) => ({ s: Number(x.start_timestamp) || 0, e: Number(x.stop_timestamp) || 0, t: clean(b64(x.title)) })).filter((x) => x.e * 1000 > Date.now()).sort((a, b) => a.s - b.s);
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
        if (!P || P.type !== 'file' || !vid.duration || !isFinite(vid.duration)) return;
        resume[P.key] = { pos: vid.currentTime, dur: vid.duration, at: Date.now(), item: P.mk }; S.set('resume', resume);
    }
    function stopPlayer(silent) {
        saveResume(); clearTimeout(barTimer); clearInterval(infoTimer); pinfo.classList.add('hidden');
        try { vid.pause(); vid.removeAttribute('src'); vid.load(); } catch (e) { /* ignore */ }
        P = null; $('player').classList.add('hidden'); pbar.classList.add('hidden'); pmsg.classList.add('hidden');
        if (!silent && here && (here.view === 'home' || here.view === 'favs')) open(here.view, here.arg);
    }
    vid.addEventListener('loadedmetadata', () => { if (P && P.type === 'file' && P.from > 0) { try { vid.currentTime = P.from; } catch (e) { /* ignore */ } P.from = 0; } pmsg.classList.add('hidden'); });
    vid.addEventListener('playing', () => pmsg.classList.add('hidden'));
    vid.addEventListener('waiting', () => { if (P) { pmsg.textContent = 'Buffering...'; pmsg.classList.remove('hidden'); } });
    vid.addEventListener('timeupdate', () => { if (P && P.type === 'file' && !pbar.classList.contains('hidden')) drawBar(); });
    vid.addEventListener('ended', () => {
        if (!P || P.type !== 'file') return;
        const key = P.key; if (resume[key]) delete resume[key]; S.set('resume', resume);
        if (P.queue.length) { const n = P.queue.shift(), q = P.queue; playFile(n, 0, q); } else stopPlayer();
    });
    vid.addEventListener('error', () => {
        if (!P) return;
        if (P.type === 'live' && P.tried === 0) { P.tried = 1; const ext = opts.live === 'hls' ? 'ts' : 'm3u8'; pmsg.textContent = 'Trying the other stream format...'; pmsg.classList.remove('hidden'); startVideo(urlLive(P.id, ext)); return; }
        pmsg.textContent = P.type === 'live' ? 'This channel will not play. Press up or down for another one.' : 'This title will not play on the TV (' + P.mk.ext + ').'; pmsg.classList.remove('hidden'); showBar();
    });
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
            if (k === K.BACK || k === K.ESC || k === K.BS || k === K.STOP) { stopPlayer(); return; }
            if (k === K.INFO) { toggleInfo(); return; }
            if (k === K.RED && P.type === 'live') { const it = P.list[P.idx]; toggleFav('ch', { id: it.id, name: it.name, icon: it.icon }); return; }
            if (k === K.UP || k === K.CHUP) { P.type === 'live' ? zap(-1) : showBar(); return; }
            if (k === K.DOWN || k === K.CHDN) { P.type === 'live' ? zap(1) : showBar(); return; }
            if (P.type === 'file') {
                if (k === K.LEFT || k === K.RW) { vid.currentTime = Math.max(0, vid.currentTime - 10); showBar(); return; }
                if (k === K.RIGHT || k === K.FF) { vid.currentTime = Math.min(vid.duration || 1e9, vid.currentTime + 10); showBar(); return; }
                if (k === K.OK || k === K.PLAY || k === K.PAUSE) { if (k === K.PAUSE || (k === K.OK && !vid.paused)) vid.pause(); else vid.play(); showBar(); return; }
            }
            showBar(); return;
        }
        const inInput = cur && cur.tagName === 'INPUT';
        if (k === K.BACK || k === K.ESC || (k === K.BS && !inInput)) { e.preventDefault(); if (inInput) cur.blur(); if (!back() && k === K.BACK && window.webOS && webOS.platformBack) webOS.platformBack(); return; }
        if (k === K.RED) { if (cur && cur._fav) { e.preventDefault(); cur._fav(); } return; }
        if (k === K.UP || k === K.DOWN || ((k === K.LEFT || k === K.RIGHT) && !inInput)) {
            e.preventDefault(); if (!cur) { firstFocus(); return; }
            const n = nearest(k === K.UP ? 'up' : k === K.DOWN ? 'down' : k === K.LEFT ? 'left' : 'right'); if (n) setFocus(n); return;
        }
        if (k === K.OK && cur && !inInput) { e.preventDefault(); if (cur._ok) cur._ok(); }
    });
    window.addEventListener('beforeunload', () => saveResume());
    setInterval(() => { if (P && P.type === 'file' && !vid.paused) saveResume(); }, 15000);

    /* ---------- start ---------- */
    if (acc && acc.server) open('home'); else open('login');
})();
