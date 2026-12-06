# camera-app — Architecture (à lire AVANT de modifier)

App de **streaming caméra en direct**. Des gens ouvrent un lien, leur caméra
démarre toute seule, un admin voit les flux en direct, et **chaque caméra est
enregistrée en continu sur le serveur**. La vidéo live passe en **WebRTC**
(pair-à-pair) ; le WebSocket sert à la mise en relation et au transport des
enregistrements.

## Comportement officiel (décidé par l'utilisateur)

- **Démarrage : automatique.** Dès qu'on ouvre la page caméra (et qu'on autorise
  la caméra), le flux démarre seul. Pas de bouton à cliquer.
- **Enregistrement : automatique et en continu.** Tant que la caméra filme, elle
  s'enregistre sur le serveur. Ça continue même si l'admin ferme son onglet. Ça
  s'arrête quand la **caméra** ferme sa page (c'est elle la source).
- **Son : vidéo seule.** Pas de micro (`audio: false`). Rien n'est capté côté son.
- **Admins : un seul suffit**, mais plusieurs admins en même temps restent pris
  en charge (une connexion WebRTC par admin).

## Les fichiers

| Fichier | Rôle |
|---------|------|
| `server.js` | Serveur Node/Express. Sert les pages, relaie la signalisation WebRTC, gère l'enregistrement serveur + la page de téléchargement/suppression. |
| `public/user.html` | Page **caméra** (ce que voient les gens) : démarre la webcam, l'envoie en WebRTC aux admins, et l'enregistre en continu sur le serveur. |
| `public/admin.html` | Page **admin** : voit les flux en direct, options d'affichage, bouton vers les enregistrements serveur. |
| `public/capture.html` | Page indépendante de capture photo (non liée au streaming). |
| `package.json` | Dépendances (express, ws) + script `npm start`. |
| `recordings/` ou `/var/data/recordings` | Dossier des vidéos enregistrées (PAS dans Git). |

## Règle d'or : NE PAS CASSER la signalisation

Les trois fichiers se parlent avec des **messages JSON** dont le champ `type`
doit rester **identique partout**. Ne renomme JAMAIS ces types :
`welcome`, `ready`, `admins`, `new-admin`, `offer`, `answer`, `ice`,
`start-recording`, `video-chunk`, `stop-recording`, `peer-left`,
`recording-saved`.

Autres règles :
- La vidéo live est en **WebRTC** : la **caméra crée l'offre**, l'**admin répond**.
  Ne reviens pas à de l'envoi d'images JPEG.
- Côté caméra, fonctions clés : `startCamera()`, `offerTo(adminId)`,
  `startServerRecording()`.

## Flux détaillé côté caméra (public/user.html)

1. Ouverture → connexion WebSocket (sans `?role` → rôle "user").
2. Message `welcome` (le serveur donne un id) → `startCamera()` (getUserMedia,
   **vidéo seule**) → envoi de `ready`.
3. `startCamera()` lance aussi `startServerRecording()` : un `MediaRecorder` sur
   le flux envoie `start-recording`, puis des `video-chunk` (base64) toutes les
   2 s. À la fermeture de la page (`pagehide`) → `stop-recording`.
4. Le serveur répond à `ready` par `admins` (liste des admins) → pour chacun,
   `offerTo(adminId)` : création d'une `RTCPeerConnection`, ajout du flux, offre.
5. `new-admin` → on envoie une offre au nouvel admin. `answer`/`ice` → négociation.
   `peer-left` → on ferme la connexion de ce pair.

## L'enregistrement serveur EXISTE DÉJÀ et FONCTIONNE — ne pas le réécrire

Dans `server.js` :
- Dossier = variable d'environnement **`RECORDINGS_DIR`** (en ligne :
  `/var/data/recordings`, un disque permanent). Créé automatiquement.
  **Jamais de chemin en dur** type `../recordings`.
- Le serveur identifie la caméra par **`ws.id`** (côté serveur), **pas** par un
  `userId` envoyé par le client.
- `start-recording` ouvre un fichier `.webm` unique horodaté ; chaque
  `video-chunk` est écrit en flux ; `stop-recording` (ou la déconnexion) ferme
  proprement le fichier.
- Page **`/recordings`** : protégée par mot de passe (**`RECORDINGS_TOKEN`**),
  liste les vidéos avec **Télécharger** et **Supprimer**.

## Serveur et hébergement

- En hébergement géré (Render), la plateforme gère le HTTPS : le serveur écoute
  en **HTTP** sur `process.env.PORT`. En local, s'il y a `key.pem`/`cert.pem`, il
  démarre en HTTPS. **Ne casse pas ce choix.**
- Variables d'environnement à NE PAS mettre en dur : `RECORDINGS_DIR`,
  `RECORDINGS_TOKEN`, `PORT`.

## Quel fichier envoyer à une IA selon la modif

- **Apparence de la page caméra** (ce que voient les gens) → `public/user.html` + ce fichier.
- **Apparence / options de l'admin** → `public/admin.html` + ce fichier.
- **Fonctionnement vidéo, connexion ou enregistrement** → `server.js` + les deux
  pages + ce fichier (ils forment un seul système).

Consigne à toujours donner : « respecte les noms de messages listés dans
ARCHITECTURE.md, ne les renomme pas, et ne réécris pas l'enregistrement serveur
qui marche déjà ».

## Mettre en ligne une modif

Le code est sur GitHub et hébergé sur Render. Après avoir modifié des fichiers :

```
git add .
git commit -m "description de la modif"
git push
```

Puis déclencher le déploiement (bouton Manual Deploy sur Render, ou le demander à
Claude). La nouvelle version est en ligne en 1-2 minutes.
