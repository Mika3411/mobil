// Fenêtre « Écran du téléphone » sans débogage : les images et les commandes passent par Ma Voix Compagnon
// (liaison Wi‑Fi chiffrée), et non par adb/scrcpy. Une fenêtre par téléphone.
const path = require('path');

// Seules commandes que la fenêtre peut envoyer au compagnon.
const COMMANDS = new Set(['screen.status', 'screen.start', 'screen.stop', 'screen.wake', 'screen.tap', 'screen.long',
  'screen.swipe', 'screen.key', 'screen.text', 'screen.erase', 'screen.enter']);
const KEYS = new Set(['back', 'home', 'recents', 'notifications', 'quick', 'power', 'lock', 'shot']);

const num01 = v => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('Position invalide');
  return Math.min(1, Math.max(0, n));
};

/** Paramètres vérifiés pour chaque commande (rien d'autre ne passe). */
function cleanParams(cmd, p = {}) {
  switch (cmd) {
    case 'screen.tap':
    case 'screen.long':
      return { x: num01(p.x), y: num01(p.y) };
    case 'screen.swipe':
      return { x1: num01(p.x1), y1: num01(p.y1), x2: num01(p.x2), y2: num01(p.y2),
        ms: Math.round(Math.min(3000, Math.max(50, Number(p.ms) || 300))) };
    case 'screen.key':
      if (!KEYS.has(p.key)) throw new Error('Touche inconnue');
      return { key: p.key };
    case 'screen.text': {
      const text = String(p.text || '');
      if (!text || text.length > 5000) throw new Error('Texte vide ou trop long');
      return { text };
    }
    case 'screen.start':
      return {
        maxSize: Math.round(Math.min(2400, Math.max(480, Number(p.maxSize) || 1080))),
        fps: Math.round(Math.min(30, Math.max(1, Number(p.fps) || 8))),
        quality: Math.round(Math.min(90, Math.max(20, Number(p.quality) || 55))),
      };
    default:
      return {};
  }
}

/**
 * Branche la fenêtre dans l'app : handle('ecran:open'), IPC de la fenêtre, transfert des images.
 * deps = { BrowserWindow, ipcMain, handle, getLink, appDir }
 */
function setupEcran({ BrowserWindow, ipcMain, handle, getLink, appDir }) {
  const wins = new Map(); // serial -> BrowserWindow
  const serialOf = sender => {
    for (const [serial, w] of wins) if (!w.isDestroyed() && w.webContents === sender) return serial;
    return null;
  };

  function open(serial, title) {
    const link = getLink(serial);
    if (!link || !link.connected) throw new Error("Ma Voix Compagnon n'est pas relié à ce téléphone");
    const old = wins.get(serial);
    if (old && !old.isDestroyed()) { old.show(); old.focus(); return true; }
    const w = new BrowserWindow({
      width: 940, height: 980, minWidth: 760, minHeight: 600,
      title: `${title || 'Téléphone'} – écran`, backgroundColor: '#0b0e14', autoHideMenuBar: true,
      webPreferences: { preload: path.join(appDir, 'ecran-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    wins.set(serial, w);
    const onEvent = (event, data) => {
      if (w.isDestroyed()) return;
      if (event === 'screen.frame') w.webContents.send('ecran:frame', data);
      else if (event === 'screen.state') w.webContents.send('ecran:state', data);
    };
    const onState = st => { if (!st.connected && !w.isDestroyed()) w.webContents.send('ecran:lost', null); };
    link.on('event', onEvent);
    link.on('state', onState);
    w.on('closed', () => {
      link.removeListener('event', onEvent);
      link.removeListener('state', onState);
      if (wins.get(serial) === w) wins.delete(serial);
      if (link.connected) link.request('screen.stop', {}).catch(() => {});
    });
    w.loadFile(path.join(appDir, 'renderer', 'ecran.html'));
    return true;
  }

  handle('ecran:open', (serial, title) => open(String(serial || ''), String(title || '')));
  handle('ecran:running', () => [...wins.keys()]);

  // Commandes venant de la fenêtre elle-même : le téléphone visé est celui de la fenêtre, jamais un autre.
  ipcMain.handle('ecran:cmd', async (e, cmd, params) => {
    try {
      const serial = serialOf(e.sender);
      if (!serial) throw new Error('Fenêtre inconnue');
      if (!COMMANDS.has(cmd)) throw new Error('Commande non autorisée');
      const link = getLink(serial);
      if (!link || !link.connected) throw new Error('Téléphone déconnecté');
      const timeout = cmd === 'screen.start' ? 12000 : 8000;
      return { ok: true, data: await link.request(cmd, cleanParams(cmd, params), timeout) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('ecran:close', e => {
    const serial = serialOf(e.sender);
    const w = serial && wins.get(serial);
    if (w && !w.isDestroyed()) w.close();
    return true;
  });

  return { open, windows: wins };
}

module.exports = { setupEcran, cleanParams, COMMANDS };
