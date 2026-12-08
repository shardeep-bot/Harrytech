'use strict';
/**
 * The trip's arrival time, time left and distance left from the car's guidance services (read only).
 *
 * Adapted from arefahmad/idrive7-apps, apps/aref_eta/eta/route.js (MIT, Copyright (c) 2026 Aref): the car's catalog has the same
 * DestinationInfo struct in two places:
 *   ProjectedModeGuiding.waypoints  (CarPlay / Android Auto routes): DestinationInfo[]
 *   Guidance.finalDestinationInfo / nextDestinationInfo / allDestinationsInfo  (BMW's own navigation)
 * DestinationInfo = { delayTime (s), delayStatus, travelTime (s), estimatedArrivalTime { date, time { hour, minute } },
 *   formattedDistance { distance, unit, rawDistance }, isCheckeredFlag, ... }.
 * Whether a phone's app fills them differs: Waze does, Google Maps may send only the street (the probe line on the app
 * screen says what arrives). No places are ever logged: only numbers and the field names.
 *
 *   const eta = start(ctx, log);  eta.get() -> { src, arrival: {h, m}, min, km, age } | null;  eta.info() -> one text line
 */
const NONE = 4294967295;
const UNIT_M = { MILE_US: 1609.34, MILE_UK: 1609.34, KM: 1000, METER: 1, FEET: 0.3048, YARD: 0.9144, 1: 1000, 2: 1609.34, 3: 1609.34, 4: 1, 5: 0.9144, 6: 0.3048 };
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : (typeof x === 'string' && x.trim() !== '' && isFinite(Number(x)) ? Number(x) : null));
const enumName = (v) => (v && typeof v === 'object' ? (v.name || v.value || Object.keys(v)[0]) : v);

/** The destination among a list: the checkered flag (the final one), else the last. */
function finalOf(list) {
    if (list && !Array.isArray(list) && Array.isArray(list.elements)) list = list.elements;
    if (!Array.isArray(list) || !list.length) return null;
    const flagged = list.filter((d) => d && d.isCheckeredFlag);
    return flagged.length ? flagged[flagged.length - 1] : list[list.length - 1];
}

/** A DestinationInfo as { arrival: {h, m} | null, sec: time left | null, km: distance left | null } or null when it says nothing. */
function decode(d) {
    if (!d || typeof d !== 'object') return null;
    const e = d.estimatedArrivalTime || {}, t = e.time || {}, date = e.date || {};
    const h = num(t.hour !== undefined ? t.hour : t.hours), m = num(t.minute !== undefined ? t.minute : t.minutes);
    const arrival = h !== null && m !== null && !date.invalid && !t.invalid && h < 24 && m < 60 ? { h: h, m: m } : null;
    const travel = num(d.travelTime), sec = travel !== null && travel !== NONE && travel > 0 && travel < 7 * 86400 ? travel : null;
    const fd = d.formattedDistance || {}, raw = num(fd.rawDistance), f = UNIT_M[enumName(fd.unit)];
    // rawDistance is in metres whatever the shown unit (2026-12-07, Apple Maps on CarPlay: 119973 for a 120 km route)
    const km = raw !== null && raw > 0 && raw !== NONE ? raw / 1000 : null;
    if ((raw === 0 || fd.distance === '0') && !sec) return null;      // a finished route the phone has not cleared yet
    const dl = num(d.delayTime), delay = dl !== null && dl !== NONE && dl > 0 && dl < 86400 ? dl : null;
    return arrival || sec || km ? { arrival: arrival, sec: sec, km: km, delay: delay } : null;
}

const SOURCES = [
    { tag: 'carplay', iface: 'de.bmw.infotainment.navigation.projectedmodeguiding.ProjectedModeGuiding', inst: 'Main_Instance', fields: ['waypoints'] },
    { tag: 'bmw', iface: 'de.bmw.infotainment.navigation.guiding.Guidance', inst: 'Main_Instance', fields: ['finalDestinationInfo', 'nextDestinationInfo', 'allDestinationsInfo'] },
];
const FRESH_MS = 90000;

