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

// --- Enregistrement côté serveur -------------------------------------------
const recordingsDir = path.join(__dirname, 'recordings');
if (!fs.existsSync(recordingsDir)) {
    fs.mkdirSync(recordingsDir, { recursive: true });
}

// Stockage des enregistrements en cours
const activeRecordings = new Map(); // userId -> { writeStream, fileName, startTime }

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

        // Nouveau : gestion de l'enregistrement côté serveur
        if (msg.type === 'start-recording' && ws.role === 'user') {
            const fileName = `camera-${ws.id}-${Date.now()}.webm`;
            const filePath = path.join(recordingsDir, fileName);
            const writeStream = fs.createWriteStream(filePath);
            
            activeRecordings.set(ws.id, {
                writeStream,
                fileName,
                startTime: new Date().toISOString()
            });
            
            console.log(`Enregistrement démarré pour ${ws.id} : ${fileName}`);
            send(ws, { type: 'recording-started', fileName });
        }

        if (msg.type === 'stop-recording' && ws.role === 'user') {
            const recording = activeRecordings.get(ws.id);
            if (recording) {
                recording.writeStream.end();
                activeRecordings.delete(ws.id);
                
                // Notifier les admins que l'enregistrement est terminé
                broadcastToRole('admin', {
                    type: 'recording-complete',
                    userId: ws.id,
                    fileName: recording.fileName,
                    duration: Math.floor((Date.now() - new Date(recording.startTime).getTime()) / 1000)
                });
                
                console.log(`Enregistrement terminé pour ${ws.id} : ${recording.fileName}`);
            }
        }

        // Envoi des chunks vidéo pour l'enregistrement serveur
        if (msg.type === 'video-chunk' && ws.role === 'user') {
            const recording = activeRecordings.get(ws.id);
            if (recording && recording.writeStream) {
                recording.writeStream.write(Buffer.from(msg.chunk, 'base64'));
            }
        }
    });

    ws.on('close', () => {
        console.log(`${ws.role} déconnecté : ${ws.id}`);
        
        // Si un enregistrement était en cours, on le termine proprement
        const recording = activeRecordings.get(ws.id);
        if (recording) {
            recording.writeStream.end();
            activeRecordings.delete(ws.id);
            
            broadcastToRole('admin', {
                type: 'recording-stopped',
                userId: ws.id,
                fileName: recording.fileName,
                reason: 'disconnect'
            });
        }
        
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