/**
 * What the watcher promises, against the event shape captured from the real
 * core: only the watched terminal counts, only a change is reported, and a
 * terminal that reports no status is never guessed at.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { watchTerminalState } from './watch';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

const CHANNEL = 5;

function fakeCore() {
    const handlers: ((frame: { channel: number; kind: number; payload: Buffer }) => void)[] = [];
    const session: CoreSession = {
        hello: HELLO,
        call: async (method: string) => (method === 'events.subscribe' ? { channel: CHANNEL } : {}),
        onFrame: (handler: (frame: { channel: number; kind: number; payload: Buffer }) => void) => { handlers.push(handler); },
        close: () => {},
    } as unknown as CoreSession;
    const send = (event: object): void => {
        for (const handler of handlers) handler({ channel: CHANNEL, kind: 0, payload: Buffer.from(`${JSON.stringify(event)}\n`) });
    };
    return { session, send };
}

/** An event as the core sends it, captured from `hc 0.1.22`. */
function event(terminal: string, state: unknown, turn = 1): object {
    return { jsonrpc: '2.0', method: 'event', params: { terminal, seq: turn, type: 'update', data: { status: { state }, turn } } };
}

describe('watchTerminalState', () => {
    it('reports the first state and every change, and nothing else', async () => {
        const core = fakeCore();
        const states: string[] = [];
        await watchTerminalState(core.session, 't7', (state) => states.push(state));

        core.send(event('t7', 'working'));
        core.send(event('t7', 'working'));
        core.send(event('t7', 'blocked'));
        core.send(event('t7', 'blocked'));
        core.send(event('t7', 'working'));

        expect(states).toEqual(['working', 'blocked', 'working']);
    });

    it('ignores every other terminal', async () => {
        const core = fakeCore();
        const states: string[] = [];
        await watchTerminalState(core.session, 't7', (state) => states.push(state));
        core.send(event('t8', 'blocked'));
        expect(states).toEqual([]);
    });

    it('ignores events that carry no status', async () => {
        const core = fakeCore();
        const states: string[] = [];
        await watchTerminalState(core.session, 't7', (state) => states.push(state));
        core.send({ jsonrpc: '2.0', method: 'event', params: { terminal: 't7', type: 'foreground', data: { pid: 1 } } });
        expect(states).toEqual([]);
    });
});
