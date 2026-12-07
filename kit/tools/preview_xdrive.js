// Renders the HT xDrive screen with the software canvas to a PNG-able raw file: node kit/tools/preview_xdrive.js out.rgba [rwd|none]
const Module = require('module'), path = require('path'), fs = require('fs');
const rt = path.join(__dirname, '..', 'runtime');
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, ...r) { if (/^\.\/kit\//.test(req)) req = path.join(rt, req.slice(6)); return orig.call(this, req, ...r); };
const { Canvas } = require(path.join(rt, 'canvas.js'));
const themes = require(path.join(rt, 'themes.js'));
const { drawScreen } = require('../../apps/ht_xdrive/screen.js');
const t = Object.assign({ name: 'x' }, (themes.THEMES || themes)[Object.keys(themes.THEMES || themes)[1]] || {});
const { Recorder, play } = require(path.join(rt, 'record.js'));
const W = 1600, H = 520, real = new Canvas(W, H).clear(t.bg), cv = new Recorder(W, H);
const mode = process.argv[3] || 'awd';
const P = { fNm: 480, rNm: 610, fKw: 141, rKw: 183, sFn: 96, nFn: 1, sRn: 138, nRn: 1, sFk: 28, nFk: 1, sRk: 40, nRk: 1, sPct: 59, nPct: 1 };
const a = mode === 'rwd' ? { rearPct: 100, frontNm: 0, rearNm: 346, frontKw: 0, rearKw: 101, mode: 'RWD (front clutch open)', from: 'x' }
    : { rearPct: 62, frontNm: 212, rearNm: 346, frontKw: 62, rearKw: 101, mode: 'AWD', from: 'transfer case + engine torque' };
drawScreen(cv, t, { a, P, unit: 'both', since: new Date(2026, 11, 7, 14, 32), status: 'xDrive: ' + a.mode + '  ·  from ' + a.from, note: '' }, W);
play(cv.words(), real);
fs.writeFileSync(process.argv[2], Buffer.from(real.d));
