/**
 * One `hc connect` to herdr-core: a hello line, then framed JSON-RPC.
 *
 * Ported from herdr-app's `src/hc.rs` (`Core::connect` / `Core::call`,
 * Apache-2.0, © the Herdr authors) and measured against `hc 0.1.22`.
 * Two properties there are not obvious and both matter:
 *
 * - the child answers a hello LINE with one JSON LINE and only then
 *   switches to the framing `frames.ts` describes, so a client that reads
 *   before writing waits forever;
 * - nothing is emitted unprompted — every reply or event answers a request.
 *
 * Ids start at 1; the hello uses 0. Channel `RPC_CHANNEL` carries
 * `{jsonrpc, id, method, params}` and replies are matched by `id`, `error`
 * rejecting and `result` resolving, as the Rust client does.
 */
import { spawn } from 'child_process';
import type { Readable, Writable } from 'stream';
import { FrameKind, FrameReader, RPC_CHANNEL, encodeFrame, type Frame } from './frames';

/** The hello the Rust client opens with, byte for byte. */
export const HELLO_REQUEST = '{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n';

/**
 * The core API generation this client speaks. A generation change needs a
 * matching client update, so a different one is refused rather than guessed
 * at (herdr-app's `GENERATION`).
 */
export const GENERATION = 1;

/** What this client calls: a core missing one of these cannot serve it. */
export const USES = [
    'terminal.run',
    'terminal.list',
    'terminal.get',
    'terminal.kill',
    'terminal.label',
    'terminal.read',
    'terminal.send',
    'terminal.keys',
    'terminal.attach',
    'terminal.keep',
    'doc.get',
    'doc.set',
    'events.subscribe',
] as const;

/** Why this core cannot serve this client, or null when it can. */
export function coreMismatch(hello: HelloResult): string | null {
    if (hello.generation > GENERATION) return `herdr-core speaks generation ${hello.generation}; this build knows ${GENERATION}`;
    if (hello.generation < GENERATION) return `herdr-core is older than this build needs (generation ${hello.generation})`;
    const missing = USES.filter((method) => !hello.methods.includes(method));
    return missing.length === 0 ? null : `herdr-core is missing ${missing.join(', ')}`;
}

/** What the core answers in `result`, as far as this client reads it. */
export interface HelloResult {
    core: { id: string; name: string };
    features: string[];
    framed: boolean;
    generation: number;
    methods: string[];
}

/** The child `hc connect` runs. Injected, so no test needs the binary. */
export interface CoreProcess {
    stdin: Writable;
    stdout: Readable;
    kill: () => void;
}

export type SpawnCore = (bin: string) => CoreProcess;

