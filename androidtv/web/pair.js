/* Sign-in from a phone (Android build only): the QR code on the sign-in screen. The page it opens is served by
   PairServer.java; what the phone sends comes back through HTAndroid.paired. */
(function () {
    'use strict';
    var N = window.HTNative;
    if (!N || !N.pairStart) return;
    var take = null;
    function draw(url) {
        var qr = qrcodegen.QrCode.encodeText(url, qrcodegen.QrCode.Ecc.MEDIUM), q = 4, n = qr.size + q * 2;
        var c = document.createElement('canvas'), k = Math.floor(440 / n);
        c.width = c.height = n * k;
        var g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
        for (var y = 0; y < qr.size; y++) for (var x = 0; x < qr.size; x++) if (qr.getModule(x, y)) g.fillRect((x + q) * k, (y + q) * k, k, k);
        return c;
    }
    window.HTPair = {
        /* main: where the panel goes; onDetails(d): d.type, d.name, d.server, d.user, d.password, d.link */
        show: function (main, onDetails) {
            var url = N.pairStart();
            take = onDetails;
            var box = document.createElement('div');
            box.style.cssText = 'position:absolute;right:110px;top:190px;width:460px;text-align:center;font-size:26px;line-height:1.45;color:#d2d8e6';
            var title = document.createElement('div');
            title.style.cssText = 'font-size:34px;font-weight:700;color:#fff;margin-bottom:20px';
            title.textContent = url ? 'Or use your phone' : 'No Wi-Fi network found';
            box.appendChild(title);
            if (url) {
                var c = draw(url);
                c.style.cssText = 'border-radius:16px';
                box.appendChild(c);
                var t = document.createElement('div');
                t.style.marginTop = '18px';
                t.textContent = 'Scan the code with your phone camera. The phone must be on the same Wi-Fi as this TV.';
                box.appendChild(t);
            }
            main.appendChild(box);
        },
        stop: function () { take = null; N.pairStop(); },
        /* '' = signed in */
        result: function (error) { N.pairResult(error || ''); }
    };
    window.HTAndroid.paired = function (d) {
        if (take) take(d); else N.pairResult('Open the sign-in screen on the TV and try again.');
    };
})();
