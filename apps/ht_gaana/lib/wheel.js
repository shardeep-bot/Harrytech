'use strict';
/** wheel.js - the steering wheel's skip, on release: next (1) or previous (-1) song, while Gaana plays (as in HT IPTV Pro). Node 8. */
const IFACE = 'de.bmw.infotainment.controlelements.SteeringWheelPushButton', FIELD = 'statusSearchSwitch1';
function createWheel(o) {
    let down = 0;
    return (v) => {
        const s = v && typeof v === 'object' ? v.operationPushButtonAudioAutomaticTuningSteeringWheel : v;
        if (typeof s !== 'string') return;
        if (/SKIP_RECHTS/.test(s)) down = 1; else if (/SKIP_LINKS/.test(s)) down = -1;
        else if (/KEINE_AKTION/.test(s) && down) { const d = down; down = 0; if (o.active()) o.skip(d); }
    };
}
module.exports = { createWheel, IFACE, FIELD };