export interface CoreSession {
    hello: HelloResult;
    /** A JSON-RPC call on channel 0, resolved by its id. */
    call(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
    /** Frames on channels other than RPC, in arrival order. */
    onFrame(handler: (frame: Frame) => void): void;
    /**
     * One raw frame on a channel other than RPC. Attach streams need it in
     * both directions: keys and credit to the core, bytes from it.
     */
    sendFrame(channel: number, kind: number, payload: Buffer): void;
    /**
     * Called once when the connection is gone: this client closed it, or the
     * child ended, failed, or refused a write. A stream that only watches
     * frames (an attach) has no pending call to learn it from otherwise.
     */
    onClose(handler: () => void): void;
    close(): void;
}

export interface ConnectOptions {
    bin: string;
    spawn?: SpawnCore;
    /** A call that gets no answer in this long fails. The Rust client uses 10 s. */
    timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function defaultSpawn(bin: string): CoreProcess {
    const child = spawn(bin, ['connect'], { stdio: ['pipe', 'pipe', 'pipe'] });
    // The core's own diagnostics belong somewhere; they must never be mistaken
    // for protocol output, so they go to stderr untouched.
    child.stderr.pipe(process.stderr);
    return { stdin: child.stdin, stdout: child.stdout, kill: () => void child.kill() };
}

/** Resolves once the hello is answered; the session is framed from there on. */
export function connectCore(options: ConnectOptions): Promise<CoreSession> {
    const spawnCore = options.spawn ?? defaultSpawn;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const core = spawnCore(options.bin);

    const frames = new FrameReader();
    const frameHandlers: ((frame: Frame) => void)[] = [];
    const closeHandlers: (() => void)[] = [];
    const replies = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
    let nextId = 1;
    let closed = false;
    let notified = false;

    const notifyClosed = (): void => {
        if (notified) return;
        notified = true;
        for (const handler of closeHandlers) handler();
        closeHandlers.length = 0;
    };

    const failAll = (error: Error): void => {
        closed = true;
        for (const [, reply] of replies) {
            clearTimeout(reply.timer);
            reply.reject(error);
        }
        replies.clear();
        notifyClosed();
    };

    const onFrame = (frame: Frame): void => {
        if (frame.channel !== RPC_CHANNEL) {
            for (const handler of frameHandlers) handler(frame);
            return;
        }
        const message = parseJson(frame.payload);
        const id = message?.id;
        if (typeof id !== 'number') return;
        const reply = replies.get(id);
        if (!reply) return;
        replies.delete(id);
        clearTimeout(reply.timer);
        if (message.error !== undefined) reply.reject(new Error(describeError(message.error)));
        else reply.resolve(message.result ?? null);
    };

    return new Promise<CoreSession>((resolveHello, rejectHello) => {
        // Bytes before the first newline are the hello reply; anything after
        // it is already framed and must not be dropped.
        let handshake: Buffer<ArrayBufferLike> = Buffer.alloc(0);
        let answered = false;
        let settled = false;

        // Everything the promise attached, so close() and a failed handshake
        // leave nothing behind on a stream the child may outlive.
        const detach = (): void => {
            core.stdout.off('data', onData);
            core.stdout.off('end', onEnd);
            core.stdout.off('error', onError);
            core.stdin.off('error', onStdinError);
        };
        const refuse = (error: Error): void => {
            if (settled) return;
            settled = true;
            clearTimeout(helloTimer);
            detach();
            core.kill();
            rejectHello(error);
        };
        // A core that never answers must not hold the caller forever: a
        // silent `hc connect` looks exactly like a slow one.
        const helloTimer = setTimeout(() => refuse(new Error(`hc connect did not answer the hello in ${timeoutMs} ms`)), timeoutMs);

        const onData = (chunk: Buffer): void => {
            if (answered) {
                for (const frame of frames.push(chunk)) onFrame(frame);
                return;
            }
            handshake = Buffer.concat([handshake, chunk]);
            const newline = handshake.indexOf(0x0a);
            if (newline < 0) return;
            const line = handshake.subarray(0, newline).toString('utf8');
            const rest = handshake.subarray(newline + 1);
            handshake = Buffer.alloc(0);
            const reply = parseJson(Buffer.from(line, 'utf8'));
            const hello = reply?.result as HelloResult | undefined;
            if (!hello || typeof hello.generation !== 'number' || !Array.isArray(hello.methods)) {
                refuse(new Error(`hc connect did not answer the hello: ${line.slice(0, 200)}`));
                return;
            }
            const mismatch = coreMismatch(hello);
            if (mismatch) {
                refuse(new Error(mismatch));
                return;
            }
            answered = true;
            settled = true;
            clearTimeout(helloTimer);
            if (rest.length > 0) {
                for (const frame of frames.push(Buffer.from(rest))) onFrame(frame);
            }
            resolveHello({
                hello,
                call,
                onFrame(handler) {
                    frameHandlers.push(handler);
                },
                sendFrame(channel, kind, payload) {
                    if (closed) return;
                    core.stdin.write(encodeFrame(channel, kind, payload));
                },
                onClose(handler) {
                    if (closed || notified) handler();
                    else closeHandlers.push(handler);
                },
                close() {
                    detach();
                    failAll(new Error('hc connect closed'));
                    core.kill();
                },
            });
        };

        const onEnd = (): void => {
            if (!answered) {
                refuse(new Error('hc connect ended before the hello was answered'));
                return;
            }
            failAll(new Error('hc connect ended'));
        };
        const onError = (error: Error): void => {
            if (!answered) {
                refuse(error);
                return;
            }
            failAll(error);
        };
        // A write to a core that has gone raises on stdin, not on the call.
        const onStdinError = (error: Error): void => {
            if (!answered) {
                refuse(error);
                return;
            }
            failAll(error);
        };

        const call = (method: string, params: unknown = {}, callTimeoutMs = timeoutMs): Promise<unknown> => {
            if (closed) return Promise.reject(new Error(`${method}: lost the core`));
            const id = nextId;
            nextId += 1;
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    replies.delete(id);
                    reject(new Error(`${method}: no reply in ${callTimeoutMs} ms`));
                }, callTimeoutMs);
                replies.set(id, { resolve, reject, timer });
                const request = JSON.stringify({ jsonrpc: '2.0', id, method, params });
                core.stdin.write(encodeFrame(RPC_CHANNEL, FrameKind.data, Buffer.from(request, 'utf8')));
            });
        };

        core.stdout.on('data', onData);
        core.stdout.on('end', onEnd);
        core.stdout.on('error', onError);
        core.stdin.on('error', onStdinError);
        core.stdin.write(HELLO_REQUEST);
    });
}

function parseJson(payload: Buffer): any {
    try {
        return JSON.parse(payload.toString('utf8'));
    } catch {
        return null;
    }
}

function describeError(error: unknown): string {
    if (typeof error === 'string') return error;
    const message = (error as { message?: unknown } | null)?.message;
    return typeof message === 'string' ? message : JSON.stringify(error);
}
