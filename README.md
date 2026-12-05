# Mobil

Utilise ton smartphone Android depuis ton PC Windows ou ton Mac : écran, SMS, appels, notifications, photos et fichiers, en USB ou en Wi‑Fi. Gratuit et open source.

> Version 0.2. Mobil s'appuie sur ADB et [scrcpy](https://github.com/Genymobile/scrcpy), et sur une petite app compagnon (« Mobil Compagnon ») que Mobil installe lui‑même sur le téléphone.

## Relier le téléphone

Le plus simple : **« ＋ Ajouter un téléphone » › Autour de moi**. Ouvre Mobil Compagnon sur le téléphone (même Wi‑Fi que le PC) : il apparaît dans la liste. Clique « Relier », vérifie que le téléphone affiche le même code à 6 chiffres que le PC et appuie sur « Autoriser ». Ensuite, le PC se reconnecte tout seul dès que le téléphone est sur le Wi‑Fi.

Ce mode n'a besoin ni du câble ni des options pour les développeurs. Il donne les messages, appels, notifications, photos (aperçu) et la sonnerie. L'écran et les fichiers passent par adb (méthodes ci-dessous).

Sécurité : échange de clés ECDH P‑256, puis chaque message est chiffré en AES‑256‑GCM. Le code à 6 chiffres est calculé à partir de la session et prouve qu'aucun intermédiaire ne s'est glissé entre le PC et le téléphone. Les reconnexions sont authentifiées par la clé de liaison (preuve HMAC liée à la session, jamais envoyée en clair).

Autres méthodes (lien « Autres méthodes » dans la même fenêtre) :

| Connexion | Ce qu'il faut | Fonctions |
|---|---|---|
| **Câble USB** | Débogage USB activé | Toutes, y compris l'écran et les fichiers |
| **Wi‑Fi** | Même Wi‑Fi ; Débogage sans fil (Android 11+) avec un code, ou « Passer en Wi‑Fi » depuis le câble | Toutes |
| **QR code** | Même Wi‑Fi, Android 11+ : Débogage sans fil › Associer avec un code QR, puis scanner l'écran du PC | Toutes |
| **Bluetooth** | Téléphone relié une fois par câble/Wi‑Fi, appairé dans Windows, liaison Bluetooth activée dans Mobil Compagnon | Messages, appels, notifications, sonnerie, photos (aperçu) |

Le Bluetooth est trop lent pour la vidéo : l'écran du téléphone et les transferts de fichiers demandent le câble ou le Wi‑Fi.

