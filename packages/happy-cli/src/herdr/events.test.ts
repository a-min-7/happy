/**
 * The event stream's contract: a line is an event, a line split across chunks
 * is still one event, frames from other channels are not events, a line that
 * does not parse does not end the stream, and events that beat the subscribe
 * reply are kept.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { subscribeEvents, type CoreEvent } from './events';
import { FrameKind, type Frame } from './frames';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

const EVENTS_CHANNEL = 5;

function fakeCore(channel: number | unknown = EVENTS_CHANNEL) {
    const handlers: ((frame: Frame) => void)[] = [];
    const calls: string[] = [];
    const session: CoreSession = {
        hello: HELLO,
        call: async (method: string) => {
            calls.push(method);
            return method === 'events.subscribe' ? { channel } : {};
        },
        onFrame: (handler: (frame: Frame) => void) => { handlers.push(handler); },
        close: () => {},
    } as unknown as CoreSession;
    const emit = (frame: Frame): void => { for (const handler of handlers) handler(frame); };
    const send = (channel: number, text: string): void =>
        emit({ channel, kind: FrameKind.data, payload: Buffer.from(text, 'utf8') });
    return { session, calls, emit, send };
}

describe('subscribeEvents', () => {
    it('subscribes and resolves with the channel', async () => {
        const core = fakeCore();
        await expect(subscribeEvents(core.session, () => {})).resolves.toBe(EVENTS_CHANNEL);
        expect(core.calls).toEqual(['events.subscribe']);
    });

    it('refuses a reply without a channel', async () => {
        const core = fakeCore('nope');
        await expect(subscribeEvents(core.session, () => {})).rejects.toThrow(/no channel/);
    });

    it('reads one event from one line', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL, '{"terminal":"t1","status":{"state":"blocked"}}\n');
        expect(events).toEqual([{ terminal: 't1', status: { state: 'blocked' } }]);
    });

    it('completes a line split across frames', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL, '{"terminal":"t1","st');
        expect(events).toHaveLength(0);
        core.send(EVENTS_CHANNEL, 'atus":{"state":"blocked"}}\n');
        expect(events).toHaveLength(1);
    });

    it('ignores frames on other channels', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL + 1, '{"not":"an event"}\n');
        expect(events).toHaveLength(0);
    });

    it('skips a line it cannot read and keeps the next', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL, 'not json\n{"ok":true}\n');
        expect(events).toEqual([{ ok: true }]);
    });

    it('keeps events that arrive before the subscribe reply', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        const subscribed = subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL, '{"early":true}\n');
        await subscribed;
        expect(events).toEqual([{ early: true }]);
    });

    it('reads a frame that carries several events', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.send(EVENTS_CHANNEL, '{"n":1}\n{"n":2}\n');
        expect(events).toEqual([{ n: 1 }, { n: 2 }]);
    });

    it('does not read a control frame as data', async () => {
        const core = fakeCore();
        const events: CoreEvent[] = [];
        await subscribeEvents(core.session, (event) => events.push(event));
        core.emit({ channel: EVENTS_CHANNEL, kind: FrameKind.credit, payload: Buffer.from('{"n":1}\n') });
        expect(events).toHaveLength(0);
    });
});
