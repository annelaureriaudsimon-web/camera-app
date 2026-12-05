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

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'user.html'));
});

// --- Signalisation WebRTC ---------------------------------------------------
// Le serveur ne transporte PLUS la vidéo. La vidéo passe en pair-à-pair (WebRTC)
// directement entre chaque caméra (user) et chaque admin. Le serveur se contente
// de router les messages de mise en relation (offer / answer / ice) entre deux
// pairs identifiés par leur id, et de signaler les arrivées/départs.

const clients = new Map(); // id -> ws

function send(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function broadcastToRole(role, obj) {
    for (const c of clients.values()) if (c.role === role) send(c, obj);
}
function broadcastAll(obj) {
    for (const c of clients.values()) send(c, obj);
}

wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    ws.role = url.searchParams.get('role') || 'user'; // 'user' (caméra) ou 'admin'
    ws.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    clients.set(ws.id, ws);

    console.log(`${ws.role} connecté : ${ws.id}`);
    send(ws, { type: 'welcome', id: ws.id, role: ws.role });

    // Un nouvel admin : prévenir toutes les caméras déjà en ligne pour qu'elles
    // lui envoient une offre.
    if (ws.role === 'admin') {
        broadcastToRole('user', { type: 'new-admin', id: ws.id });
    }

    ws.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch (e) { return; }

        // Une caméra annonce que son flux est prêt -> on lui donne la liste des
        // admins actuels pour qu'elle leur envoie une offre.
        if (msg.type === 'ready' && ws.role === 'user') {
            const adminIds = [...clients.values()]
                .filter(c => c.role === 'admin')
                .map(c => c.id);
            send(ws, { type: 'admins', ids: adminIds });
            return;
        }

        // Routage point-à-point de la signalisation.
        if (msg.to && (msg.type === 'offer' || msg.type === 'answer' || msg.type === 'ice')) {
            const target = clients.get(msg.to);
            if (target) {
                msg.from = ws.id;
                send(target, msg);
            }
        }
    });

    ws.on('close', () => {
        console.log(`${ws.role} déconnecté : ${ws.id}`);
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
