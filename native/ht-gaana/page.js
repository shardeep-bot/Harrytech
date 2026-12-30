/* HT Gaana, inside Gaana's own page: reads the songs it shows and presses its own buttons. It holds no address of a
   stream, no key and no login, and saves nothing. */
(function (w) {
    'use strict';
    if (w.top !== w || w.HTG) return;
    var d = w.document;
    var q = function (s, r) { return (r || d).querySelector(s); }, qa = function (s, r) { return Array.prototype.slice.call((r || d).querySelectorAll(s)); };
    var tx = function (e) { return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
    var path = function (a) { return (a && a.getAttribute('href') || '').replace(/^https?:\/\/(www\.)?gaana\.com/, '').replace(/[?#].*$/, ''); };
    var sec = function (t) { var p = String(t || '').split(':').map(Number); return p.length < 2 || p.some(isNaN) ? 0 : p.reduce(function (a, b) { return a * 60 + b; }, 0); };
    var img = function (r) { var i = r && qa('img', r).filter(function (x) { return !/^play$/i.test(x.getAttribute('alt') || ''); })[0]; return i ? (i.currentSrc || i.src || '') : ''; };
    var people = function (r) { return r ? qa('a[href*="/artist/"]', r).map(function (a) { return a.getAttribute('title') || tx(a).replace(/,$/, ''); }).filter(function (x, i, l) { return x && l.indexOf(x) === i; }).join(', ') : ''; };
    var seen = function (e) { var b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    var press = function (e) { if (!e) return false; e.click(); return true; };
    var bar = function () { return q('.bottomStickyPanel') || d; }, max = function () { return q('.maxPlayerWrapper', bar()) || bar(); };
    var lists = function () { return qa('ul.tableListData').filter(function (r) { return q('.tabContTxtTrack a', r); }); };
    var rows = function () { return qa('article.plyItemArticle').filter(function (r) { return q('h3 a', r); }); };
    var player = function () {
        var m = max(), btn = q('.play-pause-btn button', m), s = q('[role=slider][aria-label=Seek]', m), t = qa('.timeStamp span', m).map(tx), a = q('audio');
        if (!q('.bottomStickyPanel') || !tx(q('.playDetTitle h2', m))) return null;
        var len = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
        return {
            title: tx(q('.playDetTitle h2', m)), path: path(q('.playDetTitle a[href*="/song/"]', m)), artist: people(q('.playDetTitle', m)), img: img(q('.playerDetailImage', m)), from: tx(q('.maxPlayTopTitle h2', m)),
            playing: !!btn && btn.classList.contains('pause'), waiting: !!a && !a.paused && a.readyState < 3,
            at: len ? a.currentTime : s ? +s.getAttribute('aria-valuenow') || 0 : sec(t[0]), sec: len || (s ? +s.getAttribute('aria-valuemax') || 0 : sec(t[1])),
            liked: !!q('.likedActive', m), shuffle: /on/i.test((q('.shuffleButton', m) || { title: '' }).title), repeat: (q('.repButton', m) || { title: '' }).title || '',
            n: rows().length
        };
    };
    // "Login", "Sign up"...: what the page offers only while nobody is signed in
    var door = function () { return qa('header a, header button, header span, header div, header p, [class*="ead"] a, [class*="ead"] button, [class*="ead"] span, [class*="rofile"] *, button').filter(function (e) { return !e.children.length && /^(log ?in|sign ?in|sign ?up|log ?in ?(\/|or|\|) ?(sign ?up|register))$/i.test(tx(e)) && seen(e); })[0]; };
    // a page change inside Gaana's app, so that the player is not loaded again
    var hop = function (p) {
        var a = qa('a[href]').filter(function (x) { return path(x) === p; })[0];
        if (a) { a.click(); return true; }
        try { w.history.pushState({}, '', p); w.dispatchEvent(new w.PopStateEvent('popstate', { state: {} })); return true; } catch (e) { return false; }
    };
    w.HTG = {
        player: player, signedOut: function () { return !!door(); }, signIn: function () { return press(door()); }, hop: hop,
        // on Gaana's sign-in box: "Sign in via QR"
        qr: function () { var l = qa('button, a, div, span, p').filter(function (e) { var t = tx(e); return t.length < 30 && /\bQR\b/i.test(t) && seen(e); }); var e = l.filter(function (x) { return x.tagName === 'BUTTON' || x.tagName === 'A' || x.getAttribute('role') === 'button'; })[0] || l[l.length - 1]; return press(e); },
        // a finger on the page, given to what lies there at once (the browser's own input waits for the next drawn picture)
        tapAt: function (x, y) {
            var e = d.elementFromPoint(x, y); if (!e) return 'none'; if (e.tagName === 'IFRAME') return 'frame';
            var o = { bubbles: true, cancelable: true, composed: true, view: w, clientX: x, clientY: y, button: 0, detail: 1 };
            var fire = function (T, n, b) { e.dispatchEvent(new T(n, Object.assign({ buttons: b, pointerId: 1, pointerType: 'mouse', isPrimary: true }, o))); };
            fire(w.PointerEvent, 'pointerdown', 1); fire(w.MouseEvent, 'mousedown', 1);
            var f = e.closest('input, textarea, button, a, [tabindex]'); if (f && f.focus) f.focus({ preventScroll: true });
            fire(w.PointerEvent, 'pointerup', 0); fire(w.MouseEvent, 'mouseup', 0); fire(w.MouseEvent, 'click', 0);
            return 'done';
        },
        list: function () { return lists().map(function (r, i) { var a = q('.tabContTxtTrack a', r); return { i: i, title: tx(a), path: path(a), artist: people(q('.tabContTxtArtist', r)), album: tx(q('.tabContTxtAlbum a', r)), sec: sec(tx(q('.tabDuration', r))), img: img(q('.tabArtwork', r)), liked: !!q('.likedActive', r) }; }); },
        queue: function () { return rows().map(function (r, i) { var a = q('h3 a', r); return { i: i, title: a.getAttribute('title') || tx(a), path: path(a), artist: people(q('.itemContent p', r)), sec: sec(tx(q('.plyArtTime span', r))), img: img(q('.itemImg', r)) }; }); },
        cards: function () { var s = {}; return qa('article.cardArticle').map(function (r) { var a = q('.cardTitle a', r) || q('a', r); return a && { title: tx(q('.cardTitle', r)) || a.getAttribute('title') || '', path: path(a), img: img(r), kind: (path(a).split('/')[1] || '') }; }).filter(function (x) { return x && x.title && /^\/(song|album|playlist|artist)\//.test(x.path) && !s[x.path] && (s[x.path] = 1); }); },
        heading: function () { return tx(q('h1')); },
        toggle: function () { return press(q('.play-pause-btn button', max())); }, next: function () { return press(q('.nextButton', max())); }, prev: function () { return press(q('.prevButton', max())); },
        like: function () { return press(q('.likeButton', max()) || q('.likedActive', max())); }, shuffle: function () { return press(q('.shuffleButton', max())); }, repeat: function () { return press(q('.repButton', max())); },
        seek: function (t) { var a = q('audio'); if (!a || !isFinite(a.duration)) return false; a.currentTime = Math.max(0, Math.min(a.duration - 1, t)); return true; },
        playRow: function (p, i) { var l = lists(), r = p ? l.filter(function (x) { return path(q('.tabContTxtTrack a', x)) === p; })[0] : l[i || 0]; return !!r && press(q('.play-pause-btn button', r) || q('.tabArtwork', r)); },
        playQueue: function (i, p) { var l = rows(), r = l[i]; if (p && (!r || path(q('h3 a', r)) !== p)) r = l.filter(function (x) { return path(q('h3 a', x)) === p; })[0]; return !!r && press(q('.itemImg', r)); },
        /* the web player's own quality menu (three dots, Audio Quality): the entry named, by its words */
        quality: function (name) {
            var by = function (re) { return qa('li, button, a, span, p, div, label').filter(function (e) { return !e.children.length && re.test(tx(e)) && seen(e); })[0]; };
            var hit = function () { var e = by(new RegExp('^' + name + '( quality)?$', 'i')); return press(e); };
            var next = function () { return new Promise(function (r) { w.setTimeout(r, 400); }); };
            if (by(/^audio quality/i)) { press(by(/^audio quality/i)); return next().then(hit); }
            // the player's own three dots, not those of a song in the queue
            var dots = qa('button, [role=button]', bar()).filter(function (e) { return /more|dot/i.test((e.getAttribute('class') || '') + ' ' + (e.getAttribute('aria-label') || '')) && !e.closest('article') && seen(e); })[0];
            if (!press(dots)) return false;
            return next().then(function () { return press(by(/^audio quality/i)); }).then(next).then(hit);
        },
        search: function (s) { var i = q('#header-search'); if (!i) return false; i.focus(); Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(i, s); i.dispatchEvent(new w.Event('input', { bubbles: true })); ['keydown', 'keypress', 'keyup'].forEach(function (k) { i.dispatchEvent(new w.KeyboardEvent(k, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); }); return true; }
    };
    // nobody looks at this page: no moving parts and no blur, which cost the head unit its time
    var CALM = '*,*::before,*::after,*::backdrop{animation:none!important;transition:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important;filter:none!important}';
    var calm = function () { try { var c = new w.CSSStyleSheet(); c.replaceSync(CALM); d.adoptedStyleSheets = Array.prototype.slice.call(d.adoptedStyleSheets).concat([c]); } catch (e) { var s = d.createElement('style'); s.textContent = CALM; (d.head || d.documentElement).appendChild(s); } };
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', calm); else calm();
})(window);
