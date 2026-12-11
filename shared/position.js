'use strict';
/**
 * The car's GPS position for the average-speed zones (HT HUD Max 0.7.0 / Pro 0.11.0). Read-only.
 *
 * Three sources, the first one that gives a fix wins and is kept:
 *  1. de.bmw.infotainment.SatellitePositioning, broadcast updatePosition, field nmeaString: NMEA sentences ($GPRMC / $GNRMC).
 *     Confirmed on a car by another MGU camera app (RMC, GGA, GST arrive). Gives position, speed and course.
 *  2. de.bmw.infotainment.navigation.positioning.Positioning (Main_Instance): position, gnssPosition, mapMatchedPosition,
 *     currentLocation. Other apps read them (Drive, HUD Widgets, Custom HUD); their struct is not published, so it is searched
 *     for latitude / longitude / heading fields, and degrees are told from scaled integers by their size.
 * The first value of each source goes to the log (to learn the structs), and info() tells the Configurator what is coming in.
 *
 * pos.fix() -> { lat, lon, heading (deg, null if unknown), kmh (null if unknown), at (ms), src } or null when older than 3 s.
 */

const FRESH_MS = 3000;

/** NMEA RMC: $xxRMC,time,status,lat,N,lon,E,knots,course,date,... -> fix or null. */
function parseRmc(s) {
    if (typeof s !== 'string') return null;
    const line = s.split(/[\r\n]+/).find((l) => /^\$..RMC,/.test(l));
    if (!line) return null;
    const f = line.split('*')[0].split(',');
    if (f[2] !== 'A') return null;                                   // V = no valid fix
    const dm = (v, h, degLen) => {
        if (!v) return null;
        const d = Number(v.slice(0, degLen)), m = Number(v.slice(degLen));
        if (!isFinite(d) || !isFinite(m)) return null;
        const x = d + m / 60;
        return h === 'S' || h === 'W' ? -x : x;
    };
    const lat = dm(f[3], f[4], 2), lon = dm(f[5], f[6], 3);
    if (lat === null || lon === null) return null;
    const kn = Number(f[7]), crs = Number(f[8]);
    return { lat, lon, kmh: isFinite(kn) && f[7] !== '' ? kn * 1.852 : null, heading: isFinite(crs) && f[8] !== '' ? crs : null };
}

/** A latitude / longitude in some scaling -> degrees, or null. */
function degrees(v, max) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    if (Math.abs(v) <= max) return v;                                 // already degrees
    for (const k of [1e-7, 1e-6, 180 / 2147483648, 360 / 4294967296, 1e-5, 1 / 3600000]) {
        const d = v * k;
        if (Math.abs(d) <= max && Math.abs(d) > 0.01) return d;
    }
    return null;
}

/** Searches a struct (two levels deep) for latitude, longitude, heading and speed. */
function fromStruct(v) {
    const found = {};
    const walk = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 3) return;
        Object.keys(o).forEach((k) => {
            const x = o[k];
            if (x && typeof x === 'object') { walk(x, depth + 1); return; }
            if (typeof x !== 'number') return;
            if (found.lat === undefined && /^lat|latitude/i.test(k)) found.lat = degrees(x, 90);
            else if (found.lon === undefined && /^lon|^lng|longitude/i.test(k)) found.lon = degrees(x, 180);
            else if (found.heading === undefined && /heading|course|direction|bearing/i.test(k) && x >= 0 && x <= 360) found.heading = x;
        });
    };
    walk(v, 0);
    if (typeof found.lat !== 'number' || typeof found.lon !== 'number') return null;
    if (Math.abs(found.lat) < 0.01 && Math.abs(found.lon) < 0.01) return null;   // 0 / 0: no fix
    return { lat: found.lat, lon: found.lon, heading: typeof found.heading === 'number' ? found.heading : null, kmh: null };
}

function createPosition(log) {
    let last = null, src = null;
    const seen = {}, counts = {};
    const take = (name, f) => {
        counts[name] = (counts[name] || 0) + 1;
        if (!f) return;
        if (src && src !== name && last && Date.now() - last.at < FRESH_MS) return;   // keep one source while it is fresh
        const prev = last;
        // heading from the movement when the source gives none (at least 8 m moved)
        if (f.heading === null && prev) {
            const dy = (f.lat - prev.lat) * 111320, dx = (f.lon - prev.lon) * 111320 * Math.cos(f.lat * Math.PI / 180);
            f.heading = Math.hypot(dx, dy) >= 8 ? (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360 : prev.heading;
        }
        src = name;
        last = Object.assign(f, { at: Date.now(), src: name });
    };
    const first = (name, v) => {
        if (seen[name]) return;
        seen[name] = true;
        let t = '';
        try { t = typeof v === 'string' ? v.slice(0, 300) : JSON.stringify(v).slice(0, 300); } catch (e) { t = String(v); }
        if (log) log.info('position ' + name + ' first value: ' + t);
    };
    const nav = (name) => (v) => { first(name, v); take(name, fromStruct(v)); };
    const handlers = {
        'de.bmw.infotainment.SatellitePositioning': {
            updatePosition: (v) => {
                first('nmea', v);
                const s = v && typeof v === 'object' ? (v.nmeaString || v.nmea || Object.values(v).find((x) => typeof x === 'string')) : v;
                take('nmea', parseRmc(s));
            },
        },
        'de.bmw.infotainment.navigation.positioning.Positioning': {
            position: nav('position'), gnssPosition: nav('gnssPosition'), mapMatchedPosition: nav('mapMatchedPosition'), currentLocation: nav('currentLocation'),
        },
    };
    return {
        handlers,
        fix: () => (last && Date.now() - last.at < FRESH_MS ? last : null),
        info: () => {
            const names = Object.keys(counts);
            if (!names.length) return 'GPS: nothing yet';
            const f = last && Date.now() - last.at < FRESH_MS ? last : null;
            return 'GPS: ' + (f ? f.src + ' ' + f.lat.toFixed(4) + ', ' + f.lon.toFixed(4) + (f.heading !== null ? ' ' + Math.round(f.heading) + '°' : '') : 'no fix') + '  (' + names.map((n) => n + ' ' + counts[n]).join(', ') + ')';
        },
    };
}

module.exports = { createPosition, parseRmc, fromStruct, degrees };
