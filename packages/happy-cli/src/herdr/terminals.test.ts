/**
 * What the terminal rows promise, against the record shapes measured from
 * `hc 0.1.22` (`hc get t4`): the state word and agent come from `status`, the
 * turn from `turn`, and attention from the shared `herdr.seen` label.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import {
    MAX_TERMINALS,
    publishable,
    rowAfterEvent,
    seenTurnOf,
    terminalRow,
    watchTerminals,
    type TerminalRow,
} from './terminals';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

/** A record as `terminal.list` and `terminal.get` return one. */
function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        address: 't4',
        cwd: '/Users/someone/project',
        state: 'live',
        turn: 84,
        created_ms: 1_000,
        status_ms: 2_000,
        labels: { 'herdr.seen': '84', where: 'project / 1' },
        status: { app: 'claude-code', msg: 'Switching the checkout', state: 'working' },
        ...overrides,
    };
}

function event(terminal: string, type: string, data: unknown): Record<string, unknown> {
    return { jsonrpc: '2.0', method: 'event', params: { terminal, type, data, seq: 1 } };
}

function row(overrides: Partial<TerminalRow> = {}): TerminalRow {
    return { address: 't4', cwd: '/p', turn: 1, since: 0, ...overrides };
}

describe('terminalRow', () => {
    it('reads the state, the agent and the shared seen turn', () => {
        expect(terminalRow(record())).toEqual({
            address: 't4',
            cwd: '/Users/someone/project',
            agent: 'claude-code',
            word: 'working',
            turn: 84,
            seenTurn: 84,
            since: 2_000,
        });
    });

    it('leaves a finished terminal out', () => {
        expect(terminalRow(record({ state: 'finished' }))).toBeNull();
    });

    it('carries the launcher labels a launcher wrote', () => {
        const built = terminalRow(record({ labels: { launcher: 'pa', model: 'deepseek-flash' } }));
        expect(built).toMatchObject({ launcher: 'pa', model: 'deepseek-flash' });
    });

    it('reports no seen turn rather than zero when the label is missing', () => {
        const built = terminalRow(record({ labels: {} }));
        expect(built).not.toHaveProperty('seenTurn');
    });

    it('carries the grid size when the core reports one', () => {
        const sized = terminalRow({ address: 't4', cols: 200, rows: 120 });
        expect(sized).toMatchObject({ cols: 200, rows: 120 });
        const unsized = terminalRow({ address: 't4' });
        expect(unsized).not.toHaveProperty('cols');
        expect(unsized).not.toHaveProperty('rows');
    });

    it('rejects a record with no address', () => {
        expect(terminalRow({ cwd: '/p' })).toBeNull();
    });
});

describe('seenTurnOf', () => {
    it('parses the label the core stores as a string', () => {
        expect(seenTurnOf({ 'herdr.seen': '12' })).toBe(12);
    });

    it('treats absent, empty and nonsense as unknown', () => {
        expect(seenTurnOf({})).toBeUndefined();
        expect(seenTurnOf({ 'herdr.seen': '' })).toBeUndefined();
        expect(seenTurnOf({ 'herdr.seen': 'soon' })).toBeUndefined();
        expect(seenTurnOf(null)).toBeUndefined();
    });
});

describe('rowAfterEvent', () => {
    it('takes the new word and agent from a status event', () => {
        const next = rowAfterEvent(row({ word: 'working', agent: 'claude-code' }),
            event('t4', 'status', { status: { state: 'blocked', app: 'claude-code' } }), 5_000);
        expect(next).toMatchObject({ word: 'blocked', since: 5_000 });
    });

    it('reports no change when the word is the same', () => {
        expect(rowAfterEvent(row({ word: 'working' }), event('t4', 'status', { status: { state: 'working' } })))
            .toBeNull();
    });

    it('takes the turn counter from a turn event', () => {
        expect(rowAfterEvent(row({ turn: 3 }), event('t4', 'turn', { turn: 4, state: 'done' }), 9))
            .toMatchObject({ turn: 4, word: 'done', since: 9 });
    });

    it('replaces the whole label map on a labels event', () => {
        const next = rowAfterEvent(row({ seenTurn: 1, launcher: 'pa' }),
            event('t4', 'labels', { labels: { 'herdr.seen': '7' } }), 9);
        expect(next).toMatchObject({ seenTurn: 7 });
        expect(next).not.toHaveProperty('launcher');
    });

    it('ignores another terminal, and a type it does not read', () => {
        expect(rowAfterEvent(row(), event('t9', 'status', { status: { state: 'done' } }))).toBeNull();
        expect(rowAfterEvent(row(), event('t4', 'size', { cols: 80 }))).toBeNull();
    });
});

