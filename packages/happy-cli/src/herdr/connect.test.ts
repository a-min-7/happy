/**
 * The `hc connect` handshake and JSON-RPC on channel 0, driven through
 * pipes so no test needs herdr-core installed. The one thing they cannot
 * prove is that the real core agrees; `scripts/hc-connect-probe` (and the
 * measured hello in connect.ts's header) is where that is checked.
 */
import { PassThrough } from 'stream';
import { describe, expect, it } from 'vitest';
import { connectCore, coreMismatch, GENERATION, HELLO_REQUEST, USES, type CoreProcess, type HelloResult } from './connect';
import { FrameKind, FrameReader, RPC_CHANNEL, encodeFrame } from './frames';

const HELLO = {
    id: 0,
    jsonrpc: '2.0',
    result: {
        core: { id: 'ad12909ed783b15a253cea2aaeea87aa', name: 'emmy' },
        features: ['framed', 'events'],
        framed: true,
        generation: GENERATION,
        methods: ['hello', 'server.status', ...USES],
    },
};

interface FakeCore {
    process: CoreProcess;
    /** The same stream, typed for writing: the interface only promises reads. */
    stdout: PassThrough;
    written: Buffer[];
    killed: () => boolean;
    hello: (reply?: object) => void;
    answer: (id: number, body: object) => void;
}

function fakeCore(): FakeCore {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const written: Buffer[] = [];
    let killed = false;
    stdin.on('data', (chunk: Buffer) => written.push(chunk));
    return {
        process: { stdin, stdout, kill: () => { killed = true; } },
        stdout,
        written,
        killed: () => killed,
        hello(reply = HELLO) {
            stdout.write(`${JSON.stringify(reply)}\n`);
        },
        answer(id: number, body: object) {
            stdout.write(encodeFrame(RPC_CHANNEL, FrameKind.data, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, ...body }))));
        },
    };
}

/** The frames the client wrote, minus the hello line. */
function writtenFrames(written: Buffer[]): ReturnType<FrameReader['push']> {
    const rest = Buffer.concat(written).subarray(HELLO_REQUEST.length);
    return new FrameReader().push(Buffer.from(rest));
}

describe('coreMismatch', () => {
    const hello = (over: Partial<HelloResult> = {}): HelloResult => ({
        core: { id: 'x', name: 'y' },
        features: [],
        framed: true,
        generation: GENERATION,
        methods: [...USES],
        ...over,
    });

    it('accepts a core of this generation that has every method', () => {
        expect(coreMismatch(hello())).toBeNull();
    });

    it('refuses a newer generation, an older one, and a missing method', () => {
        expect(coreMismatch(hello({ generation: GENERATION + 1 }))).toMatch(/speaks generation/);
        expect(coreMismatch(hello({ generation: GENERATION - 1 }))).toMatch(/older/);
        expect(coreMismatch(hello({ methods: ['hello'] }))).toMatch(/missing terminal\.run/);
    });

    it('is what a handshake with a short method list fails on', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello({ ...HELLO, result: { ...HELLO.result, methods: ['hello', 'terminal.run'] } });
        await expect(pending).rejects.toThrow(/missing terminal\.list/);
        expect(core.killed()).toBe(true);
    });
});

describe('connectCore', () => {
    it('opens with the hello line and returns what the core answered', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;

        expect(Buffer.concat([core.written[0]]).toString()).toBe(HELLO_REQUEST);
        expect(session.hello.core.name).toBe('emmy');
        expect(session.hello.generation).toBe(1);
        expect(session.hello.methods).toContain('events.subscribe');
    });

    it('answers nothing until the hello is written', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        await new Promise((resolve) => setImmediate(resolve));
        expect(Buffer.concat(core.written).toString()).toBe(HELLO_REQUEST);
        core.hello();
        await pending;
    });

    it('completes a hello line split across chunks', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        const line = JSON.stringify(HELLO);
        core.stdout.write(line.slice(0, 20));
        core.stdout.write(`${line.slice(20, 60)}`);
        expect(core.written).toHaveLength(1);
        core.stdout.write(`${line.slice(60)}\n`);
        const session = await pending;
        expect(session.hello.framed).toBe(true);
    });

    it('refuses a hello it cannot use and stops the child', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello({ id: 0, jsonrpc: '2.0', result: { framed: true } });
        await expect(pending).rejects.toThrow(/did not answer the hello/);
        expect(core.killed()).toBe(true);
    });

    it('frames a call on channel 0 and matches the reply by id', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;

        const answered = session.call('terminal.list');
        const [frame] = writtenFrames(core.written);
        expect(frame.channel).toBe(RPC_CHANNEL);
        expect(frame.kind).toBe(FrameKind.data);
        const request = JSON.parse(frame.payload.toString());
        expect(request).toMatchObject({ jsonrpc: '2.0', id: 1, method: 'terminal.list' });

        core.answer(1, { result: { terminals: [] } });
        await expect(answered).resolves.toEqual({ terminals: [] });
    });

    it('rejects with the error the core sent', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;

        const answered = session.call('doc.get', { path: 'x' });
        core.answer(1, { error: { code: -32000, message: 'no such document' } });
        await expect(answered).rejects.toThrow('no such document');
    });

    it('hands frames on other channels to onFrame, untouched', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;

        const seen: number[] = [];
        session.onFrame((frame) => seen.push(frame.channel));
        core.stdout.write(encodeFrame(7, FrameKind.data, Buffer.from('hello')));
        await new Promise((resolve) => setImmediate(resolve));
        expect(seen).toEqual([7]);
    });

    it('fails a call that gets no answer', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process, timeoutMs: 20 });
        core.hello();
        const session = await pending;
        await expect(session.call('server.stop')).rejects.toThrow(/no reply in 20 ms/);
    });

    it('fails when the hello never comes, rather than hanging', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process, timeoutMs: 20 });
        await expect(pending).rejects.toThrow(/did not answer the hello in 20 ms/);
        expect(core.killed()).toBe(true);
    });

    it('refuses a call after close and leaves nothing attached', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;
        session.close();
        expect(core.killed()).toBe(true);
        await expect(session.call('terminal.list')).rejects.toThrow(/lost the core/);
        expect(core.stdout.listenerCount('data')).toBe(0);
        expect(core.process.stdin.listenerCount('error')).toBe(0);
    });

    it('fails a pending call when the core goes away', async () => {
        const core = fakeCore();
        const pending = connectCore({ bin: 'hc', spawn: () => core.process });
        core.hello();
        const session = await pending;

        const answered = session.call('terminal.list');
        core.stdout.end();
        await expect(answered).rejects.toThrow(/ended/);
    });
});
