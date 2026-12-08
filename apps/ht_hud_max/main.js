'use strict';
/**
 * HT HUD Max - HT HUD Pro's successor: a rev line with its number, two round dials (torque and power, against
 * the dyno peaks in app.json, each held at its peak for 5 s), a thin regen / drive strip on top, the gear, and small
 * warm-up, drive source (engine / electric / hybrid), high-voltage battery (% and kWh) and 12 V readouts, and the turn-by-turn
 * directions in their own small layer at the bottom right of the picture (nav.js, hud_nav.js: Redline's, MIT). Nothing is drawn behind it (clear glass stays clear).
 *
 * Read-only: it only listens to the car's signals and asks the control units for readings (22 / OBD 01); it never writes.
 * The picture goes to the HUD through the Cluster renderer (cluster-render) as a plain image layer. It starts on the
 * TEST PATTERN: set Size and Position there, then switch the HUD to On. Shares the HUD through kit/hud_claim.
 *
 *   cluster_render_client.js  vendored unchanged from robertnisipeanu/idrive-apps (MPL-2.0)
 *   battery12.js, gearbox_oil.js  from this repo's shared/ (the gearbox oil one is cauliflowermossgrape's Warm-Up, MIT)
 */
const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const { Canvas, ScaledCanvas, withAlpha } = require('./kit/canvas');
const { HudClaim } = require('./kit/hud_claim');
const Draw = require('./hud-draw');
const { Battery12 } = require('./battery12');
const { Gearbox } = require('./gearbox_oil');
const { Misfire } = require('./misfire');
const { WheelSlip } = require('./slip');
const { RearSteer } = require('./rear_steer');
const Nav = require('./nav');
const NavPic = require('./hud_nav');

let ClusterRender = null;
try { ClusterRender = require('./cluster_render_client').ClusterRender; } catch (e) { /* logged at start */ }

const SCENE = Draw.SCENE, IW = Draw.IW, IH = Draw.IH;
const BASE_Y = 100;                       // the picture's top at Position 0 (bottom 306: clear of BMW's speed at y 320)
const TRANSPARENT = [0, 0, 0, 0];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const asBuffer = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.length);
const MODES = ['off', 'test', 'on'];


