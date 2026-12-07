'use strict';
/**
 * HT ETA Test - shows what the car's guidance reports about the trip while a route runs: arrival time, time left and
 * distance left (from CarPlay's waypoints, or BMW's own navigation). Read only; it draws nothing on the HUD.
 * A separate app on purpose, so a failure here cannot touch HT HUD Pro's gauges. The reader is shared/route_eta.js
 * (adapted from arefahmad/idrive7-apps ETA Bar, MIT).
 */
const mgu = require('./kit/mgu');
const RouteEta = require('./route_eta');

const W = 1600, H = 520;

mgu.run({
    start(ctx) {
        const { ui, log } = ctx;
        let eta = null, err = '';
        try { eta = RouteEta.start(ctx, log); } catch (e) { err = 'reader off: ' + (e && e.message || e); log.info(err); }
        ui.onClick('BTN_ACTION', () => { /* the screen redraws by itself */ });
        ctx.loop('MAIN', 2, async () => {
            const t = ctx.theme(), c = ctx.canvas(W, H).clear(t.bg);
            c.text('HT ETA Test', 40, 70, 44, t.text, { font: 'bold', literal: true });
            c.text('What the car says about the trip while a route runs (Apple Maps on CarPlay, or BMW navigation).', 40, 120, 24, t.dim, { literal: true });
            const g = eta ? eta.get() : null, hm = (x) => (x ? ('0' + x.h).slice(-2) + ':' + ('0' + x.m).slice(-2) : '--');
            if (g) {
                c.text('Arrival ' + hm(g.arrival), 40, 230, 72, t.text, { font: 'bold', literal: true });
                c.text((g.min !== null ? g.min + ' min left' : 'time left: --') + '    ' + (g.km !== null ? g.km.toFixed(1) + ' km left' : 'distance: --'), 40, 310, 44, t.text, { literal: true });
                c.text('from ' + g.src + ', ' + Math.round(g.age / 1000) + ' s old; the car sent ' + hm(g.payload), 40, 360, 26, t.dim, { literal: true });
            } else {
                c.text('No trip figures from the car yet.', 40, 230, 48, t.text, { font: 'bold', literal: true });
                c.text('Start guidance (Apple Maps on CarPlay, or BMW navigation).', 40, 290, 28, t.dim, { literal: true });
            }
            c.text(eta ? eta.info() : err, 40, 440, 24, t.text, { literal: true });
            c.text('Clock now: ' + hm({ h: new Date().getHours(), m: new Date().getMinutes() }), 40, 490, 22, t.dim, { literal: true });
            await ui.image('MAIN_GFX', c);
        });
    },
});
