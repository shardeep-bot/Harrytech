'use strict';
/**
 * ev_power.js - the electric motor's power and torque, measured, for the HUD's torque and power dials (0.7.4 / 0.11.4).
 *
 * Before this the electric part was only an estimate from the cluster's eDRIVE needle, and in ELECTRIC mode the dials
 * could sit at 0. Now the hybrid battery's own power is read from the battery unit (SME 0x07), the way Redline and
 * eDrive do it on an X5 45e: pack voltage (DDB4 / DD68 / DD66 / DDEF / E54D) x current (DD69), + = the battery drives.
 *
 *   motor kW  = battery kW - what the rest of the car draws (AUX_KW), never below 0
 *   motor rpm = the engine's rpm when it runs (the motor sits on the same shaft), else from the speed and the gear
 *               (8-speed ratios, final drive, tyre)
 *   motor Nm  = kW x 9549 / rpm, at most the motor's peak (265 Nm); slow or no gear known: the needle's share x 265
 *
 * With no battery reading (older than STALE_MS) the needle estimate is used, as before.
 * Read-only UDS 22 reads on the link the HUD already has to the battery unit. Never throws.
 */
const HV_V = [
    { ecu: 0x07, did: 'DDB4', bytes: 2, factor: 0.01, min: 150, max: 500, timeoutMs: 600 },
    { ecu: 0x07, did: 'DD68', bytes: 2, factor: 0.01, min: 150, max: 500, timeoutMs: 800 },
    { ecu: 0x07, did: 'DD66', bytes: 2, factor: 0.01, min: 150, max: 500, timeoutMs: 800 },
    { ecu: 0x07, did: 'DDEF', bytes: 2, factor: 1, min: 150, max: 500, timeoutMs: 800 },
    { ecu: 0x07, did: 'E54D', bytes: 2, factor: 0.01, min: 150, max: 500, timeoutMs: 600 },
];
const HV_A = { ecu: 0x07, did: 'DD69', bytes: 4, factor: 0.01, signed: true, min: -800, max: 800, timeoutMs: 600 };
const POWER_SIGN = -1;            // kW = V x A / 1000 x -1 (+ = the battery gives power), as eDrive and Redline
const STALE_MS = 3000;
const AUX_KW = 1.2;               // 12 V, pumps, fans: drawn from the battery while the motor gives nothing
const RATIOS = [0, 5.0, 3.2, 2.143, 1.72, 1.313, 1.0, 0.823, 0.64];   // ZF 8HP
const FINAL = 3.15, TYRE_M = 2.33;                                       // X5 45e final drive, 275/45 R20 roll length

const isN = (v) => typeof v === 'number' && isFinite(v);

function createEvPower(rd, log) {
    const st = { kw: null, at: 0, volts: null, amps: null, pick: -1, miss: 0, tries: 0, logged: 0, worked: false };
    /** one power read (call every ~500 ms while the HUD shows); resolves true when a reading came */
    async function poll() {
        try {
            let volts = null;
            if (st.pick >= 0 && st.miss < 4) volts = await rd.read(HV_V[st.pick]);
            else {
                for (let i = 0; i < HV_V.length && volts === null; i++) {
                    const v = await rd.read(HV_V[i]);
                    if (isN(v)) { volts = v; st.pick = i; }
                }
            }
            const amps = isN(volts) ? await rd.read(HV_A) : null;
            if (isN(volts) && isN(amps)) {
                st.volts = volts; st.amps = amps; st.kw = volts * amps / 1000 * POWER_SIGN; st.at = Date.now(); st.miss = 0;
                if (!st.worked) { st.worked = true; log.info('electric power: the battery unit answers (' + HV_V[st.pick].did + ' x DD69): ' + st.kw.toFixed(1) + ' kW'); }
                return true;
            }
            st.miss++;
            if (st.miss === 5 && !st.worked) log.info('electric power: the battery unit gives no power reading, the eDRIVE needle estimate is used');
            return false;
        } catch (e) { st.miss++; return false; }
    }
    /** the battery's kW now, or null when there is no fresh reading */
    const batteryKw = (now) => (st.at && (now || Date.now()) - st.at < STALE_MS ? st.kw : null);
    /** the motor's rpm: the engine's when it runs, else from the speed and the gear (null if neither) */
    const motorRpm = (d) => {
        if (isN(d.rpm) && d.rpm >= 400) return d.rpm;
        if (isN(d.speed) && isN(d.gear) && d.gear >= 1 && d.gear <= 8) return d.speed / 3.6 / TYRE_M * 60 * RATIOS[d.gear] * FINAL;
        return null;
    };
    /**
     * The electric part: { kw, nm, src: 'battery' | 'needle' | null }. d = car.data(); needle = the eDRIVE drive share
     * 0..1 (or 0); peaks = { nm, kw } the motor's own.
     */
    function motor(d, needle, peaks, now) {
        const b = batteryKw(now);
        if (b !== null) {
            const kw = Math.max(0, Math.min(peaks.kw * 1.5, b - AUX_KW));
            const rpm = motorRpm(d);
            let nm;
            if (kw <= 0) nm = 0;
            else if (rpm !== null && rpm >= 300) nm = Math.min(peaks.nm, kw * 9549 / rpm);
            else nm = needle > 0 ? needle * peaks.nm : Math.min(peaks.nm, kw / peaks.kw * peaks.nm);
            return { kw, nm, src: 'battery' };
        }
        if (needle > 0) return { kw: needle * peaks.kw, nm: needle * peaks.nm, src: 'needle' };
        return { kw: 0, nm: 0, src: null };
    }
    function info(d, needle, torqueRaw) {
        const b = batteryKw();
        const r = motorRpm(d);
        return 'EV: battery ' + (b !== null ? b.toFixed(1) + ' kW (' + st.volts.toFixed(0) + ' V x ' + st.amps.toFixed(0) + ' A)' : st.worked ? 'no fresh reading' : 'no reading yet')
            + ' · needle ' + (isN(needle) ? Math.round(needle) + '%' : 'none') + ' · torque signal ' + (isN(torqueRaw) ? Math.round(torqueRaw) + ' Nm' : 'none')
            + ' · motor ' + (r !== null ? Math.round(r) : '--') + ' rpm';
    }
    return { poll, batteryKw, motorRpm, motor, info };
}

module.exports = { createEvPower, RATIOS, FINAL, TYRE_M, AUX_KW };
