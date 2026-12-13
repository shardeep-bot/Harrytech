'use strict';
/**
 * hud-draw.js - HT HUD Pro's picture: one look ('pro', hud-draw-pro.js, the 0.9.16 look in parts). Same shape as HT HUD Max's
 * hud-draw.js, so the shared main.js (Configurator, layouts, saved slots) works unchanged.
 */
const DP = require('./hud-draw-pro');

const LOOKS = ['pro'];
// the Configurator's tabs: the parts by function
const GROUPS = [
    ['ENGINE', ['rev', 'rpmText', 'torque', 'power', 'torqueText', 'powerText', 'mBar']],
    ['DRIVETRAIN', ['gear', 'source', 'mstripes', 'warm', 'warmTemps', 'rear', 'parking', 'bsLeft', 'bsRight', 'tca']],
    ['ENERGY', ['strip', 'battery', 'volts', 'outside']],
    ['NAVIGATION', ['nav', 'eta', 'alerts', 'avgZone']],
];
const lookOf = () => 'pro';
// the Configurator's zone shading for this layout (picture pixels)
const ZONES = [
    { x: 4, y: 4, w: 552, h: 40, name: 'STATUS', lx: 280, ly: 20, al: 'center', col: '#5A8CFF' },
    { x: 4, y: 46, w: 552, h: 34, name: 'REVS', lx: 552, ly: 76, al: 'right', col: '#3DFF93' },
    { x: 114, y: 82, w: 218, h: 154, name: 'NAVIGATION', lx: 118, ly: 92, al: 'left', col: '#FFD12E' },
    { x: 340, y: 82, w: 216, h: 118, name: 'GAUGES', lx: 552, ly: 92, al: 'right', col: '#3DFF93' },
    { x: 340, y: 202, w: 216, h: 74, name: 'ETA / ALERTS', lx: 552, ly: 273, al: 'right', col: '#FF5A5A' },
];

module.exports = {
    LOOKS, lookOf, ZONES,
    THEMES: DP.THEMES, IW: DP.IW, IH: DP.IH, SCENE: DP.SCENE, NAV_BOX: DP.NAV_BOX,
    gearText: DP.gearText, affine: DP.affine, boxWith: DP.boxWith, drawTestPattern: DP.drawTestPattern,
    PART_NAMES: DP.PART_NAMES,
    partOrder: () => DP.PART_ORDER,
    groups: () => GROUPS.map((g) => [g[0], g[1].filter((id) => DP.PART_ORDER.indexOf(id) >= 0)]),
    drawHud: (cv, d, o) => DP.drawHud(cv, d, o),
    partBoxes: (o) => DP.partBoxes(o),
    partTarget: (cv, id, o) => DP.partTarget(cv, id, o),
    baseBox: (id, o) => DP.baseBox(id, o),
};
