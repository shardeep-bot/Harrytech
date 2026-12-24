'use strict';
/**
 * page.js - the sign-in page the phone opens over the car's Wi-Fi (the QR code on the iDrive screen): the
 * Xtream server's address, the user and the password, as the provider gave them. Xtream has no access token, so the
 * password is kept on the head unit (root's, 0600) and nowhere else. From aurelm-tvhplayer's page.js (GPL-3.0-or-later).
 */
const url = require('url');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = 'body{font:17px -apple-system,system-ui,sans-serif;margin:0;padding:24px 16px;background:#101418;color:#eef2f5}' +
    'main{max-width:440px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}p{color:#9aa8b4;margin:6px 0 18px}' +
    'label{display:block;font-size:14px;color:#9aa8b4;margin:14px 0 6px}' +
    'input{box-sizing:border-box;width:100%;font-size:17px;padding:12px;border-radius:10px;border:1px solid #33404b;background:#1a2128;color:#eef2f5}' +
    'button{margin-top:22px;width:100%;font-size:17px;font-weight:600;padding:14px;border:0;border-radius:10px;background:#ef4a2c;color:#fff}' +
    '.msg{padding:12px 14px;border-radius:10px;margin:0 0 16px}.bad{background:#4a1d1f}.ok{background:#1d3f24}.hint{font-size:14px}';

function page(title, body) {
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + esc(title) + '</title><style>' + STYLE + '</style></head><body><main>' + body + '</main></body></html>';
}

function form(o) {
    const v = o || {};
    return page('IPTV on the iDrive',
        '<h1>IPTV on the iDrive</h1><p>Sign in once with your Xtream Codes account, as your provider gave it. ' +
        'The login stays on this car\'s head unit only.</p>' +
        (v.error ? '<div class="msg bad">' + esc(v.error) + '</div>' : '') +
        '<form method="post" action="' + esc(v.action) + '" autocomplete="on">' +
        '<label for="s">Server address</label><input id="s" name="server" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="http://example.com:8080" value="' + esc(v.server) + '">' +
        '<label for="u">User name</label><input id="u" name="user" autocapitalize="off" autocorrect="off" autocomplete="username" value="' + esc(v.user) + '">' +
        '<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password">' +
        '<label for="m">Or paste your M3U link instead</label><input id="m" name="link" type="password" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" placeholder="http://.../get.php?username=...">' +
        '<button type="submit">Sign in</button></form>' +
        '<p class="hint">The server address as your provider wrote it, with its port. Without http:// or https://, http is tried first.</p>');
}

function done(o) {
    const exp = o.expires ? new Date(o.expires * 1000).toISOString().slice(0, 10) : null;
    return page('IPTV on the iDrive', '<h1>Signed in</h1><div class="msg ok">Signed in to ' + esc(o.serverName) + ' as ' + esc(o.user) +
        (exp ? ' (account valid until ' + esc(exp) + ')' : '') + '.</div><p>Your channels show in the IPTV app on the iDrive. You can close this page.</p>');
}

const closed = () => page('IPTV on the iDrive', '<h1>This page is closed</h1><p>Open it again from the IPTV app on the iDrive (Sign in).</p>');

/**
 * The login inside an Xtream M3U link (get.php?username=..&password=..): { server, user, password }, or null for any other
 * link. The link is not echoed, logged or kept.
 */
function fromLink(text) {
    let u;
    try { u = url.parse(String(text || '').trim(), true); } catch (e) { return null; }
    const q = u.query || {}, user = q.username, password = q.password;
    if (!/^https?:$/i.test(u.protocol || '') || !u.host || typeof user !== 'string' || typeof password !== 'string' || !user || !password) return null;
    const m = /^(.*)\/(get|player_api)\.php$/i.exec(u.pathname || '');
    return m ? { server: u.protocol.toLowerCase() + '//' + u.host + m[1], user, password } : null;
}

module.exports = { form, done, closed, esc, fromLink };
