'use strict';
/**
 * Harry HUD - an M-style head-up display for the X5: rev rail, gear over speed, and small readouts for
 * fuel, battery and torque / power. Nothing is drawn behind it (clear glass stays clear).
 *
 * Safety: the picture goes to the HUD through the Cluster renderer (cluster-render) as a plain image layer,
 * the same path other apps use. No shaders. It starts on the TEST PATTERN: set Size and Position there, then
 * switch the HUD to On. Shares the HUD with other apps through kit/hud_claim (it holds the HUD while on).
 *
 *   cluster_render_client.js  vendored unchanged from robertnisipeanu/idrive-apps (MPL-2.0)
 */
const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const { Canvas, ScaledCanvas, withAlpha } = require('./kit/canvas');
const { HudClaim } = require('./kit/hud_claim');
const Draw = require('./hud-draw');

let ClusterRender = null;
try { ClusterRender = require('./cluster_render_client').ClusterRender; } catch (e) { /* logged at start */ }

const SCENE = Draw.SCENE, IW = Draw.IW, IH = Draw.IH;
const BASE_Y = 150;                       // the picture's top at Position 0 (bottom 300: clear of BMW's speed at y 320)
const TRANSPARENT = [0, 0, 0, 0];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const asBuffer = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.length);
const MODES = ['off', 'test', 'on'];

