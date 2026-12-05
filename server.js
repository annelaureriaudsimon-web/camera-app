const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const WebSocket = require('ws');
const path = require('path');

const app = express();

// Choix du serveur :
// - En hébergement géré (Render, etc.) : la plateforme gère le HTTPS et nous
//   transmet du HTTP sur le port fourni -> on écoute en HTTP.
// - En local : si un certificat auto-signé (key.pem/cert.pem) est présent, on
//   démarre en HTTPS pour que la caméra marche aussi depuis un téléphone.
const keyPath = path.join(__dirname, 'key.pem');
const certPath = path.join(__dirname, 'cert.pem');
const isManagedHost = !!process.env.RENDER;
const useHttps = !isManagedHost && fs.existsSync(keyPath) && fs.existsSync(certPath);

const server = useHttps
    ? https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, app)
    : http.createServer(app);

const wss = new WebSocket.Server({ server });

// --- Dossier des enregistrements -------------------------------------------
// RECORDINGS_DIR permet de pointer vers un disque permanent Render (ex. /var/data/recordings).
// Sans disque, on écrit dans ./recordings (temporaire sur Render gratuit).
const recordingsDir = process.env.RECORDINGS_DIR || path.join(__dirname, 'recordings');
try { fs.mkdirSync(recordingsDir, { recursive: true }); } catch (e) { console.error('mkdir recordings:', e.message); }

// Mot de passe pour consulter/télécharger les enregistrements.
// À définir dans les variables d'environnement Render (RECORDINGS_TOKEN).
const RECORDINGS_TOKEN = process.env.RECORDINGS_TOKEN || '';

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: false })); // pour lire les formulaires (suppression)
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'user.html'));
});

// --- Page admin : liste + téléchargement des enregistrements serveur --------
function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function safeName(name) {
    // Empêche toute remontée de dossier : on ne garde qu'un nom de fichier simple.
    const base = path.basename(String(name));
    return /^[\w.\-]+\.webm$/.test(base) ? base : null;
}
function authOk(req) {
    return RECORDINGS_TOKEN && req.query.token === RECORDINGS_TOKEN;
}

app.get('/recordings', (req, res) => {
    if (!RECORDINGS_TOKEN) {
        return res.send('<p style="font-family:sans-serif">Téléchargements désactivés : définis la variable RECORDINGS_TOKEN sur Render.</p>');
    }
    if (!authOk(req)) {
        // Formulaire de mot de passe (renvoie vers la même page avec ?token=).
        return res.send(`<!doctype html><meta charset="utf-8">
<body style="font-family:sans-serif;background:#222;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center">
<form method="get" action="/recordings" style="text-align:center">
  <h2>Enregistrements</h2>
  <p>Mot de passe :</p>
  <input name="token" type="password" style="padding:8px;border-radius:6px;border:1px solid #555">
  <button style="padding:8px 14px;border-radius:6px;border:0;background:#00d2ff;cursor:pointer">Entrer</button>
</form></body>`);
    }
    let files = [];
    try {
        files = fs.readdirSync(recordingsDir).filter(f => f.endsWith('.webm'))
            .map(f => ({ f, t: fs.statSync(path.join(recordingsDir, f)).mtimeMs, size: fs.statSync(path.join(recordingsDir, f)).size }))
            .sort((a, b) => b.t - a.t);
    } catch (e) {}
    const tok = encodeURIComponent(req.query.token);
    const rows = files.map(x => {
        const mb = (x.size / 1048576).toFixed(1);
        const url = `/recordings/file/${encodeURIComponent(x.f)}?token=${tok}`;
        return `<li style="margin-bottom:10px">
  <a style="color:#00d2ff" href="${url}">${esc(x.f)}</a>
  <span style="color:#888">(${mb} Mo)</span>
  <form method="post" action="/recordings/delete" style="display:inline" onsubmit="return confirm('Supprimer définitivement cet enregistrement ?')">
    <input type="hidden" name="token" value="${esc(req.query.token)}">
    <input type="hidden" name="name" value="${esc(x.f)}">
    <button style="margin-left:8px;background:#ff4757;color:#fff;border:0;border-radius:5px;padding:3px 9px;cursor:pointer">Supprimer</button>
  </form>
</li>`;
    }).join('');
    res.send(`<!doctype html><meta charset="utf-8">
<body style="font-family:sans-serif;background:#222;color:#fff;padding:24px">
<h2>📁 Enregistrements serveur (${files.length})</h2>
<ul style="line-height:1.6;list-style:none;padding:0">${rows || '<p style="color:#888">Aucun enregistrement pour le moment.</p>'}</ul>
</body>`);
});

