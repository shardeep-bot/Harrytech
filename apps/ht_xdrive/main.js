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
const { withAlpha } = require('./kit/canvas');
const G = require('./kit/gauges');
const Car = require('./kit/car');

const W = 1600, H = 520;
const SPLIT_STALE = 10000, LMV_STALE = 3000, TRACE_S = 120, KW_HP = 1.341;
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

        /* ---------- peaks and the trace ---------- */
        let P, trace = [];
        const newPeaks = () => { P = { fNm: 0, rNm: 0, fKw: 0, rKw: 0, since: Date.now() }; };
        newPeaks();
        const sampleTimer = setInterval(() => {
            try {
                const now = Date.now(), a = axles(now);
                if (a.rearPct !== null) trace.push([now, a.rearPct]);
                while (trace.length && now - trace[0][0] > TRACE_S * 1000) trace.shift();
                if (isNum(a.frontNm)) P.fNm = Math.max(P.fNm, a.frontNm);
                if (isNum(a.rearNm)) P.rNm = Math.max(P.rNm, a.rearNm);
                if (isNum(a.frontKw)) P.fKw = Math.max(P.fKw, a.frontKw);
                if (isNum(a.rearKw)) P.rKw = Math.max(P.rKw, a.rearKw);
            } catch (e) { log.warn('sample: ' + e); }
        }, 250);
        process.on('exit', () => clearInterval(sampleTimer));

        /* ---------- drawing ---------- */
        const unit = () => settings.get('powerUnit');
        const powerText = (kw) => {
            if (!isNum(kw)) return ['--', ''];
            const u = unit();
            return u === 'hp' ? [String(Math.round(kw * KW_HP)), 'HP'] : [String(Math.round(kw)), 'kW'];
        };

        /** A top-down X5 G05 (4922 x 2004 mm, wheelbase 2975): drawn here from its measures, no BMW artwork. */
        function carShape(cv, t, cx, top, len, a) {
            const s = len / 4922, hw = 1002 * s;                               // half body width
            const Y = (f) => top + f * len;
            // half outline: [fraction of length, fraction of half width], front to rear
            const half = [[0.000, 0.50], [0.012, 0.66], [0.035, 0.80], [0.075, 0.90], [0.130, 0.95], [0.210, 0.985], [0.300, 1.00],
                [0.520, 1.00], [0.700, 1.00], [0.830, 0.985], [0.915, 0.95], [0.965, 0.86], [0.990, 0.74], [1.000, 0.60]];
            const left = half.map(([f, w]) => [cx - w * hw, Y(f)]), right = half.map(([f, w]) => [cx + w * hw, Y(f)]).reverse();
            const outline = left.concat(right);
            // wheels: 285 mm wide, 800 mm across, track 1684 front / 1700 rear
            const fAxle = Y(900 / 4922 * 1.0), rAxle = Y((900 + 2975) / 4922);
            cv.fill(outline, withAlpha(t.panelTop, 1));
            cv.stroke(outline.concat([outline[0]]), 3, withAlpha(t.dim, 0.9));
            const wheel = (x, y) => { cv.roundRect(x - 142 * s, y - 400 * s, 285 * s, 800 * s, 6, withAlpha(t.bg, 0.95)); cv.strokeRoundRect(x - 142 * s, y - 400 * s, 285 * s, 800 * s, 6, 2, withAlpha(t.dim, 0.9)); };
            [[fAxle, 1684], [rAxle, 1700]].forEach(([y, tr]) => { wheel(cx - tr / 2 * s, y); wheel(cx + tr / 2 * s, y); });
            // glass and roof
            const glass = (f0, f1, w0, w1) => cv.fill([[cx - w0 * hw, Y(f0)], [cx + w0 * hw, Y(f0)], [cx + w1 * hw, Y(f1)], [cx - w1 * hw, Y(f1)]], withAlpha(t.bg, 0.85));
            glass(0.285, 0.375, 0.80, 0.86);                                   // windscreen
            glass(0.835, 0.905, 0.80, 0.70);                                   // rear window
            cv.strokeRoundRect(cx - 0.78 * hw, Y(0.40), 1.56 * hw, 0.42 * len, 14, 2, withAlpha(t.dim, 0.55));   // roof
            // mirrors
            cv.roundRect(cx - hw - 20 * s * 1.6, Y(0.30), 20 * s * 1.6, 70 * s * 1.6, 4, withAlpha(t.dim, 0.9));
            cv.roundRect(cx + hw, Y(0.30), 20 * s * 1.6, 70 * s * 1.6, 4, withAlpha(t.dim, 0.9));
            return { fAxle, rAxle, hw, s };
        }

        function drawCar(cv, t, a) {
            G.panel(cv, t, 24, 44, 520, 468, null);
            const cx = 284, top = 78, len = 372;
            const g = carShape(cv, t, cx, top, len, a);
            const maxW = 270;                                                  // a bar across the axle: its length is the axle's share
            const col = (v, c) => (isNum(v) ? c : withAlpha(t.tick, 0.5));
            const fp = isNum(a.rearPct) ? 100 - a.rearPct : null, rp = a.rearPct;
            // the shaft between the axles, thicker the more torque goes through
            const shaft = isNum(a.frontNm) || isNum(a.rearNm) ? 4 + Math.min(10, ((a.frontNm || 0) + (a.rearNm || 0)) / 250) : 4;
            cv.line(cx, g.fAxle, cx, g.rAxle, shaft, withAlpha(t.dim, 0.8));
            const bar = (y, v, c) => {
                cv.line(cx - maxW / 2, y, cx + maxW / 2, y, 3, withAlpha(t.tick, 0.35));
                if (isNum(v)) { const w = Math.max(6, maxW * v / 100); cv.roundRect(cx - w / 2, y - 11, w, 22, 11, c); }
            };
            bar(g.fAxle, fp, col(fp, t.accent));
            bar(g.rAxle, rp, col(rp, t.accent2));
            cv.text('FRONT', 48, g.fAxle - 22, 22, t.dim, { font: 'bold', spacing: 2 });
            cv.text('REAR', 48, g.rAxle - 22, 22, t.dim, { font: 'bold', spacing: 2 });
            cv.text(isNum(fp) ? Math.round(fp) + '%' : '--', 520, g.fAxle - 22, 40, isNum(fp) ? t.accent : t.dim, { font: 'num', align: 'right' });
            cv.text(isNum(rp) ? Math.round(rp) + '%' : '--', 520, g.rAxle - 22, 40, isNum(rp) ? t.accent2 : t.dim, { font: 'num', align: 'right' });
            cv.text((a.mode ? 'xDrive: ' + a.mode + '  ·  ' : '') + (a.from ? 'from ' + a.from : 'no split data yet'), 284, 484, 20, t.dim, { align: 'center' });
            if (!a.from && !car.data().demo) {
                const why = rd && cfg.front.length ? ((rd.raws[rd.key(cfg.front[0])] || {}).why || 'no answer yet') : 'not available';
                cv.text('transfer case: ' + why + '  ·  car split: ' + (live.splitRawN ? 'last ' + live.splitRawLast : 'not sent'), 284, 508, 16, t.dim, { align: 'center' });
            }
        }

        function axleBlock(cv, t, y, label, color, nm, kw, peakNm, peakKw) {
            cv.text(label, 592, y + 26, 22, t.dim, { font: 'bold', spacing: 2 });
            const [pv, pu] = powerText(kw);
            const nmTxt = isNum(nm) ? String(Math.round(nm)) : '--';
            const w1 = cv.text(nmTxt, 592, y + 96, 80, isNum(nm) ? t.text : t.dim, { font: 'num' });
            cv.text('Nm', 600 + w1, y + 96, 28, t.dim);
            const w2 = cv.text(pv, 592, y + 160, 56, isNum(kw) ? color : t.dim, { font: 'num' });
            cv.text(pu, 600 + w2, y + 160, 28, t.dim);
            if (unit() === 'both' && isNum(kw)) cv.text(Math.round(kw * KW_HP) + ' HP', 600 + w2 + 90, y + 160, 28, t.dim);
            cv.text('peak ' + (peakNm > 0 ? Math.round(peakNm) + ' Nm' : '--') + (peakKw > 0 ? '   ' + powerText(peakKw).join(' ') : ''), 592, y + 190, 20, t.dim, { font: 'bold' });
        }

        function drawAxles(cv, t, a) {
            G.panel(cv, t, 568, 44, 508, 468, 'Axles');
            axleBlock(cv, t, 88, 'FRONT AXLE', t.accent, a.frontNm, a.frontKw, P.fNm, P.fKw);
            cv.fillRect(592, 298, 460, 1, withAlpha(t.tick, 0.4));
            axleBlock(cv, t, 306, 'REAR AXLE', t.accent2, a.rearNm, a.rearKw, P.rNm, P.rKw);
        }

        function drawTrace(cv, t) {
            G.panel(cv, t, 1100, 44, 476, 468, 'Split, last 2 minutes');
            const now = Date.now();
            const rear = trace.map(([ts, v]) => [-(now - ts) / 1000, v]);
            const front = trace.map(([ts, v]) => [-(now - ts) / 1000, 100 - v]);
            G.chart(cv, t, 1116, 96, 444, 300, {
                xMin: -TRACE_S, xMax: 0, xStep: 30, xFmt: (v) => (v === 0 ? 'now' : Math.round(v) + 's'),
                yMin: 0, yMax: 100, yStep: 25, yFmt: (v) => v + '%',
                series: [{ pts: front, color: 'accent', width: 3 }, { pts: rear, color: 'accent2', width: 3 }],
                empty: 'waiting for split data',
            });
            cv.text('FRONT', 1132, 424, 20, t.accent, { font: 'bold', spacing: 1.5 });
            cv.text('REAR', 1262, 424, 20, t.accent2, { font: 'bold', spacing: 1.5 });
            const mins = Math.floor((now - P.since) / 60000);
            cv.text('peaks since reset: ' + mins + ' min', 1132, 460, 20, t.dim);
            cv.text('Nm and power are estimates from engine torque.', 1132, 488, 18, t.dim);
        }

        async function render() {
            lastFrame = Date.now();
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg), a = view(lastFrame);
            drawCar(cv, t, a); drawAxles(cv, t, a); drawTrace(cv, t);
            G.frame(cv, t, ['xDrive'], 0, [car.data().demo && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }

        const reset = () => { newPeaks(); trace = []; return render(); };
        ui.onClick('BTN_ACTION', reset);
        ctx.loop('MAIN', 10, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
