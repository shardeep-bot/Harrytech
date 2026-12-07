'use strict';
/**
 * HT xDrive Off - switches the xDrive front drive off (rear-wheel drive) until the ignition is cycled.
 *
 * THIS APP WRITES TO THE CAR. It is separate from HT xDrive and HT HUD, which only read. The one write is
 * 2E DB E1 00 to the stability control unit (DSC, 0x29); kit/runtime/xdrive-off.js lets nothing else leave
 * the head unit. There is no "on" command: switching the ignition off and on brings xDrive back.
 *
 * It sends only when ALL of these hold right now, and checks them again before every request:
 *   - DSC 0F2510 and transfer case LMV 0F29E0 (the versions the write was reported on), read in the last 30 s
 *   - xDrive is currently on (DSC DBE1 = 1)
 *   - ignition state 7 (diagnostic / analysis: Start button 3 times without the brake)
 *   - engine speed under 50 rpm, speed 0, parking brake applied (each read in the last 2.5 s)
 *   - selector in P
 * and only on a second press of the button within 6 s, in the same visit of the screen.
 */
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./kit/gauges');
const { XDriveLink } = require('./kit/xdrive-off');

const W = 1600, H = 520;
const FRESH_MS = 2500, READ_FRESH_MS = 30000, CONFIRM_MS = 6000;
const isNum = G.isNum;

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        const live = { rpm: null, rpmAt: 0, speed: null, speedAt: 0, brake: null, brakeAt: 0, ign: null, stage: null, pt2: null };
        let st = null, stAt = 0;                       // the last diagnostic read
        let visit = 0, confirmUntil = 0, confirmVisit = -1, writing = false, reading = false, lastFrame = 0, note = 'Open this screen in diagnostic mode, parked, parking brake on.';

        const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
        const watch = (iface, handlers) => ctx.signals.watch(iface, '1', handlers, log, { pollMs: 1000 })
            .then((s) => log.info('signal ' + iface.split('.').pop() + (s.error ? ' error: ' + s.error : ' subscribed'))).catch((e) => log.warn('signal ' + iface + ': ' + e));
        watch('de.bmw.infotainment.vehicle.CDS', {
            statusEngineSpeed2: (v) => { const r = num(v && v.actualValueRPMEngineCrankshaft); if (r !== null && r < 65535) { live.rpm = r * 0.25; live.rpmAt = Date.now(); } },
            statusHandBrake: (v) => {
                const r = v && v.statusContactHandBrake;
                live.brake = r === 'HANDBREMSE_ANGEZOGEN' || r === 2 ? true : r === 'HANDBREMSE_GELOEST' || r === 1 ? false : null; live.brakeAt = Date.now();
            },
        });
        watch('de.bmw.infotainment.vehicle.Vehicle2', {
            statusCarSpeed2: (v) => { const r = num(v && v.speedVehicleCentreOfGravity); if (r !== null && r < 65535) { live.speed = r / 64; live.speedAt = Date.now(); } },
        });
        watch('de.bmw.infrastructure.VehicleInformation', {
            statusGearboxDrive: (v) => { const r = v && v.statusActualStageDrive; live.stage = r === 'P' || r === 1 ? 'P' : r === undefined || r === null ? live.stage : 'other'; },
            DataPowerTrain2: (v) => { const r = v && v.statusGearSelectionDrive; live.pt2 = r === 'P' || r === 3 ? 'P' : r === undefined || r === null ? live.pt2 : (r === 'NP' || r === 'N_OR_P' || r === 4 ? 'NP' : 'other'); },
        });
        watch('de.bmw.infrastructure.VehicleCondition', {
            VehicleCondition: (v) => { const r = v && v.statusConditionVehicle; const n = typeof r === 'number' ? r : { PRUEFEN_ANALYSE_DIAGNOSE: 7, WOHNEN: 5, FAHREN: 10 }[r]; if (n === 5 || n === 7 || n === 10) live.ign = n; },
        });

        let link = null;
        try {
            link = new XDriveLink(ctx.signals, log);
            Promise.resolve().then(() => link.init()).catch((e) => log.info('diagnostic link not available: ' + (e && e.message || e)));
        } catch (e) { log.warn('diagnostic link off: ' + e); }

        const fresh = (at) => Date.now() - at <= FRESH_MS;
        function checks() {
            const known = XDriveLink.known(st) && Date.now() - stAt <= READ_FRESH_MS;
            const hex6 = (n) => (isNum(n) ? n.toString(16).toUpperCase().padStart(6, '0') : '?');
            return [
                ['DSC 0F2510 and LMV 0F29E0' + (st && !known && isNum(st.dsc) ? ' (found ' + hex6(st.dsc) + ' / ' + hex6(st.lmv) + ')' : ''), known],
                ['xDrive is currently on', !!st && st.on === 1 && Date.now() - stAt <= READ_FRESH_MS],
                ['Ignition state 7 (diagnostic mode)', live.ign === 7],
                ['Engine speed under 50 rpm', fresh(live.rpmAt) && live.rpm < 50],
                ['Speed zero', fresh(live.speedAt) && live.speed < 0.5],
                ['Parking brake applied', fresh(live.brakeAt) && live.brake === true],
                ['Selector in P', live.stage === 'P' && live.pt2 !== 'other' && live.pt2 !== 'NP'],
            ];
        }
        const blocker = () => { const bad = checks().find((c) => !c[1]); return bad ? '"' + bad[0] + '" does not hold' : null; };

        async function readState() {
            if (!link || reading || writing) return;
            reading = true;
            try {
                const s = await link.state();
                if (s.failure) { note = s.failure; if (!st) st = null; } else { st = s; stAt = Date.now(); }
                if (!s.failure && (note.indexOf('Open this screen') === 0 || note.indexOf('DSC F150') === 0)) note = 'Read complete.';
            } catch (e) { note = 'Diagnostic read: ' + (e && e.message || e); } finally { reading = false; }
        }
        const readTimer = setInterval(() => { if (Date.now() - lastFrame < 1500) readState(); }, 3000);
        process.on('exit', () => clearInterval(readTimer));

        async function press() {
            const now = Date.now();
            const b = blocker();
            if (b) { confirmUntil = 0; note = 'Not sent: ' + b + '.'; return render(); }
            if (!(confirmUntil > now && confirmVisit === visit)) {
                confirmUntil = now + CONFIRM_MS; confirmVisit = visit;
                note = 'Press again within 6 s to switch the front drive off until the ignition is cycled.';
                setTimeout(() => { if (!writing && Date.now() > confirmUntil && note.indexOf('Press again') === 0) { note = 'Confirmation expired; nothing was sent.'; render(); } }, CONFIRM_MS + 100);
                return render();
            }
            confirmUntil = 0; confirmVisit = -1; writing = true; note = 'Sending to the DSC...'; render();
            const myVisit = visit;
            try {
                const r = await link.frontOff((stage) => (visit !== myVisit ? 'the screen was left' : (blocker() || null)));
                note = r.note;
                log.info('front drive off: ' + r.note);
                if (r.accepted) {
                    note = 'Accepted by the DSC; reading the transfer case...';
                    for (let i = 0; i < 4; i++) {
                        await new Promise((res) => setTimeout(res, 700));
                        writing = false; await readState(); writing = true;
                        if (st && st.qual === 0xE8) break;
                    }
                    log.info('after write: state word ' + (st && isNum(st.qual) ? '0x' + st.qual.toString(16) : '?') + ', front ' + (st && st.frontNm) + ' Nm');
                    note = st && st.qual === 0xE8 ? 'DSC accepted; the transfer case reports RWD (0xE8). Status only, not a measurement. Cycle the ignition to get xDrive back.'
                        : 'DSC accepted, but the transfer case does not report RWD yet; it is read again every 3 s.';
                }
            } catch (e) { note = 'Not confirmed: ' + (e && e.message || e) + '. Read the state again before trying more.'; log.warn('front drive off: ' + e); }
            writing = false;
            render();
        }

        function draw(cv, t) {
            G.panel(cv, t, 24, 44, 700, 468, 'Conditions');
            const cs = checks();
            cs.forEach(([label, ok], i) => {
                const y = 156 + i * 48;
                cv.roundRect(48, y - 22, 28, 28, 14, ok ? t.accent : withAlpha(t.tick, 0.5));
                cv.text(ok ? 'OK' : '', 62, y - 3, 14, t.bg, { align: 'center', font: 'bold' });
                cv.text(label, 92, y, 26, ok ? t.text : t.dim);
            });
            G.panel(cv, t, 748, 44, 828, 468, 'xDrive');
            const known = st && isNum(st.qual);
            const mode = !known ? '--' : st.qual === 0x20 || st.qual === 0x21 ? 'AWD' : st.qual === 0xE8 ? 'RWD' : '0x' + st.qual.toString(16);
            cv.text('TRANSFER CASE REPORTS', 780, 146, 22, t.dim, { font: 'bold', spacing: 2 });
            cv.text(mode, 780, 236, 96, mode === 'RWD' ? t.accent2 : t.text, { font: 'num' });
            cv.text(known && isNum(st.frontNm) ? Math.round(st.frontNm) + ' Nm to the front' : '', 780, 276, 26, t.dim);
            const armed = confirmUntil > Date.now() && confirmVisit === visit;
            cv.text(writing ? 'SENDING...' : armed ? 'PRESS "FRONT DRIVE OFF" AGAIN' : 'PRESS "FRONT DRIVE OFF" TWICE', 780, 336, 28, armed || writing ? t.accent2 : t.accent, { font: 'bold' });
            const words = String(note).split(' '); const lines = [''];
            for (const w of words) { const l = lines.length - 1; if ((lines[l] + ' ' + w).trim().length > 52 && lines.length < 4) lines.push(w); else lines[l] = (lines[l] + ' ' + w).trim(); }
            lines.forEach((l, i) => cv.text(l, 780, 380 + i * 30, 24, t.text));
            cv.text('This app writes to the car. xDrive returns when the ignition is cycled.', 780, 502, 20, t.dim);
        }

        async function render() {
            lastFrame = Date.now();
            const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
            draw(cv, t);
            G.frame(cv, t, ['xDrive Off'], 0, []);
            await ui.image('MAIN_GFX', cv);
        }

        ui.onClick('BTN_ACTION', () => press().catch((e) => { writing = false; note = 'Error: ' + (e && e.message || e); log.warn('press: ' + e); render(); }));
        ctx.loop('MAIN', 4, () => { if (Date.now() - lastFrame > 5000) { visit++; confirmUntil = 0; confirmVisit = -1; } return render(); });
        render().then(() => { log.info('first frame done'); return readState(); }).catch((e) => log.warn('first render: ' + e));
    },
});
