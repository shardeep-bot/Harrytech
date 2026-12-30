'use strict';
/**
 * engine.js - the Chromium of pllanaio's MGU Browser engine, without a window: started as this service's uid with its
 * sandbox on, driven over a private pipe (no port). One page is Gaana's player, one (only while needed) looks things
 * up without disturbing the music, one makes pictures (covers, posters) at the size the screen shows them. Node 8.
 */
const fs = require('fs'), cp = require('child_process'), path = require('path'), EventEmitter = require('events');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class Pipe extends EventEmitter {
    constructor(w, r) {
        super(); this.w = w; this.n = 0; this.p = new Map(); this.b = []; this.closed = false;
        r.on('data', (d) => {
            let s = 0, i;
            while ((i = d.indexOf(0, s)) >= 0) { this.b.push(d.slice(s, i)); s = i + 1; const m = Buffer.concat(this.b).toString('utf8'); this.b = []; let v; try { v = JSON.parse(m); } catch (e) { continue; } this.got(v); }
            if (s < d.length) this.b.push(d.slice(s));
        });
        r.on('end', () => this.close()); r.on('error', () => this.close()); w.on('error', () => this.close());
    }
    got(m) {
        if (m.id) { const p = this.p.get(m.id); if (!p) return; this.p.delete(m.id); clearTimeout(p.t); if (m.error) p.no(new Error(m.error.message)); else p.ok(m.result || {}); } else this.emit('event', m);
    }
    send(method, params, sessionId, ms) {
        if (this.closed) return Promise.reject(new Error('the player is not running'));
        const id = ++this.n;
        return new Promise((ok, no) => {
            const t = setTimeout(() => { this.p.delete(id); no(new Error(method + ' took too long')); }, ms || 15000);
            this.p.set(id, { ok, no, t });
            this.w.write(JSON.stringify(Object.assign({ id, method, params: params || {} }, sessionId ? { sessionId } : {})) + '\0');
        });
    }
    close() { if (this.closed) return; this.closed = true; this.p.forEach((p) => { clearTimeout(p.t); p.no(new Error('the player stopped')); }); this.p.clear(); this.emit('closed'); }
}

class Tab {
    constructor(en, id, session) { this.en = en; this.id = id; this.s = session; this.frame = null; this.dead = false; }
    send(m, p, ms) { return this.dead ? Promise.reject(new Error('the page is gone')) : this.en.pipe.send(m, p, this.s, ms); }
    /** a page expression's value (JSON); the page's own errors are thrown without their text: it may name what the user listens to */
    eval(expression, ms) {
        return this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, ms).then((r) => {
            if (r.exceptionDetails) throw new Error('the page answered with an error');
            return r.result.value;
        });
    }
    async open(url) { const r = await this.send('Page.navigate', { url }, 30000); if (r.errorText) throw new Error(/INTERNET|NAME|ADDRESS|NETWORK|CONNECTION|TIMED/.test(r.errorText) ? 'no internet' : r.errorText); return r; }
    /** asks fn (an expression) until it is true-ish; -> its value, or null after ms */
    async until(expression, ms) {
        const end = Date.now() + ms;
        for (;;) {
            let v = null; try { v = await this.eval(expression, 5000); } catch (e) { if (this.dead) throw e; }
            if (v) return v;
            if (Date.now() > end) return null;
            await wait(350);
        }
    }
    close() { this.dead = true; return this.en.pipe.send('Target.closeTarget', { targetId: this.id }).catch(() => {}); }
}

