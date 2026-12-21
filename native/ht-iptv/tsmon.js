'use strict';
/* Counts what is missing from a channel's MPEG-TS stream: each packet carries a 4-bit counter per PID that goes up by one
 * with every packet that has a payload, so a jump means packets were lost between the provider and here. A lost piece of
 * a picture damages everything built on it until the channel sends its next full picture (the blocky smear), so the
 * playback restarts the stream when many are lost in a short while (a restart starts on a fresh full picture). */
const SYNC = 0x47;
function createTsMon() {
    const last = new Map();       // pid -> last counter
    const m = { packets: 0, lost: 0, jumps: 0, resyncs: 0, events: [] };   // events: times (ms) of recent jumps
    let carry = null;
    function feed(buf, nowMs) {
        if (carry && carry.length) buf = Buffer.concat([carry, buf]);
        carry = null;
        let i = 0;
        const n = buf.length;
        while (i + 188 <= n) {
            if (buf[i] !== SYNC) {   // out of step: the next sync byte that is followed by another one 188 bytes on
                let j = i + 1;
                while (j + 188 < n && !(buf[j] === SYNC && buf[j + 188] === SYNC)) j++;
                if (j + 188 >= n) { i = j; break; }
                m.resyncs++; i = j; last.clear(); continue;
            }
            const pid = ((buf[i + 1] & 0x1f) << 8) | buf[i + 2];
            const afc = (buf[i + 3] >> 4) & 3, cc = buf[i + 3] & 15;
            if (pid !== 0x1fff && (buf[i + 1] & 0x80) === 0) {   // not the null PID, not flagged in error by the provider
                m.packets++;
                const hasPayload = (afc & 1) !== 0;
                let disc = false;
                if ((afc & 2) && buf[i + 4] > 0 && (buf[i + 5] & 0x80)) disc = true;   // the provider says a jump is meant
                const p = last.get(pid);
                if (p !== undefined && !disc) {
                    const want = hasPayload ? (p + 1) & 15 : p;
                    if (cc !== want && !(hasPayload && cc === p)) {   // (a repeat of the same packet is allowed)
                        const gap = (cc - want) & 15;
                        m.lost += gap || 16; m.jumps++;
                        m.events.push(nowMs);
                        if (m.events.length > 64) m.events.shift();
                    }
                }
                last.set(pid, cc);
            }
            i += 188;
        }
        if (i < n) carry = buf.subarray(i);
        if (carry && carry.length > 4 * 188) carry = null;
    }
    /** jumps within the last windowMs */
    function recent(nowMs, windowMs) {
        let k = 0;
        for (let q = m.events.length - 1; q >= 0 && nowMs - m.events[q] <= windowMs; q--) k++;
        return k;
    }
    return { feed, recent, m };
}
module.exports = { createTsMon };
