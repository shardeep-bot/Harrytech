/* Sign-in from a phone: the QR code on the sign-in screen (both TVs). The page it opens is served on the home network by
   PairServer.java on Google TV, and by the app's service (../ht_iptv_relay/pair.js) on the LG TV. */
(function () {
    'use strict';
    var N = window.HTNative, take = null, on = false, shown = 0, poll = null, back;
    if (N && N.pairStart) {
        back = { start: function (done) { done(N.pairStart()); }, stop: function () { N.pairStop(); }, result: function (e) { N.pairResult(e); } };
        window.HTAndroid.paired = function (d) { if (take) take(d); else N.pairResult('Open the sign-in screen on the TV and try again.'); };
    } else if (window.PalmServiceBridge) {
        var held = [];                                      // a call is dropped if nothing holds on to it
        var call = function (method, params, done) {
            try {
                var b = new window.PalmServiceBridge(); held.push(b);
                if (held.length > 8) held.shift();
                b.onservicecallback = function (t) { var r = null; try { r = JSON.parse(t); } catch (e) { /* not an answer */ } if (done) done(r); };
                b.call('luna://com.harrytech.iptv.relay/' + method, JSON.stringify(params || {}));
            } catch (e) { if (done) done(null); }
        };
        back = {
            start: function (done) {
                var mine = shown;
                call('pairStart', {}, function (r) {
                    if (mine !== shown || !on) return;
                    done(r && r.url || '');
                    clearInterval(poll);
                    poll = setInterval(function () { call('pairPoll', {}, function (p) { if (mine === shown && p && p.details && take) take(p.details); }); }, 1000);
                });
            },
            stop: function () { clearInterval(poll); call('pairStop'); },
            result: function (e) { call('pairResult', { error: e }); }
        };
    } else return;

    function draw(url) {
        var qr = qrcodegen.QrCode.encodeText(url, qrcodegen.QrCode.Ecc.MEDIUM), q = 4, n = qr.size + q * 2;
        var c = document.createElement('canvas'), k = Math.floor(440 / n);
        c.width = c.height = n * k;
        var g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
        for (var y = 0; y < qr.size; y++) for (var x = 0; x < qr.size; x++) if (qr.getModule(x, y)) g.fillRect((x + q) * k, (y + q) * k, k, k);
        c.style.cssText = 'border-radius:16px';
        return c;
    }
    function text(box, css, t) { var d = document.createElement('div'); d.style.cssText = css; d.textContent = t; box.appendChild(d); }
    window.HTPair = {
        /* main: where the panel goes; onDetails(d): d.type, d.name, d.server, d.user, d.password, d.link */
        show: function (main, onDetails) {
            take = onDetails; on = true; shown++;
            var box = document.createElement('div');
            box.style.cssText = 'position:absolute;right:110px;top:190px;width:460px;text-align:center;font-size:26px;line-height:1.45;color:#d2d8e6';
            main.appendChild(box);
            back.start(function (url) {
                text(box, 'font-size:34px;font-weight:700;color:#fff;margin-bottom:20px', url ? 'Or use your phone' : 'Phone sign-in is not available');
                if (!url) { text(box, '', 'Check that the TV is connected to your home network.'); return; }
                box.appendChild(draw(url));
                text(box, 'margin-top:18px', 'Scan the code with your phone camera. The phone must be on the same Wi-Fi as this TV.');
            });
        },
        stop: function () { if (!on) return; on = false; take = null; shown++; back.stop(); },
        /* '' = signed in */
        result: function (error) { back.result(error || ''); }
    };
    /* LG: no sign-in page while the app is not on screen (Android does this itself) */
    if (!(N && N.pairStart)) document.addEventListener('visibilitychange', function () {
        if (!on) return;
        if (document.hidden) { shown++; back.stop(); } else { shown++; back.start(function () {}); }
    });
})();