class Engine extends EventEmitter {
    /** o: { binary (browser-launch), root (the engine's folder), profile, work, data, inject (script for Gaana's pages), sound: { args, env }, extra } */
    constructor(o) { super(); this.o = o; this.child = null; this.pipe = null; this.tabs = []; }
    async start() {
        const o = this.o;
        ['SingletonLock', 'SingletonSocket', 'SingletonCookie'].forEach((f) => { try { fs.unlinkSync(path.join(o.profile, f)); } catch (e) { /* none */ } });
        const args = ['--ozone-platform=headless', '--ozone-override-screen-size=1860,650', '--window-size=1860,650', '--disable-gpu', '--disable-software-rasterizer',
            '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--disable-extensions',
            '--disable-component-update', '--disable-breakpad', '--disable-dev-shm-usage', '--disable-smooth-scrolling', '--password-store=basic', '--use-mock-keychain',
            // the music goes on by itself, and a page nobody looks at is not slowed down
            '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
            '--disk-cache-dir=' + o.work + '/cache/web', '--disk-cache-size=67108864', '--media-cache-size=16777216', '--lang=en-GB', '--accept-lang=en-GB,en',
            '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,InterestFeedContentSuggestions,BackForwardCache,SpareRendererForSitePerProcess,HardwareMediaKeyHandling',
            '--renderer-process-limit=3', '--user-data-dir=' + o.profile].concat(o.sound ? o.sound.args : ['--mute-audio'], o.extra || [], ['about:blank']);
        const c = this.child = cp.spawn(o.binary, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true,
            env: Object.assign({}, process.env, { MGU_BROWSER_ENGINE_ROOT: o.root, FONTCONFIG_FILE: o.fonts, CHROME_DEVEL_SANDBOX: o.root + '/chrome-sandbox' }, o.sound ? o.sound.env : {}) });
        // Chromium's own messages can name addresses: only that something fatal happened is kept
        c.stderr.on('data', (d) => { if (/FATAL|sandbox|error while loading/i.test(d)) this.emit('log', 'engine: ' + String(d).split('\n').filter((l) => /FATAL|sandbox|error while loading/i.test(l))[0].replace(/https?:\S+/g, '(address)').slice(0, 200)); });
        const over = () => { if (this.child !== c) return; this.child = null; this.tabs.forEach((t) => { t.dead = true; }); this.tabs = []; if (this.pipe) this.pipe.close(); this.emit('gone'); };
        c.on('exit', over); c.on('error', over);
        const p = this.pipe = new Pipe(c.stdio[3], c.stdio[4]);
        p.on('event', (e) => this.event(e));
        const v = await p.send('Browser.getVersion', {}, null, 40000);
        this.version = v.product;
        this.agent = v.userAgent.replace(/Headless/g, '');
        await p.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
        await this.cookiesBack();
    }
    event(e) {
        if (e.method === 'Inspector.targetCrashed') { const t = this.tabs.filter((x) => x.s === e.sessionId)[0]; if (t) { this.drop(t); this.emit('crashed', t); } }
        else if (e.method === 'Target.targetDestroyed' || e.method === 'Target.detachedFromTarget') { const t = this.tabs.filter((x) => x.id === e.params.targetId || x.s === e.params.sessionId)[0]; if (t) this.drop(t); }
        else if (e.method === 'Page.javascriptDialogOpening') this.pipe.send('Page.handleJavaScriptDialog', { accept: false }, e.sessionId).catch(() => {});
    }
    drop(t) { t.dead = true; this.tabs = this.tabs.filter((x) => x !== t); }
    /** a new page; with the script for Gaana's pages unless plain */
    async tab(plain, behind) {
        // Gaana's player stays the page in front: one behind draws nothing new, and its picture was waited for in vain
        const p = this.pipe, r = await p.send('Target.createTarget', { url: 'about:blank', background: !!behind });
        const a = await p.send('Target.attachToTarget', { targetId: r.targetId, flatten: true });
        const t = new Tab(this, r.targetId, a.sessionId);
        this.tabs.push(t);
        await t.send('Page.enable'); await t.send('Runtime.enable'); await t.send('Inspector.enable').catch(() => {});
        t.frame = (await t.send('Page.getFrameTree')).frameTree.frame.id;
        await t.send('Emulation.setDeviceMetricsOverride', { width: 1860, height: 650, deviceScaleFactor: 1, mobile: false }).catch(() => {});
        if (!plain) {
            await t.send('Emulation.setUserAgentOverride', { userAgent: this.agent, acceptLanguage: 'en-GB,en' }).catch(() => {});
            await t.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
            await t.send('Page.addScriptToEvaluateOnNewDocument', { source: this.o.inject });
        }
        return t;
    }
    /* A login that lasts "until the browser closes" would be asked for at every drive: those cookies are kept in the
       service's own folder (0600), like the lasting ones in the browser's profile. */
    get jar() { return path.join(this.o.data, 'session.json'); }
    async cookiesSave() {
        try {
            const r = await this.pipe.send('Storage.getCookies', {}, null, 4000), keep = r.cookies.filter((c) => c.session && /(^|\.)gaana\.com$/.test(c.domain)).map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite }));
            fs.writeFileSync(this.jar + '.new', JSON.stringify(keep), { mode: 0o600 }); fs.renameSync(this.jar + '.new', this.jar);
        } catch (e) { /* the next time */ }
    }
    async cookiesBack() {
        let l = []; try { l = JSON.parse(fs.readFileSync(this.jar, 'utf8')); } catch (e) { return; }
        for (const c of l) { if (c.sameSite === undefined) delete c.sameSite; await this.pipe.send('Storage.setCookies', { cookies: [c] }).catch(() => {}); }
    }
    async forget() { await this.pipe.send('Storage.clearCookies').catch(() => {}); try { fs.unlinkSync(this.jar); } catch (e) { /* none */ } }
    /** a file from the web through the browser (its certificates, its cache): bytes */
    async fetch(url, tab, max) {
        if (!/^https:\/\//.test(url) && !this.o.anyUrl) throw new Error('address');
        const r = await tab.send('Network.loadNetworkResource', { frameId: tab.frame, url, options: { disableCache: false, includeCredentials: false } }, 20000), s = r.resource.stream;
        if (!r.resource.success || !s) throw new Error('not loaded (' + (r.resource.httpStatusCode || r.resource.netErrorName) + ')');
        const parts = []; let n = 0;
        try {
            if (r.resource.httpStatusCode >= 400) throw new Error('not there');
            for (;;) { const d = await tab.send('IO.read', { handle: s, size: 262144 }); const b = Buffer.from(d.data, d.base64Encoded ? 'base64' : 'utf8'); n += b.length; if (n > max) throw new Error('too large'); parts.push(b); if (d.eof) break; }
        } finally { tab.send('IO.close', { handle: s }).catch(() => {}); }
        return Buffer.concat(parts);
    }
    async stop() {
        const c = this.child; if (!c) return;
        await this.cookiesSave();
        const gone = new Promise((r) => c.once('exit', r));
        this.pipe.send('Browser.close', {}, null, 3000).catch(() => {});
        await Promise.race([gone, wait(5000)]);
        if (this.child === c) { try { process.kill(-c.pid, 'SIGTERM'); } catch (e) { /* gone */ } await Promise.race([gone, wait(3000)]); }
    }
}
module.exports = { Engine, wait };
