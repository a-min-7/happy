/**
 * What a polled attach promises: the core's data frames in order, a cursor
 * that advances, credit only for what was delivered, and a session that ends
 * (and says so) instead of growing without bound. The connection is injected,
 * so no test needs herdr-core.
 */
import { describe, expect, it, vi } from 'vitest';
import { MAX_ATTACHES, MAX_BUFFERED_BYTES, IDLE_MS, terminalAttach, type AttachDeps } from './attach';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { FrameKind, type Frame } from './frames';
import type { TerminalRow } from './terminals';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

const CHANNEL = 7;

function row(overrides: Partial<TerminalRow> = {}): TerminalRow {
    return { address: 't4', cwd: '/Users/someone/project', turn: 101, seenTurn: 100, since: 1, ...overrides };
}

interface FakeCore {
    session: CoreSession;
    calls: Array<{ method: string; params: unknown }>;
    frames: Array<{ channel: number; kind: number; payload: Buffer }>;
    closed: boolean;
    emit(channel: number, kind: number, text: string): void;
    /** The child goes away: no more frames, and every close handler runs. */
    lose(): void;
}

function core(reply: unknown = { channel: CHANNEL, observe: true }, onCall?: (fake: FakeCore) => void): FakeCore {
    const calls: Array<{ method: string; params: unknown }> = [];
    const frames: Array<{ channel: number; kind: number; payload: Buffer }> = [];
    const handlers: Array<(frame: Frame) => void> = [];
    const closeHandlers: Array<() => void> = [];
    const fake: FakeCore = {
        calls,
        frames,
        closed: false,
        session: {
            hello: HELLO,
            call: async (method: string, params?: unknown) => {
                calls.push({ method, params });
                onCall?.(fake);
                return reply;
            },
            onFrame: (handler) => {
                handlers.push(handler);
            },
            sendFrame: (channel, kind, payload) => {
                frames.push({ channel, kind, payload });
            },
            onClose: (handler) => {
                if (fake.closed) handler();
                else closeHandlers.push(handler);
            },
            close: () => {
                if (fake.closed) return;
                fake.closed = true;
                for (const handler of closeHandlers) handler();
                closeHandlers.length = 0;
            },
        },
        emit: (channel, kind, text) => {
            for (const handler of handlers) handler({ channel, kind, payload: Buffer.from(text, 'utf8') });
        },
        lose: () => {
            fake.closed = true;
            for (const handler of closeHandlers) handler();
            closeHandlers.length = 0;
        },
    };
    return fake;
}

function deps(rows: TerminalRow[], fakes: FakeCore[]): AttachDeps {
    return {
        rows: () => rows,
        connect: async () => {
            const fake = fakes.shift();
            if (!fake) throw new Error('no more fake cores');
            return fake.session;
        },
    };
}

describe('start', () => {
    it('opens an observing attach with the phone grid and returns an id', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));

        const { id } = await verbs.start({ address: 't4', cols: 80, rows: 24 });
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
        expect(fake.calls).toEqual([
            { method: 'terminal.attach', params: { terminal: 't4', observe: true, cols: 80, rows: 24 } },
        ]);
    });

    it('refuses an unknown address without opening a connection', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([], [fake]));

        await expect(verbs.start({ address: 't9' })).rejects.toThrow('unknown terminal t9');
        expect(fake.calls).toEqual([]);
        expect(fake.closed).toBe(false);
    });

    it('refuses more attaches than the cap', async () => {
        const fakes = Array.from({ length: MAX_ATTACHES }, () => core());
        const verbs = terminalAttach(deps([row()], fakes));

        for (let i = 0; i < MAX_ATTACHES; i += 1) await verbs.start({ address: 't4' });
        await expect(verbs.start({ address: 't4' })).rejects.toThrow('too many attaches');
    });

    it('refuses a reply with no channel, closing the connection', async () => {
        const fake = core({ observe: true });
        const verbs = terminalAttach(deps([row()], [fake]));

        await expect(verbs.start({ address: 't4' })).rejects.toThrow('no channel');
        expect(fake.closed).toBe(true);
    });
});