Pour le Bluetooth, Windows doit présenter le téléphone comme un port COM. Si Mobil n'en trouve aucun : Paramètres Bluetooth › Plus d'options Bluetooth › Ports COM › Ajouter › Sortant › choisis le téléphone et le service « Mobil » (la liaison Bluetooth doit être activée dans l'app du téléphone à ce moment-là).

## Fonctions

### Avec l'app compagnon (installée et reliée automatiquement)

- **Messages** : toutes tes conversations SMS, recherche, réponse et nouveau message depuis le PC.
- **Appels** : bandeau d'appel entrant avec Décrocher / Raccrocher, appeler un numéro, journal d'appels. Le son de l'appel reste sur le téléphone (haut‑parleur ou écouteurs).
- **Notifications** : en direct dans l'app et dans les notifications Windows. Réponse directe aux messageries qui le permettent (WhatsApp, Messenger, Signal, Telegram…), boutons d'action, effacement.
- **Photos** : galerie des photos récentes, un clic pour copier la photo sur le PC.
- **Faire sonner le téléphone** à plein volume pour le retrouver.

### Sans rien installer sur le téléphone

- **Écran du téléphone** dans une fenêtre du PC, contrôlable à la souris et au clavier, avec le son et le copier‑coller partagé (option : écran du téléphone éteint, enregistrement vidéo).
- **USB ou Wi‑Fi** : bouton « Passer en Wi‑Fi » pour débrancher le câble, ou association sans fil Android 11+ avec un code.
- **Envoi de fichiers** par glisser‑déposer vers le dossier Téléchargements du téléphone. Un `.apk` est installé directement.
- **Explorateur** du stockage du téléphone : double-clic pour copier un fichier dans les Téléchargements du PC.
- **Raccourcis** : retour, accueil, applis récentes, volume, veille, capture d'écran (enregistrée dans Images\Mobil).
- Infos : batterie, stockage, version d'Android, adresse IP.

## Installation (Windows)

1. Installe [Node.js](https://nodejs.org) (version 20 ou plus récente).
2. Ouvre un terminal dans ce dossier, puis :
   ```
   npm install
   npm run setup
   npm start
   ```
   `npm run setup` télécharge scrcpy 5.0.1 (qui contient adb) dans `vendor/`.

Pour créer un `.exe` portable à partager : `npm run dist` (le fichier arrive dans `dist/`).

## Installation (Mac)

Mobil marche aussi sur Mac, avec un téléphone **Android** (pas avec un iPhone : Apple ne le permet pas).

- **Le plus simple** : télécharge le `.dmg` qui correspond à ton Mac (`mac-arm64` pour les Mac Apple Silicon M1, M2, M3…, `mac-x64` pour les Mac Intel), ouvre-le et glisse Mobil dans Applications. L'app n'est pas signée par Apple, il faut donc l'autoriser **la première fois** :
  - **macOS 14 (Sonoma) et avant** : clic droit sur Mobil › **Ouvrir**, puis « Ouvrir ».
  - **macOS 15 (Sequoia) et après** : ouvre Mobil une fois (macOS le bloque), puis va dans **Réglages Système › Confidentialité et sécurité**, descends jusqu'au message sur Mobil et clique **« Ouvrir quand même »**.
  - Mobil n'a normalement pas besoin d'autorisation dans Confidentialité › Accessibilité ; si macOS en demande une, accepte-la pour Mobil.
- **Depuis le code** : installe Node.js 20+, puis `npm install`, `npm run setup` (télécharge scrcpy pour macOS, vérifie sa somme SHA-256 et retire la quarantaine) et `npm start`. Pour fabriquer le `.dmg` : `npm run dist:mac`.

Sur Mac, les raccourcis d'applications sont des fichiers `.command` posés sur le Bureau ; un double-clic ouvre l'app du téléphone dans Mobil. Le Contrôle vocal de macOS lit les noms des boutons de Mobil.

### Compiler l'app compagnon

Elle se trouve dans `android/`. Deux possibilités gratuites :

- **Android Studio** : ouvre le dossier `android`, puis Build › Build APK(s). Copie ensuite `android/app/build/outputs/apk/release/app-release.apk` vers `vendor/companion.apk`.
- **GitHub Actions** : pousse le projet sur GitHub. Le workflow `.github/workflows/build.yml` compile l'APK et l'`.exe` Windows, et publie une release à chaque tag `v*` (par exemple `v0.2.0`).

Au démarrage, Mobil cherche l'APK dans `vendor/companion.apk` ou dans le dossier de sortie d'Android Studio, et l'installe sur le téléphone avec toutes ses autorisations. L'accès aux notifications est aussi activé automatiquement.

Si quelqu'un installe l'APK à la main en touchant le fichier, Android 13+ peut bloquer l'accès aux notifications et aux SMS : il faut alors aller dans Infos sur l'appli › ⋮ › « Autoriser les paramètres restreints », puis ouvrir Mobil Compagnon et appuyer sur « Autoriser ».

## Préparer le téléphone (une seule fois)

1. Paramètres › À propos du téléphone › appuie 7 fois sur **Numéro de build**.
2. Paramètres › Options pour les développeurs › active **Débogage USB**.
3. Branche le câble USB, puis appuie sur **Autoriser** dans la fenêtre qui s'affiche sur le téléphone (coche « Toujours autoriser »).

Sur certains Xiaomi, active aussi « Débogage USB (paramètres de sécurité) » pour pouvoir contrôler l'écran.

## Raccourcis dans la fenêtre de l'écran

| Action | Raccourci |
|---|---|
| Retour | clic droit |
| Accueil | clic molette |
| Plein écran | Alt + F |
| Éteindre l'écran du téléphone (miroir actif) | Alt + O |
| Rotation | Alt + ← / → |
| Coller le texte du PC sur le téléphone | Ctrl + V |

## Sécurité et vie privée

- Tout passe par la connexion ADB (câble USB ou Wi‑Fi local). Rien ne transite par Internet ni par un serveur.
- Sur le téléphone, l'app compagnon n'écoute que sur 127.0.0.1 : elle n'est pas joignable depuis le réseau.
- Le PC lui transmet un jeton secret à chaque démarrage, pour qu'aucune autre appli du téléphone ne puisse s'y connecter. Seul adb peut démarrer son service.
- En Bluetooth, seul un PC appairé peut se connecter, et il doit présenter la clé de liaison reçue lors d'une connexion par câble ou Wi‑Fi.

## Distribution

- Google Play n'accepte pas les applis qui lisent les SMS et le journal d'appels sans être l'appli SMS par défaut. L'APK se distribue donc hors Play Store : GitHub Releases (prévu par le workflow) ou F‑Droid.
- Avant une vraie publication, signe l'APK avec ta propre clé (Android Studio › Build › Generate Signed APK) au lieu de la clé de debug utilisée par défaut.
- L'`.exe` n'est pas signé : Windows affiche « éditeur inconnu » au premier lancement (Informations complémentaires › Exécuter quand même). Un certificat de signature de code supprime cet avertissement, mais il est payant.

## Pont Ma Voix (SMS et appels depuis les autres applis Ma Voix)

Ma Voix Mobile ouvre un petit « pont » sur le PC, seulement sur 127.0.0.1 (port 47917, sinon au hasard).
Ma Voix (Windows) et Ma Voix Clavier peuvent lui demander d'envoyer un SMS ou de lancer un appel par le téléphone relié.

- Applis du PC : lire `%LOCALAPPDATA%\MaVoix\Mobile\pont.json` (`port`, `jeton`), puis envoyer l'en-tête `X-MaVoix-Jeton`.
- Ma Voix (page web) : `POST /autoriser` ; Ma Voix Mobile demande une fois « Autoriser Ma Voix ? » et renvoie un jeton propre à cette adresse. Seules les adresses de Ma Voix sont acceptées.
- `GET /etat`, `GET /contacts`, `POST /sms` `{ "to": "06…", "body": "…" }`, `POST /appel` `{ "number": "06…" }`. Réponses `{ ok, data }` ou `{ ok: false, error }`.
- `POST /lien` `{ "code": "ABCDE-23456" }` : relie Ma Voix Mobile au profil Ma Voix (code « Relier mes appareils »).
- `GET /etat` donne aussi `maVoix` : `{ relie, groupe, delie }`. `groupe` est l'empreinte SHA-256 de l'identifiant du groupe (jamais le jeton) ; Ma Voix la compare avec son propre lien et n'envoie un code que si Ma Voix Mobile n'est pas relié. `delie` : la personne a choisi « Délier » dans Ma Voix Mobile, Ma Voix ne la relie alors pas toute seule.
- Ma Voix Clavier : quand Ma Voix Mobile est relié et que le clavier est installé sur ce PC mais pas relié, Ma Voix Mobile écrit `%LOCALAPPDATA%\MaVoix\ClavierVisuel\lien.json` (même format que le clavier, qui le relit toutes les 30 s). Une seule fois par profil (`lien-clavier-partage.json`), jamais par-dessus un lien qui marche : un clavier délié exprès n'est pas relié de nouveau.

## Structure du code

```
main.js            processus principal Electron (IPC, chemins des outils)
preload.js         pont sécurisé entre l'interface et le processus principal
src/adb.js         commandes ADB : appareils, infos, Wi‑Fi, fichiers, touches
src/mirror.js      lancement et suivi des fenêtres scrcpy
src/companion.js   liaison avec l'app compagnon (tunnel adb ou Bluetooth, lignes JSON)
src/qrpair.js      association Wi‑Fi par QR code (mDNS d'adb)
src/bluetooth.js   ports série Bluetooth (SPP)
src/store.js       téléphones connus, clés de liaison, dernière adresse Wi‑Fi
src/lan.js         recherche des téléphones sur le Wi‑Fi (UDP 28185) et liaison directe (TCP 28184)
src/secure.js      canal chiffré PC ↔ téléphone (même calcul que SecureChannel.kt)
renderer/          interface (HTML, CSS, JS) ; phone.js = messages, appels, notifications, photos ; connect.js = ajout d'un téléphone
android/           app compagnon Android (Kotlin, sans dépendance)
scripts/setup.js   téléchargement de scrcpy + adb
test/              tests (npm test)
```

## Limites connues

- Le son des appels reste sur le téléphone : le faire passer par le PC demanderait un pilote Bluetooth Windows.
- Les MMS (messages avec photo) et les messages RCS ne sont pas encore affichés, seulement les SMS.
- iPhone non pris en charge (Apple ne le permet pas).
