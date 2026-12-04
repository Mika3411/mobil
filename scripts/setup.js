// Télécharge scrcpy (qui inclut adb) pour Windows dans vendor/scrcpy.
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = '3.3.1';
const URL = `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}/scrcpy-win64-v${VERSION}.zip`;
const root = path.join(__dirname, '..');
const vendor = path.join(root, 'vendor');
const target = path.join(vendor, 'scrcpy');
const zip = path.join(vendor, 'scrcpy.zip');

if (process.platform !== 'win32') {
  console.log("Pas sous Windows : installe scrcpy et adb avec ton gestionnaire de paquets (ex. « apt install scrcpy adb » ou « brew install scrcpy android-platform-tools »).");
  process.exit(0);
}
if (fs.existsSync(path.join(target, 'scrcpy.exe'))) {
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

// Windows 10+ fournit tar.exe (qui sait lire les .zip) ; sinon on se rabat sur PowerShell.
function extract(zipPath, dest) {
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
  console.log(`Téléchargement de scrcpy ${VERSION}…`);
  await download(URL, zip);
  console.log('Extraction…');
  const tmp = path.join(vendor, 'tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  extract(zip, tmp);
  const inner = fs.readdirSync(tmp).find(n => n.startsWith('scrcpy'));
  if (!inner) throw new Error("Archive scrcpy inattendue : dossier introuvable après extraction");
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(path.join(tmp, inner), target);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(zip, { force: true });
  console.log('OK : scrcpy et adb sont prêts dans vendor/scrcpy. Lance maintenant « npm start ».');
})().catch(err => {
  console.error('\nÉchec :', err.message);
  process.exit(1);
});
