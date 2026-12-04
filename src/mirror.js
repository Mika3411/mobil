// Lance scrcpy pour afficher et contrôler l'écran du téléphone dans une fenêtre.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

class Mirror extends EventEmitter {
  constructor() {
    super();
    this.scrcpyPath = 'scrcpy';
    this.adbPath = 'adb';
    this.sessions = new Map(); // serial -> process
  }

  buildArgs(serial, opts = {}, title = 'Mobil') {
    const args = ['-s', serial, '--window-title', title];
    const maxSize = Number(opts.maxSize);
    if (maxSize > 0) args.push('--max-size', String(Math.min(maxSize, 4096)));
    const bitrate = Number(opts.bitrate);
    if (bitrate > 0) args.push('--video-bit-rate', `${Math.min(bitrate, 64)}M`);
    if (opts.screenOff) args.push('--turn-screen-off');
    if (opts.stayAwake) args.push('--stay-awake');
    if (opts.noAudio) args.push('--no-audio');
    if (opts.alwaysOnTop) args.push('--always-on-top');
    if (opts.readOnly) args.push('--no-control');
    if (opts.recordPath) args.push('--record', opts.recordPath);
    for (const [k, flag] of [['windowX', '--window-x'], ['windowY', '--window-y'], ['windowHeight', '--window-height']]) {
      if (Number.isFinite(opts[k])) args.push(flag, String(Math.round(opts[k])));
    }
    return args;
  }

  start(serial, opts, title) {
    if (this.sessions.has(serial)) return false;
    const proc = spawn(this.scrcpyPath, this.buildArgs(serial, opts, title), {
      env: { ...process.env, ADB: this.adbPath },
      // Cache la console de scrcpy (et celle d'adb qu'il lance) ; la fenêtre de l'écran reste visible.
      windowsHide: true,
    });
    let errText = '';
    proc.stderr.on('data', d => { errText = (errText + d.toString()).slice(-2000); });
    proc.on('error', err => {
      this.sessions.delete(serial);
      const msg = err.code === 'ENOENT' ? "scrcpy introuvable. Lance « npm run setup » pour l'installer." : err.message;
      this.emit('stopped', { serial, error: msg });
    });
    proc.on('exit', code => {
      if (!this.sessions.has(serial)) return;
      this.sessions.delete(serial);
      const lastErr = errText.split(/\r?\n/).filter(l => /ERROR/.test(l)).pop();
      this.emit('stopped', { serial, error: code ? (lastErr || `scrcpy s'est arrêté (code ${code})`) : null });
    });
    this.sessions.set(serial, proc);
    this.emit('started', { serial });
    return true;
  }

  stop(serial) {
    const p = this.sessions.get(serial);
    if (p) p.kill();
  }

  stopAll() {
    for (const p of this.sessions.values()) p.kill();
  }

  running() { return [...this.sessions.keys()]; }

  pid(serial) { const p = this.sessions.get(serial); return p ? p.pid : 0; }
}

module.exports = { Mirror };
