'use strict';
/**
 * HT xDrive - live torque and power split between the front and rear axle, on the centre screen. Read-only.
 *
 * Sources, first one with data wins:
 *   1. the transfer case (LMV, 0x19) UDS 22 DB32: the torque going to the front axle, read while this screen is on
 *      (as cauliflowermossgrape/idrive7-apps car_vitals reads it, MIT), against engine torque x gear ratio
 *   2. the car's own split: BasicDataSet valueDistributionLongitudinalTorqueRearAxisFrontAxis (% to the rear axle)
 * Nm per axle = the torque the gearbox puts out (engine torque x gear ratio, the DME's estimate) shared by the split;
 * kW per axle = engine power shared the same way. These are estimates: a plug-in hybrid's electric motor is not in the
 * engine torque, and drivetrain losses are not taken off. The split itself is the car's or the transfer case's.
 *
 * Nothing here writes to the car: the diagnostic link is the kit's read-only one (only reads leave the head unit).
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const { drawScreen } = require('./screen');

const W = 1600, H = 520;
const SPLIT_STALE = 10000, LMV_STALE = 3000;
const SPLIT_OK = (q) => q === undefined || q === null || q === 2 || q === 10 ||
    q === 'SIGNALWERT_IST_GUELTIG' || q === 'SIGNALWERT_IST_GUELTIG__REKALIBRIERUNGSBEDARF';
const isNum = G.isNum;

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const cfg = Object.assign({ front: [], gearRatios: [5.0, 3.2, 2.143, 1.72, 1.313, 1.0, 0.823, 0.64] }, (ctx.spec.config && ctx.spec.config.xdrive) || {});

        /* ---------- the car's own split (BasicDataSet), with the car signals ---------- */
        const live = { splitRawN: 0, splitRawLast: '', splitRear: null, splitAt: 0, lmvFront: null, lmvAt: 0, lmvQual: null, lmvQualAt: 0 };
        let splitLogged = 0;
        const extra = {
            'de.bmw.infrastructure.analytics.BasicDataSet': {
                basicDataSet: (v) => {
                    const raw = v && v.valueDistributionLongitudinalTorqueRearAxisFrontAxis;
                    const q = v && v.qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis;
                    if (raw !== undefined) { live.splitRawN++; live.splitRawLast = JSON.stringify([raw, q]); }
                    if (splitLogged < 6 && raw !== undefined) { splitLogged++; log.info('raw torque split [value, qualifier]: ' + JSON.stringify([raw, q])); }
                    // 65535 / 0: the car does not fill the field
                    const pct = isNum(raw) && raw > 0 && raw <= 10000 && SPLIT_OK(q) ? raw * 0.01 : null;      // 0 and 65535: the car does not fill it
                    if (isNum(pct) && pct > 0 && pct <= 100) { live.splitRear = pct; live.splitAt = Date.now(); }
                },
            },
        };
        /* ---------- chassis tiles (0.3.0): tilt, rotation rates, steering, road gradient (as Live Data reads them) ---------- */
        const ch = { roll: null, pitch: null, yaw: null, steer: null, gradA: null, gradX: null, at: {}, raw: {}, n: {} };
        // 0.3.1: the raw values on screen (the steering and pitch-rate scalings are guesses that the car showed wrong): a photo shows what arrives
        const rawOf = (v) => { try { return JSON.stringify(v).replace(/"/g, '').slice(0, 90); } catch (e) { return String(v); } };
        const rate = (raw) => (typeof raw === 'number' && raw !== 65535 ? raw * 0.005 - 163.84 : null);
        // 0.3.2: the pitch rate is a 12-bit word centred on 2048 on this car (parked: 2051-2053, roll and yaw 32768 +- a few); the step is
        // taken as the same +-163.84 deg/s range over 4096 = 0.08 deg/s (to confirm). A 16-bit word still reads as the others.
        const pitchRate = (raw) => (typeof raw !== 'number' || raw === 65535 || raw === 4095 ? null : raw < 4096 ? (raw - 2048) * 0.08 : raw * 0.005 - 163.84);
        let chLogged = 0;
        const chLog = (what, v) => { if (chLogged < 12) { chLogged++; log.info('chassis raw ' + what + ': ' + JSON.stringify(v)); } };
        extra['de.bmw.infotainment.vehicle.CDS'] = {
            datenFahrdynamiksensorErweitert: (v) => { chLog('roll/pitch', v); ch.raw.rp = rawOf(v); if (v) { ch.n.roll = v.wankgeschwindigkeitSchwerpunkt; ch.n.pitch = v.nickgeschwindigkeitSchwerpunkt; } ch.roll = rate(v && v.wankgeschwindigkeitSchwerpunkt); ch.pitch = pitchRate(v && v.nickgeschwindigkeitSchwerpunkt); ch.at.rp = Date.now(); },
        };
        extra['de.bmw.infotainment.vehicle.CDS2'] = {
            statusYawVelocityVehicle: (v) => { chLog('yaw', v); ch.raw.yaw = rawOf(v); if (v) ch.n.yaw = v.yawVelocityVehicle; ch.yaw = rate(v && v.yawVelocityVehicle); ch.at.yaw = Date.now(); },
        };
        extra['de.bmw.chassis.SteeringAngle'] = {
            // 0.3.2: the angle from the field without the checksum, centred on 32768 (photos on the car: straight 32694, full left 42436,
            // full right 23154: +-425 deg at 0.04395 deg per step, + = left). The field with the checksum mixes a counter in: it jumped.
            actualSteeringAngleDriverNoCRC: (v) => {
                chLog('steer noCRC', v); ch.raw.steer2 = rawOf(v); if (v) ch.n.steer = v.actualValueSteeringAngleDriver;
                const n = v && v.actualValueSteeringAngleDriver;
                if (typeof n === 'number' && n > 0 && n < 65535) { const deg = (n - 32768) * 0.04395; if (Math.abs(deg) <= 900) { ch.steer = deg; ch.at.steer = Date.now(); } }
            },
            ActualSteeringAngleDriver: (v) => { chLog('steer', v); ch.raw.steer = rawOf(v); },
        };
        extra['de.bmw.chassis.VehicleModel'] = {
            LaneSlope: (v) => { chLog('gradient', v); ch.gradA = v ? v.actualValueLongitudinalGradientRoadway : null; ch.gradX = v ? v.actualValueTransverseGradientRoadway : null; ch.at.grad = Date.now(); },
        };
        const car = new Car(ctx, ['speed', 'rpm', 'gear', 'torque', 'accel'], extra);
        // 0.3.8: in P with the engine off the app asks the car nothing over the diagnostic link (as HUD Max since 0.7.25 / 0.7.33),
        // so a parked car's units are not kept awake while this screen stays open
        const parkedOff = () => { const d = car.data(); return d.stage === 'P' && !(isFinite(d.rpm) && d.rpm > 0); };
        let rear = null;
        try {
            const { RearSteer } = require('./rear_steer');
            rear = new RearSteer(ctx, log, () => Date.now() - lastFrame < 1500 && !parkedOff()).start();
        } catch (e) { log.info('rear steering off: ' + (e && e.message || e)); }
        const fresh = (k, ms) => ch.at[k] && Date.now() - ch.at[k] < (ms || 2000);
        // tilt from the acceleration sensors: standing or slow, they feel mostly gravity (g = sin(angle)); moving faster they feel the driving too
        const tiltSm = { p: null, r: null };
        // 0.3.3: CRAB MODE only when it can be real: BMW's rear steering turns the same way as the front only at speed (about 60 km/h up), so
        // at least 50 km/h, the steering wheel at least 10 degrees from centre, a rear reading under a second old and both the same way for a
        // whole second. Unwinding the wheel showed it falsely: the steering had crossed centre while the rear reading was still the older one.
        const crabSt = { since: 0 };
        const crabNow = (d, st, ra) => {
            const fresh = rear && rear.lastAt && Date.now() - rear.lastAt < 1000;
            // 0.3.6: 2 degrees of steering wheel and 0.05 degrees at the rear are enough (a motorway lane change is a few degrees at the wheel;
            // 10 degrees, as before, never happens there); the speed, the fresh reading and the whole second stay
            const same = typeof st === 'number' && typeof ra === 'number' && Math.abs(st) >= 2 && Math.abs(ra) >= 0.05 && (st > 0) === (ra > 0);
            const ok = same && fresh && typeof d.speed === 'number' && d.speed >= 50;
            if (!ok) { crabSt.since = 0; return false; }
            if (!crabSt.since) crabSt.since = Date.now();
            return Date.now() - crabSt.since >= 500;   // 0.3.6: half a second the same way (was a whole second), as the owner asked
        };
        function chassisView() {
            const d = car.data();
            if (d.demo) {
                const t = Date.now() / 1000;
                return { pitch: 8 * Math.sin(t / 5), roll: 12 * Math.sin(t / 7), rollRate: 6 * Math.sin(t / 2), pitchRate: 4 * Math.sin(t / 3), yawRate: 15 * Math.sin(t / 4),
                    steer: 180 * Math.sin(t / 4), rear: -1.5 * Math.sin(t / 4), gradAlong: 32768, gradAcross: 32768, speed: 5 };
            }
            const slow = typeof d.speed === 'number' && d.speed < 10;
            const asin = (g) => (typeof g === 'number' && isFinite(g) ? Math.asin(Math.max(-1, Math.min(1, g))) * 180 / Math.PI : null);
            const p = slow ? asin(d.gLong) : null, r = slow ? asin(d.gLat) : null;
            tiltSm.p = p === null ? null : tiltSm.p === null ? p : tiltSm.p + (p - tiltSm.p) * 0.2;
            tiltSm.r = r === null ? null : tiltSm.r === null ? r : tiltSm.r + (r - tiltSm.r) * 0.2;
            const ra = rear ? rear.angle() : null;
            const stNow = fresh('steer') ? ch.steer : null, raNow = ra && ra.valid === 1 ? ra.deg : null;
            return { crab: crabNow(d, stNow, raNow), pitch: tiltSm.p, roll: tiltSm.r, rollRate: fresh('rp') ? ch.roll : null, pitchRate: fresh('rp') ? ch.pitch : null, yawRate: fresh('yaw') ? ch.yaw : null,
                steer: fresh('steer') ? ch.steer : null, rear: ra && ra.valid === 1 ? ra.deg : null, rearNote: rear ? rear.info() : 'rear steering: not available',
                gradAlong: fresh('grad', 5000) ? ch.gradA : null, gradAcross: fresh('grad', 5000) ? ch.gradX : null, speed: d.speed,
                raw: 'raw  steering ' + (ch.n.steer !== undefined ? ch.n.steer : '--') + '  ·  pitch ' + (ch.n.pitch !== undefined ? ch.n.pitch : '--') + '  ·  roll ' + (ch.n.roll !== undefined ? ch.n.roll : '--') + '  ·  yaw ' + (ch.n.yaw !== undefined ? ch.n.yaw : '--'), raw2: '' };
        }

        /* ---------- the transfer case: front axle torque (read-only UDS 22), only while this screen shows ---------- */
        let lastFrame = 0, lmvBusy = false, lmvFails = 0, lmvTry = 0, qualTry = 0;
        let rd = null;
        try {
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            const link = new ReadOnlyDiag(ctx.signals, log, { silentAfter: Infinity });
            Promise.resolve().then(() => link.init()).catch((e) => log.info('diagnostic link not available: ' + (e && e.message || e)));
            rd = new DidReader(link, { ecu: 25 });
        } catch (e) { log.info('transfer case read off: ' + (e && e.message || e)); }
        const DIAG = { retryBaseMs: 150, pendingTimeoutMs: 1500, callTimeoutMs: 2000 };
        const lmvTimer = setInterval(() => {
            try {
                const d = car.data(), now = Date.now();
                if (!rd || lmvBusy || d.demo || !cfg.front.length || now - lastFrame > 1500 || parkedOff()) return;   // 0.3.8: not in P with the engine off
                if (!(d.rpm > 400 || d.speed > 1) && now - lmvTry < 3000) return;   // standing: asked every 3 s (the state word still answers)
                if (lmvFails >= 5 && now - lmvTry < 15000) return;            // no answer five times: asked every 15 s
                lmvBusy = true; lmvTry = now;
                const c = Object.assign({}, cfg.front[0], { timeoutMs: 600, diagOpts: DIAG });
                rd.read(c).then((v) => {
                    if (isNum(v)) { live.lmvFront = v; live.lmvAt = Date.now(); if (lmvFails >= 5) log.info('transfer case answers again'); lmvFails = 0; }
                    else if (++lmvFails === 5) log.info('transfer case gives no front torque (' + ((rd.raws[rd.key(c)] || {}).why || '?') + '); asked every 15 s, the car\'s own split is used');
                    // the transfer case's own state word (bytes 9-10 of the same reply), every 2 s: 0x20 / 0x21 = all-wheel drive,
                    // 0xE8 = rear-wheel drive (front clutch open), as xDrive Control / the xDrive remover read it (mazzahaker, iDriveDeck)
                    if (isNum(v) && Date.now() - qualTry > 2000) {
                        qualTry = Date.now();
                        return rd.read({ ecu: 25, did: 'DB32', at: 6, bytes: 2, factor: 1, min: 0, max: 65535, timeoutMs: 600, diagOpts: DIAG }).then((q) => {
                            if (isNum(q)) { if (q !== live.lmvQual) log.info('transfer case state word: 0x' + q.toString(16)); live.lmvQual = q; live.lmvQualAt = Date.now(); }
                        });
                    }
                }).catch((e) => { lmvFails++; log.info('transfer case: ' + (e && e.message || e)); }).then(() => { lmvBusy = false; });
            } catch (e) { lmvBusy = false; log.warn('transfer case timer: ' + e); }
        }, 400);
        process.on('exit', () => clearInterval(lmvTimer));

        /* ---------- what the axles get now ---------- */
        // { rearPct, frontNm, rearNm, frontKw, rearKw, from } with nulls for what is not known
        function axles(now) {
            const d = car.data();
            let tq = d.torque, rpm = d.rpm, gear = d.gear, split = null, lmv = null;
            if (d.demo) {
                const t = now / 1000;
                tq = 300 + 280 * Math.sin(t / 4); rpm = 2200 + 1500 * Math.sin(t / 4 + 0.4); gear = 3 + Math.floor(2 + 2 * Math.sin(t / 9));
                split = 62 + 33 * Math.sin(t / 3);
            } else {
                if (live.splitRear !== null && now - live.splitAt < SPLIT_STALE) split = live.splitRear;
                if (live.lmvFront !== null && now - live.lmvAt < ((d.rpm > 400 || d.speed > 1) ? LMV_STALE : 3 * LMV_STALE)) lmv = live.lmvFront;      // standing: asked every 3 s
            }
            const ratio = isNum(gear) && gear >= 1 && gear <= cfg.gearRatios.length ? cfg.gearRatios[gear - 1] : null;
            const total = isNum(tq) && ratio ? Math.max(0, tq * ratio) : null;         // Nm out of the gearbox (an estimate)
            const q = !d.demo && live.lmvQual !== null && now - live.lmvQualAt < 6000 ? live.lmvQual : null;
            const mode = q === 0x20 || q === 0x21 ? 'AWD' : q === 0xe8 ? 'RWD (front clutch open)' : q !== null ? 'state 0x' + q.toString(16) : d.demo ? 'AWD' : '';
            const out = { rearPct: null, frontNm: null, rearNm: null, frontKw: null, rearKw: null, from: '', mode };
            // the plug-in hybrid's electric motor is not in the engine torque: with the engine off (or the front axle asking for more than the
            // estimated total) the total is too small and the split would read 100 % front. Then only the transfer case's front torque is shown.
            const totalOk = total !== null && total > 50 && isNum(rpm) && rpm > 400 && (lmv === null || lmv <= total * 1.05);
            if (lmv !== null && totalOk) {
                const front = Math.max(0, Math.min(total, lmv));
                out.frontNm = front; out.rearNm = total - front; out.rearPct = out.rearNm / total * 100;
                out.from = 'transfer case + engine torque';
            } else if (split !== null) {
                out.rearPct = split;
                if (totalOk) { out.frontNm = total * (100 - split) / 100; out.rearNm = total * split / 100; }
                out.from = d.demo ? 'demo' : 'the car\'s own split';
            } else if (lmv !== null) {
                out.frontNm = Math.max(0, lmv); out.from = 'transfer case (front only)';
            }
            const kw = isNum(tq) && isNum(rpm) && tq > 0 ? tq * rpm / 9549 : null;     // engine power
            if (kw !== null && out.rearPct !== null) { out.rearKw = kw * out.rearPct / 100; out.frontKw = kw - out.rearKw; }
            return out;
        }

        /* ---------- what is drawn: smoothed, and a missing value is held for 1.5 s instead of flashing '--' ---------- */
        const sm = {};
        const smooth = (key, v, now, alpha) => {
            const e = sm[key] || (sm[key] = { v: null, at: 0 });
            if (isNum(v)) { e.v = e.v === null ? v : e.v + (v - e.v) * alpha; e.at = now; }
            else if (now - e.at > 1500) e.v = null;
            return e.v;
        };
        const hold = (key, v, now) => {
            const e = sm[key] || (sm[key] = { v: '', at: 0 });
            if (v) { e.v = v; e.at = now; } else if (now - e.at > 4000) e.v = '';
            return e.v;
        };
        /* 0.3.4: steady numbers. Each value is smoothed, then the number on screen only moves when the reading has really changed:
         * a step of at least `band` that holds for half a second, or a step of three bands at once (a real change shows straight away).
         * Small wobbles inside the band leave the number where it is. */
        const st = {};
        const steady = (key, v, now, band) => {
            const e = st[key] || (st[key] = { shown: null, since: 0, at: 0 });
            if (!isNum(v)) { if (now - e.at > 1500) e.shown = null; return e.shown; }
            e.at = now;
            if (e.shown === null) { e.shown = v; e.since = 0; return v; }
            const diff = Math.abs(v - e.shown);
            if (diff >= band * 3) { e.shown = v; e.since = 0; }
            else if (diff >= band) { if (!e.since) e.since = now; else if (now - e.since >= 500) { e.shown = v; e.since = 0; } }
            else e.since = 0;
            return e.shown;
        };
        const BANDS = { rearPct: 3, frontNm: 20, rearNm: 20, frontKw: 4, rearKw: 4, steer: 3, rear: 0.2, pitch: 0.5, roll: 0.5, rollRate: 1, pitchRate: 1, yawRate: 1 };
        // 0.3.7: 0.3.6 waited for a new angle to stand still for half a second; while turning the angle changes all the time, so it never
        // did and the number stayed at 0.00. Now the number follows once the reading has been away from it (0.05 degrees or more) for half
        // a second, to the latest reading, and at once for a big change (half a degree); a short flicker that comes back is still ignored.
        const rh = { shown: null, away: 0, at: 0 };
        const rearHold = (v, now) => {
            if (!isNum(v)) { if (now - rh.at > 1500) { rh.shown = null; rh.away = 0; } return rh.shown; }
            rh.at = now;
            if (rh.shown === null) { rh.shown = v; return v; }
            const d = Math.abs(v - rh.shown);
            if (d < 0.05) { rh.away = 0; return rh.shown; }                                // still the angle on screen
            if (d >= 0.5) { rh.shown = v; rh.away = 0; return v; }                          // a big change shows at once
            if (!rh.away) rh.away = now;
            if (now - rh.away >= 500) { rh.shown = v; rh.away = now; }                       // away half a second: follow, every half second
            return rh.shown;
        };
        const steadyChassis = (c, now) => {
            if (!c) return c;
            const o = Object.assign({}, c);
            ['steer', 'pitch', 'roll', 'rollRate', 'pitchRate', 'yawRate'].forEach((k) => { if (k in o) o[k] = steady('c_' + k, smooth('c_' + k, o[k], now, 0.25), now, BANDS[k]); });
            // 0.3.6: the rear axle angle to two decimals (the unit reads to 0.003 degrees; the 0.2-degree band of 0.3.4 kept small
            // angles at 0.0), and, as the owner asked, the number only moves to a new angle that has held (within 0.05 degrees) for half
            // a second, so it does not jump up and down
            if ('rear' in o) o.rear = rearHold(smooth('c_rear', o.rear, now, 0.6), now);
            return o;
        };
        function view(now) {
            const a = axles(now), S = (k, key, al) => steady(k, smooth(key, a[k], now, al), now, BANDS[k]);
            return Object.assign({}, a, {
                rearPct: S('rearPct', 'rp', 0.2), frontNm: S('frontNm', 'fn', 0.25), rearNm: S('rearNm', 'rn', 0.25),
                frontKw: S('frontKw', 'fk', 0.25), rearKw: S('rearKw', 'rk', 0.25),
                mode: hold('mode', a.mode, now), from: hold('from', a.from, now),
            });
        }

        /* ---------- drawing ---------- */
        async function render() {
            lastFrame = Date.now();
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg), a = view(lastFrame);
            const status = a.mode ? 'xDrive: ' + a.mode : '';   // 0.3.5: only the drive state on top (where the numbers come from is no longer shown)
            let note = '';
            if (!a.from && !car.data().demo) {
                const why = rd && cfg.front.length ? ((rd.raws[rd.key(cfg.front[0])] || {}).why || 'no answer yet') : 'not available';
                note = 'transfer case: ' + why + '  \u00b7  car split: ' + (live.splitRawN ? 'last ' + live.splitRawLast : 'not sent');
            }
            drawScreen(cv, t, { a, c: car.data().demo ? chassisView() : steadyChassis(chassisView(), lastFrame), unit: settings.get('powerUnit'), status, note }, W);
            G.frame(cv, t, ['xDrive'], 0, [car.data().demo && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }

        ctx.loop('MAIN', 10, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