/** A drawing target that moves and scales what hud-draw draws (the car's screen canvas has no scaled image copy). */
function shifted(c, ox, oy, k) {
    const p = (pts) => pts.map((q) => [ox + q[0] * k, oy + q[1] * k]);
    return {
        line: (a, b, x, y, w, col) => c.line(ox + a * k, oy + b * k, ox + x * k, oy + y * k, w * k, col),
        quad: (pts, col) => c.quad(p(pts), col),
        stroke: (pts, w, col) => c.stroke(p(pts), w * k, col),
        text: (s, x, y, size, col, opts) => c.text(s, ox + x * k, oy + y * k, size * k, col, opts),
    };
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const live = {};                                   // fuel (L), battery (%) from the extra watches
        let batSeen = 0;
        const extra = {
            'de.bmw.infotainment.KombiIF': {
                statusRangeTankStatus: (v) => {
                    const f = v && v.fluidLevelFuelTank;
                    if (typeof f === 'number' && f > 0 && f < 255) live.fuel = f;
                },
            },
            'de.bmw.infotainment.drivingexcitement.Efficiencytainment2': {
                statusChargeOfBatteryHybrid: (v) => {
                    if (batSeen < 6) { batSeen++; log.info('battery charge raw: ' + JSON.stringify(v)); }
                    const k = v && typeof v === 'object' ? Object.keys(v).find((x) => typeof v[x] === 'number') : null;
                    const n = k ? v[k] : typeof v === 'number' ? v : null;
                    if (typeof n === 'number' && n >= 0 && n <= 100) live.battery = n;
                },
            },
        };
        const car = new Car(ctx, ['rpm', 'speed', 'gear', 'torque', 'condition'], extra);
        car.setRedline(settings.get('redline'));

        const mode = () => (MODES.indexOf(settings.get('hud')) >= 0 ? settings.get('hud') : 'test');
        const num = (k, d) => { const v = Number(settings.get(k)); return isFinite(v) ? v : d; };

        /** What the picture shows now (live values, or the demo drive's). */
        const frameData = () => {
            const d = car.data();
            const out = { rpm: d.rpm, speed: d.speed, gear: d.gear, stage: d.stage, torque: d.torque, fuel: live.fuel, battery: live.battery };
            if (d.demo) { out.fuel = 42; out.battery = 62; }
            return out;
        };
        const drawOpts = () => ({
            redline: num('redline', 6500), mph: settings.get('speedUnit') === 'mph',
            show: { fuel: settings.get('showFuel') !== false, battery: settings.get('showBattery') !== false, power: settings.get('showPower') !== false },
        });
        /** Where the picture shows in the HUD's 800x480 scene. */
        const placeOf = () => {
            const k = clamp(num('hudSize', 100), 40, 160) / 100;
            const w = Math.round(IW * k), h = Math.round(IH * k);
            return { x: clamp(Math.round((SCENE.w - w) / 2 + clamp(num('hudX', 0), -300, 300)), 0, SCENE.w - w),
                y: clamp(BASE_Y + clamp(num('hudY', 0), -150, 250), 0, SCENE.h - h), w, h };
        };

        /* ---------- the HUD layer ---------- */
        const claim = new HudClaim('harry_hud', log);
        let cr = null, layer = 0, shown = '', target = null, first = true, lastKey = '', timer = null;
        const cv = new Canvas(IW, IH);

        const connect = () => {
            if (cr) return;
            if (!ClusterRender) { log.warn('hud: cluster_render_client.js is missing from the app'); return; }
            cr = new ClusterRender('harry_hud');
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
        const dropLayer = () => { stopTimer(); if (cr && layer) cr.drop(layer); layer = 0; shown = ''; };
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
            Draw.drawHud(sc, Object.assign(frameData(), { rpm: 3200, speed: 112, gear: 3, torque: 350, fuel: 42, battery: 62 }), drawOpts());
            big.strokeRoundRect(r.x, r.y, r.w, r.h, 4, 1, withAlpha('#4FD6FF', 0.7));
            big.blit(sc.canvas, r.x, r.y);
            if (!cr.pixels(layer, null, asBuffer(big.d))) log.warn('hud: test pattern pixels refused');
            shown = 'test';
            log.info('hud: test pattern up (' + r.w + 'x' + r.h + ' at ' + r.x + ',' + r.y + ')');
        };

        const showHud = () => {
            if (shown === 'hud') { const r = placeOf(); cr.set(layer, r); return; }
            dropLayer();
            const r = placeOf();
            const fps = clamp(num('hudFps', 10), 2, 30);
            layer = cr.image({ target: 'hud', klass: 'overlay', z: 0, x: r.x, y: r.y, w: r.w, h: r.h, iw: IW, ih: IH, fps, sampling: 'bilinear' });
            if (!layer) { log.warn('hud: layer refused by the client'); return; }
            shown = 'hud'; first = true; lastKey = '';
            timer = setInterval(tick, Math.round(1000 / fps));
            log.info('hud: on, ' + r.w + 'x' + r.h + ' at ' + r.x + ',' + r.y + ', ' + fps + ' fps');
        };

        const keyOf = (f, o) => {
            const r = (v, s) => (typeof v === 'number' && isFinite(v) ? Math.round(v / s) : '-');
            return [r(f.rpm, 50), r(f.speed, 1), f.gear, f.stage, r(f.torque, 5), r(f.fuel, 1), r(f.battery, 1), o.mph, o.redline, o.show.fuel, o.show.battery, o.show.power].join('|');
        };
        function tick() {
            try {
                if (!cr || !layer || shown !== 'hud') return;
                if (paused()) { first = true; lastKey = ''; return; }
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
            if (key === 'redline') car.setRedline(num('redline', 6500));
            if (shown === 'test') shown = '';                           // redraw the pattern with the new size / position
            if (key === 'hudFps' && shown === 'hud') shown = '';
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
            if (m === 'test') return 'HUD: test pattern up. Set Size and Position, then switch to On';
            if (paused()) return 'HUD: giving way to BMW';
            return 'HUD: on';
        };
        ctx.onTab && ctx.onTab(() => {});
        ui.onClick('BTN_ACTION', () => { settings.set('hud', MODES[(MODES.indexOf(mode()) + 1) % MODES.length]); label(); });
        const label = () => ui.text('BTN_ACTION', 'HUD: ' + (mode() === 'on' ? 'On' : mode() === 'test' ? 'Test' : 'Off'));
        label();
        ctx.loop('MAIN', 5, async () => {
            const t = ctx.theme(), c = ctx.canvas(1600, 520).clear(t.bg);
            c.text('Harry HUD', 40, 70, 44, t.text, { font: 'bold', literal: true });
            c.text(status(), 40, 120, 26, t.dim, { literal: true });
            c.fillRect(40, 160, IW * 2 + 40, IH * 2 + 40, '#000000');
            Draw.drawHud(shifted(c, 60, 180, 2), frameData(), drawOpts());
            const d = car.data();
            c.text((d.demo ? 'Demo data' : 'Live car data'), 40, 500, 22, t.dim, { literal: true });
            await ui.image('MAIN_GFX', c);
        });
    },
});
