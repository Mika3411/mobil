// Pont local Ma Voix : permet aux autres applis Ma Voix du PC (Ma Voix Clavier…) d'envoyer un SMS
// ou de lancer un appel par le téléphone relié à Ma Voix Mobile.
//
// - Écoute seulement sur 127.0.0.1 (jamais sur le réseau), sur un port choisi au hasard.
// - Le port et un jeton secret sont écrits dans pont.json (dossier de l'utilisateur) ; chaque requête
//   doit présenter ce jeton dans l'en-tête « X-MaVoix-Jeton ».
// - Une page web (en-tête Origin) n'est acceptée que si c'est Ma Voix (liste ci-dessous) ET que la personne
//   l'a autorisée une fois dans Ma Voix Mobile : Ma Voix reçoit alors son propre jeton, gardé sur ce PC.
// - Port fixe (47917) pour que Ma Voix le trouve ; s'il est pris, port au hasard (seul pont.json le connaît).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BODY = 16 * 1024;
const NUMBER = /^\+?[0-9 ().\-]{2,30}$/;
const PORT = 47917;
const MA_VOIX_ORIGINS = new Set(['https://mavoix.netlify.app', 'https://mavoix-app.fr', 'https://www.mavoix-app.fr']);

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(code);
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Message trop long')); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); }
      catch { reject(new Error('Requête illisible')); }
    });
    req.on('error', reject);
  });
}

function sameToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Démarre le pont.
 * @param {object} o
 * @param {string} o.file        chemin de pont.json
 * @param {() => object|null} o.phone  renvoie le lien du téléphone relié ({ request(cmd, params), info }) ou null
 * @param {(e: object) => void} [o.onUse]  prévenu à chaque envoi (pour l'afficher dans l'interface)
 * @param {(origin: string) => Promise<boolean>} [o.askWeb]  demande à la personne d'autoriser Ma Voix (web)
 * @param {{ get(origin: string): string|null, set(origin: string, token: string): void }} [o.webTokens]
 * @param {() => {name: string, numbers: string[]}[]} [o.extraContacts]  contacts du profil Ma Voix, quand le téléphone n'en donne pas
 * @param {(code: string) => Promise<object>} [o.onLien]  relie Ma Voix Mobile au code « Relier mes appareils » envoyé par Ma Voix
 * @param {() => {linked: boolean, id?: string, left?: boolean}|null} [o.lienState]  liaison actuelle à Ma Voix (pour /etat)
 * @param {number} [o.port]  port voulu (0 = au hasard)
 */
