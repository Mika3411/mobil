// Lance scrcpy pour afficher et contrôler l'écran du téléphone dans une fenêtre.
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');

class Mirror extends EventEmitter {
  constructor() {
    super();
    this.scrcpyPath = 'scrcpy';
    this.adbPath = 'adb';
    this.sessions = new Map(); // clé -> process (clé = serial pour l'écran, serial#paquet pour une app)
    this.displays = new Map(); // clé -> numéro d'écran virtuel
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
    // Mode compatible : clavier et souris vus par le téléphone comme de vrais périphériques (HID).
    if (opts.hid && !opts.readOnly) args.push('--keyboard=uhid', '--mouse=uhid');
    if (opts.recordPath) args.push('--record', opts.recordPath);
    // Une seule app sur un écran virtuel : l'écran du téléphone reste libre.
    if (opts.app) {
      if (!/^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/.test(opts.app)) throw new Error('Application inconnue');
      // « local » : le clavier Android s'affiche dans la fenêtre de l'app (sinon il n'apparaît nulle part).
      args.push('--new-display', `--start-app=${opts.app}`, '--no-vd-destroy-content', '--display-ime-policy=local');
    }
    for (const [k, flag] of [['windowX', '--window-x'], ['windowY', '--window-y'], ['windowHeight', '--window-height']]) {
      if (Number.isFinite(opts[k])) args.push(flag, String(Math.round(opts[k])));
    }
    return args;
  }

  start(serial, opts, title, key = serial) {
    if (this.sessions.has(key)) return false;
    const proc = spawn(this.scrcpyPath, this.buildArgs(serial, opts, title), {
      env: { ...process.env, ADB: this.adbPath },
      // Cache la console de scrcpy (et celle d'adb qu'il lance) ; la fenêtre de l'écran reste visible.
      windowsHide: true,
    });
    let errText = '';
    proc.stderr.on('data', d => { errText = (errText + d.toString()).slice(-2000); this.noteDisplay(key, d.toString()); });
    // scrcpy écrit aussi ses informations sur la sortie standard : on la lit (sinon le tampon finirait par bloquer).
    if (proc.stdout) proc.stdout.on('data', d => this.noteDisplay(key, d.toString()));
    const app = (opts && opts.app) || null;
    proc.on('error', err => {
      if (this.sessions.get(key) !== proc) return;
      this.sessions.delete(key);
      const msg = err.code === 'ENOENT' ? "scrcpy introuvable. Lance « npm run setup » pour l'installer." : err.message;
      this.emit('stopped', { serial, key, app, error: msg });
    });
    proc.on('exit', code => {
      if (this.sessions.get(key) !== proc) return;
      this.sessions.delete(key);
      this.displays.delete(key);
      const lastErr = errText.split(/\r?\n/).filter(l => /ERROR/.test(l)).pop();
      this.emit('stopped', { serial, key, app, error: code ? (lastErr || `scrcpy s'est arrêté (code ${code})`) : null });
    });
    this.sessions.set(key, proc);
    this.emit('started', { serial, key, app });
    return true;
  }

  stop(key) {
    const p = this.sessions.get(key);
    if (p) p.kill();
  }

  stopAll() {
    for (const p of this.sessions.values()) p.kill();
  }

  running() { return [...this.sessions.keys()]; }

  /** Numéro de l'écran Android affiché par une session : 0 pour l'écran du téléphone, sinon l'écran virtuel. */
  displayId(key) { return this.displays.get(key) ?? 0; }

  noteDisplay(key, text) {
    const m = /New display:.*\(id=(\d+)\)/.exec(text);
    if (m) this.displays.set(key, Number(m[1]));
  }

  pid(serial) { const p = this.sessions.get(serial); return p ? p.pid : 0; }
}

/**
 * Sortie de « scrcpy --list-apps » : «  * Libellé   paquet » (app système) ou «  - Libellé   paquet » (app installée)
 * -> [{ label, pkg, system }], triées par libellé.
 */
function parseAppList(out) {
  const apps = [];
  const seen = new Set();
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^\s*([*-])\s+(.+?)\s+([A-Za-z][\w]*(?:\.[A-Za-z_][\w]*)+)\s*$/.exec(line);
    if (!m || seen.has(m[3])) continue;
    seen.add(m[3]);
    apps.push({ label: m[2].trim(), pkg: m[3], system: m[1] === '*' });
  }
  return apps.sort((a, b) => a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' }));
}

/** Liste des applications du téléphone (via scrcpy, qui les lit côté Android). */
Mirror.prototype.listApps = function listApps(serial) {
  return new Promise((resolve, reject) => {
    execFile(this.scrcpyPath, ['-s', serial, '--list-apps'], {
      env: { ...process.env, ADB: this.adbPath }, windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      const apps = parseAppList(`${stdout}\n${stderr}`);
      if (apps.length) resolve(apps);
      else reject(new Error(err ? "Impossible de lire la liste des applications" : 'Aucune application trouvée'));
    });
  });
};

module.exports = { Mirror, parseAppList };