describe('publishable', () => {
    it('puts a blocked terminal first, then the most recent', () => {
        const rows = [
            row({ address: 'a', word: 'idle', since: 10 }),
            row({ address: 'b', word: 'blocked', since: 1 }),
            row({ address: 'c', word: 'working', since: 20 }),
        ];
        expect(publishable(rows).map(r => r.address)).toEqual(['b', 'c', 'a']);
    });

    it('caps the list', () => {
        const many = Array.from({ length: MAX_TERMINALS + 5 }, (_, i) => row({ address: `t${i}`, since: i }));
        expect(publishable(many)).toHaveLength(MAX_TERMINALS);
    });
});

describe('watchTerminals', () => {
    it('starts from the snapshot, follows events, and reports only changes', async () => {
        const handlers: ((frame: { channel: number; kind: number; payload: Buffer }) => void)[] = [];
        const CHANNEL = 3;
        const session = {
            hello: HELLO,
            call: async (method: string) => method === 'events.subscribe'
                ? { channel: CHANNEL, seq: 1, terminals: [record()] }
                : { terminals: [record()] },
            onFrame: (handler: (frame: { channel: number; kind: number; payload: Buffer }) => void) => { handlers.push(handler); },
            close: () => {},
        } as unknown as CoreSession;

        const seen: TerminalRow[][] = [];
        const watch = await watchTerminals(session, (rows) => seen.push(rows), { debounceMs: 0 });
        await new Promise(resolve => setTimeout(resolve, 5));

        expect(seen.at(-1)).toEqual([expect.objectContaining({ address: 't4', word: 'working' })]);

        const send = (evt: object): void => {
            for (const handler of handlers) {
                handler({ channel: CHANNEL, kind: 0, payload: Buffer.from(`${JSON.stringify(evt)}\n`) });
            }
        };
        send(event('t4', 'status', { status: { state: 'blocked', app: 'claude-code' } }));
        await new Promise(resolve => setTimeout(resolve, 5));

        expect(seen.at(-1)?.[0]).toMatchObject({ address: 't4', word: 'blocked' });

        // The same event twice must not republish: the rows did not change.
        const published = seen.length;
        send(event('t4', 'status', { status: { state: 'blocked', app: 'claude-code' } }));
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(seen.length).toBe(published);

        expect(watch.rows()).toHaveLength(1);
        watch.close();
    });

    it('keeps an event that arrives before the snapshot, and lets it win', async () => {
        const handlers: ((frame: { channel: number; kind: number; payload: Buffer }) => void)[] = [];
        const CHANNEL = 4;
        const session = {
            hello: HELLO,
            call: async (method: string) => {
                if (method !== 'events.subscribe') return { terminals: [] };
                // The event beats the reply — the core sends it as the
                // subscription is being set up. An older snapshot must not
                // overwrite it afterwards.
                for (const handler of handlers) {
                    const payload = Buffer.from(`${JSON.stringify(event('t4', 'status', { status: { state: 'blocked', app: 'claude-code' } }))}\n`);
                    handler({ channel: CHANNEL, kind: 0, payload });
                }
                return { channel: CHANNEL, seq: 1, terminals: [record()] };
            },
            onFrame: (handler: (frame: { channel: number; kind: number; payload: Buffer }) => void) => { handlers.push(handler); },
            close: () => {},
        } as unknown as CoreSession;

        const watch = await watchTerminals(session, () => {}, { debounceMs: 0 });
        expect(watch.rows()[0]).toMatchObject({ address: 't4', word: 'blocked' });
        watch.close();
    });

    it('stops handling events once closed', async () => {
        const handlers: ((frame: { channel: number; kind: number; payload: Buffer }) => void)[] = [];
        const CHANNEL = 6;
        const session = {
            hello: HELLO,
            call: async (method: string) => method === 'events.subscribe'
                ? { channel: CHANNEL, seq: 1, terminals: [record()] }
                : { terminals: [] },
            onFrame: (handler: (frame: { channel: number; kind: number; payload: Buffer }) => void) => { handlers.push(handler); },
            close: () => {},
        } as unknown as CoreSession;

        const watch = await watchTerminals(session, () => {}, { debounceMs: 0 });
        watch.close();
        for (const handler of handlers) {
            const payload = Buffer.from(`${JSON.stringify(event('t4', 'status', { status: { state: 'blocked' } }))}\n`);
            handler({ channel: CHANNEL, kind: 0, payload });
        }
        expect(watch.rows()[0]).toMatchObject({ word: 'working' });
    });
});