function startBridge({ file, phone, extraContacts = () => [], onLien = null, lienState = () => null, onUse = () => {}, askWeb = async () => false, webTokens = { get: () => null, set() {} }, port = PORT, origins = MA_VOIX_ORIGINS }) {
  const token = crypto.randomBytes(24).toString('hex');
  let asking = null;

  const server = http.createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      const url = (req.url || '').split('?')[0];
      if (origin) {
        if (!origins.has(origin)) return json(res, 403, { ok: false, error: 'Interdit depuis cette page web' });
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-MaVoix-Jeton');
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
          res.setHeader('Access-Control-Max-Age', '600');
          res.writeHead(204); return res.end();
        }
        if (req.method === 'POST' && url === '/autoriser') {
          // Une seule fenêtre de question à la fois ; la réponse vaut pour cette adresse de Ma Voix.
          if (!asking) asking = Promise.resolve(askWeb(origin)).finally(() => { asking = null; });
          if (!(await asking)) return json(res, 403, { ok: false, error: 'Refusé dans Ma Voix Mobile' });
          let t = webTokens.get(origin);
          if (!t) { t = crypto.randomBytes(24).toString('hex'); webTokens.set(origin, t); }
          return json(res, 200, { ok: true, data: { jeton: t } });
        }
        const t = webTokens.get(origin);
        if (!t || !sameToken(req.headers['x-mavoix-jeton'], t)) return json(res, 401, { ok: false, error: 'Ma Voix doit d\'abord être autorisé dans Ma Voix Mobile' });
      } else if (!sameToken(req.headers['x-mavoix-jeton'], token)) {
        return json(res, 401, { ok: false, error: 'Jeton invalide' });
      }
      const link = phone();

      if (req.method === 'GET' && url === '/etat') {
        // maVoix : Ma Voix compare « groupe » (empreinte de l'identifiant, jamais l'identifiant ni le jeton)
        // avec son propre lien, pour n'envoyer un code que s'il le faut. « delie » : la personne a choisi
        // « Délier » ici, Ma Voix ne doit pas la relier tout seul.
        const l = lienState() || {};
        const maVoix = {
          relie: !!l.linked,
          groupe: l.linked && l.id ? crypto.createHash('sha256').update(String(l.id)).digest('hex') : null,
          delie: !l.linked && !!l.left,
        };
        return json(res, 200, { ok: true, data: { relie: !!link, telephone: link && link.info ? link.info.model || link.info.name || null : null, maVoix } });
      }
      // Ma Voix (page autorisée ou appli locale avec le jeton) envoie son code « Relier mes appareils ».
      if (req.method === 'POST' && url === '/lien') {
        if (!onLien) return json(res, 404, { ok: false, error: 'Inconnu' });
        const b = await readBody(req);
        const code = String(b.code || '').toUpperCase().replace(/[\s-]/g, '');
        if (!/^[2-9A-HJ-NP-Z]{10}$/.test(code)) return json(res, 400, { ok: false, error: 'Code invalide' });
        try { return json(res, 200, { ok: true, data: await onLien(code) }); }
        catch (err) { return json(res, 400, { ok: false, error: err.message }); }
      }
      if (req.method === 'GET' && url === '/contacts') {
        let contacts = [];
        if (link) {
          const list = await link.request('contacts.list', {}).catch(() => []);
          contacts = (Array.isArray(list) ? list : (list && list.contacts) || [])
            .map(c => ({ name: c.name || '', numbers: (c.numbers || (c.number ? [c.number] : [])).map(n => (typeof n === 'string' ? n : n.number)).filter(Boolean) }))
            .filter(c => c.numbers.length);
        }
        // Téléphone sans contacts (ou absent) : ceux du profil Ma Voix relié par le code.
        if (!contacts.length) contacts = (extraContacts() || []).filter(c => c.numbers && c.numbers.length);
        if (!link && !contacts.length) return json(res, 503, { ok: false, error: 'Aucun téléphone relié à Ma Voix Mobile' });
        return json(res, 200, { ok: true, data: contacts });
      }
      if (!link) return json(res, 503, { ok: false, error: 'Aucun téléphone relié à Ma Voix Mobile' });
      if (req.method === 'POST' && url === '/sms') {
        const b = await readBody(req);
        const to = String(b.to || '').trim(), body = String(b.body || '');
        if (!NUMBER.test(to)) return json(res, 400, { ok: false, error: 'Numéro invalide' });
        if (!body.trim()) return json(res, 400, { ok: false, error: 'Message vide' });
        await link.request('sms.send', { to, body });
        onUse({ kind: 'sms', to });
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url === '/appel') {
        const b = await readBody(req);
        const number = String(b.number || b.to || '').trim();
        if (!NUMBER.test(number)) return json(res, 400, { ok: false, error: 'Numéro invalide' });
        await link.request('call.dial', { number });
        onUse({ kind: 'appel', to: number });
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { ok: false, error: 'Inconnu' });
    } catch (err) {
      return json(res, 500, { ok: false, error: err.message || String(err) });
    }
  });

  const listen = p => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(p, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  return listen(port).catch(err => { if (port && err.code === 'EADDRINUSE') return listen(0); throw err; }).then(() => new Promise(resolve => {
    {
      const { port } = server.address();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, app: 'Ma Voix Mobile', port, jeton: token, pid: process.pid }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, file);
      resolve({
        port, token,
        close() {
          server.close();
          try { const cur = JSON.parse(fs.readFileSync(file, 'utf8')); if (cur.jeton === token) fs.unlinkSync(file); } catch { /* déjà parti */ }
        },
      });
    }
  }));
}

module.exports = { startBridge, MA_VOIX_ORIGINS, PORT };