/** The HUD itself: reads the car and draws the picture. Runs with the app's screens or, with "Start with the car", by itself. */
function startHud(ctx) {
        const { settings, log } = ctx;
        const live = {};                                   // battery (%), eDRIVE needle from the extra watches
        const cfg = (ctx.spec && ctx.spec.config) || {};
        const eng = cfg.engine || {}, usableKwh = (cfg.battery || {}).usableKwh || 21;
        const EL_NM = (cfg.electric || {}).maxNm || 265, EL_KW = (cfg.electric || {}).maxKw || 82;     // the electric motor's own peaks (X5 xDrive45e)
        const TQ_MAX = eng.torqueNm || 870, PW_MAX = eng.powerKw || 391.5, HOLD_MS = eng.holdMs || 5000;
        let batSeen = 0;
        let slip = null;
        try { slip = new WheelSlip({ log, sameAxleOnly: true }); } catch (e) { log.info('wheel slip off: ' + (e && e.message || e)); }
        const extra = {
            'de.bmw.powertrain.Powertrain': {
                ActualValueRPMWheel: (v) => { if (slip) slip.feed(v); },
            },
            'de.bmw.chassis.SteeringAngle': {
                ActualSteeringAngleDriver: (v) => {          // steering wheel angle (scaling assumed, 0.04395 deg per bit, signed 16 bit): only widens the bend allowance
                    const k = v && typeof v === 'object' ? Object.keys(v).find((x) => typeof v[x] === 'number') : null;
                    const n = k ? v[k] : typeof v === 'number' ? v : null;
                    if (slip && typeof n === 'number') slip.steer((n > 32767 ? n - 65536 : n) * 0.04395);
                },
            },
            'de.bmw.infotainment.misc.MDrive': {
                dataDisplayGearbox: (v) => { const r = v && v.displayProgramGearbox; live.program = r === 'S_MINUS_PROGRAMM' || r === 1 ? 'S' : r === 'M_MINUS_PROGRAMM' || r === 2 ? 'M' : 'D'; },
            },
            'de.bmw.infotainment.drivingexcitement.Efficiencytainment2': {
                // the cluster's own eDRIVE needle: the electric drive and the recuperation as shares of their most (eDrive's code, MIT)
                statusPowerRelativHybrid: (v) => {
                    const find = (o) => (o && typeof o === 'object') ? ('displayActualValuePowerRelativeDrivingElectric' in o ? o : Object.keys(o).map((k) => find(o[k])).find(Boolean)) : null;
                    const n = find(v);
                    if (!n) return;
                    const dr = n.displayActualValuePowerRelativeDrivingElectric, rc = n.displayActualValuePowerRelativeRecuperation;
                    if (typeof dr === 'number' && typeof rc === 'number' && dr <= 254 && rc <= 254) { live.evDrive = dr; live.evRegen = rc; live.evAt = Date.now(); }
                },
                statusChargeOfBatteryHybrid: (v) => {
                    if (batSeen < 6) { batSeen++; log.info('battery charge raw: ' + JSON.stringify(v)); }
                    const k = v && typeof v === 'object' ? Object.keys(v).find((x) => typeof v[x] === 'number') : null;
                    const n = k ? v[k] : typeof v === 'number' ? v : null;
                    if (typeof n === 'number' && n >= 0 && n <= 100) { live.battery = n; live.batteryAt = Date.now(); }
                },
            },
        };
        const car = new Car(ctx, ['rpm', 'speed', 'gear', 'torque', 'temps', 'condition'], extra);
        car.setRedline(7000);

        const mode = () => (MODES.indexOf(settings.get('hud')) >= 0 ? settings.get('hud') : 'test');
        const num = (k, d) => { const v = Number(settings.get(k)); return isFinite(v) ? v : d; };

        const clientVisible = () => mode() !== 'off';

        /* ---------- readings from the control units (read-only) ---------- */
        const isDemo = () => !!car.data().demo;
        let battery12 = null, gearbox = null, hvSoc = null, hvAt = 0, hvTimer = null;
        try { battery12 = new Battery12(ctx, log, clientVisible).start(); } catch (e) { log.info('12 V off: ' + (e && e.message || e)); }
        let misfire = null;
        try { misfire = new Misfire(ctx, log, () => clientVisible() && !isDemo() && settings.get('showMisfire') !== false && (car.data().rpm || 0) >= 400).start(); } catch (e) { log.info('misfire watch off: ' + (e && e.message || e)); }
        let rear = null;
        try { rear = new RearSteer(ctx, log, () => clientVisible() && !isDemo() && settings.get('showRearSteer') !== false).start(); } catch (e) { log.info('rear steering off: ' + (e && e.message || e)); }
        try { gearbox = new Gearbox(ctx, log, () => clientVisible() && !isDemo()).start(); } catch (e) { log.info('gearbox oil off: ' + (e && e.message || e)); }
        try {                                            // the hybrid battery's charge from the battery unit (SME 0x07, DDBC), as HT HUD Widgets does
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            const link = new ReadOnlyDiag(ctx.signals, log, { silentAfter: Infinity });
            Promise.resolve().then(() => link.init()).catch((e) => log.info('battery unit link not available: ' + (e && e.message || e)));
            const rd = new DidReader(link, { ecu: 18 });
            const HV_SOC = { ecu: 0x07, did: 'DDBC', bytes: 2, at: 0, factor: 0.1, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
            let busy = false, miss = 0, ask = 0;
            hvTimer = setInterval(async () => {
                const now = Date.now();
                if (busy || isDemo() || !clientVisible() || now - ask < (miss >= 3 ? 60000 : 5000)) return;
                busy = true; ask = now;
                try {
                    const v = await rd.read(HV_SOC);
                    if (typeof v === 'number' && isFinite(v)) { if (miss >= 3 || hvSoc === null) log.info('hybrid battery: ' + v.toFixed(1) + ' % from the battery unit (SME 0x07, DDBC)'); hvSoc = v; hvAt = Date.now(); miss = 0; }
                    else if (++miss === 3) log.info('hybrid battery: no answer from the battery unit, using the car\'s own signal');
                } catch (e) { miss++; } finally { busy = false; }
            }, 1000);
        } catch (e) { log.info('hybrid battery read off: ' + (e && e.message || e)); }

        /* ---------- torque and power: share of the dyno peaks, each held at its peak for HOLD_MS ---------- */
        const holds = { t: { v: null, at: 0 }, p: { v: null, at: 0 } }, drivePk = { nm: 0, kw: 0, idleAt: 0 };
        const hold = (h, cur, now) => { if (h.v === null || cur >= h.v || now - h.at > HOLD_MS) { h.v = cur; h.at = now; } return h.v; };
        const isN = (v) => typeof v === 'number' && isFinite(v);

        /** WARM once oil, coolant and gearbox oil are all warm (80 / 80 / 60 C); COLD while one is far under (60 / 60 / 40); else WARMING. */
        const warmState = (d) => {
            const g = !d.demo && gearbox ? gearbox.temp() : null, it = [];
            if (isN(d.oil)) it.push([d.oil, 80, 60, 'OIL']);
            if (isN(d.coolant)) it.push([d.coolant, 80, 60, 'COOLANT']);
            if (isN(g)) it.push([g, 60, 40, 'GEARBOX']);
            if (!it.length) return { state: '', late: [] };
            const late = it.filter((x) => x[0] < x[1]).map((x) => ({ name: x[3], v: x[0], cold: x[0] < x[2] }));
            return { state: !late.length ? 'WARM' : late.some((x) => x.cold) ? 'COLD' : 'WARMING', late };
        };

        /** What the picture shows now (live values, or the demo drive's). */
        let avgSpeed = null, avgAt = 0, avgSecs = 0;
        // the car's own trip figures (Apple Maps / Waze on CarPlay, or BMW navigation): read-only, started 30 s after the gauges are up, and guarded
        let carEta = null;
        { const tE = setTimeout(() => { try { carEta = require('./route_eta').start(ctx, log); } catch (e) { carEta = null; log.info('car trip figures off: ' + (e && e.message || e)); } }, 30000); if (tE.unref) tE.unref(); }
        const frameData = () => {
            const d = car.data(), now = Date.now();
            const out = { gear: d.gear, stage: d.stage, rpm: d.rpm, program: live.program || 'D' };
            // the car keeps sending a small torque (12 Nm seen, engine off, parked) when the engine is stopped: no engine torque then
            const engTq = isN(d.torque) ? (isN(d.rpm) && d.rpm < 400 ? 0 : Math.max(0, d.torque)) : null;
            const engKw = engTq !== null && isN(d.rpm) ? engTq * d.rpm / 9549 : null;
            // the electric motor: the cluster's eDRIVE needle (its share of the motor's peak) x the motor's own peak torque and power, added to the engine's (an estimate)
            const elec = settings.get('showElectric') !== false && live.evAt && now - live.evAt < 30000 && isN(live.evDrive) && live.evDrive > 0 ? live.evDrive / 100 : 0;
            const tq = engTq !== null ? engTq + elec * EL_NM : (elec ? elec * EL_NM : null);
            const kw = engKw !== null ? engKw + elec * EL_KW : (elec ? elec * EL_KW : null);
            out.torqueNm = tq; out.hp = kw !== null ? kw * 1.341 : null;
            out.torquePct = tq !== null ? tq / TQ_MAX * 100 : null;
            out.powerPct = kw !== null ? kw / PW_MAX * 100 : null;
            if (tq !== null) {                           // the highest of this drive; a drive ends after 10 min with the engine stopped
                if (isN(d.rpm) && d.rpm < 400) { if (!drivePk.idleAt) drivePk.idleAt = now; else if (now - drivePk.idleAt > 600000) { drivePk.nm = 0; drivePk.kw = 0; } } else drivePk.idleAt = 0;
                if (tq > drivePk.nm) drivePk.nm = tq;
                if (kw !== null && kw > drivePk.kw) drivePk.kw = kw;
            }
            out.driveNm = drivePk.nm; out.driveHp = drivePk.kw * 1.341;
            out.torqueMax = out.torquePct !== null ? hold(holds.t, out.torquePct, now) : null;
            out.powerMax = out.powerPct !== null ? hold(holds.p, out.powerPct, now) : null;
            if (out.torqueMax !== null && out.torquePct !== null && out.torqueMax > out.torquePct + 0.5) out.torqueNm = out.torqueMax / 100 * TQ_MAX;   // the number holds with the bar
            if (out.powerMax !== null && out.powerPct !== null && out.powerMax > out.powerPct + 0.5) out.hp = out.powerMax / 100 * PW_MAX * 1.341;
            const soc = hvSoc !== null && now - hvAt < 20000 ? hvSoc : (live.battery !== undefined && now - (live.batteryAt || 0) < 60000 ? live.battery : null);
            out.soc = soc; out.kwh = soc !== null ? soc / 100 * usableKwh : null;
            if (live.evAt && now - live.evAt < 30000) { out.evDrive = live.evDrive; out.evRegen = live.evRegen; }
            out.volts12 = battery12 ? battery12.volts() : null;
            const ws = warmState(d);
            out.warm = ws.state; out.warmLate = ws.late;
            out.misfire = misfire ? misfire.alert(now) : null;
            { const ra = rear && !d.demo && settings.get('showRearSteer') !== false ? rear.angle() : null; out.rearDeg = ra && ra.valid === 1 ? ra.deg : null; }
            out.slip = slip && !d.demo && settings.get('showSlip') === true ? slip.update(d.speed, now) : null;
            // the route: km left from the first event's distance to the destination, minutes left from a destination event's
            // travelTime (seconds, when the car fills it in), arrival from the clock
            out.eta = null;
            // average moving speed (km/h), a 5 minute running mean of the car's speed while it drives: for an estimate of the time left
            if (isN(d.speed) && !d.demo) {
                if (d.speed > 15) { const dt = avgAt ? Math.min(5, (now - avgAt) / 1000) : 0; avgSpeed = avgSpeed === null ? d.speed : avgSpeed + (d.speed - avgSpeed) * (dt / 300); avgSecs += dt; }
                avgAt = now;
            }
            try {
                const r = directions && !d.demo ? directions.route() : null;
                if (r && r.items.length) {
                    const f = r.items[0], dest = r.items.find((i) => /destination/i.test(i.k) && i.tt > 0);
                    const eta = {};
                    if (r.final > 0) eta.km = r.final >= 10000 ? Math.round(r.final / 1000) : (r.final / 1000).toFixed(1);
                    else if (f.dtd > 0) eta.km = f.dtd >= 10000 ? Math.round(f.dtd / 1000) : (f.dtd / 1000).toFixed(1);
                    if (dest && dest.tt >= 30 && dest.tt < 86400) {
                        eta.min = Math.round(dest.tt / 60);
                        const t = new Date(Date.now() + dest.tt * 1000);
                        eta.arrive = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
                    }
                    // the car gave no time: an estimate from the km left and the average speed (shown with a ~), after 2 minutes of driving
                    const kmNum = r.final > 0 ? r.final / 1000 : f.dtd > 0 ? f.dtd / 1000 : null;
                    if (eta.min === undefined && kmNum !== null && avgSpeed !== null && avgSecs >= 120) {
                        const secs = Math.round(kmNum / Math.max(20, avgSpeed) * 3600);
                        if (secs < 86400) {
                            eta.min = Math.round(secs / 60); eta.est = true;
                            const t = new Date(Date.now() + secs * 1000);
                            eta.arrive = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
                        }
                    }
                    if (eta.km !== undefined || eta.min !== undefined) out.eta = eta;
                }
            } catch (e) { out.eta = null; }
            // the car's own figures win over the estimate: its arrival hour, minutes left and distance (metres) as sent
            try {
                const g = carEta && !d.demo ? carEta.get() : null;
                if (g && (g.arrival || g.min !== null || g.km !== null)) {
                    const e = {};
                    if (g.arrival) e.arrive = ('0' + g.arrival.h).slice(-2) + ':' + ('0' + g.arrival.m).slice(-2);
                    if (g.min !== null) e.min = g.min;
                    if (g.km !== null) e.km = g.km >= 10 ? Math.round(g.km) : g.km.toFixed(1);
                    if (g.delayMin !== null && g.delayMin >= 1) e.delay = g.delayMin;
                    out.eta = e;
                }
            } catch (e) { /* keep the estimate */ }
            // alerts the car lists ahead: speed camera, speed limit, traffic (what the phone's maps send, if anything)
            out.alerts = [];
            try {
                const al = directions && !d.demo ? directions.alerts() : [];
                const want = { camera: settings.get('showCameras') !== false, limit: settings.get('showLimits') !== false, traffic: settings.get('showTraffic') !== false, hazard: settings.get('showTraffic') !== false };
                al.forEach((x) => { if (want[x.kind]) out.alerts.push(x); });
            } catch (e) { out.alerts = []; }
            const engineOn = isN(d.rpm) && d.rpm >= 400, elecOn = isN(out.evDrive) && out.evDrive > 3;
            out.src = engineOn ? (elecOn ? 'HYBRID' : 'ENGINE') : (elecOn || (isN(d.speed) && d.speed > 2) ? 'ELECTRIC' : '');
            if (d.demo) {                                // the demo drive: steady made-up extras
                const ph = (now % 8000) / 8000;
                out.soc = 64; out.kwh = 64 / 100 * usableKwh; out.volts12 = 14.1; out.warm = 'WARM'; out.warmLate = []; out.program = 'S';
                out.evDrive = ph < 0.5 ? Math.round(ph * 160) : 0; out.evRegen = ph >= 0.5 && ph < 0.75 ? Math.round((ph - 0.5) * 240) : 0;
            }
            return out;
        };
        /* the layout editor's result: each part's move and zoom (see hud-draw.js partBoxes), kept in the hidden setting "layout" */
        let layout = {};
        const loadLayout = () => { try { const v = JSON.parse(settings.get('layout') || '{}'); layout = v && typeof v === 'object' ? v : {}; } catch (e) { layout = {}; } };
        loadLayout();
        const saveLayout = () => {
            Object.keys(layout).forEach((id) => { const L = layout[id]; if (!L || (!L.dx && !L.dy && (!L.k || L.k === 1))) delete layout[id]; });
            settings.set('layout', JSON.stringify(layout));
        };
        const on = (k) => settings.get(k) !== false;
        const drawOpts = () => ({
            redline: num('redline', 6500), theme: settings.get('theme') || 'classic',
            dialScale: (Number(settings.get('dialSize')) || 100) / 100, layout,
            show: { eta: on('showEta'), rpm: on('showRpm'), gear: on('showGear'), torque: on('showTorque'), power: on('showPower'), max: on('showMax'), warmTemps: on('showWarmTemps'), misfire: on('showMisfire'), slip: on('showSlip'), rear: on('showRearSteer'), mstripes: on('showMStripes'), delay: on('showDelay'),
                strip: settings.get('showStrip') !== false, source: settings.get('showSource') !== false, warm: settings.get('showWarm') !== false,
                battery: settings.get('showBattery') !== false, volts: settings.get('showVolts') !== false },
        });
        /** Where the picture shows in the HUD's 800x480 scene. */
        const placeOf = () => {
            // Zoom, Move left / right and Move up / down: steps, as in BMW's own HUD settings (zoom 5 % a step, a move 6 px a step)
            const k = clamp(1 + clamp(num('hudZoom', 0), -8, 8) * 0.05, 0.6, 1.4);
            const w = Math.round(IW * k), h = Math.round(IH * k);
            return { x: clamp(Math.round((SCENE.w - w) / 2 + clamp(num('hudMoveX', 0), -30, 30) * 6), 0, SCENE.w - w),
                y: clamp(BASE_Y + Math.round((IH - h) / 2) + clamp(num('hudMoveY', 0), -30, 30) * 6, 0, SCENE.h - h), w, h };
        };

        /* ---------- the HUD layer ---------- */
        const claim = new HudClaim('ht_hud_max', log);
        /* directions: the next turn in a small layer of its own under the picture, bottom right (as HT HUD Widgets does) */
        let directions = null, navLayer = 0, navLast = '', navLayoutKey = '';
        const NAVW = 310, NAVH = 222;                 // the directions layer: room for the panel up to zoom 1.5
        const navBig = new Canvas(NAVW, NAVH), navScs = {};
        const navMode = () => { const m = settings.get('navDirections'); return m === 'off' || m === 'near' ? m : 'route'; };
        const navK = () => clamp((layout.nav && layout.nav.k) || 1, 0.5, 1.5);
        const navScFor = (k) => { const key = Math.round(k * 100); return navScs[key] || (navScs[key] = new ScaledCanvas(NavPic.RW, NavPic.RH, key / 100)); };
        /** The directions drawn at their zoom (sharp), into the layer's canvas. */
        const paintNav = (m, op) => {
            const sc = navScFor(navK());
            NavPic.drawRich(sc, m || null, op);
            navBig.clear(TRANSPARENT);
            const src = sc.canvas;
            for (let y = 0; y < src.h && y < NAVH; y++) { const w = Math.min(src.w, NAVW); navBig.d.set(src.d.subarray(y * src.w * 4, y * src.w * 4 + w * 4), y * NAVW * 4); }
        };
        const navPlace = () => {
            // the rich directions panel: its place in the picture, moved and zoomed by the layout; the layer is a fixed size, the panel at its top left
            const r = placeOf(), sc = r.w / IW, bb = Draw.boxWith(Draw.baseBox('nav', drawOpts()), Object.assign({}, layout.nav, { k: navK() }));
            const tlx = bb.x, tly = bb.y;
            const w = Math.round(NAVW * sc), h = Math.round(NAVH * sc);
            return { x: clamp(r.x + Math.round(tlx * sc), 0, SCENE.w - w), y: clamp(r.y + Math.round(tly * sc), 0, SCENE.h - h), w, h };
        };
        let cr = null, layer = 0, shown = '', target = null, first = true, lastKey = '', timer = null;
        const cv = new Canvas(IW, IH);

        const connect = () => {
            if (cr) return;
            if (!ClusterRender) { log.warn('hud: cluster_render_client.js is missing from the app'); return; }
            cr = new ClusterRender('ht_hud_max');
            cr.on('ready', () => { first = true; log.info('hud: connected to cluster-render (' + cr.backend + ', targets ' + cr.targets + ')'); shown = ''; apply(); });
            cr.on('disconnected', () => log.warn('hud: cluster-render went away, reconnecting'));
            cr.on('target', (name, state, holder, reason, guideDisabled, disabled) => {
                if (name !== 'hud') return;
                target = { state, holder, disabled };
                log.info('hud: target ' + state + (holder ? ' behind ' + holder : '') + (disabled ? ' (disabled by the mapping guard)' : ''));
            });
            cr.on('layer', (ref, state, reason) => { if (ref === layer) log.info('hud: layer ' + state + (reason ? ' (' + reason + ')' : '')); });
            cr.on('refused', (op, ref, reason) => log.warn('hud: refused ' + op + ' ' + ref + ': ' + reason));
            cr.connect();
            log.info('hud: connecting to cluster-render');
        };
        const stopTimer = () => { if (timer) clearInterval(timer); timer = null; };
        const dropLayer = () => { stopTimer(); if (cr && layer) cr.drop(layer); if (cr && navLayer) cr.drop(navLayer); layer = 0; navLayer = 0; navLast = ''; shown = ''; };
        const disconnect = () => { dropLayer(); if (cr) { cr.removeAllListeners(); cr.close(); cr = null; log.info('hud: off'); } target = null; };

        /** Whether the HUD is not ours to draw on right now (BMW's own content, disabled, unavailable). */
        const paused = () => !!target && (target.disabled || ['parked', 'waiting', 'unavailable'].indexOf(target.state) >= 0);

        const showTestPattern = () => {
            if (shown === 'test') return;
            dropLayer();
            layer = cr.image({ target: 'hud', klass: 'overlay', x: 0, y: 0, w: SCENE.w, h: SCENE.h, fps: 1 });
            if (!layer) { log.warn('hud: test layer refused by the client'); return; }
            const big = new Canvas(SCENE.w, SCENE.h);
            big.clear(TRANSPARENT);
            Draw.drawTestPattern(big);
            const r = placeOf();
            const sc = new ScaledCanvas(IW, IH, r.w / IW);
            sc.clear(TRANSPARENT);
            Draw.drawHud(sc, { rpm: 3600, gear: 4, stage: 'D', program: 'S', torquePct: 62, torqueMax: 70, torqueNm: 540, driveNm: 612, powerPct: 55, powerMax: 55, hp: 295, driveHp: 336, evDrive: 20, evRegen: 0, src: 'HYBRID', warm: 'WARM', soc: 64, kwh: 13.4, volts12: 12.6 }, drawOpts());
            big.strokeRoundRect(r.x, r.y, r.w, r.h, 4, 1, withAlpha('#4FD6FF', 0.7));
            big.blit(sc.canvas, r.x, r.y);
            if (!cr.pixels(layer, null, asBuffer(big.d))) log.warn('hud: test pattern pixels refused');
            shown = 'test';
            log.info('hud: test pattern up (' + r.w + 'x' + r.h + ' at ' + r.x + ',' + r.y + ')');
        };

        const showHud = () => {
            if (shown === 'hud') { const r = placeOf(); cr.set(layer, r); if (navLayer) cr.set(navLayer, navPlace()); return; }
            dropLayer();
            const r = placeOf();
            const fps = clamp(num('hudFps', 10), 2, 30);
            layer = cr.image({ target: 'hud', klass: 'overlay', z: 0, x: r.x, y: r.y, w: r.w, h: r.h, iw: IW, ih: IH, fps, sampling: 'bilinear' });
            if (!layer) { log.warn('hud: layer refused by the client'); return; }
            shown = 'hud'; first = true; lastKey = '';
            if (navMode() !== 'off') {
                if (!directions) { try { directions = Nav.start(ctx, log, { wanted: () => mode() === 'on' && navMode() !== 'off' }); } catch (e) { log.warn('directions: ' + (e && e.message || e)); } }
                const n = navPlace();
                navLayer = directions ? cr.image({ target: 'hud', klass: 'overlay', z: 0, x: n.x, y: n.y, w: n.w, h: n.h, iw: NAVW, ih: NAVH, fps: 5, sampling: n.w === NAVW ? 'nearest' : 'bilinear' }) : 0;
                navLast = '';
            }
            timer = setInterval(tick, Math.round(1000 / fps));
            log.info('hud: on, ' + r.w + 'x' + r.h + ' at ' + r.x + ',' + r.y + ', ' + fps + ' fps');
        };

        const keyOf = (f, o) => [Math.round(f.rpm / 50), f.program, f.src, Math.round(f.driveNm), Math.round(f.driveHp), f.gear, f.stage, Math.round(f.torqueNm / 10), Math.round(f.torqueMax), Math.round(f.powerPct), Math.round(f.powerMax), Math.round(f.hp / 5),
            f.evDrive, f.evRegen, f.eta ? [f.eta.arrive, f.eta.min, f.eta.km, f.eta.est].join('/') : '', f.warm, (f.warmLate || []).map((x) => x.name + Math.round(x.v)).join(','), Math.round(f.soc), f.volts12 === null ? '-' : f.volts12.toFixed(1), o.redline, o.theme, JSON.stringify(o.show), f.misfire ? f.misfire.cyl : '', f.rearDeg === null || f.rearDeg === undefined ? '' : Math.round(f.rearDeg * 10), f.slip ? f.slip.title + f.slip.sub + JSON.stringify(f.slip.wheels) + Math.ceil((f.slip.until - Date.now()) / 1000) : '', (f.alerts || []).map((x) => x.kind + (x.m === null ? '' : Math.round(x.m / 50)) + (x.limit || '')).join(','), f.eta ? f.eta.delay || '' : '', (f.alerts || []).length > 1 ? Math.floor(Date.now() / 3000) : '', o.show.source, o.show.strip, o.show.warm, o.show.battery, o.show.volts, JSON.stringify(layout)].join('|');
        function tick() {
            try {
                if (!cr || !layer || shown !== 'hud') return;
                if (paused()) { first = true; lastKey = ''; return; }
                if (navLayer && directions) {                             // the next turn, redrawn only when it changed
                    const v = directions.view(navMode()), m = v && v.show, op = { color: [255, 255, 255, 255], align: 'right' };
                    const nk = (m ? NavPic.richKey(m, op) : '') + '|' + navK();
                    if (nk !== navLast) { navLast = nk; paintNav(m, op); cr.pixels(navLayer, null, asBuffer(navBig.d)); }
                }
                if (navLayer) { const ls = JSON.stringify(layout.nav || {}); if (ls !== navLayoutKey) { navLayoutKey = ls; cr.set(navLayer, navPlace()); } }
                const f = frameData(), o = drawOpts(), key = keyOf(f, o);
                if (!first && key === lastKey) return;                  // the same inputs draw the same frame
                lastKey = key;
                cv.clear(TRANSPARENT);
                Draw.drawHud(cv, f, o);
                if (cr.pixels(layer, null, asBuffer(cv.d))) first = false;
            } catch (e) { log.warn('hud: frame: ' + (e && e.stack || e)); }
        }

        const apply = () => {
            try {
                const m = mode();
                claim.hold(m !== 'off');
                if (m === 'off') { disconnect(); return; }
                connect();
                if (!cr || !cr.ready) return;                           // 'ready' calls apply() again
                if (m === 'test') showTestPattern(); else showHud();
            } catch (e) { log.warn('hud: apply: ' + (e && e.stack || e)); }
        };
        settings.onChange((key) => {
            if (key === 'layout') { loadLayout(); navLast = ''; }
            if (shown === 'test') shown = '';                           // redraw the pattern with the new size / position
            if ((key === 'hudFps' || key === 'navDirections') && shown === 'hud') shown = '';
            first = true; lastKey = '';
            apply();
        });
        apply();

        /* ---------- the car's own screen: what the HUD does, and a preview ---------- */
        const status = () => {
            const m = mode();
            if (m === 'off') return 'HUD off';
            if (!ClusterRender) return 'HUD: cluster_render_client.js missing';
            if (!cr || !cr.ready) return 'HUD: cluster-render not running · install Cluster renderer from the MGU Store';
            if (target && target.disabled) return 'HUD: off after display errors (as root: cluster-render guard-reset)';
            if (m === 'test') return 'HUD: test pattern up. Set Zoom and Move, then switch to On';
            if (paused()) return 'HUD: giving way to BMW';
            return 'HUD: on';
        };
        /** Lines for the app's own screen on the car: the wheel signal as it arrives, and the control-unit list while that setting is on. */
        const routeLine = () => {
            try {
                const r = directions ? directions.route() : null;
                if (!r) return 'route numbers: none (no route, or BMW sends none)';
                return 'route (' + r.src + '): ' + r.items.slice(0, 3).map((i) => i.k.replace('Maneuver', '') + ' dist ' + i.dtd + ' time ' + i.tt + ' delay ' + i.ttd).join(' | ') + (r.final !== null ? '  final ' + r.final : '');
            } catch (e) { return 'route numbers: error'; }
        };
        const rpmInfo = () => { try { const d = car.data(); return d.rpmRaw === undefined ? 'rpm: nothing received yet' : 'rpm raw ' + d.rpmRaw + ' = ' + (d.rpm !== undefined ? Math.round(d.rpm) : '--') + ' rpm, ' + Math.round((Date.now() - d.rpmRawAt) / 1000) + ' s old'; } catch (e) { return 'rpm: error'; } };
        const alertInfo = () => {
            try {
                if (!directions) return 'alerts: directions off';
                const al = directions.alerts(), ks = directions.kinds();
                return 'alerts: ' + (al.length ? al.map((x) => x.raw + (x.m === null ? '' : ' ' + x.m + ' m') + (x.limit ? ' limit ' + x.limit : '')).join(', ') : 'none') + '  (kinds in the last reply: ' + (ks.length ? ks.join(', ') : 'none') + ')';
            } catch (e) { return 'alerts: error'; }
        };
        const diag = () => ({ rpmLine: rpmInfo(), wheels: slip ? slip.info() : 'wheel speeds: off', route: routeLine(), car: carEta ? carEta.info() : 'car trip figures: not started yet (30 s after start)', rear: rear && settings.get('showRearSteer') !== false ? rear.info() : '', alerts: alertInfo() });
        return { mode, status, frameData, drawOpts, car, diag, layout: () => layout, setLayout: (l) => { layout = l; }, saveLayout };
}

mgu.run({
    background(bg) {
        // "Start with the car" off: nothing is drawn until the app is opened (start() then starts the HUD)
        if (bg.settings.get('autoStart') === false) { bg.log.info('Start with the car is off: waiting to be opened'); return null; }
        try { return startHud(bg); } catch (e) { bg.log.error('HUD failed to start: ' + (e && e.stack || e)); return null; }
    },
    start(ctx) {
        const { ui, settings } = ctx;
        const hud = ctx.background || startHud(ctx);
        const { mode, status, frameData, drawOpts, car, diag } = hud;
        ctx.onTab && ctx.onTab(() => {});
        ui.onClick('BTN_ACTION', () => { settings.set('hud', MODES[(MODES.indexOf(mode()) + 1) % MODES.length]); label(); });
        const label = () => ui.text('BTN_ACTION', 'HUD: ' + (mode() === 'on' ? 'On' : mode() === 'test' ? 'Test' : 'Off'));
        label();
        /* ---------- the layout editor, on the app screen's preview ----------
         * EDIT LAYOUT shows every part framed; tap or long press one to select it, drag it to move it, ZOOM + / - to size it.
         * (The car's touch gives one finger: no pinch.) DONE keeps it; the result is saved on the car. */
        const PV = { x: 60, y: 170, k: 1.6 };                                   // the preview's place on the page
        const E = { on: false, sel: null };
        const SAMPLE_ALERTS = [{ kind: 'camera', raw: 'speedCamera', m: 300, limit: null }];
        const SAMPLE_NAV = { kind: 'turn', dir: 'RIGHT', dist: '350', unit: 'm', road: 'Burgemeester Reigerstraat', then: { kind: 'turn', dir: 'LEFT', gap: 120 },
            lanes: { lanes: [['STRAIGHT_ON', false], ['STRAIGHT_ON', false], ['RIGHT', true], ['RIGHT', true]].map((q) => ({ follow: q[0], follows: [q[0]], others: [], hi: q[1], info: 'NONE' })), rec: 1, markers: ['SOLID', 'DASHED', 'DASHED', 'DASHED', 'SOLID'] } };
        const BTN = () => (E.on ? [['done', 'DONE'], ['zin', 'ZOOM +'], ['zout', 'ZOOM -'], ['onoff', E.sel ? (partOn(E.sel) ? 'TURN OFF' : 'TURN ON') : 'ON / OFF'], ['rpart', 'RESET PART'], ['rall', 'RESET ALL']] : [['edit', 'EDIT LAYOUT']]).map((q, i) => ({ id: q[0], label: q[1], x: 1020, y: 330 + i * 58, w: 300, h: 48 }));
        const btnAt = (x, y) => BTN().find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h);
        const drawButtons = (c, t) => {
            BTN().forEach((b) => {
                c.roundRect(b.x, b.y, b.w, b.h, 10, b.id === 'done' ? '#2FBF71' : '#33373D');
                c.text(b.label, b.x + b.w / 2, b.y + 33, 24, '#FFFFFF', { align: 'center', font: 'bold', literal: true });
            });
            if (E.on) {
                c.text(E.sel ? Draw.PART_NAMES[E.sel] + ' selected: drag it, ZOOM + / -' : 'Tap or long press a part to select it', 1020, 300, 20, '#FFD12E', { literal: true });
            }
        };
        const frameOf = (c, pv, b, col, w) => {
            const x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
            pv.line(x0, y0, x1, y0, w, col); pv.line(x1, y0, x1, y1, w, col); pv.line(x1, y1, x0, y1, w, col); pv.line(x0, y1, x0, y0, w, col);
        };
        const editOverlay = (c, pv, o) => {
            try { NavPic.drawRich(Draw.affine(Draw.partTarget(pv, 'nav', o), 1, Draw.NAV_BOX.x, Draw.NAV_BOX.y, { noClear: true }), SAMPLE_NAV, { color: [255, 255, 255, 255], align: 'right' }); } catch (e) { /* the sample directions are only a guide */ }
            Draw.partBoxes(o).forEach((b) => {
                const on = b.id === E.sel, off = !partOn(b.id);
                frameOf(c, pv, b, on ? '#FFD12E' : off ? 'rgba(255,90,90,0.6)' : 'rgba(255,255,255,0.35)', on ? 2 : 0.8);
                if (on || off) pv.text(b.name + (off ? ' (off)' : ''), b.x + 2, Math.max(10, b.y - 3), 11, on ? '#FFD12E' : '#FF6B6B', { align: 'left', font: 'bold', literal: true });
            });
        };
        /** Keep part id's box inside the picture. */
        const fit = (id) => {
            const L = hud.layout()[id]; if (!L) return;
            const bb = Draw.boxWith(Draw.baseBox(id, drawOpts()), L);
            let mx = 0, my = 0;
            if (bb.x < 0) mx = -bb.x; else if (bb.x + bb.w > Draw.IW) mx = Draw.IW - bb.x - bb.w;
            if (bb.y < 0) my = -bb.y; else if (bb.y + bb.h > Draw.IH) my = Draw.IH - bb.y - bb.h;
            L.dx = Math.round((L.dx || 0) + mx); L.dy = Math.round((L.dy || 0) + my);
        };
        /* what the ON / OFF button switches: the part's own setting(s), the same ones as in Settings */
        const PART_SETTING = { strip: ['showStrip'], warm: ['showWarm'], battery: ['showBattery'], volts: ['showVolts'], eta: ['showEta'], rev: ['showRpm'], torque: ['showTorque'], power: ['showPower'],
            gear: ['showGear'], mstripes: ['showMStripes'], source: ['showSource'], warmTemps: ['showWarmTemps'], rear: ['showRearSteer'], alerts: ['showCameras', 'showLimits', 'showTraffic'] };
        const partOn = (id) => (id === 'nav' ? settings.get('navDirections') !== 'off' : (PART_SETTING[id] || []).some((k) => settings.get(k) !== false));
        const setPart = (id, on) => {
            if (id === 'nav') { settings.set('navDirections', on ? 'route' : 'off'); return; }
            (PART_SETTING[id] || []).forEach((k) => settings.set(k, on));
        };
        const press = (id) => {
            const lay = hud.layout();
            if (id === 'edit') { E.on = true; E.sel = null; return; }
            if (id === 'done') { E.on = false; E.sel = null; hud.saveLayout(); return; }
            if (id === 'rall') { hud.setLayout({}); E.sel = null; hud.saveLayout(); return; }
            if (!E.sel) return;
            if (id === 'rpart') { delete lay[E.sel]; hud.saveLayout(); return; }
            if (id === 'onoff') { setPart(E.sel, !partOn(E.sel)); return; }
            const L = lay[E.sel] || (lay[E.sel] = { dx: 0, dy: 0, k: 1 });
            L.k = Math.max(0.5, Math.min(E.sel === 'nav' ? 1.5 : 2, Math.round(((L.k || 1) + (id === 'zin' ? 0.05 : -0.05)) * 100) / 100));
            fit(E.sel); hud.saveLayout();
        };
        let down = null;
        const touch = (phase, x, y) => {
            if (phase === 1) {
                const b = btnAt(x, y);
                down = { x, y, lx: x, ly: y, btn: b ? b.id : null, part: null, drag: false, moved: false, changed: false, timer: null };
                if (!b && E.on) {
                    const px = (x - PV.x) / PV.k, py = (y - PV.y) / PV.k;
                    const hit = Draw.partBoxes(drawOpts()).filter((q) => px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h).sort((a, c) => a.w * a.h - c.w * c.h)[0];
                    if (hit && hit.id === E.sel) down.drag = true;
                    else if (hit) { down.part = hit.id; const d = down; d.timer = setTimeout(() => { if (down === d && !d.moved) { E.sel = d.part; d.drag = true; } }, 400); }
                }
            } else if (phase === 2 && down) {
                if (Math.abs(x - down.x) + Math.abs(y - down.y) > 14) down.moved = true;
                if (down.drag && E.sel) {
                    const lay = hud.layout(), L = lay[E.sel] || (lay[E.sel] = { dx: 0, dy: 0, k: 1 });
                    L.dx = (L.dx || 0) + (x - down.lx) / PV.k; L.dy = (L.dy || 0) + (y - down.ly) / PV.k;
                    fit(E.sel); down.changed = true;
                }
                down.lx = x; down.ly = y;
            } else if (phase === 3 && down) {
                const d = down; down = null;
                if (d.timer) clearTimeout(d.timer);
                if (d.btn) { const b = btnAt(x, y); if (b && b.id === d.btn) press(d.btn); }
                else if (E.on && !d.moved && !d.drag && d.part) E.sel = d.part;
                if (d.changed) hud.saveLayout();
            }
        };
        if (ctx.onTouch) ctx.onTouch(touch);
        ctx.loop('MAIN', 5, async () => {
            const t = ctx.theme(), c = ctx.canvas(1600, 700).clear(t.bg);
            c.text('HT HUD Max', 40, 70, 44, t.text, { font: 'bold', literal: true });
            c.text(status(), 40, 120, 26, t.dim, { literal: true });
            c.fillRect(40, 150, IW * 1.6 + 40, IH * 1.6 + 40, '#000000');
            const o = drawOpts(), f0 = frameData(), pv = Draw.affine(c, PV.k, PV.x, PV.y);
            Draw.drawHud(pv, E.on ? Object.assign({}, f0, { alerts: SAMPLE_ALERTS }) : f0, o);
            if (E.on) editOverlay(c, pv, o);
            drawButtons(c, t);
            const g = diag();
            c.text(g.wheels, 1020, 112, 17, t.text, { literal: true });
            if (g.rear) c.text(g.rear, 1020, 76, 20, t.text, { font: 'bold', literal: true });
            c.text(g.route, 1020, 148, 17, t.text, { literal: true });
            c.text(g.car, 1020, 184, 17, t.text, { literal: true });
            c.text(g.rpmLine, 1020, 220, 17, t.text, { literal: true });
            c.text(g.alerts, 1020, 256, 17, t.text, { literal: true });
            const d = car.data();
            c.text((d.demo ? 'Demo data' : 'Live car data'), 40, 690, 22, t.dim, { literal: true });
            await ui.image('MAIN_GFX', c);
        });
    },
});
