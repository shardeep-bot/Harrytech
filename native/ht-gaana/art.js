/* The picture page: covers and posters drawn at the exact size the screen shows them. Pixels go out as plain RGBA; the
   app's kit makes them what the renderer takes. */
(function (w) {
    'use strict';
    var d = w.document, clamp = function (v) { return Math.max(0, Math.min(255, Math.round(v))); };
    var hex = function (c) { return '#' + c.map(function (v) { return ('0' + clamp(v).toString(16)).slice(-2); }).join(''); };
    var canvas = function (W, H) { var c = d.createElement('canvas'); c.width = W; c.height = H; return c; };
    var load = function (src) { return new Promise(function (ok, no) { var i = new w.Image(); i.onload = function () { ok(i); }; i.onerror = function () { no(new Error('picture')); }; i.src = src; }); };
    var pack = function (c) {
        var p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = [], i;
        for (i = 0; i < p.length; i += 24576) s.push(String.fromCharCode.apply(null, p.subarray(i, i + 24576)));
        return w.btoa(s.join(''));
    };
    // the cover's own colour: the commonest strong one, else its average
    var colour = function (im) {
        var c = canvas(48, 48), g = c.getContext('2d'); g.drawImage(im, 0, 0, 48, 48);
        var p = g.getImageData(0, 0, 48, 48).data, n = {}, best = null, sum = [0, 0, 0], i;
        for (i = 0; i < p.length; i += 4) {
            var r = p[i], G = p[i + 1], b = p[i + 2], hi = Math.max(r, G, b), lo = Math.min(r, G, b);
            sum[0] += r; sum[1] += G; sum[2] += b;
            if (hi - lo < 38 || hi < 60) continue;
            var k = (r >> 5) + ',' + (G >> 5) + ',' + (b >> 5), e = n[k] || (n[k] = [0, 0, 0, 0]);
            e[0] += r; e[1] += G; e[2] += b; e[3] += 0.5 + (hi - lo) / 255; e[4] = (e[4] || 0) + 1;
            if (!best || e[3] > best[3]) best = e;
        }
        return best && best[4] > 40 ? [best[0] / best[4], best[1] / best[4], best[2] / best[4]] : sum.map(function (v) { return v / 2304; });
    };
    // as dark as white text needs, the hue kept
    var deep = function (c, max) { var l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], f = l > max ? max / l : 1; return c.map(function (v) { return v * f; }); };
    var round = function (g, x, y, W, H, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + W, y, x + W, y + H, r); g.arcTo(x + W, y + H, x, y + H, r); g.arcTo(x, y + H, x, y, r); g.arcTo(x, y, x + W, y, r); g.closePath(); };
    var cover = function (g, im, W, H) { var s = Math.max(W / im.width, H / im.height), a = im.width * s, b = im.height * s; g.imageSmoothingQuality = 'high'; g.drawImage(im, (W - a) / 2, (H - b) / 2, a, b); };
    var lines = function (g, text, W, max) {
        var out = [], cur = '';
        String(text || '').split(' ').forEach(function (t) { var s = cur ? cur + ' ' + t : t; if (!cur || g.measureText(s).width <= W) cur = s; else { out.push(cur); cur = t; } });
        if (cur) out.push(cur);
        if (out.length > max) out = out.slice(0, max - 1).concat(out.slice(max - 1).join(' '));
        return out.map(function (s) { if (g.measureText(s).width <= W) return s; while (s && g.measureText(s + '…').width > W) s = s.slice(0, -1); return s.replace(/\s+$/, '') + '…'; });
    };
    var F = '"Inter Display","DejaVu Sans",sans-serif';
    /** one flat poster: the cover, and under it the song's name and singer on the cover's own colour */
    var poster = function (im, col, o) {
        var W = o.w, H = o.h, k = W / 270, c = canvas(W, H), g = c.getContext('2d');
        round(g, 0, 0, W, H, 14 * k); g.clip();
        g.fillStyle = hex(deep(col, 74)); g.fillRect(0, 0, W, H);
        g.save(); g.beginPath(); g.rect(0, 0, W, W); g.clip();
        if (im) cover(g, im, W, W); else blank(g, W, W, col);
        g.restore();
        g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
        var size = 28 * k, t;
        g.font = '700 ' + size + 'px ' + F; t = lines(g, o.title, W - 34 * k, 2);
        if (t.length > 1) { size = 24 * k; g.font = '700 ' + size + 'px ' + F; t = lines(g, o.title, W - 34 * k, 2); }
        var y = W + (t.length > 1 ? 33 : 44) * k;
        t.forEach(function (s, i) { g.fillText(s, 17 * k, y + i * size * 1.12); });
        g.font = '500 ' + 18 * k + 'px ' + F; g.globalAlpha = 0.82;
        g.fillText(lines(g, o.artist, W - 34 * k, 1)[0] || '', 17 * k, y + (t.length - 1) * size * 1.12 + 28 * k);
        return c;
    };
    var blank = function (g, W, H, col) { var l = g.createLinearGradient(0, 0, W, H); l.addColorStop(0, hex(col.map(function (v) { return v * 1.25 + 18; }))); l.addColorStop(1, hex(deep(col, 40))); g.fillStyle = l; g.fillRect(0, 0, W, H); g.fillStyle = 'rgba(255,255,255,.8)'; var s = W * 0.2, x = W * 0.5, y = H * 0.6; g.beginPath(); g.ellipse(x - s * 0.4, y, s * 0.42, s * 0.32, -0.35, 0, 7); g.fill(); g.fillRect(x - s * 0.06, y - s * 1.5, s * 0.14, s * 1.5); g.beginPath(); g.moveTo(x - s * 0.06, y - s * 1.5); g.quadraticCurveTo(x + s * 0.8, y - s * 1.3, x + s * 0.7, y - s * 0.5); g.quadraticCurveTo(x + s * 0.5, y - s, x + s * 0.08, y - s * 0.95); g.fill(); };
    /** the poster turned away (side -1: left of the middle, 1: right), drawn column by column, and darker */
    var turn = function (p, side, o) {
        var W = o.tw, H = o.th, s = 2, c = canvas(W, H), b = canvas(W * s, H * s), g = b.getContext('2d'), x;
        g.imageSmoothingQuality = 'high';
        for (x = 0; x < W * s; x++) {
            var u = (x + 0.5) / (W * s), near = side < 0 ? 1 - u : u;            // the outer edge is the near one
            var h = H * s * (0.885 + 0.115 * near), z = side < 0 ? u : 1 - u;       // z: 0 at the near edge
            var v = z * (1 - 0.13) / (1 - 0.13 * z); if (side > 0) v = 1 - v;
            g.drawImage(p, Math.min(p.width - 1, v * p.width), 0, 1, p.height, x, (H * s - h) / 2, 1.2, h);
        }
        g.globalCompositeOperation = 'source-atop';
        var l = g.createLinearGradient(0, 0, W * s, 0), n = 'rgba(8,6,12,.16)', f = 'rgba(8,6,12,.5)'; l.addColorStop(0, side < 0 ? n : f); l.addColorStop(1, side < 0 ? f : n);
        g.fillStyle = l; g.fillRect(0, 0, W * s, H * s);
        g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(b, 0, 0, W, H);
        return c;
    };
    var ready = Promise.all([d.fonts.load('700 28px "Inter Display"'), d.fonts.load('500 18px "Inter Display"')]).catch(function () {});
    w.ART = function (o) {
        return ready.then(function () { return o.src ? load(o.src).catch(function () { return null; }) : null; }).then(function (im) {
            if (o.kind === 'screen') { if (!im) throw new Error('screen'); return o.parts.map(function (r) { var c = canvas(r[2], r[3]); c.getContext('2d').drawImage(im, -r[0], -r[1]); return { w: r[2], h: r[3], px: pack(c) }; }); }
            var col = im ? colour(im) : [150, 60, 92], out = { found: !!im, colour: hex(deep(col, 92)), dark: hex(deep(col, 34)) };
            if (o.kind === 'cover') { var c = canvas(o.w, o.h), g = c.getContext('2d'); round(g, 0, 0, o.w, o.h, o.r); g.clip(); if (im) cover(g, im, o.w, o.h); else blank(g, o.w, o.h, col); out.w = o.w; out.h = o.h; out.px = pack(c); return out; }
            var p = poster(im, col, o), l = turn(p, -1, o), r = turn(p, 1, o);
            out.front = { w: p.width, h: p.height, px: pack(p) }; out.left = { w: l.width, h: l.height, px: pack(l) }; out.right = { w: r.width, h: r.height, px: pack(r) };
            return out;
        });
    };
})(window);
