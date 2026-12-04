// Télécharge scrcpy (qui inclut adb) dans vendor/scrcpy : Windows, macOS (Apple Silicon ou Intel) ou Linux.
// L'archive est vérifiée avec la somme SHA-256 publiée par scrcpy avant d'être extraite.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = '5.0.1';
const BASE = `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}`;

// Quelle archive pour cette machine (MOBIL_SCRCPY_TARGET permet de forcer, ex. « macos-x86_64 » en CI).
function pickTarget() {
  if (process.env.MOBIL_SCRCPY_TARGET) return process.env.MOBIL_SCRCPY_TARGET;
  if (process.platform === 'win32') return process.arch === 'arm64' ? 'winarm64' : 'win64';
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64';
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x86_64';
  return null;
}
const TARGET = pickTarget();
const IS_WIN = TARGET && TARGET.startsWith('win');
const FILE = TARGET ? `scrcpy-${TARGET}-v${VERSION}.${IS_WIN ? 'zip' : 'tar.gz'}` : null;
const root = path.join(__dirname, '..');
const vendor = path.join(root, 'vendor');
const target = path.join(vendor, 'scrcpy');
const archive = path.join(vendor, IS_WIN ? 'scrcpy.zip' : 'scrcpy.tar.gz');

if (!TARGET) {
  console.log("Système non pris en charge : installe scrcpy et adb avec ton gestionnaire de paquets (ex. « brew install scrcpy android-platform-tools »).");
  process.exit(0);
}
if (fs.existsSync(path.join(target, IS_WIN ? 'scrcpy.exe' : 'scrcpy'))) {
  console.log('scrcpy est déjà installé dans vendor/scrcpy.');
  process.exit(0);
}
function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'mobil-setup' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && redirects > 0) {
        res.resume();
        return resolve(download(res.headers.location, dest, redirects - 1));
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', c => {
        got += c.length;
        if (total) process.stdout.write(`\rTéléchargement… ${Math.round(got / total * 100)} %`);
      });
      res.pipe(out);
      out.on('finish', () => { process.stdout.write('\n'); out.close(resolve); });
      out.on('error', reject);
    }).on('error', reject);
  });
}

function sha256(file) {
  return require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Windows 10+ fournit tar.exe (qui sait lire les .zip) ; sinon on se rabat sur PowerShell. macOS / Linux : tar.
function extract(zipPath, dest) {
  if (!IS_WIN) {
    execFileSync('tar', ['-xzf', zipPath, '-C', dest], { stdio: 'inherit' });
    return;
  }
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) {
    execFileSync(tar, ['-xf', zipPath, '-C', dest], { stdio: 'inherit' });
    return;
  }
  // PSModulePath vidé : évite de charger les modules de PowerShell 7 dans Windows PowerShell 5.
  const env = { ...process.env };
  delete env.PSModulePath;
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${dest}' -Force`], { stdio: 'inherit', env });
}

(async () => {
  fs.mkdirSync(vendor, { recursive: true });
  console.log(`Téléchargement de scrcpy ${VERSION} (${TARGET})…`);
  await download(`${BASE}/${FILE}`, archive);
  const sums = path.join(vendor, 'SHA256SUMS.txt');
  await download(`${BASE}/SHA256SUMS.txt`, sums);
  const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/).find(l => l.trim().endsWith(FILE));
  fs.rmSync(sums, { force: true });
  if (!line) throw new Error(`Somme de contrôle introuvable pour ${FILE}`);
  if (line.trim().split(/\s+/)[0].toLowerCase() !== sha256(archive)) {
    fs.rmSync(archive, { force: true });
    throw new Error('Archive scrcpy corrompue ou modifiée (somme SHA-256 différente) : supprimée.');
  }
  console.log('Somme SHA-256 vérifiée. Extraction…');
  const tmp = path.join(vendor, 'tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  extract(archive, tmp);
  const inner = fs.readdirSync(tmp).find(n => n.startsWith('scrcpy'));
  if (!inner) throw new Error("Archive scrcpy inattendue : dossier introuvable après extraction");
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(path.join(tmp, inner), target);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  if (!IS_WIN) {
    for (const f of ['scrcpy', 'adb']) { try { fs.chmodSync(path.join(target, f), 0o755); } catch { /* absent */ } }
    // macOS : Gatekeeper bloque les binaires téléchargés non signés tant qu'ils portent l'attribut de quarantaine.
    if (process.platform === 'darwin') { try { execFileSync('xattr', ['-dr', 'com.apple.quarantine', target]); } catch { /* pas d'attribut */ } }
  }
  console.log('OK : scrcpy et adb sont prêts dans vendor/scrcpy. Lance maintenant « npm start ».');
})().catch(err => {
  console.error('\nÉchec :', err.message);
  process.exit(1);
});
