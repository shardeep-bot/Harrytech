'use strict';
/**
 * service.js - ht-gaana: Gaana's own web player, signed in with the owner's own account, without a window; the app
 * HT Gaana is its screen and its buttons. Runs as uid 13162, never as root (gaana-launch). Songs are streamed by
 * Gaana's page and played at once; nothing is stored but covers, the names in the lists last shown, and the login the
 * page itself keeps (this service's own folder, 0700). Nothing about what is played is written to the log.
 *
 * One JSON line in, one out, on /run/ht-gaana.sock: { id, cmd, ... } -> { id, ok, value } or { id, error }.
 *   version | state | favourites { fresh } | home | open { path } | search { q } | queue
 *   play { list, song, i } | playqueue { i, song } | press { what: toggle next prev like shuffle repeat } | pause | seek { at }
 *   sound { on } (the app has the car's speakers) | quality { name } | art { jobs }
 *   view { w, h } (the page as it looks, to sign in) | tap { x, y } | type { text } | key { key } | scroll { by } | view-close
 *   signin | signout | reload
 * Node 8.
 */
const fs = require('fs'), net = require('net'), path = require('path'), crypto = require('crypto');
const { Engine, wait } = require('./engine');
const Audio = require('./audio');
const VERSION = JSON.parse(fs.readFileSync(__dirname + '/component.json', 'utf8')).version;
const E = process.env, BASE = E.HTG_BASE || '/var/opt/ht-gaana', SITE = E.HTG_SITE || 'https://gaana.com';
const FAV = '/myfavoritetracks', IDLE = Number(E.HTG_IDLE_MS) || 10 * 60000, ALONE = Number(E.HTG_ALONE_MS) || 45000;
const str = (v) => JSON.stringify(String(v == null ? '' : v)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9\u0900-\u0dff]+/).filter(Boolean);

