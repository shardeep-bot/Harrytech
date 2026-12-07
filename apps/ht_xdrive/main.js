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
const SPLIT_STALE = 10000, LMV_STALE = 3000, IDLE_NEW_DRIVE = 10 * 60 * 1000;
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
        const car = new Car(ctx, ['speed', 'rpm', 'gear', 'torque'], extra);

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
                if (!rd || lmvBusy || d.demo || !cfg.front.length || now - lastFrame > 1500) return;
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
        function view(now) {
            const a = axles(now);
            return Object.assign({}, a, {
                rearPct: smooth('rp', a.rearPct, now, 0.3), frontNm: smooth('fn', a.frontNm, now, 0.35), rearNm: smooth('rn', a.rearNm, now, 0.35),
                frontKw: smooth('fk', a.frontKw, now, 0.35), rearKw: smooth('rk', a.rearKw, now, 0.35),
                mode: hold('mode', a.mode, now), from: hold('from', a.from, now),
            });
        }

        /* ---------- peaks and averages of this drive ---------- */
        // a drive restarts with the button, or when the car has stood still for 10 minutes or more
        let P;
        const newDrive = (now) => {
            P = { fNm: 0, rNm: 0, fKw: 0, rKw: 0, sFn: 0, nFn: 0, sRn: 0, nRn: 0, sFk: 0, nFk: 0, sRk: 0, nRk: 0, sPct: 0, nPct: 0, since: now, idleSince: null };
        };
        newDrive(Date.now());
        const sampleTimer = setInterval(() => {
            try {
                const now = Date.now(), a = axles(now), d = car.data();
                const moving = isNum(d.speed) && d.speed >= 1;
                if (!moving) { if (P.idleSince === null) P.idleSince = now; }
                else { if (P.idleSince !== null && now - P.idleSince >= IDLE_NEW_DRIVE) newDrive(now); P.idleSince = null; }
                if (isNum(a.frontNm)) { P.fNm = Math.max(P.fNm, a.frontNm); P.sFn += a.frontNm; P.nFn++; }
                if (isNum(a.rearNm)) { P.rNm = Math.max(P.rNm, a.rearNm); P.sRn += a.rearNm; P.nRn++; }
                if (isNum(a.frontKw)) { P.fKw = Math.max(P.fKw, a.frontKw); P.sFk += a.frontKw; P.nFk++; }
                if (isNum(a.rearKw)) { P.rKw = Math.max(P.rKw, a.rearKw); P.sRk += a.rearKw; P.nRk++; }
                if (isNum(a.rearPct) && isNum(d.rpm) && d.rpm > 400) { P.sPct += a.rearPct; P.nPct++; }       // the split only counts with the engine running
            } catch (e) { log.warn('sample: ' + e); }
        }, 250);
        process.on('exit', () => clearInterval(sampleTimer));

        /* ---------- drawing ---------- */
        async function render() {
            lastFrame = Date.now();
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg), a = view(lastFrame);
            const status = (a.mode ? 'xDrive: ' + a.mode + '  \u00b7  ' : '') + (a.from ? 'from ' + a.from : 'no split data yet');
            let note = '';
            if (!a.from && !car.data().demo) {
                const why = rd && cfg.front.length ? ((rd.raws[rd.key(cfg.front[0])] || {}).why || 'no answer yet') : 'not available';
                note = 'transfer case: ' + why + '  \u00b7  car split: ' + (live.splitRawN ? 'last ' + live.splitRawLast : 'not sent');
            }
            drawScreen(cv, t, { a, P, unit: settings.get('powerUnit'), since: new Date(P.since), status, note }, W);
            G.frame(cv, t, ['xDrive'], 0, [car.data().demo && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }

        const reset = () => { newDrive(Date.now()); return render(); };
        ui.onClick('BTN_ACTION', reset);
        ctx.loop('MAIN', 10, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
