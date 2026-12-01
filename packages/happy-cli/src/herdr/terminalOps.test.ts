/**
 * What the phone's three verbs promise: a known address only, a refusal that
 * says why, and the core's own verb called with exactly the arguments it
 * expects. The connection is injected, so no test needs herdr-core.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { MAX_KEYS, MAX_READ_CHARS, MAX_READ_LINES, MAX_SEND_CHARS, terminalVerbs, type TerminalOpDeps } from './terminalOps';
import type { TerminalRow } from './terminals';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

function core(calls: Array<{ method: string; params: unknown }>, reply: unknown = {}, refuse = false): CoreSession {
    return {
        hello: HELLO,
        call: async (method: string, params?: unknown) => {
            if (refuse) throw new Error('core gone');
            calls.push({ method, params });
            return reply;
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

function deps(rows: TerminalRow[], calls: Array<{ method: string; params: unknown }>, reply: unknown = {}, refuse = false): TerminalOpDeps {
    return {
        rows: () => rows,
        connection: async () => core(calls, reply, refuse),
    };
}

describe('read', () => {
    it('reads the screen with the lines asked for', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls, { text: 'screen', complete: true, how: 'screen' }));

        await expect(verbs.read({ address: 't4', lines: 40 })).resolves.toMatchObject({ text: 'screen', complete: true });
        expect(calls).toEqual([{ method: 'terminal.read', params: { terminal: 't4', lines: 40 } }]);
    });

    it('floors a negative line count and caps a greedy one', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls));

        await verbs.read({ address: 't4', lines: -5 });
        await verbs.read({ address: 't4', lines: MAX_READ_LINES + 1000 });
        expect(calls.map((call) => (call.params as { lines: number }).lines)).toEqual([0, MAX_READ_LINES]);
    });

    it('truncates what a phone cannot show, and says it is incomplete', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls, { text: 'x'.repeat(MAX_READ_CHARS + 10), complete: true, how: 'screen' }));

        const result = await verbs.read({ address: 't4' }) as { text: string; complete: boolean };
        expect(result.text).toHaveLength(MAX_READ_CHARS);
        expect(result.complete).toBe(false);
    });

    it('never cuts between the halves of a surrogate pair', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const emoji = '\uD83D\uDE00';
        const text = 'a'.repeat(MAX_READ_CHARS - 1) + emoji + 'tail';
        const verbs = terminalVerbs(deps([row()], calls, { text, complete: true, how: 'screen' }));

        const result = await verbs.read({ address: 't4' }) as { text: string; complete: boolean };
        expect(result.text).toHaveLength(MAX_READ_CHARS - 1);
        const last = result.text.charCodeAt(result.text.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
        expect(result.complete).toBe(false);
    });

    it('refuses an address it does not know', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls));

        await expect(verbs.read({ address: 't9' })).rejects.toThrow('unknown terminal t9');
        await expect(verbs.read({})).rejects.toThrow('unknown terminal (none)');
        expect(calls).toEqual([]);
    });
});

describe('send', () => {
    it('pastes and submits, without force by default', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row({ word: 'idle' })], calls, { status: 'idle', turn: 102 }));

        await verbs.send({ address: 't4', text: 'hello' });
        expect(calls).toEqual([{ method: 'terminal.send', params: { terminal: 't4', text: 'hello' } }]);
    });

    it('refuses a working terminal unless forced', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row({ word: 'working' })], calls));

        await expect(verbs.send({ address: 't4', text: 'later' })).rejects.toThrow('is working');
        expect(calls).toEqual([]);

        await verbs.send({ address: 't4', text: 'later', force: true });
        expect(calls).toEqual([{ method: 'terminal.send', params: { terminal: 't4', text: 'later', force: true } }]);
    });

    it('refuses empty and oversized text', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls));

        await expect(verbs.send({ address: 't4', text: '' })).rejects.toThrow('text is required');
        await expect(verbs.send({ address: 't4', text: 'x'.repeat(MAX_SEND_CHARS + 1) })).rejects.toThrow('longer than');
        expect(calls).toEqual([]);
    });

    it('refuses an unknown address', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([], calls));

        await expect(verbs.send({ address: 't9', text: 'hello' })).rejects.toThrow('unknown terminal t9');
    });
});

describe('keys', () => {
    it('presses the keys asked for', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls, { status: 'idle', turn: 101 }));

        await verbs.keys({ address: 't4', keys: ['enter', 'ctrl+c'] });
        expect(calls).toEqual([{ method: 'terminal.keys', params: { terminal: 't4', keys: ['enter', 'ctrl+c'] } }]);
    });

    it('refuses a key that is not on the list', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls));

        await expect(verbs.keys({ address: 't4', keys: ['x'] })).rejects.toThrow('key x is not allowed');
        await expect(verbs.keys({ address: 't4', keys: [] })).rejects.toThrow('keys are required');
        expect(calls).toEqual([]);
    });

    it('refuses more keys than one call may press', async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const verbs = terminalVerbs(deps([row()], calls));

        await expect(verbs.keys({ address: 't4', keys: Array(MAX_KEYS + 1).fill('enter') }))
            .rejects.toThrow(`at most ${MAX_KEYS} keys`);
        expect(calls).toEqual([]);
    });
});

describe('the core failing', () => {
    it('reaches the caller rather than being swallowed', async () => {
        const verbs = terminalVerbs(deps([row()], [], {}, true));

        await expect(verbs.read({ address: 't4' })).rejects.toThrow('core gone');
        await expect(verbs.keys({ address: 't4', keys: ['enter'] })).rejects.toThrow('core gone');
    });
});
