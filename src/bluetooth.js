// Ports série Bluetooth (profil SPP). Sous Windows, chaque téléphone appairé
// qui propose le service « Mobil » apparaît comme un port COM « sortant ».
let SerialPort = null;
try { ({ SerialPort } = require('serialport')); } catch { /* module natif indisponible */ }

function available() { return !!SerialPort; }

function isBluetoothPort(p) {
  const id = `${p.pnpId || ''} ${p.manufacturer || ''} ${p.friendlyName || ''}`;
  return /BTHENUM|bluetooth|rfcomm/i.test(id) || /rfcomm/i.test(p.path || '');
}

async function listPorts() {
  if (!SerialPort) throw new Error('Le Bluetooth n\'est pas disponible dans cette version de Mobil.');
  const ports = await SerialPort.list();
  return ports.map(p => ({
    path: p.path,
    name: p.friendlyName || p.path,
    bluetooth: isBluetoothPort(p),
  })).sort((a, b) => (b.bluetooth - a.bluetooth) || a.path.localeCompare(b.path));
}

function openPort(path) {
  if (!SerialPort) return Promise.reject(new Error('Bluetooth indisponible'));
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
    port.open(err => {
      if (err) {
        const msg = /Access denied|busy/i.test(err.message)
          ? `Le port ${path} est déjà utilisé par une autre application.`
          : `Impossible d'ouvrir ${path} : ${err.message}`;
        return reject(new Error(msg));
      }
      resolve(port);
    });
  });
}

module.exports = { available, listPorts, openPort, isBluetoothPort };