function createService() {
    const data = BASE + '/data', covers = data + '/covers', work = BASE + '/work';
    [covers].forEach((d) => { try { fs.mkdirSync(d, 0o700); } catch (e) { /* there */ } });
    const log = (l) => console.log(l);
    const st = { phase: 'off', error: null, player: null, at: 0, now: -1, qv: 0 };
    let en = null, art = null, pl = null, look = null, lookAt = 0, starting = null, queue = [], lastAsk = Date.now(), viewing = 0, turn = 0, stopped = false, lastTitle = '', viewed = null;
    const inject = fs.readFileSync(__dirname + '/page.js', 'utf8');
    const audio = new Audio({ work, binary: __dirname + '/audio-bridge', loader: E.HTG_LOADER, fixture: E.HTG_FIXTURE === '1', env: E.HTG_BRIDGE_LIB ? { LD_LIBRARY_PATH: E.HTG_BRIDGE_LIB } : null });

    /* ---------- lists kept from the last time: the app has something to show at once ---------- */
    const keepFile = data + '/lists.json';
    let kept = {}; try { kept = JSON.parse(fs.readFileSync(keepFile, 'utf8')) || {}; } catch (e) { /* first run */ }
    const keep = (k, v) => { kept[k] = { at: Date.now(), v }; try { fs.writeFileSync(keepFile + '.new', JSON.stringify(kept), { mode: 0o600 }); fs.renameSync(keepFile + '.new', keepFile); } catch (e) { log('lists not kept: ' + e.message); } };

    /* ---------- the player ---------- */
    function root() { const r = fs.realpathSync(E.HTG_ENGINE || '/var/opt/mgu-browser-engine/current/engine'); if (!/^\/var\/opt\/mgu-browser-engine\/versions\/[0-9.]+\/engine$/.test(r)) throw new Error('the Chromium engine is not installed'); return r; }
    async function boot() {
        st.phase = 'starting'; st.error = null;
        const sound = audio.prepare();
        const ok = await audio.start();
        if (!ok) log('no sound helper: ' + (audio.error || 'not started'));
        en = new Engine({ binary: __dirname + '/browser-launch', root: root(), profile: BASE + '/profile', work, data, inject, fonts: E.HTG_FONTS || __dirname + '/fonts.conf', sound: ok ? sound : null, anyUrl: !!E.HTG_SITE, extra: (E.HTG_ARGS || '').split(' ').filter(Boolean) });
        en.on('log', log);
        en.on('gone', () => { art = pl = look = null; en = null; starting = null; st.player = null; if (!stopped) { st.phase = 'off'; log('the player ended'); } });
        en.on('crashed', (t) => { log('a page crashed'); if (t === art) art = null; if (t === look) look = null; if (t === pl) { pl = null; st.player = null; openPlayer().catch(() => {}); } });
        await en.start();
        log('started ' + VERSION + ', ' + en.version);
        await openPlayer();
    }
    async function openPlayer() {
        st.phase = 'loading'; st.error = null;
        if (!pl) { pl = await en.tab(); await pl.send('Page.bringToFront').catch(() => {}); }
        try { await pl.open(SITE + FAV); } catch (e) { st.phase = e.message === 'no internet' ? 'offline' : 'error'; st.error = e.message; return; }
        // drawn when it lists songs, has a player, or offers to sign in
        await pl.until('window.HTG&&(HTG.list().length||HTG.signedOut()||HTG.player()||(document.readyState==="complete"&&document.body.innerText.length>400))&&1', 40000);
        await settle(true);
    }
    /** signed in or not, and the favourites when they are on the page */
    async function settle(first) {
        const look1 = 'window.HTG?{out:HTG.signedOut(),here:location.pathname,n:HTG.list().length}:null';
        let v = await pl.eval(look1);
        if (first && v && !v.out && !v.n) { await pl.until('HTG.list().length||HTG.signedOut()', 8000); v = await pl.eval(look1); }
        if (!v) { st.phase = 'error'; st.error = 'Gaana\'s page did not open'; return; }
        if (v.out || (first && !v.n && v.here !== FAV)) { st.phase = 'signin'; return; }
        const was = st.phase; st.phase = 'ready';
        if (v.here === FAV && v.n) keep('favourites', await pl.eval('HTG.list()'));
        if (was === 'signin') { log('signed in'); await en.cookiesSave(); if (v.here !== FAV) await pl.open(SITE + FAV).then(() => pl.until('window.HTG&&HTG.list().length', 15000)).then(() => pl.eval('HTG.list()')).then((l) => { if (l.length) keep('favourites', l); }); }
    }
    function ensure() {
        if (st.phase === 'offline' && Date.now() - st.tried > 8000) { st.tried = Date.now(); if (pl) openPlayer().catch(() => {}); }
        if (!starting) { st.tried = Date.now(); starting = boot().catch((e) => { st.phase = 'error'; st.error = e.message; log('not started: ' + e.message); const x = en; starting = null; if (x) return x.stop(); }); }
        return starting;
    }
    async function need(what) {
        await ensure();
        if (!pl) throw new Error(st.error || 'Gaana is not open yet');
        if (what === 'signed' && st.phase !== 'ready') throw new Error(st.phase === 'signin' ? 'Sign in to Gaana first' : st.phase === 'offline' ? 'No internet' : 'Gaana is still opening');
        return pl;
    }
    let polling = false;
    async function poll() {
        if (polling || !pl || !en) return;
        polling = true;
        try {
            const v = await pl.eval('window.HTG?{p:HTG.player(),out:' + (st.phase === 'signin' || turn % 15 === 0 ? 'HTG.signedOut()' : 'null') + '}:null', 6000);
            turn++;
            if (v) {
                const p = v.p;
                if (p && (!st.player || p.title !== st.player.title || p.n !== st.player.n || p.path !== st.player.path)) await readQueue(p);
                st.player = p; st.at = Date.now();
                if (st.phase === 'signin' && v.out === false) await settle(false);
                else if (st.phase === 'ready' && v.out === true) st.phase = 'signin';
            }
        } catch (e) { /* the next time */ }
        polling = false;
    }
    async function readQueue(p) {
        const q = await pl.eval('HTG.queue()');
        const sig = (l) => l.map((x) => x.path).join('|');
        if (sig(q) !== sig(queue)) { queue = q; st.qv++; }
        // the row that plays: the same song, nearest after the one before
        const same = (x) => (p.path && x.path === p.path) || x.title === p.title, hits = queue.map((x, i) => (same(x) ? i : -1)).filter((i) => i >= 0);
        const from = lastTitle === p.title ? st.now : st.now + 1;
        st.now = hits.length ? hits.sort((a, b) => Math.abs(a - from) - Math.abs(b - from))[0] : -1;
        lastTitle = p.title;
    }
    /** a page of songs looked up beside the player */
    async function lookup(p, ready, ms) {
        await need();
        if (!look) look = await en.tab(false, true);
        lookAt = Date.now();
        await look.open(SITE + p);
        const r = await look.until('window.HTG&&(' + (ready || 'HTG.list().length||HTG.cards().length') + ')&&1', ms || 20000);
        lookAt = Date.now();
        return r ? look.eval('({title:HTG.heading(),songs:HTG.list(),cards:HTG.cards(),path:location.pathname,out:HTG.signedOut()})') : null;
    }
    let looking = Promise.resolve();
    const alone = (fn) => { const r = looking.then(fn, fn); looking = r.catch(() => {}); return r; };
    const goodPath = (p) => { if (!/^\/[A-Za-z0-9%._~!$&'()*+,;=:@\/-]*$/.test(p || '') || p.indexOf('//') >= 0) throw new Error('unknown page'); return p; };

    /* ---------- pictures ---------- */
    async function artTab() {
        await ensure();
        if (!en) throw new Error('not running');
        if (!art) { const t = await en.tab(true, true); await t.eval(fs.readFileSync(__dirname + '/art.js', 'utf8') + ';1'); art = t; }
        return art;
    }
    async function bytes(url) {
        const big = url.replace(/size_(xs|s|m)(?=[._])/, 'size_l'), f = covers + '/' + crypto.createHash('sha1').update(url).digest('hex');
        try { return fs.readFileSync(f); } catch (e) { /* not kept yet */ }
        const t = await artTab(); let b = null;
        for (const u of big === url ? [url] : [big, url]) { try { b = await en.fetch(u, t, 3 << 20); break; } catch (e) { if (u === url) throw e; } }
        fs.writeFileSync(f, b, { mode: 0o600 });
        const l = fs.readdirSync(covers);
        if (l.length > 400) l.map((n) => ({ n, t: fs.statSync(covers + '/' + n).mtime.getTime() })).sort((a, c) => a.t - c.t).slice(0, 100).forEach((x) => { try { fs.unlinkSync(covers + '/' + x.n); } catch (e) { /* gone */ } });
        return b;
    }
    const size = (v, d) => Math.max(8, Math.min(1000, Math.round(v) || d));
    async function drawn(j) {
        const t = await artTab(); let src = null;
        if (j.img) { try { const b = await bytes(String(j.img)); src = 'data:application/octet-stream;base64,' + b.toString('base64'); } catch (e) { /* the plain picture */ } }
        return t.eval('ART(' + JSON.stringify({ kind: j.kind === 'cover' ? 'cover' : 'poster', src, title: String(j.title || ''), artist: String(j.artist || ''), w: size(j.w, 270), h: size(j.h, 384), r: Number(j.r) || 0, tw: size(j.tw, 190), th: size(j.th, 340) }).replace(/\u2028|\u2029/g, ' ') + ')', 20000);
    }

    /* ---------- playing ---------- */
    let wish = 0;
    async function play(m) {
        const my = ++wish, p = await need('signed'), list = goodPath(m.list || FAV), song = m.song ? goodPath(m.song) : '', i = Number(m.i) || 0;
        const row = 'HTG.playRow(' + str(song) + ',' + i + ')', has = song ? 'HTG.list().some(function(x){return x.path===' + str(song) + '})' : 'HTG.list().length';
        const mine = () => { if (my !== wish) throw new Error('another song was chosen'); };
        audio.say('f');
        const here = await p.eval('window.HTG?{at:decodeURI(location.pathname),has:!!(' + has + ')}:null');
        let ok = here && here.at === decodeURI(list) && here.has;
        if (!ok && here) {
            await p.eval('HTG.hop(' + str(list) + ')').catch(() => {});
            ok = await p.until('window.HTG&&decodeURI(location.pathname)===decodeURI(' + str(list) + ')&&(' + has + ')&&1', 5000);
        }
        mine();
        if (!ok) { await p.open(SITE + list); ok = await p.until('window.HTG&&(' + has + ')&&1', 25000); mine(); }
        if (!ok && song) ok = await p.eval('HTG.list().length');
        if (!ok || !(await p.eval(row)) && !(await p.eval('HTG.playRow("",0)'))) throw new Error('Gaana shows no song to play here');
        await p.until('(HTG.player()||{}).playing', 12000); mine();
        await poll();
        return { player: st.player };
    }

    const cmds = {
        version: () => VERSION,
        state: () => {
            ensure();
            const p = st.player && Object.assign({}, st.player);
            if (p && p.playing && !p.waiting) p.at = Math.min(p.sec || p.at, p.at + (Date.now() - st.at) / 1000);
            return { phase: st.phase, error: st.error, player: p, now: st.now, qv: st.qv, sound: { open: audio.open, wanted: audio.want, error: audio.error }, version: VERSION, fav: kept.favourites ? kept.favourites.at : 0 };
        },
        queue: () => ({ qv: st.qv, now: st.now, songs: queue }),
        favourites: async (m) => {
            if (m.fresh && st.phase === 'ready') { const r = await alone(() => lookup(FAV, 'HTG.list().length', 15000)); if (r && r.songs.length) keep('favourites', r.songs); }
            return { at: kept.favourites ? kept.favourites.at : 0, songs: kept.favourites ? kept.favourites.v : [] };
        },
        home: async () => {
            const h = kept.home;
            if (st.phase === 'ready' && (!h || Date.now() - h.at > 6 * 3600000)) { const r = await alone(() => lookup('/', 'HTG.cards().length>4', 20000)); if (r && r.cards.length) keep('home', r.cards.filter((c) => c.kind === 'playlist' || c.kind === 'album').slice(0, 40)); }
            return { cards: kept.home ? kept.home.v : [] };
        },
        open: async (m) => { const p = goodPath(m.path); await need('signed'); const r = await alone(() => lookup(p, 'HTG.list().length', 20000)); if (!r) throw new Error('Nothing found on this page'); return { path: p, title: r.title, songs: r.songs, cards: [] }; },
        search: async (m) => {
            const q = String(m.q || '').trim().slice(0, 80); if (!q) return { q, songs: [], cards: [] };
            await need('signed');
            const w = words(q), fits = (x) => { const h = words(x.title + ' ' + (x.artist || '') + ' ' + (x.album || '')).join(' '); return w.some((k) => h.indexOf(k) >= 0); };
            const good = (r) => r && (r.songs.some(fits) || r.cards.some(fits));
            return alone(async () => {
                let r = await lookup('/search/' + encodeURIComponent(q), 'HTG.list().length||HTG.cards().length', 9000);
                if (!good(r)) {
                    if (!(await look.eval('!!window.HTG&&HTG.search(' + str(q) + ')'))) throw new Error('The search did not open');
                    await wait(2500);
                    r = await look.eval('({title:HTG.heading(),songs:HTG.list(),cards:HTG.cards(),path:location.pathname})');
                }
                return good(r) ? { q, path: r.path, songs: r.songs, cards: r.cards.filter(fits) } : { q, songs: [], cards: [] };
            });
        },
        play,
        playqueue: async (m) => { const p = await need('signed'); ++wish; audio.say('f'); if (!(await p.eval('HTG.playQueue(' + (Number(m.i) || 0) + ',' + str(m.song) + ')'))) throw new Error('This song is not in the queue any more'); await wait(300); await poll(); return {}; },
        press: async (m) => {
            if (['toggle', 'next', 'prev', 'like', 'shuffle', 'repeat'].indexOf(m.what) < 0) throw new Error('unknown button');
            const p = await need();
            if (m.what === 'next' || m.what === 'prev' || (m.what === 'toggle' && st.player && st.player.playing)) audio.say('f');
            if (!(await p.eval('HTG.' + m.what + '()'))) throw new Error('Nothing is playing yet');
            if (m.what === 'next' || m.what === 'prev') audio.say('f');
            await wait(250); await poll();
            return {};
        },
        pause: async () => { if (pl && st.player && st.player.playing) { audio.say('f'); await pl.eval('(HTG.player()||{}).playing&&HTG.toggle()'); await wait(150); await poll(); } return {}; },
        seek: async (m) => { const p = await need(); audio.say('f'); const r = await p.eval('HTG.seek(' + (Number(m.at) || 0) + ')'); await poll(); if (!r) throw new Error('not possible in this song'); return {}; },
        sound: (m) => { audio.set(m.on === true); return { open: audio.open }; },
        quality: async (m) => { const p = await need('signed'); if (['HD', 'High', 'Medium', 'Low'].indexOf(m.name) < 0) throw new Error('unknown quality'); if (!(await p.eval('HTG.quality(' + str(m.name) + ')'))) throw new Error('Gaana\'s quality menu was not found'); return {}; },
        art: async (m) => { const out = []; for (const j of (Array.isArray(m.jobs) ? m.jobs : []).slice(0, 8)) { try { out.push(await drawn(j)); } catch (e) { out.push({ error: e.message }); } } return out; },
        view: async (m) => {
            const p = await need(), w = size(m.w / 2, 863) * 2, h = size(m.h, 603), scale = w / 1860; viewing = Date.now();
            const shot = () => p.send('Page.captureScreenshot', { format: 'jpeg', quality: 92, optimizeForSpeed: true, clip: { x: 0, y: 0, width: 1860, height: h / scale, scale } }, 5000);
            const s = await shot().catch(() => p.send('Page.bringToFront').then(shot));
            // the same picture again is not sent again
            const sum = crypto.createHash('sha1').update(s.data).digest('hex');
            if (m.had === sum) return { same: sum };
            const t = await artTab();
            return { id: sum, parts: await t.eval('ART(' + JSON.stringify({ kind: 'screen', src: 'data:image/jpeg;base64,' + s.data, parts: [[0, 0, w / 2, h], [w / 2, 0, w / 2, h]] }) + ')') };
        },
        // x, y: 0..1 of the width shown
        tap: async (m) => { const p = await need(); if ((await p.eval('window.HTG?HTG.tapAt(' + Number(m.x) * 1860 + ',' + Number(m.y) * 1860 + '):"none"').catch(() => 'none')) === 'done') return {}; const at = { x: m.x * 1860, y: m.y * 1860, button: 'left', clickCount: 1 }; await p.send('Input.dispatchMouseEvent', Object.assign({ type: 'mouseMoved' }, at, { button: 'none' })); await p.send('Input.dispatchMouseEvent', Object.assign({ type: 'mousePressed' }, at)); await p.send('Input.dispatchMouseEvent', Object.assign({ type: 'mouseReleased' }, at)); return {}; },
        type: async (m) => { const p = await need(); await p.send('Input.insertText', { text: String(m.text || '').slice(0, 200) }); return {}; },
        key: async (m) => { const k = { Backspace: 8, Enter: 13, Tab: 9 }[m.key]; if (!k) throw new Error('unknown key'); const p = await need(), e = { key: m.key, code: m.key, windowsVirtualKeyCode: k }; if (k === 13) e.text = '\r'; await p.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, e)); await p.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, { key: e.key, code: e.code, windowsVirtualKeyCode: k })); return {}; },
        scroll: async (m) => { const p = await need(); await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 930, y: 325, deltaX: 0, deltaY: Number(m.by) || 0 }); return {}; },
        'view-close': () => { viewing = 0; return {}; },
        // Gaana's sign-in box, and in it the code to scan
        signin: async () => {
            const p = await need(), code = async (ms) => { await p.eval('HTG.signIn()'); await wait(700); return p.until('window.HTG&&HTG.qr()&&1', ms); };
            let qr = await code(5000);
            // the box was left at another step (an e-mail address): the page is opened afresh
            if (!qr) { await p.open(SITE + FAV); await p.until('window.HTG&&HTG.signedOut()', 25000); qr = await code(10000); }
            return { qr: !!qr };
        },
        reload: async () => { await ensure(); if (en) openPlayer().catch(() => {}); return {}; },
        signout: async () => { await need(); await cmds.pause(); await en.forget(); await pl.send('Storage.clearDataForOrigin', { origin: SITE, storageTypes: 'all' }).catch(() => {}); kept = {}; try { fs.unlinkSync(keepFile); } catch (e) { /* none */ } queue = []; st.qv++; st.now = -1; st.player = null; await openPlayer(); return {}; },
    };

    function serve(server) {
        server.on('connection', (c) => {
            let b = ''; c.setEncoding('utf8');
            c.on('error', () => {});
            c.on('data', (d) => {
                b += d; if (b.length > 262144) return c.destroy();
                let i;
                while ((i = b.indexOf('\n')) >= 0) {
                    const l = b.slice(0, i); b = b.slice(i + 1);
                    let m; try { m = JSON.parse(l); } catch (e) { return c.destroy(); }
                    const say = (o) => { if (!c.destroyed) c.write(JSON.stringify(Object.assign({ id: m.id }, o)) + '\n'); };
                    if (!m || !Object.prototype.hasOwnProperty.call(cmds, m.cmd)) { say({ error: 'unknown question' }); continue; }
                    if (m.cmd !== 'version') lastAsk = Date.now();
                    Promise.resolve().then(() => cmds[m.cmd](m)).then((value) => say({ ok: true, value }), (e) => say({ error: e.message }));
                }
            });
        });
    }
    const timers = [
        setInterval(() => { if (Date.now() - lastAsk < 5000 || turn % 5 === 0 || (st.player && st.player.playing)) poll(); else turn++; }, Number(E.HTG_POLL_MS) || 1000),
        setInterval(() => {
            const quiet = Date.now() - lastAsk;
            // the app is gone (removed, replaced, crashed): the music does not go on without a screen
            if (st.player && st.player.playing && quiet > ALONE) cmds.pause().catch(() => {});
            if (audio.want && quiet > ALONE) audio.set(false);
            if (look && Date.now() - lookAt > 90000) { const l = look; look = null; en && en.drop(l); l.dead = false; l.close(); }
            if (quiet > IDLE && !(st.player && st.player.playing)) stop(0);
        }, Math.min(5000, IDLE / 4)),
        setInterval(() => { if (en && st.phase === 'ready') en.cookiesSave(); }, 5 * 60000),
    ];
    async function stop(code) {
        if (stopped) return; stopped = true;
        timers.forEach(clearInterval);
        audio.stop();
        if (en) await en.stop().catch(() => {});
        process.exit(code);
    }
    return { serve, stop, cmds, st };
}
module.exports = { createService };
if (require.main === module) {
    if (process.getuid() === 0) { console.error('never as root'); process.exit(1); }
    const svc = createService(), server = net.createServer();
    svc.serve(server);
    if (E.HTG_SOCK) { try { fs.unlinkSync(E.HTG_SOCK); } catch (e) { /* none */ } server.listen(E.HTG_SOCK); } else server.listen({ fd: 3 });
    process.on('SIGTERM', () => svc.stop(0)); process.on('SIGINT', () => svc.stop(0));
    process.on('unhandledRejection', (e) => console.error('unhandled: ' + (e && e.message)));
}
