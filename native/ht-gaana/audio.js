'use strict';
/**
 * audio.js - audio-bridge as a child: the browser writes its sound into a pipe (ALSA's file plugin), the bridge plays
 * it into the car's CarLife input with about a second in reserve (control "m", src/audio_bridge.c). Node 8.
 */
const fs = require('fs'), path = require('path'), cp = require('child_process'), EventEmitter = require('events');
class Audio extends EventEmitter {
    constructor(o) { super(); this.o = o; this.child = null; this.ready = false; this.open = false; this.want = false; this.error = null; this.gone = false; }
    /** -> what the browser needs: { args, env } */
    prepare() {
        const d = path.join(this.o.work, 'audio');
        try { fs.mkdirSync(d, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        this.fifo = path.join(d, 'pcm.fifo');
        try { fs.unlinkSync(this.fifo); } catch (e) { /* none left over */ }
        const conf = path.join(d, 'alsa.conf');
        fs.writeFileSync(conf, 'pcm.null { type null }\npcm.ht_file { type file slave.pcm null file "' + this.fifo + '" format raw }\npcm.ht_gaana { type plug slave { pcm ht_file rate 48000 channels 2 format S16_LE } }\n', { mode: 0o600 });
        return { args: ['--alsa-output-device=ht_gaana'], env: { ALSA_CONFIG_PATH: conf, PULSE_SERVER: 'unix:' + path.join(d, 'none') } };
    }
    start() {
        if (this.child || this.gone) return Promise.resolve(this.ready);
        const dev = 'plug:smartx:CarLifeMedia_CF_48_STEREO';
        const args = this.o.fixture ? ['--fifo', this.fifo, '--device', 'test', '--fixture']
            : ['--fifo', this.fifo, '--device', dev, '--lock', '/run/smartx/smartx_CarLifeMedia_CF_48_STEREO_p.lock', '--lock-gid', String(process.getgid())];
        const cmd = this.o.loader ? this.o.loader : this.o.binary;
        const c = this.child = cp.spawn(cmd, this.o.loader ? [this.o.binary].concat(args) : args, { stdio: ['pipe', 'pipe', 'ignore'], env: Object.assign({}, process.env, this.o.env || {}) });
        c.stdin.on('error', () => {});
        return new Promise((done) => {
            const t = setTimeout(() => done(false), 3000);
            let b = '';
            c.stdout.on('data', (d) => {
                b += d; let i;
                while ((i = b.indexOf('\n')) >= 0) {
                    const l = b.slice(0, i).trim(); b = b.slice(i + 1);
                    if (l === 'READY') { this.ready = true; this.error = null; this.say('m'); if (this.want) this.say('1'); clearTimeout(t); done(true); }
                    else if (l === 'OPEN') { this.open = true; this.error = null; this.emit('change'); }
                    else if (l === 'CLOSED') { this.open = false; this.emit('change'); }
                    else if (/^ERROR/.test(l)) { this.error = l.slice(6); this.open = false; this.emit('change'); this.again(); }
                }
            });
            const over = () => { if (this.child !== c) return; this.child = null; this.ready = false; this.open = false; clearTimeout(t); done(false); this.emit('change'); if (!this.gone) setTimeout(() => this.start(), 2000); };
            c.on('error', over); c.on('exit', over);
        });
    }
    say(s) { try { if (this.child) this.child.stdin.write(s + '\n'); } catch (e) { /* over() starts it again */ } }
    /** the car's input was busy or not there: asked again every 3 s while sound is wanted */
    again() { clearTimeout(this.retry); if (this.want && !this.gone) this.retry = setTimeout(() => { if (this.want && !this.open) this.say('1'); }, 3000); }
    set(on) { on = !!on; if (on === this.want) return; this.want = on; clearTimeout(this.retry); if (!on) this.error = null; this.say(on ? '1' : '0'); }
    stop() { this.gone = true; clearTimeout(this.retry); this.say('q'); }
}
module.exports = Audio;
