'use strict';
/** fuel-knock-box.js - the Diagnostic page's FUEL & KNOCK box. f: {ron, ethanol, ronWhy, ethanolWhy} or null; k: knock.view() or null. */
function drawBox(c, x, y, w, h, f, k) {
    const O = { literal: true }, B = { font: 'bold', literal: true };
    const DIM = '#8A9099', TXT = '#E6E8EB', AMB = '#FF9F1A', RED = '#FF5A4E', GRN = '#3DFF93';
    const num = (v, d, unit) => (v === null || v === undefined ? '-' : v.toFixed(d) + (unit || ''));
    const knocking = !!(k && k.now);
    c.roundRect(x, y, w, h, 10, knocking ? RED : AMB); c.roundRect(x + 2, y + 2, w - 4, h - 4, 8, knocking ? '#3A1512' : '#17181C');
    const L = x + 14;
    c.text('FUEL & KNOCK', L, y + 24, 15, AMB, B);
    c.text(!k ? 'knock readings off' : k.now === null ? 'knock: ' + k.why + ' (engine running)' : '', x + w - 14, y + 24, 12, DIM, { align: 'right', literal: true });

    // fuel
    const ron = f && f.ron !== null ? String(f.ron) : '-', eth = f && f.ethanol !== null ? f.ethanol + ' %' : '-';
    c.text('RON', L, y + 52, 13, DIM, O); c.text(ron, L + 38, y + 54, 22, TXT, B);
    c.text('ETHANOL', L + 110, y + 52, 13, DIM, O); c.text(eth, L + 178, y + 54, 22, TXT, B);
    if (f && f.ethanol === null) c.text(f.ethanolWhy, L + 214, y + 52, 12, DIM, O);
    const q = k && k.quality;
    c.text('Refuellings by quality:  low ' + (q ? q[0] : '-') + '   medium ' + (q ? q[1] : '-') + '   high ' + (q ? q[2] : '-'), L, y + 76, 13, TXT, O);
    c.fillRect(L, y + 86, w - 28, 1, '#2A2E35');

    // knock
    c.text('KNOCK', L, y + 112, 13, DIM, O);
    c.text(!k || k.now === null ? '-' : k.now ? 'YES' : 'NO', L + 56, y + 114, 24, !k || k.now === null ? DIM : k.now ? RED : GRN, B);
    c.text('seen ' + (k && k.now !== null ? k.seen + 'x' : '-'), L + 130, y + 112, 13, TXT, O);
    c.text('timing pulled ' + num(k && k.retard, 1, '\u00B0') + (k && k.retard !== null && k.worst ? '  (most ' + num(k.worst, 1, '\u00B0') + ')' : ''), L + 210, y + 112, 13, TXT, O);
    c.text('learned correction ' + num(k && k.learned, 1, '\u00B0') + '     superknock cuts ' + num(k && k.cuts, 0), L, y + 136, 13, TXT, O);

    // per cylinder
    const col = (i) => L + 150 + i * ((w - 28 - 150) / 6);
    c.text('Cylinder', L, y + 162, 12, DIM, O);
    for (let i = 0; i < 6; i++) c.text(String(i + 1), col(i) + 36, y + 162, 12, DIM, { align: 'right', font: 'bold', literal: true });
    [['Ignition angle \u00B0', 'ign', 1], ['Behind best \u00B0 (calc.)', 'behind', 1], ['Knock sensor', 'sig', 2], ['Knock reference', 'ref', 2]].forEach((row, r) => {
        const yy = y + 182 + r * 19;
        c.text(row[0], L, yy, 12, DIM, O);
        for (let i = 0; i < 6; i++) {
            c.text(num(k && k[row[1]][i], row[2]), col(i) + 36, yy, 12, TXT, { align: 'right', literal: true });
        }
    });
}

module.exports = { drawBox };
