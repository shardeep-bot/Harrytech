'use strict';
/**
 * pics.js - the pictures on the screen: asked from the service at the size they are drawn (posters, covers), kept in
 * the renderer's picture places (64 at most for an app), the longest unseen ones given up first. Node 8.
 *   get(key, job, n) -> { ids, colour, dark } or null while it is being made; job: what the service's "art" takes
 */
const PLACES = 56, ID0 = 300;
function createPics(ask, setImage, log) {
    const have = {}, free = []; let queue = [], busy = 0;
    for (let i = 0; i < PLACES; i++) free.push(ID0 + i);
    function place(n) {
        while (free.length < n) {
            let old = null; Object.keys(have).forEach((k) => { if (have[k].ids && (!old || have[k].at < have[old].at)) old = k; });
            if (!old || Date.now() - have[old].at < 400) return null;
            free.push.apply(free, have[old].ids); delete have[old];
        }
        return free.splice(0, n);
    }
    function pump() {
        while (busy < 2 && queue.length) {
            // the last asked first: what the screen shows now
            const q = queue.pop(); busy++;
            ask({ cmd: 'art', jobs: [q.job] }, 30000).then((r) => {
                const a = r && r[0]; if (!a || a.error) throw new Error(a && a.error || 'no picture');
                const parts = a.px ? [a] : [a.front, a.left, a.right], ids = place(parts.length);
                if (!ids) { delete have[q.key]; return; }
                parts.forEach((p, i) => setImage(ids[i], p.w, p.h, Buffer.from(p.px, 'base64')));
                have[q.key] = { ids, colour: a.colour, dark: a.dark, at: Date.now() };
            }).catch((e) => { have[q.key] = { none: true, until: Date.now() + 8000 }; if (!/service/.test(e.message)) log.warn('picture: ' + e.message); }).then(() => { busy--; pump(); });
        }
    }
    function get(key, job) {
        const e = have[key], t = Date.now();
        if (e) { if (e.ids) { e.at = t; return e; } if (!e.none || t < e.until) { if (e.wait) e.wait.at = t; return null; } }
        const q = { key, job, at: t }; have[key] = { loading: true, wait: q };
        queue.push(q);
        // what scrolled by before its turn is not made
        if (queue.length > 24) queue.splice(0, queue.length - 24).forEach((x) => { delete have[x.key]; });
        pump();
        return null;
    }
    return { get, clear() { queue = []; Object.keys(have).forEach((k) => { if (have[k].ids) free.push.apply(free, have[k].ids); delete have[k]; }); } };
}
module.exports = { createPics, PLACES, ID0 };
