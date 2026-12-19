'use strict';
/**
 * hud-draw.js - HT HUD Max's picture. Three looks, chosen with the "Look" setting (o.look):
 *   max1  the first look (hud-draw1.js): angled rev bar, two tick dials, small bold text
 *   max2  the clean grid (hud-draw2.js): Barlow SemiCondensed at five sizes, a big gear between two thin rings
 *   max3  Max 2 plus extra parts that start switched off (torque line, power line, torque text, HP text), turned on in the Layout editor
 * This file only picks the look; every export has the same shape in each.
 */
const D1 = require('./hud-draw1');
const D2 = require('./hud-draw2');

const LOOKS = ['max1', 'max2', 'max3'];
// the Configurator's tabs: the parts by function
const GROUPS = [
    ['ENGINE', ['rev', 'torque', 'power', 'torqueText', 'powerText', 'mBar', 'rpmL', 'torqueLine', 'powerLine', 'coolant', 'oil']],
    ['DRIVETRAIN', ['gear', 'source', 'mstripes', 'warm', 'warmGbx', 'warmOil', 'warmClt', 'rear', 'parking', 'bsLeft', 'bsRight', 'indLeft', 'indRight', 'tca']],
    ['ENERGY', ['strip', 'battery', 'volts', 'outside']],
    ['NAVIGATION', ['nav', 'alerts', 'avgZone', 'eta']],
    ['TRIP', ['avgCons1', 'avgCons2', 'avgSpeed1', 'tripTime', 'tripDist', 'tank', 'range']],
];
const lookOf = (o) => (o && LOOKS.indexOf(o.look) >= 0 ? o.look : 'max1');
const mod = (o) => (lookOf(o) === 'max1' ? D1 : D2);

module.exports = {
    LOOKS, lookOf,
    THEMES: D2.THEMES, IW: D2.IW, IH: D2.IH, SCENE: D2.SCENE, NAV_BOX: D2.NAV_BOX,
    gearText: D2.gearText, affine: D2.affine, boxWith: D2.boxWith, drawTestPattern: D2.drawTestPattern,
    PART_NAMES: Object.assign({}, D1.PART_NAMES, D2.PART_NAMES),
    partOrder: (o) => (lookOf(o) === 'max1' ? D1.PART_ORDER : lookOf(o) === 'max3' ? D2.PART_ORDER_3 : D2.PART_ORDER),
    groups: (o) => { const have = module.exports.partOrder(o); return GROUPS.map((g) => [g[0], g[1].filter((id) => have.indexOf(id) >= 0)]); },
    drawHud: (cv, d, o) => mod(o).drawHud(cv, d, o),
    partBoxes: (o) => mod(o).partBoxes(o),
    partTarget: (cv, id, o) => mod(o).partTarget(cv, id, o),
    baseBox: (id, o) => mod(o).baseBox(id, o),
};
