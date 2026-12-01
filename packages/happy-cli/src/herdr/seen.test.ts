/**
 * What the phone's seen write-back promises: a batch names at most one turn
 * per address, the daemon writes only what it has itself observed, and a
 * client's bug or a dead core costs a write, never the call.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { seenMarker, seenRequests, type SeenDeps } from './seen';
import type { TerminalRow } from './terminals';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

/** A core that records what it was asked, or refuses like one that went away. */
function core(calls: Array<{ method: string; params: unknown }>, refuse = false): CoreSession {
    return {
        hello: HELLO,
        call: async (method: string, params?: unknown) => {
            if (refuse) throw new Error('core gone');
            calls.push({ method, params });
            return {};
        },
        onFrame: () => {},
        sendFrame: () => {},
        onClose: () => {},
        close: () => {},
    };
}

function row(overrides: Partial<TerminalRow> = {}): TerminalRow {
    return { address: 't4', cwd: '/Users/someone/project', turn: 101, seenTurn: 100, since: 1, ...overrides };
}

function deps(rows: TerminalRow[], calls: Array<{ method: string; params: unknown }>, refuse = false): SeenDeps {
    return {
        rows: () => rows,
        connection: async () => core(calls, refuse),
    };
}

describe('seenRequests', () => {
    it('keeps whole turns and drops everything else', () => {
        const requests = seenRequests({
            rows: [
                { address: '', turn: 1 },
                { address: 't4', turn: -1 },
                { address: 't4', turn: 1.5 },
                { address: 't4', turn: 2 ** 53 },
                { address: 't4' },
                { address: 't4', turn: '3' },
                { address: 't5', turn: 3 },
            ],
        });
        expect(requests).toEqual([{ address: 't5', turn: 3 }]);
    });

    it('is empty for anything that is not a row list', () => {
        expect(seenRequests(undefined)).toEqual([]);
        expect(seenRequests({ rows: 'soon' })).toEqual([]);
    });

    it('keeps one row per address, the highest turn it names', () => {
        const requests = seenRequests({ rows: [{ address: 't4', turn: 100 }, { address: 't4', turn: 105 }] });
        expect(requests).toEqual([{ address: 't4', turn: 105 }]);
    });
});

describe('seenMarker', () => {
    it('writes the exact label the contract names', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row()], calls));

        await expect(mark({ rows: [{ address: 't4', turn: 101 }] })).resolves.toEqual({ applied: 1 });
        expect(calls).toEqual([
            { method: 'terminal.label', params: { terminal: 't4', labels: { 'herdr.seen': '101' } } },
        ]);
    });

    it('clamps to the turn the daemon has observed', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ turn: 101 })], calls));

        await mark({ rows: [{ address: 't4', turn: 999 }] });
        expect(calls[0].params).toEqual({ terminal: 't4', labels: { 'herdr.seen': '101' } });
    });

    it('never lowers a turn that was already written', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ turn: 105, seenTurn: 100 })], calls));

        await expect(mark({ rows: [{ address: 't4', turn: 105 }] })).resolves.toEqual({ applied: 1 });
        // The row has not caught up yet; a stale retry must not undo the write.
        await expect(mark({ rows: [{ address: 't4', turn: 103 }] })).resolves.toEqual({ applied: 0 });
        expect(calls).toHaveLength(1);
    });

    it('writes nothing for a terminal it does not know', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([], calls));

        await expect(mark({ rows: [{ address: 't9', turn: 1 }] })).resolves.toEqual({ applied: 0 });
        expect(calls).toEqual([]);
    });

    it('writes when no label is there yet, so terminals from elsewhere join in', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ turn: 5, seenTurn: undefined })], calls));

        await expect(mark({ rows: [{ address: 't4', turn: 5 }] })).resolves.toEqual({ applied: 1 });
        expect(calls[0].params).toEqual({ terminal: 't4', labels: { 'herdr.seen': '5' } });
    });

    it('makes one call per address per batch', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ turn: 105, seenTurn: 99 })], calls));

        await expect(mark({ rows: [{ address: 't4', turn: 101 }, { address: 't4', turn: 105 }] }))
            .resolves.toEqual({ applied: 1 });
        expect(calls).toHaveLength(1);
    });

    it('drops a core failure rather than throwing at the phone', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row()], calls, true));

        await expect(mark({ rows: [{ address: 't4', turn: 101 }] })).resolves.toEqual({ applied: 0 });
    });
});

describe('federated addresses', () => {
    it('keeps a machine-qualified address whole, as the core names it', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ address: 'kodaira/t2', turn: 6, seenTurn: undefined })], calls));

        await expect(mark({ rows: [{ address: 'kodaira/t2', turn: 6 }] })).resolves.toEqual({ applied: 1 });
        expect(calls[0].params).toEqual({ terminal: 'kodaira/t2', labels: { 'herdr.seen': '6' } });
    });

    it('does not let a local t4 answer for a remote one', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const mark = seenMarker(deps([row({ address: 't4' })], calls));

        await expect(mark({ rows: [{ address: 'kodaira/t4', turn: 101 }] })).resolves.toEqual({ applied: 0 });
        expect(calls).toEqual([]);
    });
});
