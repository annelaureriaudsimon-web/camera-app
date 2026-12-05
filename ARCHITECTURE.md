# camera-app — Architecture (à lire avant de modifier)

Petite app de **streaming caméra en direct** : des gens filment depuis une page,
un admin voit tous les flux en direct. La vidéo passe en **WebRTC** (pair-à-pair),
le serveur ne sert qu'à la **mise en relation** (signalisation) via WebSocket.

## Les fichiers

| Fichier | Rôle |
|---------|------|
| `server.js` | Serveur Node/Express. Sert les pages ET relaie les messages de signalisation entre caméras et admins. Ne voit JAMAIS la vidéo. |
| `public/user.html` | Page **caméra** : capte la webcam et l'envoie en WebRTC à chaque admin. |
| `public/admin.html` | Page **admin** : reçoit et affiche tous les flux. C'est ici que vivent les options d'affichage. |
| `public/capture.html` | Page indépendante de capture de photos (non liée au streaming). |
| `package.json` | Dépendances (express, ws) + script de démarrage. |

## Règle d'or : ne pas casser la signalisation

Les trois fichiers `server.js`, `user.html` et `admin.html` se parlent avec des
**messages JSON** dont le champ `type` doit rester identique partout. Si on
renomme un `type` dans un seul fichier, la connexion casse.

Types de messages (ne pas renommer) :
- `welcome` : le serveur donne son identifiant à chaque arrivant.
- `ready` : une caméra signale qu'elle est prête.
- `admins` : le serveur donne à une caméra la liste des admins.
- `new-admin` : le serveur prévient les caméras qu'un admin arrive.
- `offer` / `answer` / `ice` : négociation WebRTC entre une caméra et un admin
  (toujours accompagnés d'un champ `to` = destinataire, `from` = expéditeur).
- `peer-left` : quelqu'un s'est déconnecté.

## Quel fichier envoyer à une IA selon la modif

- **Changer l'apparence ou les options de l'admin** (boutons, tailles, plein
  écran, disposition, couleurs) → envoyer **`public/admin.html`** + **ce fichier
  `ARCHITECTURE.md`**. C'est suffisant et sans risque pour le reste.
- **Changer l'apparence de la page caméra** → envoyer **`public/user.html`** + ce
  fichier.
- **Changer la façon dont la vidéo ou la connexion fonctionne** (qualité,
  résolution, logique de connexion, nombre d'admins, etc.) → envoyer **les trois**
  (`server.js`, `public/user.html`, `public/admin.html`) + ce fichier, car ils
  forment un seul système.

Dans tous les cas, précise à l'IA : « respecte les noms de messages listés dans
ARCHITECTURE.md, ne les renomme pas ».

## Mettre en ligne une modif

Le code est hébergé sur Render et se redéploie tout seul à chaque `push`. Après
avoir modifié des fichiers :

```
git add .
git commit -m "description de la modif"
git push
```

Render détecte le push et met la nouvelle version en ligne en 1-2 minutes.
