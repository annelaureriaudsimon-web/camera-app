# camera-app

Streaming caméra en direct : des utilisateurs filment, un admin regarde tous les flux.

## Lancer

```bash
npm install   # si pas déjà fait
node server.js
```

Le serveur démarre sur **https://localhost:3001**

## Pages

| URL | Rôle |
|-----|------|
| `/` ou `/user.html` | Vue utilisateur : filme et envoie le flux |
| `/admin.html` | Vue admin : voit tous les flux en direct |
| `/capture.html` | Page autonome de capture de photos (ancien `index.html`) |

## Certificat HTTPS

`cert.pem` et `key.pem` sont un certificat **auto-signé**. Au premier accès,
le navigateur affiche un avertissement de sécurité : clique sur
« Paramètres avancés » puis « Continuer vers le site ». C'est normal pour un
certificat local, et c'est nécessaire pour que la caméra (`getUserMedia`)
fonctionne depuis un téléphone sur le réseau local.

### Accès depuis un téléphone

1. Le téléphone doit être sur le **même réseau Wi-Fi** que le PC.
2. Trouve l'IP locale du PC (`ipconfig` → "Adresse IPv4", par ex. 192.168.1.42).
3. Sur le téléphone, ouvre `https://192.168.1.42:3001` et accepte l'avertissement.

> Si l'avertissement de certificat te dérange, une alternative sans certificat
> est un tunnel type **ngrok** (`ngrok http 3001`), qui fournit une vraie URL
> https publique. On pourra mettre ça en place si besoin.

## Régénérer le certificat

```bash
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout key.pem -out cert.pem -days 825 \
  -subj "/CN=camera-app-local" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```
