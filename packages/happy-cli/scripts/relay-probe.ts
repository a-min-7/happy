/**
 * Measures the terminal verbs the way the phone reaches them: the same relay
 * socket, the same encrypted rpc-call, the same machine key from
 * $HAPPY_HOME_DIR/access.key. Run it against a terminal the daemon publishes:
 *
 *   HAPPY_HOME_DIR=~/.happy-dev HAPPY_SERVER_URL=http://<relay>:<port> \
 *     npx tsx scripts/relay-probe.ts <echo-terminal> <label> [attach-terminal]
 *
 * The first address needs a program that echoes a line (a shell that reads), the
 * optional third is any live terminal to measure the polled attach against.
 */
import { io } from 'socket.io-client';
import { readFileSync } from 'fs';
import { homedir } from 'os';
import { decodeBase64, encodeBase64, encrypt, decrypt } from '../src/api/encryption';

const home = process.env.HAPPY_HOME_DIR ?? `${homedir()}/.happy-dev`;
const creds = JSON.parse(readFileSync(`${home}/access.key`, 'utf8'));
const settings = JSON.parse(readFileSync(`${home}/settings.json`, 'utf8'));
const machineId: string = settings.machineId;
const machineKey = new Uint8Array(Buffer.from(creds.encryption.machineKey, 'base64'));

const serverUrl = process.env.HAPPY_SERVER_URL ?? 'http://localhost:3005';
const socket = io(serverUrl, {
    auth: { token: creds.token, clientType: 'user-scoped', happyClient: 'relay-probe' },
    transports: ['websocket'],
    path: '/v1/updates',
});

function connected(): Promise<void> {
    return new Promise((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (error) => reject(error));
    });
}

function rpc<T = any>(method: string, params: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
        const encrypted = encodeBase64(encrypt(machineKey, 'dataKey', params));
        const timer = setTimeout(() => reject(new Error(`rpc timeout: ${method}`)), 5000);
        socket.emit('rpc-call', { method: `${machineId}:${method}`, params: encrypted }, (response: any) => {
            clearTimeout(timer);
            if (!response?.ok) return reject(new Error(response?.error ?? 'rpc failed'));
            const plain = decrypt(machineKey, 'dataKey', decodeBase64(response.result));
            if (plain === null || plain === undefined) return reject(new Error('undecryptable reply'));
            if (plain.error) return reject(new Error(String(plain.error)));
            resolve(plain as T);
        });
    });
}

async function main(): Promise<void> {
    const address = process.argv[2];
    const label = process.argv[3] ?? `probe-${Date.now()}`;
    const attachAddress = process.argv[4] ?? address;
    const socketStarted = performance.now();
    await connected();
    console.log(`connected in ${(performance.now() - socketStarted).toFixed(0)} ms`);

    const warm = await rpc<{ text: string }>('terminal-read', { address, lines: 0 });
    console.log(`warm read ok, ${warm.text.length} chars`);

    const reads: number[] = [];
    for (let i = 0; i < 3; i += 1) {
        const started = performance.now();
        await rpc('terminal-read', { address, lines: 0 });
        reads.push(performance.now() - started);
    }
    console.log(`terminal-read RTT (ms): ${reads.map((n) => n.toFixed(1)).join(', ')}`);

    const sent = performance.now();
    await rpc('terminal-send', { address, text: label });
    const sendReturned = performance.now();
    let echoAt = 0;
    let polls = 0;
    while (performance.now() - sent < 5000) {
        polls += 1;
        const reply = await rpc<{ text: string }>('terminal-read', { address, lines: 0 });
        if (reply.text.includes(`got:${label}`)) {
            echoAt = performance.now();
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    console.log(`terminal-send returned in ${(sendReturned - sent).toFixed(1)} ms`);
    console.log(echoAt === 0
        ? 'echo not seen within 5 s'
        : `echo seen ${(echoAt - sent).toFixed(1)} ms after send (${polls} polls)`);

    // The polled attach, measured on a terminal of its own.
    const openedAt = performance.now();
    const { id } = await rpc<{ id: string }>('terminal-attach-start', { address: attachAddress, cols: 80, rows: 24 });
    const startMs = performance.now() - openedAt;
    let cursor = 0;
    let firstAt = 0;
    let firstBytes = 0;
    let burst = 0;
    let total = 0;
    let lastData = 0;
    let closed = false;
    try {
        while (performance.now() - openedAt < 12000) {
            const answer = await rpc<{ chunks: Array<{ seq: number; data: string }>; next: number; closed: boolean }>(
                'terminal-attach-poll', { id, cursor });
            closed = answer.closed;
            if (answer.chunks.length > 0) {
                const bytes = answer.chunks.reduce((sum, chunk) => sum + Buffer.from(chunk.data, 'base64').length, 0);
                if (firstAt === 0) { firstAt = performance.now() - openedAt; firstBytes = bytes; }
                if (performance.now() - openedAt < 1000) burst += bytes;
                total += bytes;
                cursor = answer.next;
                lastData = performance.now();
            }
            if (closed) break;
            if (lastData > 0 && performance.now() - lastData > 700) break;
        }
    } finally {
        // A failed poll must not leave an attach holding one of the four slots.
        await rpc('terminal-attach-stop', { id }).catch(() => {});
    }
    const elapsed = performance.now() - openedAt;
    console.log(`attach start returned in ${startMs.toFixed(0)} ms`);
    console.log(`attach first chunks at ${firstAt.toFixed(0)} ms: ${firstBytes} B`);
    console.log(`attach burst in 1 s: ${burst} B; total in ${(elapsed / 1000).toFixed(1)} s: ${total} B; closed: ${closed}`);
    socket.close();
}

main().catch((error) => {
    console.error(error);
    socket.close();
    process.exit(1);
});