app.get('/recordings/file/:name', (req, res) => {
    if (!authOk(req)) return res.status(401).send('Non autorisé');
    const name = safeName(req.params.name);
    if (!name) return res.status(400).send('Nom invalide');
    const filePath = path.join(recordingsDir, name);
    if (!fs.existsSync(filePath)) return res.status(404).send('Introuvable');
    res.download(filePath, name);
});

app.post('/recordings/delete', (req, res) => {
    // Le token vient du formulaire (corps de la requête), pas de l'URL.
    if (!RECORDINGS_TOKEN || req.body.token !== RECORDINGS_TOKEN) return res.status(401).send('Non autorisé');
    const name = safeName(req.body.name);
    if (!name) return res.status(400).send('Nom invalide');
    const filePath = path.join(recordingsDir, name);
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (e) { console.error('suppression:', e.message); }
    // On revient à la liste, toujours avec le mot de passe.
    res.redirect('/recordings?token=' + encodeURIComponent(req.body.token));
});

// --- Signalisation WebRTC + enregistrement serveur --------------------------
const clients = new Map(); // id -> ws
const activeRecordings = new Map(); // userId -> { writeStream, fileName }

function send(ws, obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcastToRole(role, obj) { for (const c of clients.values()) if (c.role === role) send(c, obj); }
function broadcastAll(obj) { for (const c of clients.values()) send(c, obj); }

function finishRecording(userId, reason) {
    const rec = activeRecordings.get(userId);
    if (!rec) return;
    rec.writeStream.end();
    activeRecordings.delete(userId);
    broadcastToRole('admin', { type: 'recording-saved', userId, fileName: rec.fileName, reason });
    console.log(`Enregistrement terminé (${reason}) : ${rec.fileName}`);
}

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    ws.role = url.searchParams.get('role') || 'user';
    ws.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    clients.set(ws.id, ws);

    console.log(`${ws.role} connecté : ${ws.id}`);
    send(ws, { type: 'welcome', id: ws.id, role: ws.role });

    if (ws.role === 'admin') {
        broadcastToRole('user', { type: 'new-admin', id: ws.id });
    }

    ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch (e) { return; }

        if (msg.type === 'ready' && ws.role === 'user') {
            const adminIds = [...clients.values()].filter(c => c.role === 'admin').map(c => c.id);
            send(ws, { type: 'admins', ids: adminIds });
            return;
        }

        // Signalisation point-à-point.
        if (msg.to && (msg.type === 'offer' || msg.type === 'answer' || msg.type === 'ice')) {
            const target = clients.get(msg.to);
            if (target) { msg.from = ws.id; send(target, msg); }
            return;
        }

        // Enregistrement serveur (piloté par la caméra, continue même si l'admin quitte).
        if (msg.type === 'start-recording' && ws.role === 'user') {
            if (activeRecordings.has(ws.id)) return;
            const fileName = `camera-${ws.id}-${Date.now()}.webm`;
            const writeStream = fs.createWriteStream(path.join(recordingsDir, fileName));
            activeRecordings.set(ws.id, { writeStream, fileName });
            console.log(`Enregistrement démarré : ${fileName}`);
            return;
        }
        if (msg.type === 'video-chunk' && ws.role === 'user') {
            const rec = activeRecordings.get(ws.id);
            if (rec && msg.chunk) rec.writeStream.write(Buffer.from(msg.chunk, 'base64'));
            return;
        }
        if (msg.type === 'stop-recording' && ws.role === 'user') {
            finishRecording(ws.id, 'stop');
            return;
        }
    });

    ws.on('close', () => {
        console.log(`${ws.role} déconnecté : ${ws.id}`);
        finishRecording(ws.id, 'disconnect'); // on ferme proprement le fichier en cours
        clients.delete(ws.id);
        broadcastAll({ type: 'peer-left', id: ws.id });
    });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
    const proto = useHttps ? 'https' : 'http';
    console.log(`Serveur démarré (${proto}) sur le port ${PORT}`);
    if (useHttps) console.log(`En local : https://localhost:${PORT}`);
});
