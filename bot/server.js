const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const { Boom } = require('@hapi/boom');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const logger = pino({ level: 'silent' });

async function createPairSession(number) {
    const sessionId = `pair-${number}-${Date.now()}`;
    const sessionPath = path.join(__dirname, 'sessions', sessionId);

    return new Promise(async (resolve, reject) => {
        let sock;
        const timeout = setTimeout(() => {
            if (sock) {
                sock.ev.removeAllListeners();
                sock.end();
            }
            // Cleanup session directory
            fs.rmSync(sessionPath, { recursive: true, force: true });
            reject(new Error('Pairing Timeout'));
        }, 15000);

        try {
            const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
            const { version } = await fetchLatestBaileysVersion();

            sock = makeWASocket({
                version,
                printQRInTerminal: false,
                mobile: false,
                logger,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, logger),
                },
                browser: ["Ubuntu", "Chrome", "20.0.04"]
            });

            sock.ev.on('creds.update', saveCreds);

            sock.ev.on('connection.update', async (update) => {
                const { connection, lastDisconnect } = update;
                if (connection === 'close') {
                    const shouldReconnect = (lastDisconnect.error instanceof Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
                    if (!shouldReconnect) {
                        // Fully closed
                    }
                }
            });

            // Wait a bit for the socket to be ready to request code
            setTimeout(async () => {
                try {
                    let code = await sock.requestPairingCode(number);
                    clearTimeout(timeout);
                    code = code?.toUpperCase()?.match(/.{1,4}/g)?.join('-') || code;

                    // We got the code, now we can close the socket
                    sock.ev.removeAllListeners();
                    sock.end();
                    // Cleanup session directory asynchronously
                    setTimeout(() => fs.rmSync(sessionPath, { recursive: true, force: true }), 1000);

                    resolve(code);
                } catch (err) {
                    clearTimeout(timeout);
                    if (sock) sock.end();
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                    reject(err);
                }
            }, 3000);

        } catch (error) {
            clearTimeout(timeout);
            if (sock) sock.end();
            fs.rmSync(sessionPath, { recursive: true, force: true });
            reject(error);
        }
    });
}

async function createQRSession() {
    const sessionId = `qr-${Date.now()}`;
    const sessionPath = path.join(__dirname, 'sessions', sessionId);

    return new Promise(async (resolve, reject) => {
        let sock;
        const timeout = setTimeout(() => {
            if (sock) {
                sock.ev.removeAllListeners();
                sock.end();
            }
            fs.rmSync(sessionPath, { recursive: true, force: true });
            reject(new Error('QR Timeout'));
        }, 30000);

        try {
            const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
            const { version } = await fetchLatestBaileysVersion();

            sock = makeWASocket({
                version,
                printQRInTerminal: false,
                logger,
                auth: {
                    creds: state.creds,
                    keys: makeCacheableSignalKeyStore(state.keys, logger),
                },
                browser: ["Knight Bot", "Desktop", "1.0.0"]
            });

            sock.ev.on('creds.update', saveCreds);
            sock.ev.on('connection.update', async (update) => {
                const { qr, connection } = update;
                if (qr) {
                    try {
                        const qrDataURL = await QRCode.toDataURL(qr);
                        clearTimeout(timeout);

                        // For the QR code, we might want to keep it open to allow scanning,
                        // but since this is a simple clone returning a single QR,
                        // we close it after sending to avoid leaks.
                        sock.ev.removeAllListeners();
                        sock.end();
                        setTimeout(() => fs.rmSync(sessionPath, { recursive: true, force: true }), 1000);

                        resolve({
                            qr: qrDataURL,
                            instructions: [
                                "1. Open WhatsApp on your phone",
                                "2. Tap Menu or Settings and select Linked Devices",
                                "3. Tap on Link a Device",
                                "4. Point your phone to this screen to capture the code"
                            ]
                        });
                    } catch (err) {
                        clearTimeout(timeout);
                        if (sock) sock.end();
                        fs.rmSync(sessionPath, { recursive: true, force: true });
                        reject(err);
                    }
                }
            });

        } catch (error) {
            clearTimeout(timeout);
            if (sock) sock.end();
            fs.rmSync(sessionPath, { recursive: true, force: true });
            reject(error);
        }
    });
}

app.get('/pair', async (req, res) => {
    let number = req.query.number;
    if (!number) {
        return res.status(400).json({ error: 'Number is required' });
    }
    number = number.replace(/[^0-9]/g, '');

    try {
        const code = await createPairSession(number);
        res.json({ code });
    } catch (error) {
        console.error('Pairing error:', error);
        res.status(500).json({ error: error.message || 'Failed to generate pairing code' });
    }
});

app.get('/qr', async (req, res) => {
    try {
        const data = await createQRSession();
        res.json(data);
    } catch (error) {
        console.error('QR error:', error);
        res.status(500).json({ error: error.message || 'Failed to generate QR code' });
    }
});

app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