function start(ctx, log) {
    const vals = {}, subs = [];
    let stopped = false, lastLog = 0, logs = 0;
    const note = (s) => { try { if (log) log.info('route eta: ' + s); } catch (e) { /* no log */ } };
    if (!ctx.signals || !ctx.signals.watch) { note('no signals here'); return { get: () => null, info: () => 'arrival signals: none here', stop() {} }; }
    SOURCES.forEach((S) => {
        const handlers = {};
        S.fields.forEach((f) => { handlers[f] = (v) => { vals[S.tag + '.' + f] = { v: v, at: Date.now() }; }; });
        Promise.resolve().then(() => ctx.signals.watch(S.iface, S.inst, handlers, null)).then((res) => {
            if (stopped) { try { res.shutdown(); } catch (e) { /* gone */ } return; }
            subs.push(res);
            note(S.tag + (res.error ? ' not here: ' + String(res.error).slice(0, 120) : ' connected'));
        }).catch((e) => note(S.tag + ' error: ' + e));
    });
    const fresh = (k) => { const x = vals[k]; return x && x.v !== undefined && x.v !== null && Date.now() - x.at <= FRESH_MS ? x : null; };
    const pick = () => {
        let x = fresh('carplay.waypoints'), r = x ? decode(finalOf(x.v)) : null;
        if (r) return Object.assign({ src: 'CarPlay', age: Date.now() - x.at }, r);
        const names = ['finalDestinationInfo', 'allDestinationsInfo', 'nextDestinationInfo'];
        for (let i = 0; i < names.length; i++) {
            x = fresh('bmw.' + names[i]);
            r = x ? decode(i === 1 ? finalOf(x.v) : x.v) : null;
            if (r) return Object.assign({ src: 'BMW', age: Date.now() - x.at }, r);
        }
        return null;
    };
    // what a value holds, without places: its kind, count and the last element's time / distance fields
    const shape = (v) => {
        try {
            if (v === undefined || v === null) return 'unset';
            if (v && !Array.isArray(v) && Array.isArray(v.elements)) v = v.elements;
            const d = Array.isArray(v) ? v[v.length - 1] || {} : v;
            if (!d || typeof d !== 'object') return typeof d;
            const keep = {};
            ['travelTime', 'delayTime', 'isCheckeredFlag', 'formattedDistance', 'estimatedArrivalTime'].forEach((k) => { if (d[k] !== undefined) keep[k] = d[k]; });
            return (Array.isArray(v) ? v.length + ' item(s), last ' : '') + JSON.stringify(keep).slice(0, 260) + ' keys ' + Object.keys(d).join(',');
        } catch (e) { return '?'; }
    };
    const t = setInterval(() => {
        try {
            if (Date.now() - lastLog < 30000 || logs >= 20) return;
            const ks = Object.keys(vals); if (!ks.length) return;
            lastLog = Date.now(); logs++;
            note(ks.map((k) => k + ' (' + Math.round((Date.now() - vals[k].at) / 1000) + ' s old): ' + shape(vals[k].v)).join(' | '));
        } catch (e) { /* no log */ }
    }, 5000);
    if (t.unref) t.unref();
    return {
        get() {
            try {
                const r = pick();
                if (!r) return null;
                // the car's own arrival hour as sent: with Apple Maps on CarPlay it is the local time (2026-12-07: 23:35 = BMW's flag
                // time = 22:21 + 74 min) while the app's own Date is UTC (21:21), so Date plus the time left would be an hour off
                const arrival = r.arrival;
                return { src: r.src, arrival: arrival, payload: r.arrival, min: r.sec !== null ? Math.round(r.sec / 60) : null, km: r.km, delayMin: r.delay !== null ? Math.round(r.delay / 60) : null, age: r.age };
            } catch (e) { return null; }
        },
        info() {
            try {
                const r = pick(), g = r ? this.get() : null, hm = (x) => (x ? ('0' + x.h).slice(-2) + ':' + ('0' + x.m).slice(-2) : '--'), c = new Date();
                if (r) return 'arrival (' + r.src + '): ' + hm(g && g.arrival) + ' (app clock ' + hm({ h: c.getHours(), m: c.getMinutes() }) + ' is UTC)  left ' + (r.sec !== null ? Math.round(r.sec / 60) + ' min' : '--') + '  ' + (r.km !== null ? r.km.toFixed(1) + ' km' : '--') + '  delay ' + (r.delay !== null ? Math.round(r.delay / 60) + ' min' : 'none');
                const seen = Object.keys(vals).filter((k) => fresh(k));
                return 'arrival: none from the car' + (seen.length ? ' (got ' + seen.map((k) => k.split('.')[1]).join(', ') + ' without a time)' : ' (nothing sent)');
            } catch (e) { return 'arrival: error'; }
        },
        stop() { stopped = true; clearInterval(t); subs.forEach((s) => { try { s.shutdown(); } catch (e) { /* gone */ } }); },
    };
}

module.exports = { start, decode, finalOf };
