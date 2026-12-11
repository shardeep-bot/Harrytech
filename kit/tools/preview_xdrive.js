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
const a = mode === 'rwd' ? { rearPct: 100, frontNm: 0, rearNm: 346, frontKw: 0, rearKw: 101, mode: 'RWD (front clutch open)', from: 'x' }
    : { rearPct: 62, frontNm: 212, rearNm: 346, frontKw: 62, rearKw: 101, mode: 'AWD', from: 'transfer case + engine torque' };
const c = mode === 'none' ? {} : mode === 'parked' ? { pitch: 0.8, roll: 1.1, pitchRate: 0.4, rollRate: 0.2, yawRate: 0.0, steer: -3.3, rear: 0, gradAlong: 3152, gradAcross: 3406, speed: 0, raw: 'raw  steering 32694  ·  pitch 2053  ·  roll 32800  ·  yaw 32765' } : mode === 'crab' ? { pitch: 1.2, roll: -0.8, pitchRate: 0.3, rollRate: 1.1, yawRate: -4.5, steer: -40, rear: -1.2, speed: 4 } : { pitch: 7.4, roll: -12.6, pitchRate: -1.8, rollRate: 4.2, yawRate: 22.5, steer: 145, rear: -1.6, gradAlong: 33210, gradAcross: 32410, speed: 4, raw: 'steering {actualValueSteeringAngleDriver:38005,alive:7,crc:181}  ·  noCRC {actualValueSteeringAngleDriver:38005}', raw2: 'rates {wankgeschwindigkeitSchwerpunkt:32808,nickgeschwindigkeitSchwerpunkt:2048}  ·  {yawVelocityVehicle:32768}' };
drawScreen(cv, t, { a, c, unit: 'both', status: 'xDrive: ' + a.mode + '  ·  from ' + a.from, note: '' }, W);
play(cv.words(), real);
fs.writeFileSync(process.argv[2], Buffer.from(real.d));
