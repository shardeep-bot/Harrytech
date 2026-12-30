'use strict';
/** icons.js - the buttons' signs, drawn with the kit's shapes: icon(cv, name, cx, cy, size, colour). Node 8. */
const tri = (cv, a, b, c, col) => cv.quad([a, b, c, c], col);
const HEART = (() => { const p = []; for (let i = 0; i <= 40; i++) { const t = Math.PI - i * Math.PI / 40 * 2; p.push([16 * Math.pow(Math.sin(t), 3) / 17, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17]); } return p; })();
function icon(cv, name, x, y, s, c) {
    const u = s / 24, P = (a) => a.map((p) => [x + (p[0] - 12) * u, y + (p[1] - 12) * u]), L = (a, w) => { const q = P(a); cv.polyline(q, (w || 2) * u, c); q.forEach((p) => cv.circle(p[0], p[1], (w || 2) * u / 2, c)); };
    const T = (a) => { const q = P(a); tri(cv, q[0], q[1], q[2], c); }, R = (a, b, w, h, r) => cv.roundRect(x + (a - 12) * u, y + (b - 12) * u, w * u, h * u, (r || 0) * u, c);
    switch (name) {
    case 'play': T([[7, 4.2], [20, 12], [7, 19.8]]); break;
    case 'pause': R(6, 4.5, 4.4, 15, 1.2); R(13.6, 4.5, 4.4, 15, 1.2); break;
    case 'next': T([[5, 5], [15.8, 12], [5, 19]]); R(16.4, 5, 2.8, 14, 0.9); break;
    case 'prev': T([[19, 5], [19, 19], [8.2, 12]]); R(4.8, 5, 2.8, 14, 0.9); break;
    case 'heart': case 'hearto': {
        const h = HEART.map((p) => [x + p[0] * 10 * u, y + p[1] * 10 * u - 0.6 * u]);
        if (name === 'hearto') { cv.polyline(h.concat([h[0]]), 2 * u, c); break; }
        // a fan from the middle, each piece over the next one: no seams
        const m = [x, y + 1.2 * u]; for (let i = 0; i < 40; i++) cv.quad([m, h[i], h[(i + 1) % 40], h[(i + 2) % 40]], c);
        break; }
    case 'home': L([[3.5, 11.5], [12, 4], [20.5, 11.5]]); L([[6, 10], [6, 20], [18, 20], [18, 10]]); break;
    case 'search': cv.arc(x - 1.5 * u, y - 1.5 * u, 5.7 * u, 7.7 * u, 0, 360, c); L([[15.6, 15.6], [20.5, 20.5]]); break;
    case 'list': L([[4, 6], [20, 6]]); L([[4, 12], [20, 12]]); L([[4, 18], [14, 18]]); break;
    case 'juke': R(8, 4, 8, 16, 1.4); L([[4.4, 6.5], [4.4, 17.5]]); L([[19.6, 6.5], [19.6, 17.5]]); break;
    case 'x': L([[6, 6], [18, 18]]); L([[18, 6], [6, 18]]); break;
    case 'back': L([[14.5, 5], [7.5, 12], [14.5, 19]]); break;
    case 'del': L([[9, 6], [20, 6], [20, 18], [9, 18], [3.5, 12], [9, 6]]); L([[12, 9.6], [16.6, 14.4]]); L([[16.6, 9.6], [12, 14.4]]); break;
    case 'shuffle': L([[3, 7], [7, 7], [16, 17], [20.5, 17]]); L([[3, 17], [7, 17], [9.6, 14]]); L([[13.4, 10], [16, 7], [20.5, 7]]); L([[18.2, 4.6], [20.7, 7], [18.2, 9.4]]); L([[18.2, 14.6], [20.7, 17], [18.2, 19.4]]); break;
    case 'repeat': L([[4, 11.5], [4, 7], [19.5, 7]]); L([[17, 4.4], [19.7, 7], [17, 9.6]]); L([[20, 12.5], [20, 17], [4.5, 17]]); L([[7, 14.4], [4.3, 17], [7, 19.6]]); break;
    case 'keys': L([[3, 6], [21, 6], [21, 18], [3, 18], [3, 6]]); [6.5, 10.2, 13.9, 17.5].forEach((a) => R(a - 0.8, 9, 1.7, 1.7, 0.4)); L([[8, 14.5], [16, 14.5]]); break;
    default:
    }
}
module.exports = { icon };
