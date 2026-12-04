// Modes de connexion proposés dans l'interface (à garder identiques au MODES de main.js).
// Pour l'instant : câble USB, puis Wi‑Fi développeur seulement après le câble (« Passer en Wi‑Fi »).
// Cachés mais conservés (repasser à true pour les réafficher) : wifiPair (association sans fil avec code
// ou QR code), lan (« Autour de moi », Wi‑Fi direct avec Ma Voix Compagnon) et bluetooth.
window.MOBIL_MODES = Object.freeze({ usb: true, wifiAdb: true, wifiPair: false, lan: false, bluetooth: false });
