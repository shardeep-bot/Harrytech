'use strict';
/**
 * localtime.js - clock times in Dutch time (HT HUD Max 0.7.21 / Pro 0.11.21).
 *
 * The head unit's own clock runs in UTC, so Date's local time is an hour (summer: two) behind the car's clock. This gives
 * Europe/Amsterdam time from UTC: CET (UTC+1), and CEST (UTC+2) from the last Sunday of March 01:00 UTC to the last
 * Sunday of October 01:00 UTC, the EU rule. hhmm(ms) "20:31", hhmmss(ms) "20:31:07".
 */
function lastSunday(y, m) {                          // m: 0-based month; 01:00 UTC on its last Sunday
    const d = new Date(Date.UTC(y, m + 1, 0, 1, 0, 0));
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return d.getTime();
}
function offsetMs(ms) {
    const y = new Date(ms).getUTCFullYear();
    return ms >= lastSunday(y, 2) && ms < lastSunday(y, 9) ? 2 * 3600e3 : 3600e3;
}
const two = (n) => (n < 10 ? '0' : '') + n;
function parts(ms) { const d = new Date((isFinite(ms) ? ms : Date.now()) + offsetMs(isFinite(ms) ? ms : Date.now())); return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]; }
const hhmm = (ms) => { const p = parts(ms); return two(p[0]) + ':' + two(p[1]); };
const hhmmss = (ms) => { const p = parts(ms); return two(p[0]) + ':' + two(p[1]) + ':' + two(p[2]); };
module.exports = { hhmm, hhmmss, offsetMs };
