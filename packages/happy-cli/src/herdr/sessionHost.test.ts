/**
 * The session host's contract with the core: what it sends for a run, that it
 * learns the pid the daemon tracks, how a stop is addressed, that one
 * connection is reused, and that a failed connect is retried exactly once.
 * Nothing here needs herdr-core.
 */
import { describe, expect, it } from 'vitest';
import { GENERATION, USES, type CoreSession, type HelloResult } from './connect';
import { herdrSessionHost, sessionLabels } from './sessionHost';

const HELLO: HelloResult = {
    core: { id: 'x', name: 'emmy' },
    features: [],
    framed: true,
    generation: GENERATION,
    methods: ['hello', ...USES],
};

interface FakeCore {
    session: CoreSession;
    calls: { method: string; params: unknown }[];
    closed: boolean;
    record: Record<string, unknown>;
}

function fakeCore(record: Record<string, unknown> = { pid: 4242 }): FakeCore {
    const calls: { method: string; params: unknown }[] = [];
    const core: FakeCore = { calls, closed: false, record, session: null as unknown as CoreSession };
    core.session = {
        hello: HELLO,
        call: async (method: string, params?: unknown) => {
            calls.push({ method, params });
            if (method === 'terminal.run') return { address: 't7' };
            if (method === 'terminal.get') return core.record;
            return {};
        },
        onFrame: () => {},
        close: () => { core.closed = true; },
    };
    return core;
}

describe('sessionLabels', () => {
    it('names the machine the daemon runs on when the caller sends none', () => {
        expect(sessionLabels({}, 'daemon-machine')).toEqual({ 'happy.machine': 'daemon-machine' });
    });

    it('prefers the machine the caller asked for', () => {
        expect(sessionLabels({ machineId: 'asked-for' }, 'daemon-machine')).toEqual({ 'happy.machine': 'asked-for' });
    });

    it('adds the session only when the spawn already had one', () => {
        expect(sessionLabels({ sessionId: 'abc' }, 'm')).toEqual({ 'happy.machine': 'm', 'happy.session': 'abc' });
    });
});

describe('herdrSessionHost', () => {
    it('runs the session as a kept terminal and reports address and pid', async () => {
        const core = fakeCore();
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        const started = await host.run({
            argv: ['node', 'happy.mjs', 'claude'],
            cwd: '/tmp/work',
            labels: { 'happy.session': 'abc', 'happy.machine': 'emmy' },
            size: { cols: 80, rows: 24 },
        });

        expect(started).toEqual({ address: 't7', pid: 4242 });
        expect(core.calls.map((call) => call.method)).toEqual(['terminal.run', 'terminal.get']);
        expect(core.calls[0].params).toEqual({
            argv: ['node', 'happy.mjs', 'claude'],
            cwd: '/tmp/work',
            env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'herdr' },
            labels: { 'happy.session': 'abc', 'happy.machine': 'emmy' },
            keep: true,
            size: { cols: 80, rows: 24 },
        });
        expect(core.calls[1].params).toEqual({ terminal: 't7' });
    });

    it('leaves size out when the caller does not know it', async () => {
        const core = fakeCore();
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await host.run({ argv: ['x'], cwd: '/tmp', labels: {} });
        expect((core.calls[0].params as Record<string, unknown>).size).toBeUndefined();
    });

    it('carries the caller environment, because a terminal inherits the core’s own', async () => {
        const core = fakeCore();
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await host.run({ argv: ['x'], cwd: '/tmp', labels: {}, env: { ANTHROPIC_AUTH_TOKEN: 'secret', TERM: 'dumb' } });
        expect((core.calls[0].params as Record<string, unknown>).env).toEqual({
            TERM: 'dumb',
            COLORTERM: 'truecolor',
            TERM_PROGRAM: 'herdr',
            ANTHROPIC_AUTH_TOKEN: 'secret',
        });
    });

    it('refuses a run the core answered without an address', async () => {
        const core = fakeCore();
        core.session.call = async () => ({});
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await expect(host.run({ argv: ['x'], cwd: '/tmp', labels: {} })).rejects.toThrow(/no address/);
    });

    it('stops a terminal it could not track rather than leaving it running', async () => {
        const core = fakeCore({});
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await expect(host.run({ argv: ['x'], cwd: '/tmp', labels: {} })).rejects.toThrow(/no pid/);
        expect(core.calls.map((call) => call.method)).toEqual(['terminal.run', 'terminal.get', 'terminal.kill']);
    });

    it('kills by terminal address', async () => {
        const core = fakeCore();
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await host.kill('t7');
        expect(core.calls).toEqual([{ method: 'terminal.kill', params: { terminal: 't7' } }]);
    });

    it('tells a core that still has the terminal from one that restarted', async () => {
        const core = fakeCore();
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await expect(host.has('t7')).resolves.toBe(true);

        const restarted = fakeCore();
        restarted.session.call = async () => { throw new Error('no such terminal'); };
        const gone = herdrSessionHost({ bin: 'hc', connect: async () => restarted.session });
        await expect(gone.has('t7')).resolves.toBe(false);
    });

    it('kills only when the terminal still runs the pid it was told about', async () => {
        const core = fakeCore({ pid: 4242 });
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await expect(host.killOwned('t7', 4242)).resolves.toBe(true);
        expect(core.calls.map((call) => call.method)).toEqual(['terminal.get', 'terminal.kill']);
    });

    it('leaves a terminal alone when a reused pid points at someone else’s', async () => {
        const core = fakeCore({ pid: 9999 });
        const host = herdrSessionHost({ bin: 'hc', connect: async () => core.session });
        await expect(host.killOwned('t7', 4242)).resolves.toBe(false);
        expect(core.calls.map((call) => call.method)).toEqual(['terminal.get']);
    });

    it('reuses one connection and closes it once', async () => {
        const core = fakeCore();
        let connects = 0;
        const host = herdrSessionHost({ bin: 'hc', connect: async () => { connects += 1; return core.session; } });
        await host.run({ argv: ['x'], cwd: '/tmp', labels: {} });
        await host.kill('t7');
        expect(connects).toBe(1);
        host.close();
        expect(core.closed).toBe(true);
        await host.run({ argv: ['x'], cwd: '/tmp', labels: {} });
        expect(connects).toBe(2);
    });

    it('retries a failed connect exactly once', async () => {
        const core = fakeCore();
        let attempts = 0;
        const host = herdrSessionHost({
            bin: 'hc',
            connect: async () => {
                attempts += 1;
                if (attempts === 1) throw new Error('core is starting');
                return core.session;
            },
        });
        await expect(host.run({ argv: ['x'], cwd: '/tmp', labels: {} })).resolves.toEqual({ address: 't7', pid: 4242 });
        expect(attempts).toBe(2);
    });

    it('gives up when the second connect fails too, rather than spawning into a void', async () => {
        let attempts = 0;
        const host = herdrSessionHost({
            bin: 'hc',
            connect: async () => {
                attempts += 1;
                throw new Error('no core');
            },
        });
        await expect(host.run({ argv: ['x'], cwd: '/tmp', labels: {} })).rejects.toThrow('no core');
        expect(attempts).toBe(2);
    });
});