describe('poll', () => {
    it('returns the data frames in order and advances the cursor', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL, FrameKind.data, 'first');
        fake.emit(CHANNEL, FrameKind.data, 'second');
        const answer = await verbs.poll({ id, cursor: 0 });

        expect(answer.chunks.map((chunk) => chunk.data)).toEqual([
            Buffer.from('first').toString('base64'),
            Buffer.from('second').toString('base64'),
        ]);
        expect(answer.next).toBe(2);
        expect(answer.closed).toBe(false);
    });

    it('ignores other channels and other frame kinds', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL + 1, FrameKind.data, 'elsewhere');
        fake.emit(CHANNEL, FrameKind.credit, 'credit');
        fake.emit(CHANNEL, FrameKind.data, 'mine');
        const answer = await verbs.poll({ id, cursor: 0 });

        expect(answer.chunks.map((chunk) => chunk.data)).toEqual([Buffer.from('mine').toString('base64')]);
    });

    it('grants credit for exactly what it delivered', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL, FrameKind.data, '1234567890');
        await verbs.poll({ id, cursor: 0 });

        expect(fake.frames).toHaveLength(1);
        expect(fake.frames[0].channel).toBe(CHANNEL);
        expect(fake.frames[0].kind).toBe(FrameKind.credit);
        expect(fake.frames[0].payload.readUInt32LE(0)).toBe(10);
    });

    it('answers empty-handed when nothing arrives, rather than hanging', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        const answer = await verbs.poll({ id, cursor: 0 });
        expect(answer.chunks).toEqual([]);
        expect(answer.closed).toBe(false);
    });

    it('closes the session, and says so, when the buffer overflows', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL, FrameKind.data, 'x'.repeat(MAX_BUFFERED_BYTES + 1));
        const answer = await verbs.poll({ id, cursor: 0 });
        expect(answer.closed).toBe(true);
        expect(fake.closed).toBe(true);
        await expect(verbs.poll({ id, cursor: 0 })).rejects.toThrow('unknown attach');
    });

    it('refuses an id it does not know', async () => {
        const verbs = terminalAttach(deps([row()], []));
        await expect(verbs.poll({ id: 'nope' })).rejects.toThrow('unknown attach nope');
    });
});

describe('stop', () => {
    it('closes the attach connection and forgets the session', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        await expect(verbs.stop({ id })).resolves.toEqual({ stopped: true });
        expect(fake.closed).toBe(true);
        await expect(verbs.poll({ id })).rejects.toThrow('unknown attach');
        await expect(verbs.stop({ id })).resolves.toEqual({ stopped: false });
    });
});

describe('the review findings', () => {
    it('keeps frames that arrive with the reply, before the channel is known', async () => {
        const fake = core(undefined, (self) => self.emit(CHANNEL, FrameKind.data, 'early'));
        const verbs = terminalAttach(deps([row()], [fake]));

        const { id } = await verbs.start({ address: 't4' });
        const answer = await verbs.poll({ id, cursor: 0 });
        expect(answer.chunks.map((chunk) => chunk.data)).toEqual([Buffer.from('early').toString('base64')]);
    });

    it('credits a chunk once, even when the cursor is repeated', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL, FrameKind.data, '1234567890');
        await verbs.poll({ id, cursor: 0 });
        await verbs.poll({ id, cursor: 0 });

        const credits = fake.frames.filter((frame) => frame.kind === FrameKind.credit);
        expect(credits).toHaveLength(1);
        expect(credits[0].payload.readUInt32LE(0)).toBe(10);
    });

    it('frees the slot of an attach nobody polls', async () => {
        vi.useFakeTimers();
        try {
            const fakes = Array.from({ length: MAX_ATTACHES + 1 }, () => core());
            const verbs = terminalAttach(deps([row()], fakes));
            for (let i = 0; i < MAX_ATTACHES; i += 1) await verbs.start({ address: 't4' });
            await expect(verbs.start({ address: 't4' })).rejects.toThrow('too many attaches');

            await vi.advanceTimersByTimeAsync(IDLE_MS + 1);
            const { id } = await verbs.start({ address: 't4' });
            expect(id).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('serves the tail and closes when the core ends the stream', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        // The core delivers the last screen, then CLOSE with its reason.
        fake.emit(CHANNEL, FrameKind.data, 'bye');
        fake.emit(CHANNEL, FrameKind.close, 'program ended');
        const answer = await verbs.poll({ id, cursor: 0 });

        expect(answer.chunks.map((chunk) => chunk.data)).toEqual([Buffer.from('bye').toString('base64')]);
        expect(answer.closed).toBe(true);
        expect(fake.closed).toBe(true);
        await expect(verbs.poll({ id, cursor: 0 })).rejects.toThrow('unknown attach');
    });

    it('closes the attach when the core connection is lost', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        const waiting = verbs.poll({ id, cursor: 0 });
        fake.lose();
        const answer = await waiting;

        expect(answer.closed).toBe(true);
        await expect(verbs.poll({ id, cursor: 0 })).rejects.toThrow('unknown attach');
    });

    it('replays the buffer for a cursor past the next chunk, never over-crediting', async () => {
        const fake = core();
        const verbs = terminalAttach(deps([row()], [fake]));
        const { id } = await verbs.start({ address: 't4' });

        fake.emit(CHANNEL, FrameKind.data, '12345');
        const answer = await verbs.poll({ id, cursor: 99 });

        // A stale cursor gets the paint, not an empty screen with the
        // buffer pruned under it.
        expect(answer.chunks.map((chunk) => chunk.data)).toEqual([Buffer.from('12345').toString('base64')]);
        const credits = fake.frames.filter((frame) => frame.kind === FrameKind.credit);
        expect(credits).toHaveLength(1);
        expect(credits[0].payload.readUInt32LE(0)).toBe(5);
    });
});
