'use strict';
// xdrive-off.js: only the five allowed requests pass check(); frontOff() goes by the guard and the DSC's answers.
//   node kit/tools/test_xdrive_off.js
const path = require('path');
const Module = require('module');
const dir = path.join(__dirname, '..', 'runtime');
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };

// a stand-in Diag: replies come from a script
const diagPath = require.resolve(path.join(dir, 'diag'));
const real = require(diagPath);
const sent = []; let script = [];
class FakeDiag { constructor() {} async init() { return this; } get available() { return true; }
    async physical(t, sid, d) { sent.push([t, sid, d.slice()]); return script.length ? script.shift() : null; } }
require.cache[diagPath].exports = Object.assign({}, real, { Diag: FakeDiag });
const { XDriveLink, check, KNOWN } = require(path.join(dir, 'xdrive-off'));

const bad = [[0x29, 0x2E, [0xDB, 0xE1, 0x01]], [0x19, 0x2E, [0xDB, 0xE1, 0x00]], [0x29, 0x2E, [0xDB, 0xE2, 0x00]], [0x29, 0x10, [0x02]],
    [0x19, 0x10, [0x03]], [0x29, 0x27, [0x01]], [0x29, 0x31, [0x01, 0x02, 0x03]], [0x12, 0x22, [0xF1, 0x50]], [0x29, 0x22, [0xDB, 0x32]],
    [0x29, 0x14, [0xFF, 0xFF, 0xFF]], [0x29, 0x2F, [0xDB, 0xE1, 0x03]], [0xDF, 0x22, [0xF1, 0x50]], [0x29, 0x2E, [0xDB, 0xE1]]];
bad.forEach(([t, s, d]) => { let thrown = false; try { check(t, s, d); } catch (e) { thrown = true; } ok(thrown, 'refused ' + t.toString(16) + ' ' + s.toString(16) + ' ' + d.join(',')); });
[[0x29, 0x22, [0xF1, 0x50]], [0x19, 0x22, [0xF1, 0x50]], [0x29, 0x22, [0xDB, 0xE1]], [0x19, 0x22, [0xDB, 0x32]], [0x29, 0x2E, [0xDB, 0xE1, 0x00]], [0x29, 0x10, [0x03]]]
    .forEach(([t, s, d]) => { let thrown = false; try { check(t, s, d); } catch (e) { thrown = true; } ok(!thrown, 'allowed ' + t.toString(16) + ' ' + s.toString(16)); });

const log = { info() {}, warn() {} };
(async () => {
    const link = new XDriveLink({}, log);
    // state(): both versions, function on, state word 0x21, front 125 Nm (raw 500)
    script = [[0x62, 0xF1, 0x50, 0x0F, 0x25, 0x10], [0x62, 0xF1, 0x50, 0x0F, 0x29, 0xE0], [0x62, 0xDB, 0xE1, 0x01],
        [0x62, 0xDB, 0x32, 0x01, 0xF4, 0, 0, 0, 0, 0x00, 0x21]];
    let s = await link.state();
    ok(s.dsc === KNOWN.dsc && s.lmv === KNOWN.lmv && XDriveLink.known(s) && s.on === 1 && s.qual === 0x21 && s.frontNm === 125, 'state parsed');
    ok(!XDriveLink.known({ dsc: 0x0F2511, lmv: KNOWN.lmv }), 'another DSC version is not known');
    // a refused read gives a failure text, no throw
    script = [[0x7F, 0x22, 0x31]]; s = await link.state(); ok(/refused/.test(s.failure), 'a refusal is reported');

    // write: accepted at once
    sent.length = 0; script = [[0x6E, 0xDB, 0xE1]];
    let r = await link.frontOff(() => null);
    ok(r.accepted && sent.length === 1 && sent[0][1] === 0x2E, 'accepted: one write');
    // guard says stop before the first request: nothing is sent
    sent.length = 0; r = await link.frontOff(() => 'speed is not zero');
    ok(!r.sent && !r.accepted && sent.length === 0, 'guard stops before sending');
    // "not in this session": 10 03 then one repeat
    sent.length = 0; script = [[0x7F, 0x2E, 0x7E], [0x50, 0x03], [0x6E, 0xDB, 0xE1]];
    r = await link.frontOff(() => null);
    ok(r.accepted && sent.map((x) => x[1]).join() === '46,16,46', 'extended session once, then the repeat');
    // guard turns bad after the session request: no repeat
    sent.length = 0; script = [[0x7F, 0x2E, 0x7E], [0x50, 0x03]]; let n = 0;
    r = await link.frontOff(() => (++n >= 3 ? 'the parking brake was released' : null));
    ok(!r.accepted && sent.length === 2, 'guard stops the repeat');
    // security access refusal is not retried
    sent.length = 0; script = [[0x7F, 0x2E, 0x33]]; r = await link.frontOff(() => null);
    ok(!r.accepted && /security access/.test(r.note) && sent.length === 1, 'NRC 33 explained, not retried');
    // no answer: not accepted, one request only
    sent.length = 0; script = []; r = await link.frontOff(() => null);
    ok(!r.accepted && sent.length === 1, 'no answer: one request');
    console.log(fails ? fails + ' of ' + checks + ' checks FAILED' : 'all ' + checks + ' checks passed');
    process.exit(fails ? 1 : 0);
})();
