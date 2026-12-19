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
const { createPosition } = require('./position');
const { createTracker } = require('./avgzone');
const { createLights } = require('./lights');
const { createCameras, decode: decodeCams, withExtra } = require('./cameras');
let LUFOP = { count: 0, fetched: '', data: '' };   // 0.7.26: Lufop's fixed cameras in Belgium (CC BY-SA 4.0), added to OpenStreetMap's
try { LUFOP = require('./cameras_lufop'); } catch (e) { /* none built in */ }
const LUFOP_URL = 'https://raw.githubusercontent.com/shardeep-bot/Harrytech/main/shared/cameras_lufop.js';
const camsWith = (osm, extra) => createCameras(withExtra(decodeCams(osm), decodeCams(extra || LUFOP.data)));
const { createCamLights } = require('./cam_lights');   // 0.7.26: the traffic light's colour from the car's front camera
const { createGong } = require('./gong');               // 0.7.26: a short BMW gong (speed camera, GO)
const { createMapRefresh } = require('./map_refresh');   // 0.7.18 / 0.11.18: the car fetches its own lights and cameras
let CAMS = '';
try { CAMS = require('./cameras_data'); } catch (e) { CAMS = ''; }
let DATA_INFO = {};
try { DATA_INFO = require('./data_info'); } catch (e) { DATA_INFO = {}; }   // when the map data was refreshed (weekly, by GitHub)   // OpenStreetMap's fixed speed cameras (NL, BE), 0.7.16 / 0.11.16
let LIGHTS = '';
try { LIGHTS = require('./lights_data'); } catch (e) { LIGHTS = ''; }   // OpenStreetMap's traffic lights (NL, BE), 0.7.14 / 0.11.14
const { createEvPower } = require('./ev_power');
const Park = require('./parking');
const Bs = require('./blindspot');
const IndMod = require('./indicators');   // 0.7.57: the turn signal arrows
const Clock = require('./localtime');   // 0.7.21 / 0.11.21: Dutch time (the head unit's clock is UTC)   // 0.7.15 / 0.11.15
let AVG_ZONES = [];
try { AVG_ZONES = require('./avgzones'); } catch (e) { AVG_ZONES = []; }   // OpenStreetMap's average-speed zones (NL, BE)
const Nav = require('./nav');
const NavPic0 = require('./hud_nav');
const NavSign = require('./hud-nav2');
// Max 1 keeps the plain directions; Max 2 / 3 draw them as a sign panel
let navLook = 'max1';
const NavPic = Object.assign({}, NavPic0, {
    drawRich: (cv, m, op) => (navLook === 'max1' ? NavPic0.drawRich(cv, m, op) : NavSign.drawSign(cv, m, op)),
    richKey: (m, op) => (navLook === 'max1' ? NavPic0.richKey(m, op) : NavSign.signKey(m, op)),
});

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
        const { settings } = ctx;
        // 0.7.9 / 0.11.9: the last log lines are kept for the Diagnostic page
        const logBuf = [], log0 = ctx.log;
        const keep = (lvl) => (...a) => { try { const hh = Clock.hhmmss(Date.now());
            logBuf.push(hh + ' ' + (lvl === 'info' ? '' : lvl.toUpperCase() + ' ') + a.map((x) => (x && x.stack ? String(x.message || x) : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); if (logBuf.length > 150) logBuf.shift(); } catch (e) { /* kept */ }
            return log0[lvl] ? log0[lvl].apply(log0, a) : undefined; };
        const log = Object.create(log0); log.info = keep('info'); log.warn = keep('warn'); log.error = keep('error');
        const live = {};                                   // battery (%), eDRIVE needle from the extra watches
        const cfg = (ctx.spec && ctx.spec.config) || {};
        const eng = cfg.engine || {}, usableKwh = (cfg.battery || {}).usableKwh || 21;
        const EL_NM = (cfg.electric || {}).maxNm || 265, EL_KW = (cfg.electric || {}).maxKw || 82;
        const EV_REGEN_KW = (cfg.electric || {}).maxRegenKw || 60;      // the most recuperation, for the rev meter's green line (estimate)
        const SP_NM = (cfg.sportDisplay || {}).maxNm || 600, SP_KW = (cfg.sportDisplay || {}).maxKw || 290;     // the sport display's 100 % when the car sends no maximum (X5 45e system figures)     // the electric motor's own peaks (X5 xDrive45e)
        const TQ_MAX = eng.torqueNm || 870, PW_MAX = eng.powerKw || 391.5, HOLD_MS = eng.holdMs || 5000;
        let batSeen = 0;
        let slip = null;
        try { slip = new WheelSlip({ log, sameAxleOnly: true }); } catch (e) { log.info('wheel slip off: ' + (e && e.message || e)); }
        // the parts that are off until switched on (Max 3): id -> its setting
        const EXTRA_SETTINGS = { rpmL: ['showRpmL'], mBar: ['showMBar'], torqueLine: ['showTorqueLine'], powerLine: ['showPowerLine'], torqueText: ['showTorqueText'], powerText: ['showPowerText'],
            avgCons1: ['showAvgCons1'], avgCons2: ['showAvgCons2'], avgSpeed1: ['showAvgSpeed1'], tripTime: ['showTripTime'], tripDist: ['showTripDist'],
            tank: ['showTank'], range: ['showRange'], coolant: ['showCoolant'], oil: ['showOil'], outside: ['showOutside'] };
        // the car's on-board computer (KombiIF, as Live Data reads it): average consumption and speed of trip 1 and 2 in the car's own unit, trip time and distance, fuel in the tank and range
        const CONS_UNIT = { VERBRAUCH_IN_L_S_100KM: 'l/100km', VERBRAUCH_IN_MPG_UK: 'mpg', VERBRAUCH_IN_MPG_US: 'mpg US', VERBRAUCH_IN_KM_S_L: 'km/l', 1: 'l/100km', 2: 'mpg', 3: 'mpg US', 4: 'km/l' };
        const SPEED_UNIT = { KM_S_H__KM: 'km/h', MPH__MLS: 'mph', 1: 'km/h', 2: 'mph' };
        const trip = live.trip = {};
        const listen = {};
        const heard = (name) => (v) => {
            let txt = ''; try { txt = JSON.stringify(v); } catch (e) { txt = String(v); }
            const L = listen[name] || (listen[name] = { n: 0, logged: 0, prev: null, last: '' });
            L.n++; L.last = String(txt).slice(0, 60); L.full = String(txt).slice(0, 200); L.at = Date.now();
            if (L.logged < 6 && txt !== L.prev) { L.logged++; L.prev = txt; log.info('listen ' + name + ': ' + String(txt).slice(0, 300)); }
        };
        const listenInfo = () => { const ks = Object.keys(listen); return 'LISTEN (blind spot test): ' + (ks.length ? ks.map((k) => k + ' x' + listen[k].n + ' ' + listen[k].last.slice(0, 30)).join(' | ') : 'nothing yet from blind spot, lane change, side collision or the car ahead'); };
        // 0.7.48: the unit's own list of every signal (BMW's SOME/IP catalog, the file the Store's installer builds an app's signals from) searched
        // read-only for indicator, turn signal and blinker names, once, when the Diagnostic page first asks. The result is a name to listen to next.
        let sigSearch = null;
        const signalSearch = () => {
            if (sigSearch) return sigSearch;
            let out = 'not run';
            try {
                const fs3 = require('fs'), paths = ['/etc/oap/someip/someip-interfaces.json'];
                const p = paths.filter((x) => { try { return fs3.existsSync(x); } catch (e) { return false; } })[0];
                if (!p) out = 'the unit\'s signal list is not readable from the app (' + paths[0] + ')';
                else {
                    const txt = fs3.readFileSync(p, 'utf8'), size = Math.round(txt.length / 1024), root = JSON.parse(txt), hits = [], seen = {};
                    // 0.7.49: the 0.7.48 search found the type de.bmw.bodytypes.BodyTypes.ActiveFunctionIndicateDirection (right / left / warning / tip blinking), so
                    // now the places that USE it are listed: any key or value mentioning it, shown as interface.field (names from Harman's own types are skipped)
                    const re = /StatusIndicatorWrapper|statusIndicat|ExtendedCCMessage/i;   // 0.7.50: the status type found in 0.7.49 (VehicleTypes.StatusIndicatorWrapper, member statusIndicateDirection): who carries it?
                    let nodes = 0;
                    const add = (np, extra) => {
                        const label = np.slice(-5).join('.') + (extra ? ' = ' + String(extra).slice(-50) : '');
                        if (!seen[label] && !/harman/i.test(label) && np[0] !== 'datatypes' && hits.length < 40) { seen[label] = 1; hits.push(label); }
                    };
                    const walk = (o, path, depth) => {
                        if (!o || typeof o !== 'object' || depth > 9 || hits.length >= 40 || nodes > 600000) return;
                        nodes++;
                        Object.keys(o).forEach((k) => {
                            const np = path.concat(k), v = o[k];
                            if (typeof v === 'string' ? re.test(v) : false) add(np, v);
                            else if (re.test(k) && !/\.items$|^items$/.test(np.slice(-2).join('.')) && !/^AS_|^TIPP|BLINKEN_/.test(k)) add(np, null);
                            walk(v, np, depth + 1);
                        });
                    };
                    walk(root, [], 0);
                    out = size + ' kB read  \u00b7  ' + hits.length + ' places: ' + (hits.length ? hits.slice(0, 4).join('  \u00b7  ') : 'none');
                    hits.forEach((h) => log.info('signal search: ' + h));
                }
            } catch (e) { out = 'search failed: ' + (e && e.message ? e.message : e); }
            sigSearch = out;
            return out;
        };
        // 0.7.26: the colour of the traffic light ahead, from the car's own front camera (KAFAS), and a BMW gong
        const camL = createCamLights(log, { red: () => settings.get('camRedCode'), amber: () => settings.get('camAmberCode'), green: () => settings.get('camGreenCode') });
        // 0.7.63: MARK AMBER button state and its touch handler, here in startHud's scope next to camL (0.7.61/62 kept them in start(), where camL does not exist: the tap threw and nothing was saved)
        const AMBER_BTN = { x: 900, y: 44, w: 230, h: 38 };
        let amberTapAt = 0, amberTaps = 0, lastDiagTap = 'none yet';
        const diagTouch = (phase, x, y) => {
            try {
                if (phase === 1 || phase === 3) lastDiagTap = Clock.hhmmss(Date.now()) + ' phase ' + phase + ' at ' + Math.round(x) + ',' + Math.round(y);
                if ((phase === 1 || phase === 3) && x >= AMBER_BTN.x && x < AMBER_BTN.x + AMBER_BTN.w && y >= AMBER_BTN.y && y < AMBER_BTN.y + AMBER_BTN.h && Date.now() - amberTapAt > 800) { amberTapAt = Date.now(); amberTaps++; camL.mark(); }
            } catch (e) { lastDiagTap = 'ERROR ' + String(e && e.message || e); }
        };
        let gong = null;
        try { gong = createGong(ctx.signals, log); } catch (e) { log.info('gong off: ' + (e && e.message || e)); }
        let tcaWas = false, goWas = false, litNearAt = 0, tcaN = 0, tcaLast = 'none yet', standCol = null, standAt = 0, goShownN = 0, camPrevCol = null, camPrevAt = 0, stopUntil = 0, flashUntil = 0, camSeenIdx = null, camSeenAt = 0;
        try {   // 0.7.31: once, red 1 / green 3 (the first guess, kept by updates) becomes red 3 / green 2, as the X5 showed; a marker file keeps it to once
            const fs = require('fs'), mk = require('path').join((ctx && ctx.dataDir) || '.', 'cam_codes_moved');
            if (!fs.existsSync(mk)) {
                if (String(settings.get('camRedCode')) === '1' && String(settings.get('camGreenCode')) === '3') { settings.set('camRedCode', '3'); settings.set('camGreenCode', '2'); log.info('front camera codes moved to red 3, green 2'); }
                fs.writeFileSync(mk, new Date().toISOString());
            }
        } catch (e) { /* the settings stay as they are */ }
        try {   // 0.7.45: once, red 3 (the old guess) becomes red 0 and amber 3; a marker file keeps it to once
            const fs2 = require('fs'), mk2 = require('path').join((ctx && ctx.dataDir) || '.', 'cam_codes_v2');
            if (!fs2.existsSync(mk2)) {
                if (String(settings.get('camRedCode')) === '3') { settings.set('camRedCode', '0'); settings.set('camAmberCode', '3'); log.info('front camera codes moved to red 0, amber 3, green 2'); }
                fs2.writeFileSync(mk2, new Date().toISOString());
            }
        } catch (e) { /* the settings stay as they are */ }
        const STOP_M = 50;   // 0.7.60: the STOP gong and sign only come within 50 m of the map's light
        const LIGHT_COLOUR_M = 150;   // 0.7.30: the front camera's colour shows for a map light this near
        // 0.7.51: the turn signal state, CDS2.statusIndicate (wrapper member statusIndicateDirection, found by the SIGNAL SEARCH of 0.7.50): only counted and shown
        // on the Diagnostic page, with every different value seen, so the right / left / hazard values can be read off before the HUD uses them
        const ind = live.ind = { n: 0, last: '-', seen: {}, order: [], at: 0 };
        const onIndicate = (v) => {
            let txt = ''; try { txt = JSON.stringify(v); } catch (e) { txt = String(v); }
            ind.n++; ind.at = Date.now(); ind.last = txt.slice(0, 90);
            if (!ind.seen[txt]) { ind.seen[txt] = 0; ind.order.push(txt); if (ind.order.length > 8) ind.order.shift(); log.info('indicator: ' + txt.slice(0, 200)); }
            ind.seen[txt]++;
        };
        // 0.7.56: the turn signal, de.bmw.body.Light StatusFunctionsIndicators / StatusFunctionsIndicators2 (read only, as another app on the same unit reads it):
        // controlIndicateDirection 0 off, 1 / 3 left (tip / held), 2 / 4 right, 8 both (hazards); the car's own flashing comes in activeFunctionIndicateDirection
        const LIGHT_IFACE = 'de.bmw.body.Light', LIGHT_SIGS = ['StatusFunctionsIndicators', 'StatusFunctionsIndicators2'];
        const CTRL = { BLINKEN_AUS: 0, TIPP_BLINKEN_LINKS_EIN: 1, TIPP_BLINKEN_RECHTS_EIN: 2, DAUER_BLINKEN_LINKS_EIN: 3, DAUER_BLINKEN_RECHTS_EIN: 4, BEIDSEITIGES_BLINKEN_EIN: 8 };
        const CTRL_TXT = { 0: 'OFF', 1: 'LEFT (tip)', 2: 'RIGHT (tip)', 3: 'LEFT (held)', 4: 'RIGHT (held)', 8: 'HAZARD' };
        const lightInd = live.lightInd = {};
        const decodeIndicator = (p) => {
            let v = p !== null && typeof p === 'object' ? p.controlIndicateDirection : p;
            if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(CTRL, v)) v = CTRL[v];
            const act = p !== null && typeof p === 'object' ? p.activeFunctionIndicateDirection : undefined;
            return (Number.isInteger(v) && CTRL_TXT[v] ? CTRL_TXT[v] : 'no value (' + String(v).slice(0, 20) + ')') + (act !== undefined && act !== 0 && act !== 'BLINKEN_AUS' ? '  car: ' + String(act).slice(0, 30) : '');
        };
        const indNow = IndMod.createIndicators();
        const lightHandler = (name) => (v) => {
            try { indNow.onMsg(name, v, Date.now()); } catch (e) { /* the arrows just stay dark */ }
            let txt = ''; try { txt = JSON.stringify(v); } catch (e) { txt = String(v); }
            const L = lightInd[name] || (lightInd[name] = { n: 0, last: '', dec: '', seen: {}, order: [] });
            L.n++; L.last = txt.slice(0, 110); L.dec = decodeIndicator(v);
            if (!L.seen[txt]) { L.seen[txt] = 0; L.order.push(txt); if (L.order.length > 6) L.order.shift(); log.info('indicator ' + name + ': ' + txt.slice(0, 200)); }
            L.seen[txt]++;
        };
        const lightInfo = (name) => {
            const sb = (car.subs || []).filter((x) => x && x.iface === LIGHT_IFACE)[0], L = lightInd[name];
            const prov = !car.subs ? 'not started' : !sb ? 'not subscribed' : sb.error ? 'error: ' + sb.error : sb.available ? 'the car answers' : 'the car does not answer';
            return prov + '  \u00b7  ' + (L ? L.dec + '  \u00b7  ' + L.n + ' msgs  \u00b7  raw ' + L.last : 'nothing yet (switch an indicator on)');
        };
        const extra = {
            'de.bmw.body.Light': { StatusFunctionsIndicators: lightHandler('StatusFunctionsIndicators'), StatusFunctionsIndicators2: lightHandler('StatusFunctionsIndicators2') },
            'de.bmw.environmentalmodel.TrafficLightRecognitionFrontCameraLegacy': { RecognitionTrafficLightCamera: (v) => camL.onRaw(v) },
            // 0.7.5 / 0.11.5: the outside temperature, raw x 0.5 - 40 deg C, 255 = none (as Live Data and Car Vitals read it)
            // 0.7.5 / 0.11.5, a test: blind spot, lane change, side collision and the car ahead - names other apps guess, not seen on
            // this car. Each is only listened to: the Configurator's LISTEN line shows whether any arrives and what it carries
            'de.bmw.driverassistance.BlindSpot': { statusLeft: heard('BlindSpot.statusLeft'), statusRight: heard('BlindSpot.statusRight'), warning: heard('BlindSpot.warning') },
            'de.bmw.driverassistance.LaneChange': { warning: heard('LaneChange.warning'), status: heard('LaneChange.status') },
            'de.bmw.driverassistance.SideCollision': { statusLeft: heard('SideCollision.statusLeft'), statusRight: heard('SideCollision.statusRight') },
            'de.bmw.dass.GapVehicleAhead': { DataFrontVehicle: heard('GapVehicleAhead.DataFrontVehicle'), GapVehicleDrivingAhead: heard('GapVehicleAhead.GapVehicleDrivingAhead') },
            'de.bmw.infrastructure.EnvironmentalInformation': {
                ExteriorTemperature: (v) => { const t = v && v.temperatureExterior; live.outside = isFinite(t) && t !== 255 && t !== null ? t * 0.5 - 40 : null; live.outsideAt = Date.now(); },
            },
            'de.bmw.infotainment.KombiIF': {
                statusRangeTankStatus: (v) => {
                    const f = v && v.fluidLevelFuelTank, r = v && v.range;
                    trip.tank = typeof f === 'number' && f >= 0 && f < 255 ? f : null;
                    trip.range = typeof r === 'number' && r >= 0 && r < 4095 ? r : null;
                },
                statusBordcomputerAverage: (v) => {
                    if (!v) return;
                    const cu = CONS_UNIT[v.statusUnitOfMeasurementConsumptionBC] || '', su = SPEED_UNIT[v.statusUnitOfMeasurementSpeedBC] || '';
                    const g = (x, u) => (typeof x === 'number' && x >= 0 && x < 65535 ? { v: x * 0.1, u } : null);
                    trip.cons1 = g(v.consumptionAverage1BC1, cu); trip.cons2 = g(v.consumptionAverage2BC2, cu);
                    trip.speed1 = g(v.speedAverage1BC1, su); trip.speed2 = g(v.speedAverage2BC2, su);
                },
                statusBordcomputerTravelData: (v) => {
                    if (!v) return;
                    const h = v.rideDurationHours, m = v.rideDurationMinutes, w = v.wayPassed;
                    trip.time = typeof h === 'number' && typeof m === 'number' && h < 65535 && m < 60 ? h + ':' + String(m).padStart(2, '0') : null;
                    trip.dist = typeof w === 'number' && w >= 0 && w < 65535 ? w : null;
                },
            },
            'de.bmw.infotainment.drivingexcitement.FES': {
                // 0.7.4 / 0.11.4: the car's own sport display (power and torque in % of the car's maximum, 255 = none; Live Data's and
                // Car Vitals' reading), which keeps working in ELECTRIC mode, and the maximum it measures against
                statusVehicleDynamicEngine: (v) => {
                    const p = v && v.displaySportEnginePower, t = v && v.displaySportEngineTorque;
                    if ((live.sportLogged || 0) < 6) { live.sportLogged = (live.sportLogged || 0) + 1; log.info('sport display raw: ' + JSON.stringify(v)); }
                    live.spP = isFinite(p) && p >= 0 && p <= 150 ? p : null; live.spT = isFinite(t) && t >= 0 && t <= 150 ? t : null; live.spAt = Date.now();
                },
                statusVehicleDynamicEngineMaxValue: (v) => {
                    const p = v && v.displayMaximumValuePower, t = v && v.displayMaximumValueTorque;
                    if ((live.sportMaxLogged || 0) < 3) { live.sportMaxLogged = (live.sportMaxLogged || 0) + 1; log.info('sport display maximum raw: ' + JSON.stringify(v)); }
                    if (isFinite(p) && p >= 50 && p <= 1000) live.spMaxP = p;
                    if (isFinite(t) && t >= 100 && t <= 2000) live.spMaxT = t;
                },
                // the driving mode (Live Data reads it the same way): Sport, Sport plus and Sport individual hide the rev line
                statusFESVehicleDynamicSwitchHMI: (v) => {
                    // any Sport the car names (SPORT, SPORT_DYNAMIC, SPORT_EXPERT, SPORT_INDIVIDUAL ...) or numbers it 1 to 3 (Sport, Sport plus, Sport individual)
                    const r = v && typeof v === 'object' ? v.actualValueModeDrivingExperience : v, n = Number(r);
                    live.sport = (typeof r === 'string' && /SPORT/i.test(r)) || (isFinite(n) && n >= 1 && n <= 3);
                    // the ELECTRIC button (X5 45e: SPORT / HYBRID / ELECTRIC / ADAPTIVE): its name as the car may send it (ELECTRIC, EDRIVE, ECO ...) or Eco pro's 7 to 9.
                    // Not seen on the car yet: the Configurator's top line shows what the car sends, so the names can be checked
                    live.elec = !live.sport && ((typeof r === 'string' && /ELEC|EDRIVE|E_DRIVE|ECO/i.test(r)) || (isFinite(n) && n >= 7 && n <= 9));
                    live.sportAt = Date.now(); live.modeRaw = r;
                    if ((live.modeLogged || 0) < 8) { live.modeLogged = (live.modeLogged || 0) + 1; log.info('driving mode: ' + JSON.stringify(v) + ' -> sport ' + live.sport); }
                },
            },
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
        // the car's GPS position, for the average-speed zones (0.7.0 / 0.11.0)
        const pos = createPosition(log);
        Object.assign(extra, pos.handlers);
        let zones = createTracker(AVG_ZONES);   // 0.7.24: replaced by the zones the car refreshes itself
        let lights = createLights(LIGHTS);
        let cams = camsWith(CAMS, null);
        const car = new Car(ctx, ['rpm', 'speed', 'gear', 'torque', 'temps', 'condition'], extra);
        // 0.7.18 / 0.11.18: over the hotspot (the Store's internet link) the app fetches OpenStreetMap's traffic lights and speed cameras itself,
        // once a week while the car stands still, or from the Diagnostic page's button; the built-in data stays the fallback
        let mapRefresh = null, zoneCount = AVG_ZONES.length;
        try {
            // 0.7.24: the average-speed zones are refreshed too (weekly, and with REFRESH MAP DATA)
            const builtIn = Object.assign({}, DATA_INFO, { zones: { count: AVG_ZONES.length, refreshed: (DATA_INFO.lights || {}).refreshed }, extra: LUFOP.count ? { count: LUFOP.count, fetched: LUFOP.fetched } : null });
            let lufop = null; try { lufop = require('./lufop'); } catch (e) { lufop = null; }   // 0.7.27: the Lufop key, REFRESH MAP DATA asks the API itself
            mapRefresh = createMapRefresh({ dataDir: ctx.dataDir, log, builtIn, zones: true, brussels: true, extraUrl: LUFOP_URL, lufop,   // 0.7.26: the Lufop list too
                canRun: () => { const sp = car.data().speed; return !car.data().demo && (!isFinite(sp) || sp < 3); },
                apply: (lt, ct, info, zs, extra) => { lights = createLights(lt); cams = camsWith(ct, extra); if (Array.isArray(zs) && zs.length) { zones = createTracker(zs); zoneCount = zs.length; } } });
        } catch (e) { log.warn('map refresh off: ' + (e && e.message || e)); }
        car.setRedline(7000);

        const mode = () => (MODES.indexOf(settings.get('hud')) >= 0 ? settings.get('hud') : 'test');
        const num = (k, d) => { const v = Number(settings.get(k)); return isFinite(v) ? v : d; };

        const clientVisible = () => mode() !== 'off';

        /* ---------- readings from the control units (read-only) ---------- */
        const isDemo = () => !!car.data().demo;
        let battery12 = null, gearbox = null, hvSoc = null, hvAt = 0, hvTimer = null, evp = null, park = null, bs = null;
        const parkedOff = () => { const d = car.data(); return d.stage === 'P' && !(isFinite(d.rpm) && d.rpm > 0); };
        // 0.7.33: like the rest since 0.7.25, the 12 V (engine unit, every 10 s) and the gearbox oil (gearbox unit, every 5 s) are no longer
        // asked in P with the engine off, so a parked car's units are not kept awake by the HUD (they were the two left out)
        try { battery12 = new Battery12(ctx, log, () => clientVisible() && !parkedOff()).start(); } catch (e) { log.info('12 V off: ' + (e && e.message || e)); }
        let misfire = null;
        try { misfire = new Misfire(ctx, log, () => clientVisible() && !isDemo() && settings.get('showMisfire') !== false && (car.data().rpm || 0) >= 400).start(); } catch (e) { log.info('misfire watch off: ' + (e && e.message || e)); }
        let rear = null;
        // 0.7.25: in P with the engine off the HUD asks the car nothing over the diagnostic link (12 V battery: let the modules sleep)
        try { rear = new RearSteer(ctx, log, () => clientVisible() && !isDemo() && !parkedOff() && settings.get('showRearSteer') !== false).start(); } catch (e) { log.info('rear steering off: ' + (e && e.message || e)); }
        try { gearbox = new Gearbox(ctx, log, () => clientVisible() && !isDemo() && !parkedOff()).start(); } catch (e) { log.info('gearbox oil off: ' + (e && e.message || e)); }
        try {                                            // the hybrid battery's charge from the battery unit (SME 0x07, DDBC), as HT HUD Widgets does
            const { ReadOnlyDiag } = require('./kit/readonly-diag');
            const { DidReader } = require('./kit/dids');
            const link = new ReadOnlyDiag(ctx.signals, log, { silentAfter: Infinity });
            Promise.resolve().then(() => link.init()).catch((e) => log.info('battery unit link not available: ' + (e && e.message || e)));
            const rd = new DidReader(link, { ecu: 18 });
            const HV_SOC = { ecu: 0x07, did: 'DDBC', bytes: 2, at: 0, factor: 0.1, offset: 0, min: 0, max: 100, timeoutMs: 1000 };
            evp = createEvPower(rd, log);                // 0.7.4 / 0.11.4: the battery's own power, for the electric torque and power
            park = Park.createParking(rd, log);          // 0.7.5 / 0.11.5: the park distance sensors (PMA 0x2C)
            bs = Bs.createBlindSpot(rd, log);            // 0.7.15 / 0.11.15: the mirrors' lane change lamps (BDC 0x40, read only)
            let busy = false, miss = 0, ask = 0, pwMiss = 0, pwAsk = 0;
            // 0.7.21 / 0.11.21: the blind spot on its own timer, about five reads a second (before, it waited for the power
            // readings each round and got about one a second, too slow for a short blink)
            let bsBusy = false;
            setInterval(async () => {
                if (bsBusy || !bs || isDemo() || !clientVisible() || car.data().stage === 'P') return;
                if (settings.get('showBsLeft') === false && settings.get('showBsRight') === false) return;
                bsBusy = true;
                try { await bs.poll(); } catch (e) { /* next time */ } finally { bsBusy = false; }
            }, 60);
            // 0.7.23 / 0.11.23: above 20 km/h (where the blind spot warning works) the battery power is read every 1.5 s instead of
            // every 0.5 s, so the mirrors get the diagnostic link about 3 times a second and the arc comes on sooner after the mirror
            const pwEvery = () => { const sp = car.data().speed; return isFinite(sp) && sp > 20 && bs && (settings.get('showBsLeft') !== false || settings.get('showBsRight') !== false) ? 1500 : 500; };
            hvTimer = setInterval(async () => {
                const now = Date.now();
                if (busy || isDemo() || !clientVisible() || parkedOff()) return;   // 0.7.25: nothing in P with the engine off
                const wantPark = !!park && parkWanted();         // parking first: the power figures don't matter while parking
                const wantPw = !wantPark && !(bs && bs.active()) && settings.get('showElectric') !== false && now - pwAsk >= (pwMiss >= 10 ? 30000 : pwEvery());
                const wantSoc = now - ask >= (miss >= 3 ? 60000 : 5000);
                if (!wantPw && !wantSoc && !wantPark) return;
                busy = true;
                if (wantPark) { try { await park.poll(car.data().stage === 'R' ? 'rear' : 'front', 3); } catch (e) { /* next time */ } }   // 0.7.12 / 0.11.12: reverse reads the rear, forward the front
                if (wantPw) { pwAsk = now; try { if (await evp.poll()) pwMiss = 0; else pwMiss++; } catch (e) { pwMiss++; } }
                if (!wantSoc) { busy = false; return; }
                ask = now;
                try {
                    const v = await rd.read(HV_SOC);
                    if (typeof v === 'number' && isFinite(v)) { if (miss >= 3 || hvSoc === null) log.info('hybrid battery: ' + v.toFixed(1) + ' % from the battery unit (SME 0x07, DDBC)'); hvSoc = v; hvAt = Date.now(); miss = 0; }
                    else if (++miss === 3) log.info('hybrid battery: no answer from the battery unit, using the car\'s own signal');
                } catch (e) { miss++; } finally { busy = false; }
            }, 250);
        } catch (e) { log.info('hybrid battery read off: ' + (e && e.message || e)); }
        /* ---------- 0.7.5 / 0.11.5: the parking view, Tesla style ----------
         * 0.7.6 / 0.11.6: comes up when reverse is selected and stays (into D while manoeuvring) until the car passes 15 km/h
         * or P is selected. The sensors are read only while it shows. Setting "Parking view" (a part in the Configurator). */
        const PARK_OFF_KMH = 15;
        let parkOn = false;
        const parkState = () => {
            const d = car.data();
            if (settings.get('showParking') === false || d.demo) parkOn = false;
            else if (d.stage === 'R') parkOn = true;
            else if (d.stage === 'P' || (isN(d.speed) && d.speed > PARK_OFF_KMH)) parkOn = false;
            return parkOn;
        };
        const parkWanted = () => clientVisible() && parkState();
        const parkView = () => (park && parkState() ? { cm: park.values(), noData: !park.alive() } : null);

        /* ---------- torque and power: share of the dyno peaks, each held at its peak for HOLD_MS ---------- */
        const holds = { t: { v: null, at: 0 }, p: { v: null, at: 0 } }, drivePk = { nm: 0, kw: 0, nmRpm: null, kwRpm: null, idleAt: 0 };
        const hold = (h, cur, now) => { if (h.v === null || cur >= h.v || now - h.at > HOLD_MS) { h.v = cur; h.at = now; } return h.v; };
        const isN = (v) => typeof v === 'number' && isFinite(v);

        /** As the Warm-Up app: the oil decides. COLD under 60 C, WARMING from 60 C, WARM at 80 C once the gearbox oil (where the car tells it)
         *  is at 60 C too (oil warm, gearbox not: WARMING, the gearbox shown). Coolant is shown while under 80 C but doesn't decide.
         *  No oil temperature: the coolant decides the same way. (Before 0.6.6 any one cold reading made it COLD.) */
        // "ready in" (as the Warm-Up app works it out): each temperature's rise over the last 3 minutes (least squares), blended with a
        // typical rate (deg C / min) until 2 minutes are measured; oil and coolant only warm with the engine running
        const TYPICAL = { OIL: { drive: 4, idle: 1.5 }, COOLANT: { drive: 7, idle: 3 }, GEARBOX: { drive: 3, idle: 0.8 } };
        const warmHist = [];                                            // [ms, oil, coolant, gearbox] every 5 s
        const readyIn = (name, temp, target, d) => {
            if (temp >= target) return null;
            if ((name === 'OIL' || name === 'COOLANT') && !(isN(d.rpm) && d.rpm >= 300)) return { off: true };
            const idx = { OIL: 1, COOLANT: 2, GEARBOX: 3 }[name], last = warmHist.length ? warmHist[warmHist.length - 1][0] : 0;
            const pts = warmHist.filter((h) => isN(h[idx]) && last - h[0] < 180000);
            let rate = null, span = 0;
            if (pts.length >= 4) {
                const n = pts.length, mx = pts.reduce((a, q) => a + q[0], 0) / n, my = pts.reduce((a, q) => a + q[idx], 0) / n;
                let num = 0, den = 0; pts.forEach((q) => { num += (q[0] - mx) * (q[idx] - my); den += (q[0] - mx) * (q[0] - mx); });
                rate = den ? num / den * 60000 : null; span = pts[n - 1][0] - pts[0][0];
            }
            const typ = TYPICAL[name][isN(d.speed) && d.speed > 10 ? 'drive' : 'idle'], w = Math.max(0, Math.min(1, span / 120000));
            const r = isN(rate) ? w * rate + (1 - w) * typ : typ;
            if (w > 0.8 && r < 0.15) return { stalled: true };
            return { min: Math.max(1, Math.round((target - temp) / Math.max(0.15, r))) };
        };
        const warmState = (d) => {
            const g = !d.demo && gearbox ? gearbox.temp() : null, it = [], now = Date.now();
            if (!warmHist.length || now - warmHist[warmHist.length - 1][0] >= 5000) { warmHist.push([now, isN(d.oil) ? d.oil : null, isN(d.coolant) ? d.coolant : null, isN(g) ? g : null]); while (warmHist.length > 60) warmHist.shift(); }
            if (isN(d.oil)) it.push([d.oil, 80, 60, 'OIL']);
            if (isN(d.coolant)) it.push([d.coolant, 80, 60, 'COOLANT']);
            if (isN(g)) it.push([g, 60, 40, 'GEARBOX']);
            if (!it.length) return { state: '', late: [] };
            const lead = isN(d.oil) ? d.oil : isN(d.coolant) ? d.coolant : null, gbCold = isN(g) && g < 60;
            const state = lead === null ? (isN(g) ? (gbCold ? 'WARMING' : 'WARM') : '') : lead < 60 ? 'COLD' : lead < 80 || gbCold ? 'WARMING' : 'WARM';
            const late = state === 'WARM' ? [] : it.filter((x) => x[0] < x[1]).map((x) => ({ name: x[3], v: x[0], cold: state === 'COLD', ready: readyIn(x[3], x[0], x[1], d) }));
            return { state, late };
        };

        /** What the picture shows now (live values, or the demo drive's). */
        let avgSpeed = null, avgAt = 0, avgSecs = 0;
        // the car's own trip figures (Apple Maps / Waze on CarPlay, or BMW navigation): read-only, started 30 s after the gauges are up, and guarded
        let carEta = null;
        { const tE = setTimeout(() => { try { carEta = require('./route_eta').start(ctx, log); } catch (e) { carEta = null; log.info('car trip figures off: ' + (e && e.message || e)); } }, 30000); if (tE.unref) tE.unref(); }
        const route = { covered: 0, left: NaN, at: 0 };
        const ROUTE_FILE = require('path').join((ctx && ctx.dataDir) || '.', 'route.json');   // 0.7.29: the journey so far, kept over updates
        const frameData = () => {
            const d = car.data(), now = Date.now();
            const out = { gear: d.gear, stage: d.stage, rpm: d.rpm, program: live.program || 'D' };
            // the car keeps sending a small torque (12 Nm seen, engine off, parked) when the engine is stopped: no engine torque then
            const engTq = isN(d.torque) ? (isN(d.rpm) && d.rpm < 400 ? 0 : Math.max(0, d.torque)) : null;
            const engKw = engTq !== null && isN(d.rpm) ? engTq * d.rpm / 9549 : null;
            // the electric motor: the cluster's eDRIVE needle (its share of the motor's peak) x the motor's own peak torque and power, added to the engine's (an estimate)
            const elec = settings.get('showElectric') !== false && live.evAt && now - live.evAt < 30000 && isN(live.evDrive) && live.evDrive > 0 ? live.evDrive / 100 : 0;
            // 0.7.4 / 0.11.4: measured from the battery's own power when the battery unit answers (so ELECTRIC mode shows too), else the needle estimate
            const em = settings.get('showElectric') === false ? { kw: 0, nm: 0, src: null } : evp ? evp.motor(d, elec, { nm: EL_NM, kw: EL_KW }, now) : { kw: elec * EL_KW, nm: elec * EL_NM, src: elec ? 'needle' : null };
            const elOn = em.src !== null;
            // 0.7.35: the car's own figures are already engine + electric motor (16 Dec 2026, engine at 0 rpm on electric: sport display 7 % of
            // 960 = 67 Nm, torque signal 68 Nm), so nothing is added to them any more (adding the battery's motor estimate counted the motor
            // twice: peaks of 1015 Nm). First the sport display, then the car's torque signal as the total, the battery estimate only without both.
            const spOn = live.spAt && now - live.spAt < 3000;
            const spNm = spOn && isN(live.spT) ? live.spT / 100 * (live.spMaxT || SP_NM) : null, spKw = spOn && isN(live.spP) ? live.spP / 100 * (live.spMaxP || SP_KW) : null;
            const standing = (!isN(d.rpm) || d.rpm < 400) && (!isN(d.speed) || d.speed < 1);   // parked: the small torque the car keeps sending is no drive
            const sigTq = isN(d.torque) ? (standing ? 0 : Math.max(0, d.torque)) : null;
            const sigKw = sigTq !== null && isN(d.rpm) && d.rpm >= 400 ? sigTq * d.rpm / 9549 : null;
            let tq, kw;
            if (spNm !== null) tq = spNm; else if (sigTq !== null) tq = sigTq; else tq = elOn ? em.nm : null;
            if (spKw !== null) kw = spKw; else if (sigKw !== null) kw = sigKw; else kw = elOn ? em.kw : (engKw !== null ? engKw : null);
            out.tqFrom = spNm !== null ? 'sport display' : sigTq !== null ? 'torque signal' : elOn ? 'battery estimate' : 'none';
            live.tqFrom = out.tqFrom;
            out.torqueNm = tq; out.hp = kw !== null ? kw * 1.341 : null;
            out.torquePct = tq !== null ? tq / TQ_MAX * 100 : null;
            out.powerPct = kw !== null ? kw / PW_MAX * 100 : null;
            if (tq !== null) {                           // the highest of this drive; a drive ends after 10 min with the engine stopped
                if (isN(d.rpm) && d.rpm < 400) { if (!drivePk.idleAt) drivePk.idleAt = now; else if (now - drivePk.idleAt > 600000) { drivePk.nm = 0; drivePk.kw = 0; drivePk.nmRpm = null; drivePk.kwRpm = null; } } else drivePk.idleAt = 0;
                if (tq > drivePk.nm) { drivePk.nm = tq; drivePk.nmRpm = isN(d.rpm) ? d.rpm : null; }   // 0.7.66: and the revs it came at
                if (kw !== null && kw > drivePk.kw) { drivePk.kw = kw; drivePk.kwRpm = isN(d.rpm) ? d.rpm : null; }
            }
            out.driveNm = drivePk.nm; out.driveHp = drivePk.kw * 1.341; out.driveNmRpm = drivePk.nmRpm; out.driveHpRpm = drivePk.kwRpm;
            out.torqueMax = out.torquePct !== null ? hold(holds.t, out.torquePct, now) : null;
            out.powerMax = out.powerPct !== null ? hold(holds.p, out.powerPct, now) : null;
            // 0.7.7 / 0.11.7: the numbers follow the live torque and power, as the dial does (only the peak tick holds for 5 s)
            const soc = hvSoc !== null && now - hvAt < 20000 ? hvSoc : (live.battery !== undefined && now - (live.batteryAt || 0) < 60000 ? live.battery : null);
            out.soc = soc; out.kwh = soc !== null ? soc / 100 * usableKwh : null;
            if (live.evAt && now - live.evAt < 30000) { out.evDrive = live.evDrive; out.evRegen = live.evRegen; }
            {   // 0.7.4 / 0.11.4: the rev meter's electric mode (engine off): drive and recuperation as 0..1, the needle first, else the battery's kW
                const bk = evp ? evp.batteryKw(now) : null, needle = live.evAt && now - live.evAt < 30000;
                out.evDriveShare = needle ? live.evDrive / 100 : bk !== null ? Math.max(0, bk) / EL_KW : null;
                out.evRegenShare = needle ? live.evRegen / 100 : bk !== null ? Math.max(0, -bk) / EV_REGEN_KW : null;
            }
            out.volts12 = battery12 ? battery12.volts() : null;
            const ws = warmState(d);
            out.warm = ws.state; out.warmLate = ws.late;
            out.misfire = misfire ? misfire.alert(now) : null;
            { const ra = rear && !d.demo && settings.get('showRearSteer') !== false ? rear.angle() : null; out.rearDeg = ra && ra.valid === 1 ? ra.deg : null; }
            out.sportMode = live.sport === true;
            out.modeRaw = live.modeRaw === undefined ? null : live.modeRaw;
            out.trip = { cons1: trip.cons1 || null, cons2: trip.cons2 || null, speed1: trip.speed1 || null, time: trip.time || null, dist: isN(trip.dist) ? trip.dist : null,
                tank: isN(trip.tank) ? trip.tank : null, range: isN(trip.range) ? trip.range : null, coolant: isN(d.coolant) ? d.coolant : null, oil: isN(d.oil) ? d.oil : null, outside: isN(live.outside) ? live.outside : null };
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
                        eta.arrive = Clock.hhmm(t.getTime());
                    }
                    // the car gave no time: an estimate from the km left and the average speed (shown with a ~), after 2 minutes of driving
                    const kmNum = r.final > 0 ? r.final / 1000 : f.dtd > 0 ? f.dtd / 1000 : null;
                    if (eta.min === undefined && kmNum !== null && avgSpeed !== null && avgSecs >= 120) {
                        const secs = Math.round(kmNum / Math.max(20, avgSpeed) * 3600);
                        if (secs < 86400) {
                            eta.min = Math.round(secs / 60); eta.est = true;
                            const t = new Date(Date.now() + secs * 1000);
                            eta.arrive = Clock.hhmm(t.getTime());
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
            // the route so far (the ETA card's progress line), 0.6.8 / 0.10.7: the km driven since the route started (from the speed) against
            // the km driven plus the km still to go, so a detour only moves the bar a little and nothing restarts it. Kept in a hidden setting,
            // so a stop with the car off, an app restart or a gap in the guidance carries on. A new route: the km left jumps up by more than
            // 20 km and half again, or no guidance for 3 hours (0.7.1 / 0.11.1: stricter, see below).
            {
                const kmNow = out.eta && out.eta.km !== undefined ? Number(out.eta.km) : NaN;
                if (!route.loaded) {
                    route.loaded = true;
                    // 0.7.29: kept in route.json in the app's data folder (it survives an update, like the saved layouts); the hidden
                    // setting was put back to its default by every update, so the bar restarted at zero. The setting stays the fallback.
                    const ok = (r) => r && isFinite(r.covered) && isFinite(r.left) && isFinite(r.at);
                    let r = null;
                    try { r = JSON.parse(require('fs').readFileSync(ROUTE_FILE, 'utf8')); } catch (e) { r = null; }
                    const fromFile = ok(r);
                    if (!ok(r)) { try { r = JSON.parse(settings.get('routeState') || '{}'); } catch (e) { r = null; } }
                    if (ok(r)) Object.assign(route, r);
                    route.src = ok(r) ? (fromFile ? 'file' : 'setting') : 'nothing kept';
                    route.bootAt = now; route.why = 'not reset since the app started';
                }
                const dt = route.tick ? Math.min(2, (now - route.tick) / 1000) : 0;
                route.tick = now;
                if (isFinite(kmNow) && kmNow >= 0) {
                    // 0.7.1 / 0.11.1: a new trip started at 30 % (it carried the last trip's km): it now carries on only when the km left still match
                    // where it stopped. After a pause in the guidance of over a minute (car off, app restarted, trip ended): within 2 km or 10 %, else
                    // a new trip; while guided: the km left jumping up by over 5 km or 30 % is a new destination. Over 3 hours: always new.
                    const gap = !route.at || now - route.at > 60000;
                    const stale = !route.at || now - route.at > 3 * 3600000 || !isFinite(route.left);
                    // 0.7.3 / 0.11.3: short trips started in the middle: the margins were 2 km at least. Under 10 km left (where the car gives tenths)
                    // they are now 300 m to carry on and 600 m for a jump; and a trip that arrived (under 300 m left) is closed: the next route is new
                    const near = isFinite(route.left) && route.left < 10;
                    const same = isFinite(route.left) && Math.abs(kmNow - route.left) <= (near ? Math.max(0.3, route.left * 0.1) : Math.max(2, route.left * 0.1));
                    // 0.7.2 / 0.11.2: while guided, a jump of the km left up OR down by over 2 km or 20 % (driving only takes it down a little at a time)
                    // is another destination: the car names no destination, so a switch to a nearer or equally far one is seen this way
                    const jump = Math.abs(kmNow - route.left) > (near ? Math.max(0.6, route.left * 0.2) : Math.max(2, route.left * 0.2));
                    const newDest = isFinite(route.left) && (gap ? !same : jump) || (route.arrived && kmNow >= 0.3);
                    // 0.7.31: just after the app starts (an update, a restart) the km left can come first from another source (the guidance
                    // list) before the car's own trip figures (30 s later): for 45 s a mismatch only holds the bar where it was kept
                    if (newDest && !stale && gap && route.bootAt && now - route.bootAt < 45000 && route.covered > 0) {
                        const tot = route.covered + route.left;
                        if (tot > 0.2) out.eta.done = Math.max(0, Math.min(1, route.covered / tot));
                        route.held = (route.held || 0) + 1;
                        route.tick = now;
                    } else {
                    if (stale || newDest) {
                        route.why = (stale ? 'over 3 hours or nothing kept' : route.arrived && kmNow >= 0.3 ? 'arrived, a new route' : 'km left ' + route.left + ' -> ' + kmNow + (gap ? ' after a pause' : ' while guided'))
                            + ' at ' + Clock.hhmm(now) + ', ' + (Math.round(route.covered * 10) / 10) + ' km had been driven';
                        route.covered = 0; route.started = now; route.arrived = false;
                    }
                    if (kmNow < 0.3) route.arrived = true;
                    if (isN(d.speed) && d.speed > 1 && dt > 0) route.covered += d.speed * dt / 3600;
                    route.left = kmNow; route.at = now;
                    const total = route.covered + kmNow;
                    if (total > 0.2) out.eta.done = Math.max(0, Math.min(1, route.covered / total));
                    if (!route.savedAt || now - route.savedAt > 30000 || stale || newDest) {
                        route.savedAt = now;
                        const keep = JSON.stringify({ covered: Math.round(route.covered * 100) / 100, left: route.left, at: route.at, started: route.started || now, arrived: !!route.arrived });
                        try { const fs = require('fs'); fs.writeFileSync(ROUTE_FILE + '.tmp', keep); fs.renameSync(ROUTE_FILE + '.tmp', ROUTE_FILE); } catch (e) { /* the setting below still has it */ }
                        settings.set('routeState', keep);
                    }
                    }
                } else if (!route.arrived && isN(d.speed) && d.speed > 1 && dt > 0 && route.at && now - route.at < 3 * 3600000) {
                    route.covered += d.speed * dt / 3600;                 // driving on through a gap in the guidance still counts
                }
            }
            // every alert kind the car's guidance list carried since the app started (the Configurator shows them: is a speed camera ever in it?)
            try { if (directions) { route.kinds = route.kinds || new Set(); directions.kinds().forEach((k) => route.kinds.add(k)); } } catch (e) { /* none */ }
            // the traffic on the route for the journey line (0.6.9 / 0.10.8): each traffic alert the car lists ahead, placed by its distance
            // (the km driven plus its distance, over the whole route), its length when the item gives one; the items are logged once a minute
            try {
                const total = route.covered + route.left;
                if (out.eta && isN(out.eta.done) && directions && !d.demo && total > 0.2) {
                    const tr = directions.alerts().filter((x) => x.kind === 'traffic' && x.m !== null && x.m >= 0).slice(0, 8);
                    if (tr.length) {
                        out.eta.traffic = tr.map((x) => ({ at: (route.covered + x.m / 1000) / total, len: x.len ? x.len / 1000 / total : 0, jam: x.jam !== undefined ? x.jam : x.raw === 'trafficEvent' }));
                        route.seen = { at: Date.now(), items: tr.slice(0, 3).map((x) => ({ raw: x.raw, m: x.m, len: x.len, jam: x.jam, body: x.body || '' })) };   // for the Configurator's traffic box
                        if (!route.trafficLog || now - route.trafficLog > 60000) {
                            route.trafficLog = now;
                            log.info('traffic on route: ' + tr.map((x) => x.raw + ' at ' + x.m + ' m' + (x.len ? ' len ' + x.len : '') + (x.jam !== undefined ? ' jam ' + x.jam : '') + ' ' + (x.body || '')).join(' | '));
                        }
                    }
                }
            } catch (e) { /* no traffic on the line */ }
            // alerts the car lists ahead: speed camera, speed limit, traffic (what the phone's maps send, if anything)
            out.alerts = [];
            try {
                const al = directions && !d.demo ? directions.alerts() : [];
                const want = { camera: settings.get('showCameras') !== false, limit: settings.get('showLimits') !== false, traffic: settings.get('showTraffic') !== false, hazard: settings.get('showTraffic') !== false };
                al.forEach((x) => { if (want[x.kind]) out.alerts.push(x); });
                // 0.7.14 / 0.11.14: a traffic light ahead, from the GPS and OpenStreetMap (no navigation needed); shown in the same alert box
                // 0.7.26: the camera's colour for that light (red / amber / green), or the camera's light alone when the map knows none;
                // GO when a red light turned green while the car stands; a gong for GO and for a new speed camera (settings)
                camL.speed(d.speed, d.stage === 'D');
                try { camL.turn(indNow.direction(Date.now())); } catch (e) { /* the red / green choice stays as it was */ }   // 0.7.58: the indicator picks the arrow light at a combi signal
                const camNow = !d.demo && settings.get('showLightColour') !== false ? camL.now() : null;
                if (settings.get('showLights') !== false && !d.demo) {
                    const lt = lights.update(pos.fix(), Date.now()), nowT = Date.now();
                    camL.map(lt && lt.m !== null ? lt.m : null);   // 0.7.46: for the approach log
                    const still = isN(d.speed) && d.speed < 3, spd = isN(d.speed) ? d.speed : 0;
                    // 0.7.38: the light copies what the front camera sees, at any distance: green, amber, red, as a compact light with no metres. Until the camera reads the colour the map's light shows with its metres
                    // (its point is the middle of the junction, 20 to 30 m beyond the stop line). Standing at a light (below 3 km/h) the colour
                    // stays on with no metres; with no map light the camera's light shows alone up to 80 km/h (above that its lane signals
                    // looked like traffic lights on the motorway)
                    const cn = camNow ? camNow.col : null;
                    // 0.7.60: once the camera has shown a colour for a mapped light, that light's metres never come back (after the stop line the camera loses the light, the map's
                    // point is still 20 to 30 m ahead, and it showed "20 m" again after crossing); forgotten 30 s after the camera last saw it
                    if (cn && lt && lt.i !== undefined && lt.m !== null) { camSeenIdx = lt.i; camSeenAt = nowT; } else if (camSeenIdx !== null && nowT - camSeenAt > 30000) camSeenIdx = null;
                    if (cn && cn !== camPrevCol) {
                        // 0.7.62: the STOP warning (sign and double gong) is removed completely (asked for: it was not reliable)
                        if ((camPrevCol === 'red' || camPrevCol === 'amber') && cn === 'green') flashUntil = nowT + 4000;     // the switch to green blinks
                    }
                    if (cn) { camPrevCol = cn; camPrevAt = nowT; } else if (nowT - camPrevAt > 15000) camPrevCol = null;
                    if (still && cn) { standCol = cn; standAt = nowT; }
                    let la = null;
                    if (still && standCol && nowT - standAt < 4000) { la = { kind: 'light', raw: 'trafficLight', m: null, limit: null, colour: standCol }; litNearAt = nowT; }   // a long red keeps GO armed
                    else {
                        if (!still) standCol = null;
                        if (lt && lt.m !== null && !cn && lt.i !== camSeenIdx) { la = lt; if (lt.m <= LIGHT_COLOUR_M) litNearAt = nowT; }              // the map's light with its metres until the camera reads the colour
                        else if (cn && (spd <= 80 || (lt && lt.m !== null))) { la = { kind: 'light', raw: 'trafficLight', m: null, limit: null, colour: cn }; litNearAt = nowT; }
                    }
                    if (la) {
                        if (nowT < stopUntil && la.colour !== 'green' && !still) la.stop = true;   // no STOP once the car stands
                        if (nowT < flashUntil && la.colour === 'green') la.flash = true;
                        out.alerts.push(la);
                    }
                }
                const goNow = !d.demo && settings.get('showGo') !== false && camL.go() && Date.now() - litNearAt < 30000;   // 0.7.30: only at a light the map knows
                if (goNow) out.alerts.unshift({ kind: 'go', raw: 'trafficLightGreen', m: null, limit: null });
                if (goNow && !goWas) {                                       // 0.7.39: every GO is logged with what the gong player answered
                    goShownN++;
                    if (gong && settings.get('chimeGo') !== false) Promise.resolve(gong.play('GO')).then((ok) => log.info('GO ' + goShownN + ': gong ' + (ok ? 'played' : 'NOT played (' + gong.info() + ')')));
                    else log.info('GO ' + goShownN + ': ' + (gong ? 'gong switched off in the settings' : 'no gong player'));
                }
                goWas = !!goNow;
                out.tca = settings.get('showTca') !== false && !d.demo ? cams.update(pos.fix(), Date.now()) : null;   // 0.7.16 / 0.11.16: the TCA element
                if (out.tca && !tcaWas) {                                   // 0.7.31: counted and logged, so the Diagnostic page shows whether the gong was asked
                    tcaN++; tcaLast = Clock.hhmm(Date.now()) + ' ' + out.tca.m + ' m' + (out.tca.limit ? ' (' + out.tca.limit + ')' : '');
                    const want = settings.get('chimeTca');
                    log.info('speed camera ahead ' + tcaLast + ', gong setting ' + want + (gong ? '' : ', no gong player'));
                    if (gong && want !== false && want !== 'false') gong.play('speed camera');
                }
                tcaWas = !!out.tca;
            } catch (e) { out.alerts = []; }
            // an average-speed zone ahead or under the car (the GPS position against OpenStreetMap's zones)
            out.zone = null;
            try {
                if (settings.get('showAvgZone') !== false && !d.demo) {
                    out.zone = zones.update(pos.fix(), Date.now());
                    // 0.7.44: the average is updated every 5 s so it stands still between (km left, state and limit stay live)
                    const zn = out.zone, now = Date.now();
                    if (zn && zn.state === 'in') {
                        const H = (live.zoneHold = live.zoneHold || {});
                        if (H.n !== zn.name || H.state !== zn.state || now - H.at >= 5000 || now < H.at) { H.n = zn.name; H.state = zn.state; H.at = now; H.avg = zn.avg; }
                        out.zone = Object.assign({}, zn, { avg: H.avg });
                    } else live.zoneHold = null;
                }
            } catch (e) { out.zone = null; }
            const engineOn = isN(d.rpm) && d.rpm >= 400, elecOn = isN(out.evDrive) && out.evDrive > 3;
            // what drives the car: with the engine off the car runs electric, also standing still (the HUD only shows while the car is on);
            // before 0.6.3 a car standing in electric mode showed nothing (neither motor was pulling)
            out.src = engineOn ? (elecOn ? 'HYBRID' : 'ENGINE') : (isN(d.rpm) || elecOn || isN(d.speed) ? 'ELECTRIC' : '');
            // the mode each part can be shown in (Configurator: SPORT / ELECTRIC / OTHER)
            out.mode = out.sportMode ? 'sport' : live.elec === true ? 'ev' : 'other';      // the driving-mode button: SPORT, ELECTRIC, the rest (HYBRID, ADAPTIVE ...)
            if (d.demo) {                                // the demo drive: steady made-up extras
                const ph = (now % 8000) / 8000;
                out.soc = 64; out.kwh = 64 / 100 * usableKwh; out.volts12 = 14.1; out.warm = 'WARM'; out.warmLate = []; out.program = 'S';
                out.evDrive = ph < 0.5 ? Math.round(ph * 160) : 0; out.evRegen = ph >= 0.5 && ph < 0.75 ? Math.round((ph - 0.5) * 240) : 0;
            }
            out.park = parkView();
            out.bs = bs ? Object.assign(bs.state(), { showL: settings.get('showBsLeft') !== false, showR: settings.get('showBsRight') !== false }) : null;
            return out;
        };
        /* the layout editor's result: each part's move and zoom (see hud-draw.js partBoxes), kept in the hidden setting "layout" */
        // one layout per look: the setting holds { max1: {...}, max2: {...}, max3: {...} } (a flat one from 0.5.0 is Max 1's)
        let layout = {}, layouts = {};
        const lookNow = () => (navLook = Draw.lookOf({ look: settings.get('look') }));
        const loadLayout = () => {
            try {
                const v = JSON.parse(settings.get('layout') || '{}');
                layouts = v && typeof v === 'object' ? v : {};
                if (!Draw.LOOKS.some((k) => layouts[k] && typeof layouts[k] === 'object')) layouts = Object.keys(layouts).length ? { max1: layouts } : {};
            } catch (e) { layouts = {}; }
            const k = lookNow();
            layout = layouts[k] && typeof layouts[k] === 'object' ? layouts[k] : (layouts[k] = {});
            Object.keys(layout).forEach((id) => { const L = layout[id]; if (L && L.sport) { L.modes = ['ev', 'other']; delete L.sport; } });
        };
        loadLayout();
        // 0.7.2: the warm-up list moved inside the picture; a move or zoom saved for it before could keep it outside, so it is dropped once
        if (settings.get('warmMoved') !== 'yes') {
            // only the warm-up element's move and zoom: its colour and driving modes stay, and every other part keeps its place
            const reset = (L) => { if (L && typeof L === 'object') { delete L.dx; delete L.dy; delete L.k; } };
            try { Object.keys(layouts).forEach((k) => { if (layouts[k]) reset(layouts[k].warmTemps); }); settings.set('layout', JSON.stringify(layouts)); } catch (e) { /* kept */ }
            // the same in the saved layouts (SAVE 1-3), so loading one does not put it back outside the picture
            try {
                const sv = JSON.parse(settings.get('saved') || '{}');
                Object.keys(sv || {}).forEach((k) => Object.keys(sv[k] || {}).forEach((n) => { const sl = sv[k][n]; if (sl && sl.lay) reset(sl.lay.warmTemps); }));
                settings.set('saved', JSON.stringify(sv));
            } catch (e) { /* kept */ }
            settings.set('warmMoved', 'yes');
        }
        // 0.7.14 / 0.11.14: the alert box's place moved from the bottom right to the top row; a box the driver had moved keeps its place
        if (settings.get('alertsTop') !== 'yes') {
            const OLD = { x: 350, y: 232 };
            const fix = (L, k) => { try { if (!L || !(L.dx || L.dy)) return; const nb = Draw.baseBox('alerts', { look: k }); L.dx = (L.dx || 0) - (nb.x - OLD.x); L.dy = (L.dy || 0) - (nb.y - OLD.y); } catch (e) { /* kept */ } };
            try { Object.keys(layouts).forEach((k) => fix(layouts[k] && layouts[k].alerts, k)); settings.set('layout', JSON.stringify(layouts)); } catch (e) { /* kept */ }
            try {
                const sv = JSON.parse(settings.get('saved') || '{}');
                Object.keys(sv || {}).forEach((k) => Object.keys(sv[k] || {}).forEach((n) => { const sl = sv[k][n]; if (sl && sl.lay) fix(sl.lay.alerts, k); }));
                settings.set('saved', JSON.stringify(sv));
            } catch (e) { /* kept */ }
            settings.set('alertsTop', 'yes');
        }
        const saveLayout = () => {
            Object.keys(layout).forEach((id) => { const L = layout[id]; if (!L || (!L.dx && !L.dy && !L.col && !L.modes && (!L.k || L.k === 1))) delete layout[id]; });
            layouts[lookNow()] = layout;
            settings.set('layout', JSON.stringify(layouts));
        };
        const on = (k) => settings.get(k) !== false;
        let drawOpts = () => ({
            redline: num('redline', 6500), theme: settings.get('theme') || 'classic', look: lookNow(),
            dialScale: (Number(settings.get('dialSize')) || 100) / 100, layout,
            show: { eta: on('showEta'), avgZone: on('showAvgZone'), rpm: on('showRpm'), gear: on('showGear'), torque: on('showTorque'), power: on('showPower'), max: on('showMax'), warmGbx: on('showWarmGbx'), warmOil: on('showWarmOil'), warmClt: on('showWarmClt'), misfire: on('showMisfire'), slip: on('showSlip'), rear: on('showRearSteer'), mstripes: on('showMStripes'), delay: on('showDelay'),
                
                strip: settings.get('showStrip') !== false, source: settings.get('showSource') !== false, warm: settings.get('showWarm') !== false,
                battery: settings.get('showBattery') !== false, volts: settings.get('showVolts') !== false },
        });
        const drawOpts0 = drawOpts;
        drawOpts = () => { const o = drawOpts0(); Object.keys(EXTRA_SETTINGS).forEach((id) => { o.show[id] = settings.get(EXTRA_SETTINGS[id][0]) === true; }); return o; };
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

        /** where the parking view sits: its box in the picture, moved and zoomed in the Configurator */
        const parkAt = (o) => { const b = Draw.baseBox('parking', o), L = (o.layout && o.layout.parking) || {}; return { cx: b.ax + (L.dx || 0), cy: b.ay + (L.dy || 0), s: L.k || 1 }; };
        const bsKey = (b) => (b ? (Bs.lit(b.left, b.lsince, Date.now()) ? 'L' : '') + (Bs.lit(b.right, b.rsince, Date.now()) ? 'R' : '') : '');
        const keyOf = (f, o) => [f.tca ? f.tca.m + '/' + f.tca.limit : '', bsKey(f.bs), JSON.stringify((o.layout && o.layout.parking) || {}), Park.parkKey(f.park), f.mode, f.trip && isN(f.trip.outside) ? f.trip.outside : '-', Math.round((f.evDriveShare || 0) * 100), Math.round((f.evRegenShare || 0) * 100), f.eta && f.eta.done !== undefined ? Math.round(f.eta.done * 200) : -1, f.eta && f.eta.traffic ? f.eta.traffic.map((x) => Math.round(x.at * 200) + (x.jam ? 'j' : 's')).join(',') : '', Math.round(f.rpm / 50), f.program, f.src, Math.round(f.driveNm), Math.round(f.driveHp), Math.round((f.driveNmRpm || 0) / 50), Math.round((f.driveHpRpm || 0) / 50), f.gear, f.stage, Math.round(f.torqueNm / 10), Math.round(f.torqueMax), Math.round(f.powerPct), Math.round(f.powerMax), Math.round(f.hp / 5),
            f.evDrive, f.evRegen, f.eta ? [f.eta.arrive, f.eta.min, f.eta.km, f.eta.est].join('/') : '', f.warm, (f.warmLate || []).map((x) => x.name + Math.round(x.v) + (x.ready ? (x.ready.min || (x.ready.off ? 'o' : 's')) : '')).join(','), Math.round(f.soc), f.volts12 === null ? '-' : f.volts12.toFixed(1), o.redline, o.theme, JSON.stringify(o.show), f.misfire ? f.misfire.cyl : '', f.rearDeg === null || f.rearDeg === undefined ? '' : Math.round(f.rearDeg * 10), f.slip ? f.slip.title + f.slip.sub + JSON.stringify(f.slip.wheels) + Math.ceil((f.slip.until - Date.now()) / 1000) : '', (f.alerts || []).map((x) => x.kind + (x.m === null ? '' : Math.round(x.m / 50)) + (x.limit || '')).join(','), o.look, JSON.stringify(f.trip || {}), f.eta ? f.eta.delay || '' : '', f.zone ? [f.zone.state, f.zone.limit, Math.round(f.zone.avg || 0), Math.round(f.zone.maxRest || 0), f.zone.kmLeft ? f.zone.kmLeft.toFixed(1) : '', Math.round((f.zone.m || 0) / 10)].join('/') : '', (f.alerts || []).length > 1 ? Math.floor(Date.now() / 3000) : '', o.show.source, o.show.strip, o.show.warm, o.show.battery, o.show.volts, JSON.stringify(layout)].join('|');
        function tick() {
            try {
                if (!cr || !layer || shown !== 'hud') return;
                if (paused()) { first = true; lastKey = ''; return; }
                if (navLayer && directions) {                             // the next turn, redrawn only when it changed
                    const v = directions.view(navMode()), m = v && v.show, op = { color: [255, 255, 255, 255], align: 'right' };
                    const nm = layout.nav && layout.nav.modes, off = nm && nm.indexOf(frameData().mode) < 0, mm = off ? null : m;
                    const nk = (mm ? NavPic.richKey(mm, op) : '') + '|' + navK();
                    if (nk !== navLast) { navLast = nk; paintNav(mm, op); cr.pixels(navLayer, null, asBuffer(navBig.d)); }
                }
                if (navLayer) { const ls = JSON.stringify(layout.nav || {}); if (ls !== navLayoutKey) { navLayoutKey = ls; cr.set(navLayer, navPlace()); } }
                const f = frameData(), o = drawOpts(), key = keyOf(f, o);
                if (!first && key === lastKey) return;                  // the same inputs draw the same frame
                lastKey = key;
                cv.clear(TRANSPARENT);
                Draw.drawHud(cv, f, o);
                if (f.park) { const pa = parkAt(o); Park.clearUnder(cv, Draw.partBoxes(o).filter((b) => !o.show || o.show[b.id] !== false), pa); Park.drawParking(cv, f.park, pa); }
                if (cr.pixels(layer, null, asBuffer(cv.d))) {
                    first = false;
                    // 0.7.22 / 0.11.22: count the blinking frames really sent to the HUD (Diagnostic page)
                    if (bs && f.bs && (f.bs.left === 2 || f.bs.right === 2)) bs.drew(/[LR]/.test(bsKey(f.bs)));
                }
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
            if (key === 'layout' || key === 'look') { loadLayout(); navLast = ''; navLayoutKey = ''; }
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
        /** 0.7.9 / 0.11.9: everything for the Diagnostic page, as [heading, text] rows, then the last log lines */
        const diagLines = () => {
            const rows = [], add = (h, t, col) => { try { { const tx = typeof t === 'function' ? String(t()) : String(t); if (tx !== '__skip__') rows.push([h, tx, typeof col === 'function' ? col() : col]); } } catch (e) { rows.push([h, 'error: ' + (e && e.message || e)]); } };
            const fd = frameData(), d = car.data();
            add('HUD', status() + '   ·   look ' + (settings.get('look') || '-') + '   ·   ' + (d.demo ? 'demo data' : 'live car data'));
            add('DRIVING MODE', 'the car sends: ' + (fd.modeRaw === null ? 'not reported' : JSON.stringify(fd.modeRaw)) + '  ->  ' + ({ sport: 'SPORT', ev: 'ELECTRIC', other: 'OTHER' })[fd.mode]);
            add('PARKING', () => (park ? park.info() : 'link off') + (parkOn ? '   ·   view showing' : '   ·   view off (select reverse)'));
            add('OUTSIDE', isN(live.outside) ? live.outside.toFixed(1) + ' C (' + Math.round((Date.now() - live.outsideAt) / 1000) + ' s old)' : 'nothing received');
            if (rear && settings.get('showRearSteer') !== false) add('REAR STEERING', rear.info());
            add('GPS', () => hudOut.gpsInfo());
            add('MAP DATA', () => (mapRefresh ? mapRefresh.line() : 'traffic lights ' + lights.count() + '  ·  speed cameras ' + cams.count() + '  ·  built into the app'));
            add('MAP REFRESH', () => (mapRefresh ? mapRefresh.status() + '   ·   over the hotspot, weekly (tap REFRESH MAP DATA to do it now)' : 'off'), () => (mapRefresh ? ({ ok: '#3DFF93', failed: '#FF5A4E', busy: '#FFD12E' })[mapRefresh.result()] : null));
            add('DOWNLOAD', () => { const pg = mapRefresh && mapRefresh.progress && mapRefresh.progress(); return pg ? pg.steps.map((x) => ({ done: '\u2713 ', failed: 'x ', active: '> ', wait: '- ' })[x.state] + x.label + (x.note ? ' ' + x.note : '') + (x.size ? ' (' + x.size + ')' : '')).join('   ·   ') : '__skip__'; });
            add('ROUTE KEPT', () => 'kept from: ' + (route.src || 'not loaded yet') + '  ·  driven ' + (Math.round((route.covered || 0) * 10) / 10) + ' km, left ' + (isFinite(route.left) ? route.left : '-') + ' km'
                + (route.held ? '  ·  held ' + route.held + 'x after the start' : '') + '  ·  last reset: ' + (route.why || '-'));   // 0.7.31
            // 0.7.37: the camera line keeps the camera's and the speed cameras' counts; the gong only appears here when it failed (it works)
            add('LIGHT CAMERA', () => camL.info() + '   ·   GO shown ' + goShownN + 'x   ·   speed cameras shown ' + tcaN + 'x, last ' + tcaLast);
            add('CAMERA CODES', () => camL.history());
            add('LAST TAP', () => lastDiagTap + '  ·  MARK AMBER taps ' + amberTaps);   // 0.7.62: shows whether the tap reached the app
            add('AMBER MARKS', () => camL.marksText());   // 0.7.61: the MARK AMBER button's snapshots
            add('CAMERA ODD', () => camL.oddCodes());   // 0.7.61: every code but 0 / 2 / 15 (or with status / arrow set): where an amber would show up
            add('CAMERA RAW', () => camL.sample());
            for (let ai = 0; ai < 2; ai++) add(ai ? '' : 'APPROACHES', () => { const a = camL.approaches(), k = a.length - 1 - ai; return k >= 0 ? a[k] : '__skip__'; });   // 0.7.46: newest first
            for (let li = 0; li < 2; li++) add('INDICATOR ' + (li + 1), () => (li ? 'flash-start signal: ' : 'direction: ') + lightInfo(LIGHT_SIGS[li]));   // 0.7.56
            add('GONG', () => (gong && /fail|not available/i.test(gong.info()) ? gong.info() : '__skip__'), () => '#FF5A4E');   // 0.7.55: only shown when it failed, to make room
            const ts = route.seen;
            if (ts && ts.items && ts.items.length) ts.items.slice(0, 2).forEach((x, i) => add(i ? '' : 'TRAFFIC ' + Math.round((Date.now() - ts.at) / 60000) + ' min ago', x.raw + '  ' + x.m + ' m ahead' + (x.len ? '  length ' + x.len + ' m' : '') + (x.jam !== undefined ? '  jam ' + x.jam : '') + (x.body ? '  ' + String(x.body).slice(0, 140) : '')));
            return { rows, log: logBuf.slice() };
        };
        const diag = () => ({ rpmLine: rpmInfo(), wheels: slip ? slip.info() : 'wheel speeds: off', route: routeLine(), car: carEta ? carEta.info() : 'car trip figures: not started yet (30 s after start)', rear: rear && settings.get('showRearSteer') !== false ? rear.info() : '', alerts: alertInfo() });
        const hudOut = { camView: () => camL.view(), diagTouch, amberState: () => ({ btn: AMBER_BTN, at: amberTapAt, taps: amberTaps }), mapRefresh: () => mapRefresh, gong: () => gong, mode, status, frameData, drawOpts: () => drawOpts(), extraSettings: EXTRA_SETTINGS, car, diag, diagLines, trafficSeen: () => route.seen || null, parkInfo: () => (Math.floor(Date.now() / 4000) % 2 ? listenInfo() : (park ? park.info() : 'parking sensors: link off')).slice(0, 135),   // the two lines take turns, 4 s each
            evInfo: () => { try { const d = car.data(); const sp = live.spAt && Date.now() - live.spAt < 3000 ? 'sport display ' + (isN(live.spT) ? live.spT : '--') + '% torque / ' + (isN(live.spP) ? live.spP : '--') + '% power of ' + (live.spMaxT || '?') + ' Nm / ' + (live.spMaxP || '?') + ' kW' : 'sport display: nothing'; return 'dials from: ' + (live.tqFrom || '-') + ' · ' + sp + ' · ' + (evp ? evp.info(d, live.evAt && Date.now() - live.evAt < 30000 ? live.evDrive : null, d.torque) : 'battery unit link off'); } catch (e) { return ''; } }, gpsInfo: () => pos.info() + '  ·  average-speed zones loaded: ' + zones.count() + ' · traffic lights loaded: ' + lights.count() + ' · speed cameras: ' + cams.count() + ' (data: OpenStreetMap contributors, ODbL)' + (zones.current() ? '  ·  in: ' + zones.current() : ''), kindsSeen: () => (route.kinds ? Array.from(route.kinds) : []), layout: () => layout, setLayout: (l) => { layout = l; }, saveLayout };
        return hudOut;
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
        const { mode, status, frameData, drawOpts, car, diag, trafficSeen, kindsSeen, gpsInfo, evInfo, parkInfo, diagLines } = hud;
        ctx.onTab && ctx.onTab(() => {});
        ui.onClick('BTN_ACTION', () => { settings.set('hud', MODES[(MODES.indexOf(mode()) + 1) % MODES.length]); label(); });
        const label = () => ui.text('BTN_ACTION', 'HUD: ' + (mode() === 'on' ? 'On' : mode() === 'test' ? 'Test' : 'Off'));
        label();
        /* ---------- the Configurator, on the app screen ----------
         * Left 60 %: the HUD's outline in its real 2:1 shape with its zones (status, gauges, navigation, alerts) and BMW's own speed and
         * signs greyed out; tap or long press a part to select it, drag it, and under it SAVE / LOAD 1 2 3. Right 40 %: every component
         * by function (tabs), each with an ON / OFF switch, and for the selected one ZOOM, RESET and its colour.
         * (The car's touch gives one finger: no pinch.) Everything is kept as it is changed, on the car. */
        const CW = 1600, CH = 520;                                              // the HMI shows the app's page at 1600 x 520
        // the HMI shows the page from y 38 down (its title strip covers the top) and trims the sides a little: everything sits in x 30..1580, y 44..512
        // left 65 %: the HUD picture (868 x 434, 2:1) with a column of GLASS / MAX / SAVE / LOAD beside it; right 35 %: the pickers
        const PV = { x: 40, y: 72, k: 868 / IW };
        const E = { sel: null, tab: 0, top: 0, glass: false, grid: false, resetAt: 0, diag: false };
        const SAMPLE_ALERTS = [{ kind: 'camera', raw: 'speedCamera', m: 300, limit: null }];
        const SAMPLE_ZONE = { state: 'in', limit: 100, avg: 97, maxRest: 104, kmLeft: 3.2 };
        const SAMPLE = { rpm: 2350, gear: 3, stage: 'D', program: 'S', torquePct: 62, torqueMax: 80, torqueNm: 310, driveNm: 400, driveNmRpm: 3100, powerPct: 40, powerMax: 55, hp: 140, driveHp: 190, driveHpRpm: 4800,
            src: 'HYBRID', warm: 'WARMING', warmLate: [{ name: 'OIL', v: 63, cold: false, ready: { min: 7 } }, { name: 'COOLANT', v: 74, cold: false, ready: { min: 2 } }, { name: 'GEARBOX', v: 41, cold: false, ready: { min: 11 } }], soc: 64, kwh: 13.4, volts12: 14.1, rearDeg: -1.8, evRegen: 0, evDrive: 50, eta: { arrive: '23:35', min: 74, km: 120, done: 0.42 } };
        const SAMPLE_TRIP = { cons1: { v: 7.4, u: 'l/100km' }, cons2: { v: 8.1, u: 'l/100km' }, speed1: { v: 46, u: 'km/h' }, time: '1:14', dist: 52, tank: 38, range: 520, coolant: 90, oil: 96, outside: 7.5 };
        const SAMPLE_NAV = { kind: 'turn', dir: 'RIGHT', dist: '350', unit: 'm', road: 'Burgemeester Reigerstraat', then: { kind: 'turn', dir: 'LEFT', gap: 120 },
            lanes: { lanes: [['STRAIGHT_ON', false], ['STRAIGHT_ON', false], ['RIGHT', true], ['RIGHT', true]].map((q) => ({ follow: q[0], follows: [q[0]], others: [], hi: q[1], info: 'NONE' })), rec: 1, markers: ['SOLID', 'DASHED', 'DASHED', 'DASHED', 'SOLID'] } };
        const COLOURS = [['AUTO', null], ['', '#FFFFFF'], ['', '#4DB9FF'], ['', '#8FF0FF'], ['', '#3DFF93'], ['', '#FFD12E'], ['', '#FF8A2E'], ['', '#FF2D3C'], ['', '#FF7ACB']];
        /* what the ON / OFF switch changes: the part's own setting(s), the same ones as in Settings */
        const PART_SETTING = Object.assign({ tca: ['showTca'], bsLeft: ['showBsLeft'], bsRight: ['showBsRight'], parking: ['showParking'], strip: ['showStrip'], warm: ['showWarm'], battery: ['showBattery'], volts: ['showVolts'], eta: ['showEta'], rev: ['showRpm'], torque: ['showTorque'], power: ['showPower'],
            gear: ['showGear'], mstripes: ['showMStripes'], source: ['showSource'], warmGbx: ['showWarmGbx'], warmOil: ['showWarmOil'], warmClt: ['showWarmClt'], rear: ['showRearSteer'], alerts: ['showCameras', 'showLimits', 'showTraffic'], avgZone: ['showAvgZone'] }, hud.extraSettings);
        const partOn = (id) => (id === 'nav' ? settings.get('navDirections') !== 'off' : (PART_SETTING[id] || []).some((k) => (hud.extraSettings[id] ? settings.get(k) === true : settings.get(k) !== false)));
        const setPart = (id, on) => {
            if (id === 'nav') { settings.set('navDirections', on ? 'route' : 'off'); return; }
            (PART_SETTING[id] || []).forEach((k) => settings.set(k, on));
            // the M rev counter, the RPM + torque arc and the bars take the rev line's place: switching one on switches the rev line off
            // a part that takes another's place switches that one off: the M rev counter / the bars -> the rev line, torque / power text -> its dial
            const REPLACES = { rpmL: 'rev', mBar: 'rev', torqueText: 'torque', powerText: 'power' }, r = REPLACES[id];
            if (on && r && partOn(r)) { (PART_SETTING[r] || []).forEach((k) => settings.set(k, false)); say(Draw.PART_NAMES[id] + ' replaces ' + Draw.PART_NAMES[r] + ': switched that off'); }
        };
        /* saved layouts: three slots per look, each keeps the parts' places, zoom, colours and which parts are on (hidden setting "saved") */
        // the modes a part is shown in: all three unless the layout lists some
        const MODES = [['sport', 'SPORT'], ['ev', 'ELECTRIC'], ['other', 'OTHER']];
        const modesOf = (id) => { const L = hud.layout()[id]; return L && Array.isArray(L.modes) ? L.modes : MODES.map((m) => m[0]); };
        const modesText = (id) => { const m = modesOf(id); return m.length === 3 ? 'every mode' : MODES.filter((q) => m.indexOf(q[0]) >= 0).map((q) => q[1].charAt(0) + q[1].slice(1).toLowerCase()).join(' + ') + ' only'; };
        const SLOTS = [1, 2, 3];
        const lookKey = () => Draw.lookOf({ look: settings.get('look') });
        const readSaved = () => { try { const v = JSON.parse(settings.get('saved') || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } };
        const slotOf = (n) => (readSaved()[lookKey()] || {})[n];
        const flagKeys = () => { const m = {}; Object.keys(PART_SETTING).forEach((id) => PART_SETTING[id].forEach((k) => { m[k] = 1; })); m.navDirections = 1; return Object.keys(m); };
        let note = '', noteAt = 0;
        const say = (t) => { note = t; noteAt = Date.now(); };
        const saveSlot = (n) => {
            const all = readSaved(), k = lookKey(), flags = {};
            flagKeys().concat(['theme', 'dialSize', 'hudZoom', 'hudMoveX', 'hudMoveY']).forEach((f) => { const v = settings.get(f); if (v !== undefined) flags[f] = v; });
            const hm = Clock.hhmm(Date.now());
            all[k] = all[k] || {}; all[k][n] = { lay: JSON.parse(JSON.stringify(hud.layout())), flags, at: hm };
            settings.set('saved', JSON.stringify(all)); say('Saved as layout ' + n + ' (' + hm + ')');
        };
        const loadSlot = (n) => {
            const sl = slotOf(n);
            if (!sl) { say('Layout ' + n + ' is empty: save one first'); return; }
            hud.setLayout(JSON.parse(JSON.stringify(sl.lay || {})));
            Object.keys(sl.flags || {}).forEach((f) => { if (settings.get(f) !== undefined && settings.get(f) !== sl.flags[f]) settings.set(f, sl.flags[f]); });
            E.sel = null; hud.saveLayout(); if (ctx.log) ctx.log.info('configurator: loaded slot ' + n + ' ' + JSON.stringify(sl).slice(0, 300)); say('Loaded layout ' + n + (sl.at ? ' (saved ' + sl.at + ')' : ''));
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
        /* ---- the buttons: rebuilt each frame (what is on screen depends on the look, the tab and the selection) ---- */
        const tabParts = () => Draw.groups(drawOpts());                          // [[name, [ids]]]
        // the list: 52 px rows (car touch targets), five at a time, swiped up / down when a group has more
        const ROW_Y = 94, ROW_H = 42, ROW_P = 47, ROWS = 4;
        const listIds = () => (tabParts()[E.tab] || [0, []])[1];
        const clampTop = () => { E.top = Math.max(0, Math.min(E.top, listIds().length - ROWS)); };
        const UI = () => {
            const b = [], g = tabParts(), CX = 920, CW2 = 116, RX = 1052;
            // 0.7.57: GRID joins GLASS (a faint alignment grid over the picture), so the column is a little tighter: every button still 34 px or more
            b.push({ id: 'glass', label: E.glass ? 'GLASS ON' : 'GLASS', x: CX, y: 72, w: CW2, h: 36, kind: 'look', on: E.glass });
            b.push({ id: 'grid', label: E.grid ? 'GRID ON' : 'GRID', x: CX, y: 112, w: CW2, h: 36, kind: 'look', on: E.grid });
            if (Draw.LOOKS.length > 1) Draw.LOOKS.forEach((k, i) => b.push({ id: 'look:' + k, label: 'MAX ' + (i + 1), x: CX, y: 154 + i * 40, w: CW2, h: 36, kind: 'look', on: lookKey() === k }));
            SLOTS.forEach((n, i) => b.push({ id: 'sv' + n, label: 'SAVE ' + n, x: CX, y: 282 + i * 38, w: CW2, h: 34, kind: 'save' }));
            SLOTS.forEach((n, i) => b.push({ id: 'ld' + n, label: 'LOAD ' + n, x: CX, y: 400 + i * 38, w: CW2, h: 34, kind: 'load', dim: !slotOf(n) }));
            g.forEach((q, i) => b.push({ id: 'tab:' + i, label: q[0], x: RX + i * 106, y: 44, w: 102, h: 42, kind: 'tab', on: E.tab === i }));
            clampTop();
            listIds().slice(E.top, E.top + ROWS).forEach((id, i) => {
                const y = ROW_Y + i * ROW_P;
                b.push({ id: 'row:' + id, part: id, x: RX, y, w: 420, h: ROW_H, kind: 'row', on: E.sel === id, label: Draw.PART_NAMES[id] });
                b.push({ id: 'sw:' + id, part: id, x: 1478, y, w: 96, h: ROW_H, kind: 'switch', on: partOn(id) });
            });
            const ok = !!E.sel && partOn(E.sel);
            b.push({ id: 'zout', label: 'ZOOM -', x: RX, y: 308, w: 170, h: 44, kind: 'act', dim: !ok });
            b.push({ id: 'zin', label: 'ZOOM +', x: RX + 176, y: 308, w: 170, h: 44, kind: 'act', dim: !ok });
            b.push({ id: 'rpart', label: 'RESET', x: RX + 352, y: 308, w: 170, h: 44, kind: 'act', dim: !ok });
            // shown in: SPORT / ELECTRIC / OTHER, one or more
            const ms = E.sel ? modesOf(E.sel) : [];
            MODES.forEach((m, i) => b.push({ id: 'mode:' + m[0], label: m[1], x: RX + i * 176, y: 358, w: 170, h: 44, kind: 'mode', on: ms.indexOf(m[0]) >= 0, dim: !E.sel }));
            COLOURS.forEach((q, i) => b.push({ id: 'col:' + (q[1] || 'auto'), label: q[0], col: q[1], x: RX + (i ? 72 + (i - 1) * 57 : 0), y: 410, w: i ? 51 : 66, h: 44, kind: 'colour', dim: !ok }));
            const armed = Date.now() - E.resetAt < 3000;
            b.push({ id: 'rall', label: armed ? 'TAP AGAIN' : 'RESET ALL', x: RX + 352, y: 464, w: 170, h: 44, kind: armed ? 'danger' : 'quiet' });
            return b;
        };
        const btnAt = (x, y) => UI().find((q) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
        const rrect = (c, x, y, w, h, r, col) => c.roundRect(x, y, w, h, r, col);
        const drawUI = (c, t) => {
            const lay = hud.layout(), cur = E.sel && lay[E.sel] ? lay[E.sel].col : null;
            UI().forEach((q) => {
                const cx = q.x + q.w / 2, tx = (str, size, col, al) => c.text(str, al === 'left' ? q.x + 16 : cx, q.y + q.h / 2 + size * 0.36, size, col, { align: al || 'center', font: 'bold', literal: true });
                if (q.kind === 'look') { rrect(c, q.x, q.y, q.w, q.h, 8, q.on ? '#2F6BFF' : '#2A2E35'); tx(q.label, 17, q.on ? '#FFFFFF' : '#AEB4BD'); }
                else if (q.kind === 'save' || q.kind === 'quiet') { c.strokeRoundRect(q.x, q.y, q.w, q.h, 10, 2, '#4A505A'); tx(q.label, 17, '#C9CED6'); }
                else if (q.kind === 'load') { c.strokeRoundRect(q.x, q.y, q.w, q.h, 10, 2, q.dim ? '#2E3238' : '#4A505A'); tx(q.dim ? q.label + ' -' : q.label, 17, q.dim ? '#4E535B' : '#C9CED6'); }
                else if (q.kind === 'act') { rrect(c, q.x, q.y, q.w, q.h, 10, q.dim ? '#25282D' : '#2F6BFF'); tx(q.label, q.w < 190 || q.label.length > 10 ? 18 : 22, q.dim ? '#555A62' : '#FFFFFF'); }
                else if (q.kind === 'mode') { if (q.dim) { rrect(c, q.x, q.y, q.w, q.h, 10, '#25282D'); tx(q.label, 16, '#555A62'); } else if (q.on) { rrect(c, q.x, q.y, q.w, q.h, 10, '#1E8E55'); tx(q.label, 16, '#FFFFFF'); } else { c.strokeRoundRect(q.x, q.y, q.w, q.h, 10, 2, '#4A505A'); tx(q.label, 16, '#8A9099'); } }
                else if (q.kind === 'warn') { rrect(c, q.x, q.y, q.w, q.h, 10, '#C77A12'); tx(q.label, 18, '#FFFFFF'); }
                else if (q.kind === 'danger') { rrect(c, q.x, q.y, q.w, q.h, 10, '#B3261E'); tx(q.label, 17, '#FFFFFF'); }
                else if (q.kind === 'tab') { rrect(c, q.x, q.y, q.w, q.h, 8, q.on ? '#E8EBEF' : '#2A2E35'); tx(q.label, 14, q.on ? '#14171B' : '#AEB4BD'); }
                else if (q.kind === 'row') { rrect(c, q.x, q.y, q.w, q.h, 8, q.on ? '#3A3320' : '#23272D'); if (q.on) c.fillRect(q.x, q.y + 6, 4, q.h - 12, '#FFD12E'); tx(q.label, 20, q.on ? '#FFD12E' : partOn(q.part) ? '#FFFFFF' : '#8A9099', 'left'); if (modesOf(q.part).length < 3) { const tt = MODES.filter((m) => modesOf(q.part).indexOf(m[0]) >= 0).map((m) => m[1]).join(' + '); const tw = Math.min(260, c.textWidth(tt, 13, { font: 'bold', literal: true }) + 20); rrect(c, q.x + q.w - tw - 12, q.y + 11, tw, q.h - 22, 6, '#1B3D2A'); c.text(tt, q.x + q.w - 12 - tw / 2, q.y + q.h / 2 + 5, 13, '#7FE0A8', { align: 'center', font: 'bold', literal: true }); } }
                else if (q.kind === 'switch') { rrect(c, q.x + 6, q.y + 8, q.w - 12, q.h - 16, (q.h - 16) / 2, q.on ? '#1E8E55' : '#3A3F47'); c.circle(q.on ? q.x + q.w - 24 : q.x + 24, q.y + q.h / 2, 14, '#FFFFFF'); }
                else if (q.kind === 'btn') { rrect(c, q.x, q.y, q.w, q.h, 10, '#33373D'); tx(q.label, q.small ? 15 : 21, q.dim ? '#6B7079' : '#FFFFFF'); }
                else if (q.kind === 'colour') {
                    const picked = (q.col || null) === (cur || null) && E.sel;
                    rrect(c, q.x, q.y, q.w, q.h, 8, q.col || '#33373D');
                    if (!q.col) tx('AUTO', 15, q.dim ? '#6B7079' : '#FFFFFF');
                    if (picked) c.strokeRoundRect(q.x - 3, q.y - 3, q.w + 6, q.h + 6, 10, 3, '#FFD12E');
                    if (q.dim) rrect(c, q.x, q.y, q.w, q.h, 8, withAlpha('#14161A', 0.55));
                }
            });
        };
        const press = (id) => {
            const lay = hud.layout();
            if (id.indexOf('look:') === 0) { settings.set('look', id.slice(5)); E.sel = null; E.tab = 0; E.top = 0; return; }
            if (id === 'glass') { E.glass = !E.glass; return; }
            if (id === 'grid') { E.grid = !E.grid; return; }
            if (id.indexOf('tab:') === 0) { E.tab = Number(id.slice(4)); E.top = 0; return; }
            if (id.indexOf('row:') === 0) { E.sel = id.slice(4); return; }
            if (id.indexOf('sw:') === 0) { const p = id.slice(3); E.sel = p; setPart(p, !partOn(p)); return; }
            if (/^sv[123]$/.test(id)) { saveSlot(Number(id.slice(2))); return; }
            if (/^ld[123]$/.test(id)) { loadSlot(Number(id.slice(2))); return; }
            if (id === 'rall') {                                                // two taps within 3 s: the first only arms it
                if (Date.now() - E.resetAt > 3000) { E.resetAt = Date.now(); return; }
                E.resetAt = 0; hud.setLayout({}); E.sel = null; hud.saveLayout(); say('All parts back in their places'); return;
            }
            if (!E.sel) { say('Select a component first'); return; }
            if (id === 'rpart') { delete lay[E.sel]; hud.saveLayout(); return; }
            if (id.indexOf('mode:') === 0) {                                    // one or more modes; the last one can't be switched off (switch the part off instead)
                const m = id.slice(5), cur = modesOf(E.sel).slice(), i = cur.indexOf(m);
                if (i >= 0 && cur.length === 1) { say('A part needs at least one mode: switch it off to hide it always'); return; }
                if (i >= 0) cur.splice(i, 1); else cur.push(m);
                const L0 = lay[E.sel] || (lay[E.sel] = { dx: 0, dy: 0, k: 1 });
                if (cur.length === 3) delete L0.modes; else L0.modes = MODES.map((q) => q[0]).filter((q) => cur.indexOf(q) >= 0);
                hud.saveLayout(); say(Draw.PART_NAMES[E.sel] + ': shown in ' + modesText(E.sel)); return;
            }
            const L = lay[E.sel] || (lay[E.sel] = { dx: 0, dy: 0, k: 1 });
            if (id.indexOf('col:') === 0) { const v = id.slice(4); if (v === 'auto') delete L.col; else L.col = v; hud.saveLayout(); return; }
            L.k = Math.max(0.5, Math.min(E.sel === 'nav' ? 1.5 : 2, Math.round(((L.k || 1) + (id === 'zin' ? 0.05 : -0.05)) * 100) / 100));
            fit(E.sel); hud.saveLayout();
        };
        let down = null, logDrag = null;
        const touch = (phase, x, y) => {
            if (E.diag) {                                      // the Diagnostic page is only read, but for its two buttons and the log's swipe (0.7.40)
                down = null;
                if (phase === 1) logDrag = x >= 1100 && y >= 90 ? { y, off0: E.logOff || 0 } : null;
                else if (phase === 2 && logDrag) { if (!E.logOff) E.logSnap = logBuf.slice(); E.logOff = Math.max(0, logDrag.off0 + Math.round((y - logDrag.y) / 15)); }
                else if (phase === 3) logDrag = null;
                const mr = hud.mapRefresh && hud.mapRefresh();
                if (phase === 1 && mr && x >= REFRESH_BTN.x && x < REFRESH_BTN.x + REFRESH_BTN.w && y >= REFRESH_BTN.y && y < REFRESH_BTN.y + REFRESH_BTN.h) mr.now();
                const g = hud.gong && hud.gong(), G = GONG_BTN;
                if (phase === 1 && g && x >= G.x && x < G.x + G.w && y >= G.y && y < G.y + G.h) { gongTapAt = Date.now(); g.play('TEST GONG button'); }
                if (hud.diagTouch) hud.diagTouch(phase, x, y);   // 0.7.63: MARK AMBER and the LAST TAP row live in startHud's scope (the tap threw a ReferenceError for camL here)
                return;
            }
            if (phase === 1) {
                const b = btnAt(x, y);
                down = { x, y, lx: x, ly: y, btn: b ? b.id : null, part: null, drag: false, moved: false, changed: false, timer: null };
                if (!b) {
                    const px = (x - PV.x) / PV.k, py = (y - PV.y) / PV.k;
                    const hit = Draw.partBoxes(drawOpts()).filter((q) => partOn(q.id) && px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h).sort((a, c) => a.w * a.h - c.w * c.h)[0];
                    if (hit && hit.id === E.sel) down.drag = true;
                    else if (hit) { down.part = hit.id; const d = down; d.timer = setTimeout(() => { if (down === d && !d.moved) { E.sel = d.part; d.drag = true; } }, 400); }
                }
            } else if (phase === 2 && down) {
                if (Math.abs(x - down.x) + Math.abs(y - down.y) > 14) down.moved = true;
                if (down.btn && /^(row|sw):/.test(down.btn) && Math.abs(y - down.y) > 20) {          // a swipe on the list scrolls it, row by row
                    if (down.top0 === undefined) down.top0 = E.top;
                    E.top = down.top0 - Math.round((y - down.y) / ROW_P); clampTop(); down.scrolled = true;
                }
                if (down.drag && E.sel) {
                    const lay = hud.layout(), L = lay[E.sel] || (lay[E.sel] = { dx: 0, dy: 0, k: 1 });
                    L.dx = (L.dx || 0) + (x - down.lx) / PV.k; L.dy = (L.dy || 0) + (y - down.ly) / PV.k;
                    fit(E.sel); down.changed = true;
                }
                down.lx = x; down.ly = y;
            } else if (phase === 3 && down) {
                const d = down; down = null;
                if (d.timer) clearTimeout(d.timer);
                if (d.btn && !d.scrolled) { const b = btnAt(x, y); if (b && b.id === d.btn) press(d.btn); }
                else if (!d.moved && !d.drag && d.part) E.sel = d.part;
                if (d.changed) hud.saveLayout();
            }
        };
        if (ctx.onTouch) ctx.onTouch(touch);
        /* ---- the picture: the HUD's outline, its zones, BMW's own readouts greyed, then the HUD itself and the parts' frames ---- */
        const ZONES = [
            { x: 4, y: 6, w: 552, h: 52, name: 'STATUS', lx: 280, ly: 37, al: 'center', col: withAlpha('#5A8CFF', 0.10) },
            { x: 4, y: 62, w: 340, h: 164, name: 'GAUGES', lx: 8, ly: 73, al: 'left', col: withAlpha('#3DFF93', 0.07) },
            { x: 348, y: 60, w: 208, h: 156, name: 'NAVIGATION', lx: 352, ly: 70, al: 'left', col: withAlpha('#FFD12E', 0.07) },
            { x: 348, y: 222, w: 208, h: 54, name: 'ALERTS', lx: 552, ly: 273, al: 'right', col: withAlpha('#FF5A5A', 0.07) },
        ];
        const BMW = [{ x: 30, y: 185, w: 60, h: 95, name: 'SIGNS' }, { x: 105, y: 238, w: 126, h: 42, name: 'BMW SPEED' }];      // estimated from the owner's photo of the car's own overlays
        const merged = (f0) => {
            const m = Object.assign({}, SAMPLE);
            Object.keys(f0).forEach((k) => { if (f0[k] !== null && f0[k] !== undefined) m[k] = f0[k]; });
            m.trip = Object.assign({}, SAMPLE_TRIP); Object.keys(f0.trip || {}).forEach((k) => { if (f0.trip[k] !== null && f0.trip[k] !== undefined) m.trip[k] = f0.trip[k]; });
            m.alerts = SAMPLE_ALERTS; m.zone = Math.floor(Date.now() / 3000) % 2 ? SAMPLE_ZONE : null;   // the alerts and the zone card take turns in their shared place
            if (!m.warmLate || !m.warmLate.length) { m.warm = 'WARMING'; m.warmLate = SAMPLE.warmLate; }   // 0.7.1: the warm-up list shows in the picture even when the car is warm, so it can be found and moved
            m.bs = { left: 1, right: 1, showL: true, showR: true };
            m.tca = { m: 300, limit: 100 };   // the TCA element shows in the preview, so it can be placed   // the blind spot arcs show in the preview, so they can be placed
            m.slip = null; m.misfire = null; m.sportMode = false; m.mode = null;      // the preview shows every part, whatever its modes
            return m;
        };
        const paintPicture = (c, pv, o, f0) => {
            c.fillRect(PV.x - 2, PV.y - 2, IW * PV.k + 4, IH * PV.k + 4, '#3A3F47');
            c.fillRect(PV.x, PV.y, IW * PV.k, IH * PV.k, E.glass ? '#000000' : '#07090B');
            if (!E.glass) ZONES.forEach((z) => { pv.fillRect(z.x, z.y, z.w, z.h, z.col); pv.text(z.name, z.lx, z.ly, 11, withAlpha('#FFFFFF', 0.45), { align: z.al, font: 'bold', literal: true }); });
            if (partOn('nav')) try { NavPic.drawRich(Draw.affine(Draw.partTarget(pv, 'nav', o), 1, Draw.baseBox('nav', o).x, Draw.baseBox('nav', o).y, { noClear: true, w: NavPic.RW, h: NavPic.RH }), SAMPLE_NAV, { color: [255, 255, 255, 255], align: 'right' }); } catch (e) { /* the sample directions are only a guide */ }
            Draw.drawHud(pv, merged(f0), o);
            if (partOn('parking')) { const b = Draw.baseBox('parking', o), L = (o.layout && o.layout.parking) || {}; Park.drawParking(c, { cm: Park.SAMPLE }, { cx: PV.x + (b.ax + (L.dx || 0)) * PV.k, cy: PV.y + (b.ay + (L.dy || 0)) * PV.k, s: (L.k || 1) * PV.k, noClear: true }); }   // a sample, to place it
            if (!E.glass) BMW.forEach((z) => {
                pv.fillRect(z.x, z.y, z.w, z.h, withAlpha('#969AA0', 0.5));
                for (let k = 12; k < z.w + z.h; k += 12) pv.line(z.x + Math.min(k, z.w), z.y + k - Math.min(k, z.w), z.x + k - Math.min(k, z.h), z.y + Math.min(k, z.h), 0.6, withAlpha('#D2D6DC', 0.35));
                pv.text(z.name, z.x + z.w / 2, z.y + z.h / 2 + 4, 11, withAlpha('#FFFFFF', 0.9), { align: 'center', font: 'bold', literal: true });
            });
            if (E.grid) {   // 0.7.57: a very faint grid in the HUD's own pixels: a line every 20, a little stronger every 100, and the centre lines, to line parts up
                for (let gx = 20; gx < IW; gx += 20) pv.line(gx, 0, gx, IH, gx % 100 === 0 ? 1.2 : 0.8, withAlpha('#FFFFFF', gx % 100 === 0 ? 0.45 : 0.22));
                for (let gy = 20; gy < IH; gy += 20) pv.line(0, gy, IW, gy, gy % 100 === 0 ? 1.2 : 0.8, withAlpha('#FFFFFF', gy % 100 === 0 ? 0.45 : 0.22));
                pv.line(IW / 2, 0, IW / 2, IH, 1.2, withAlpha('#4DB9FF', 0.55)); pv.line(0, IH / 2, IW, IH / 2, 1.2, withAlpha('#4DB9FF', 0.55));
            }
            Draw.partBoxes(o).forEach((b) => {
                const off = !partOn(b.id);
                if (b.id !== E.sel || off) return;                                 // only the selected part is framed, and only while it is on
                const x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h, col = '#FFD12E', w = 1.6;
                pv.line(x0, y0, x1, y0, w, col); pv.line(x1, y0, x1, y1, w, col); pv.line(x1, y1, x0, y1, w, col); pv.line(x0, y1, x0, y0, w, col);
                pv.text(b.name + (off ? ' (off)' : ''), x0 + 2, Math.max(10, y0 - 3), 11, '#FFD12E', { align: 'left', font: 'bold', literal: true });
            });
            pv.line(0, 0, IW, 0, 1, '#5A606A'); pv.line(IW, 0, IW, IH, 1, '#5A606A'); pv.line(IW, IH, 0, IH, 1, '#5A606A'); pv.line(0, IH, 0, 0, 1, '#5A606A');
        };
        /** 0.7.9 / 0.11.9: the Diagnostic page (button beside Settings): every reading as a heading and its text, then the newest log lines */
        const REFRESH_BTN = { x: 1330, y: 44, w: 230, h: 38 };
        const GONG_BTN = { x: 1150, y: 44, w: 160, h: 38 };                    // 0.7.31: TEST GONG, beside it

        let gongTapAt = 0;                 // 0.7.18 / 0.11.18, on the Diagnostic page
        const diagLabel = () => ui.text('BTN_DIAG', E.diag ? 'Configurator' : 'Diagnostic');
        ui.onClick('BTN_DIAG', () => { E.diag = !E.diag; diagLabel(); });
        const paintDiag = (c, t) => {
            c.text('DIAGNOSTIC', 40, 64, 22, t.text, { font: 'bold', literal: true });
            {   // 0.7.38: while the map refresh runs, the subtitle becomes a progress bar: step, what is downloading, from where, how much, and a bar
                const mr0 = hud.mapRefresh && hud.mapRefresh(), pg = mr0 && mr0.progress ? mr0.progress() : null;
                if (pg) {
                    let h = pg.head; while (h.length > 12 && c.textWidth(h, 13, { literal: true }) > 1020) h = h.slice(0, Math.floor(h.length * 0.94));
                    c.text(h, 210, 60, 13, '#FFD12E', { font: 'bold', literal: true });
                    c.roundRect(210, 68, 900, 10, 5, '#2A2A30');
                    c.roundRect(210, 68, Math.max(10, Math.round(900 * pg.pct / 100)), 10, 5, '#FFD12E');
                    c.text(pg.pct + '%', 1120, 78, 13, '#FFD12E', { font: 'bold', literal: true });
                } else c.text('every reading the HUD uses, and the last log lines  ·  tap Configurator to go back', 210, 62, 13, t.dim, { literal: true });
            }
            {   // the REFRESH MAP DATA button: the car fetches the traffic lights and speed cameras now, over the hotspot
                const mr = hud.mapRefresh && hud.mapRefresh(), b = REFRESH_BTN, busy = !!(mr && mr.busy());
                const res = mr ? mr.result() : null, fresh = mr && Date.now() - mr.resultAt() < 15000;   // the outcome shows on the button for 15 s
                const edge = busy ? '#FFD12E' : fresh && res === 'ok' ? '#3DFF93' : fresh && res === 'failed' ? '#FF5A4E' : '#FF9F1A';
                c.roundRect(b.x, b.y, b.w, b.h, 8, edge); c.roundRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2, 7, busy ? '#5A4A1A' : '#1E1E22');
                c.text(busy ? 'REFRESHING ...' : fresh && res === 'ok' ? 'REFRESHED  \u2713' : fresh && res === 'failed' ? 'FAILED - SEE BELOW' : 'REFRESH MAP DATA', b.x + b.w / 2, b.y + 25, 15, mr ? edge : t.dim, { font: 'bold', align: 'center', literal: true });
            }
            {   // 0.7.31: TEST GONG plays one BMW gong now; the LIGHT CAMERA line says whether the player took it
                const g = hud.gong && hud.gong(), b = GONG_BTN, hot = Date.now() - gongTapAt < 2000;
                const edge = g ? (hot ? '#3DFF93' : '#5AC8FA') : t.dim;
                c.roundRect(b.x, b.y, b.w, b.h, 8, edge); c.roundRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2, 7, hot ? '#1A3A2A' : '#1E1E22');
                c.text(hot ? 'GONG SENT' : 'TEST GONG', b.x + b.w / 2, b.y + 25, 15, edge, { font: 'bold', align: 'center', literal: true });
            }
            {   // 0.7.61: MARK AMBER keeps the last 8 s of camera messages (AMBER MARKS row) so an amber on the road can be matched to its code
                const AS = hud.amberState ? hud.amberState() : { btn: { x: 900, y: 44, w: 230, h: 38 }, at: 0, taps: 0 }, b = AS.btn, hot = Date.now() - AS.at < 2000, edge = hot ? '#3DFF93' : '#FFB020';
                c.roundRect(b.x, b.y, b.w, b.h, 8, edge); c.roundRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2, 7, hot ? '#1A3A2A' : '#1E1E22');
                c.text(hot ? 'MARKED ' + AS.taps + '  \u2713' : 'MARK AMBER', b.x + b.w / 2, b.y + 25, 15, edge, { font: 'bold', align: 'center', literal: true });
            }
            let D = { rows: [], log: [] };
            try { D = diagLines(); } catch (e) { D.rows = [['ERROR', String(e && e.message || e)]]; }
            const fit = (txt, w, size) => { let s0 = String(txt); while (s0.length > 8 && c.textWidth(s0, size, { literal: true }) > w) s0 = s0.slice(0, Math.floor(s0.length * 0.92)); return s0; };
            // 0.7.40: the readings on the left in a larger font, long ones wrapped; the log on the right in its own column (30 % of the width,
            // from under the buttons to the bottom), swiped up / down to scroll back; the buttons and the progress bar stay where they were
            const O = { literal: true }, LOG_X = 1110, LOG_W = 480, LOG_T = 392, LOG_Y = 96, LOG_B = 508, LOG_LH = 15, VAL_X = 200, VAL_W = 870;
            const wrap = (txt, w, size, maxLines) => {
                const out = []; let s0 = String(txt);
                while (s0.length && out.length < maxLines) {
                    if (c.textWidth(s0, size, O) <= w) { out.push(s0); s0 = ''; break; }
                    let lo = 1, hi = s0.length;
                    while (lo < hi) { const m = Math.ceil((lo + hi) / 2); if (c.textWidth(s0.slice(0, m), size, O) <= w) lo = m; else hi = m - 1; }
                    let cut = lo; const sp = s0.lastIndexOf(' ', cut); if (sp > cut * 0.6) cut = sp;
                    out.push(s0.slice(0, cut).replace(/\s+$/, '')); s0 = s0.slice(cut).replace(/^\s+/, '');   // no trimEnd / trimStart: the head unit's script engine may not have them
                }
                if (s0.length && out.length) out[out.length - 1] = fit(out[out.length - 1], w - 14, size) + ' ...';
                return out;
            };
            // the biggest font that still fits the rows (a long map or download line wraps to up to 3 lines)
            let FS = 13, LH = 18, rowLines = [];
            for (const sz of [17, 16, 15, 14, 13]) {
                const lh = Math.round(sz * 1.4), rl = D.rows.map((r) => wrap(r[1], VAL_W, sz, 3));
                FS = sz; LH = lh; rowLines = rl;
                if (rl.reduce((n, l) => n + l.length, 0) * lh + D.rows.length * 5 <= LOG_B - 100) break;
            }
            let y = 108;
            D.rows.forEach((r, i) => {
                const ls = rowLines[i];
                c.text(r[0], 40, y, FS, '#FF9F1A', { font: 'bold', literal: true });
                ls.forEach((l, k) => { if (y + k * LH <= LOG_B + 6) c.text(l, VAL_X, y + k * LH, FS, r[2] || '#E6E8EB', O); });
                y += ls.length * LH + 5;
            });
            c.fillRect(LOG_X - 8, 92, 1, 420, '#2A2E35');
            c.fillRect(LOG_X - 8, LOG_T - 6, 490, 1, '#2A2E35');
            c.text('LOG', LOG_X, LOG_T + 14, 13, '#FF9F1A', { font: 'bold', literal: true });
            {   // 0.7.65: a big test traffic light over the right side (log is the bottom 30%): lights up as the front camera reports it, a blue lamp for any unknown code, and its light, distance, code
                let V = { col: null, id: null, x: null, code: null, q: null, unknown: false, msgs: 0 };
                try { if (hud.camView) V = hud.camView(); } catch (e) { /* next */ }
                const TX = 1118, TY = 98, TW = 366, TH = 150;
                c.roundRect(TX, TY, TW, TH, 18, '#3A3F47'); c.roundRect(TX + 3, TY + 3, TW - 6, TH - 6, 16, '#12151A');
                const lamp = (cx, on, dim, lit, glow) => { const cy = TY + TH / 2; if (on) { c.circle(cx, cy, 62, glow); c.circle(cx, cy, 52, lit); c.circle(cx - 15, cy - 17, 12, '#FFFFFF55'); } else c.circle(cx, cy, 52, dim); };
                lamp(TX + 62, V.col === 'red', '#3A1512', '#FF3B30', '#FF3B3040');
                lamp(TX + 183, V.col === 'amber', '#3A2E10', '#FFB020', '#FFB02040');
                lamp(TX + 304, V.col === 'green', '#10301C', '#3DFF93', '#3DFF9340');
                const qx = 1540;
                if (V.unknown) { c.circle(qx, TY + 40, 32, '#5AC8FA'); c.text('?', qx, TY + 52, 40, '#0B1118', { font: 'bold', align: 'center', literal: true }); }
                else c.circle(qx, TY + 40, 32, '#1A2733');
                c.text(V.col ? V.col.toUpperCase() : 'NO LIGHT', qx, TY + 118, 20, V.col === 'red' ? '#FF5A4E' : V.col === 'amber' ? '#FFB020' : V.col === 'green' ? '#3DFF93' : t.dim, { font: 'bold', align: 'center', literal: true });
                // left under the light: which light, distance, code, message count
                const iy = TY + TH + 28;
                c.text(V.id !== null ? 'light ' + V.id + (V.x !== null ? '   ' + Math.round(V.x) + ' m' : '') : 'no light tracked', 1124, iy, 17, '#E8F4FF', { font: 'bold', literal: true });
                c.text((V.code !== null ? 'code ' + V.code + (V.q !== null ? '  q' + V.q : '') + '   ' : '') + V.msgs + ' msgs', 1124, iy + 24, 14, t.dim, { literal: true });
                // every unknown code stays listed (newest first), two columns: code, how often, when last, light and quality
                c.text('UNKNOWN CODES', 1330, iy, 13, '#5AC8FA', { font: 'bold', literal: true });
                (V.unk || []).slice(0, 6).forEach((u, i) => {
                    const ux = 1330 + (i % 2) * 130, yy = iy + 22 + Math.floor(i / 2) * 28;
                    c.text('code ' + u.c + ' x' + u.n, ux, yy, 14, '#E8F4FF', { font: 'bold', literal: true });
                    c.text(u.at.slice(0, 5) + (u.id !== null ? ' L' + u.id : '') + (u.q !== null ? ' q' + u.q : ''), ux, yy + 12, 10, t.dim, { literal: true });
                });
            }
            const src = (E.logOff > 0 && E.logSnap) ? E.logSnap : D.log, vis = [];
            if (!E.logWrap) E.logWrap = new Map();
            src.forEach((l) => {
                let w = E.logWrap.get(l);
                if (!w) { w = wrap(l, LOG_W - 14, 12, 4); if (E.logWrap.size > 400) E.logWrap.clear(); E.logWrap.set(l, w); }
                w.forEach((x, k) => vis.push(k ? '   ' + x : x));
            });
            const LOG_S = LOG_T + 32, cap = Math.floor((LOG_B - LOG_S) / LOG_LH) + 1, maxOff = Math.max(0, vis.length - cap);
            E.logOff = Math.max(0, Math.min(E.logOff || 0, maxOff)); if (!E.logOff) E.logSnap = null;
            const first = Math.max(0, vis.length - cap - E.logOff), shown = vis.slice(first, first + cap);
            shown.forEach((l, i) => c.text(l, LOG_X, LOG_S + i * LOG_LH, 12, '#B8BDC4', O));
            if (!shown.length) c.text('nothing logged yet', LOG_X, LOG_S, 12, t.dim, O);
            if (maxOff > 0) { const h = LOG_B - (LOG_T + 18), bh = Math.max(24, h * cap / vis.length), by = LOG_T + 18 + (h - bh) * first / maxOff; c.roundRect(1583, LOG_T + 18, 3, h, 2, '#2A2E35'); c.roundRect(1583, by, 3, bh, 2, '#8A9099'); }
        };
        ctx.loop('MAIN', 5, async () => {
            const t = ctx.theme(), c = ctx.canvas(CW, CH).clear(t.bg);
            if (!E.labelled) { E.labelled = true; diagLabel(); }
            if (E.diag) {
                // 0.7.43: a fault while painting this page is shown on the page (and logged) and never leaves the old picture standing
                try { paintDiag(c, t); } catch (e) {
                    const msg = String(e && e.message || e);
                    c.clear(t.bg); c.text('DIAGNOSTIC', 40, 64, 22, t.text, { font: 'bold', literal: true });
                    c.text('the page could not be painted:', 40, 120, 18, '#FF5A4E', { font: 'bold', literal: true });
                    c.text(msg.slice(0, 110), 40, 150, 16, '#E6E8EB', { literal: true });
                    if (E.diagErr !== msg) { E.diagErr = msg; log.warn('Diagnostic page: ' + msg); }
                }
                await ui.image('MAIN_GFX', c); return;
            }
            c.text('CONFIGURATOR', 40, 64, 22, t.text, { font: 'bold', literal: true });
            c.text(status(), 210, 62, 13, t.dim, { literal: true });   // the driving mode, the alerts and the readings: on the Diagnostic page
            const o = drawOpts(), pv = Draw.affine(c, PV.k, PV.x, PV.y);
            paintPicture(c, pv, o, frameData());
            c.fillRect(1044, 44, 2, 464, '#2A2E35');
            {   // the list's scroll marks, then the selected part's name over its actions
                const n = listIds().length;
                if (n > ROWS) {
                    const h = ROWS * ROW_P - 6, bh = Math.max(30, h * ROWS / n), by = ROW_Y + (h - bh) * E.top / (n - ROWS);
                    c.roundRect(1577, ROW_Y, 3, h, 2, '#2A2E35'); c.roundRect(1577, by, 3, bh, 2, '#8A9099');
                }
                const sel = E.sel;
                c.text(sel ? (partOn(sel) ? Draw.PART_NAMES[sel] + ': shown in ' + modesText(sel) + ' - drag it in the picture' : Draw.PART_NAMES[sel] + ' is off - switch it on to place it') : 'Tap a component to edit it', 1052, 300, 15, '#FFD12E', { font: 'bold', literal: true });
            }
            if (!listIds().length) c.text('Not part of this look (Max 3 has them)', 1052, 126, 20, t.dim, { literal: true });
            drawUI(c, t);
            if (note && Date.now() - noteAt < 6000) c.text(note, 1052, 482, 14, '#3DFF93', { literal: true });
            const d = car.data();
            c.text((d.demo ? 'Demo data' : 'Live car data') + (E.glass ? ' - glass view: as on the HUD' : ' - greyed: BMW speed / signs'), 1052, 502, 12, t.dim, { literal: true });
            await ui.image('MAIN_GFX', c);
        });
    },
});
