/**
 * Applying a blocked terminal to an agent state: it appears while blocked,
 * disappears (as a canceled request) when not, never collides with a real
 * request, and leaves the state object alone when nothing about it changes.
 */
import { describe, expect, it } from 'vitest';
import { applyTerminalBlocked, TERMINAL_BLOCKED_REQUEST, type AgentStateWithRequests } from './terminalBlocked';

const realRequest = { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 1 };
const blockedIds = (state: AgentStateWithRequests): string[] =>
    Object.keys(state.requests ?? {}).filter((id) => id.startsWith(TERMINAL_BLOCKED_REQUEST));

describe('applyTerminalBlocked', () => {
    it('adds a request of its own while blocked', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000);
        expect(blockedIds(state)).toEqual([`${TERMINAL_BLOCKED_REQUEST}:1000`]);
        expect(state.requests?.[`${TERMINAL_BLOCKED_REQUEST}:1000`]).toMatchObject({ tool: 'terminal', createdAt: 1000 });
    });

    it('keeps an agent’s own requests untouched', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({ requests: { real: realRequest } }, true, 1000);
        expect(state.requests?.real).toEqual(realRequest);
        expect(blockedIds(state)).toHaveLength(1);
    });

    it('removes only its own request, and says it was canceled', () => {
        const blocked = applyTerminalBlocked<AgentStateWithRequests>({ requests: { real: realRequest } }, true, 1000);
        const id = blockedIds(blocked)[0];
        const cleared = applyTerminalBlocked(blocked, false, 2000);
        expect(cleared.requests).toEqual({ real: realRequest });
        // A request that just vanished would stay pending on the phone; the
        // completed shape is the one clients reconcile.
        expect(cleared.completedRequests?.[id]).toMatchObject({ tool: 'terminal', status: 'canceled', completedAt: 2000 });
    });

    it('is idempotent, returning the same object when nothing changes', () => {
        const once = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        expect(applyTerminalBlocked(once, true, 2000, 't4')).toBe(once);
        const empty: AgentStateWithRequests = {};
        expect(applyTerminalBlocked(empty, false)).toBe(empty);
    });

    it('names the terminal, so a client can open it instead of answering', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        const request = state.requests?.[`${TERMINAL_BLOCKED_REQUEST}:1000`];
        expect(request?.arguments).toMatchObject({ terminal: 't4' });
        expect(typeof (request?.arguments as { note?: unknown })?.note).toBe('string');
    });

    it('leaves the address out when the daemon does not know one', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000);
        expect(state.requests?.[`${TERMINAL_BLOCKED_REQUEST}:1000`]?.arguments).not.toHaveProperty('terminal');
    });

    it('starts a new episode when the terminal differs from a leftover request’s', () => {
        // A client keys a request's row by its id and never revisits the
        // address it applied, so the correction must be a new id.
        const stale = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        const oldId = blockedIds(stale)[0];
        const fixed = applyTerminalBlocked(stale, true, 2000, 't5');
        expect(blockedIds(fixed)).toEqual([`${TERMINAL_BLOCKED_REQUEST}:2000`]);
        expect((fixed.requests?.[`${TERMINAL_BLOCKED_REQUEST}:2000`]?.arguments as { terminal?: string })?.terminal).toBe('t5');
        expect(fixed.completedRequests?.[oldId]).toMatchObject({ status: 'canceled', completedAt: 2000 });
    });

    it('keeps the same request while the terminal does', () => {
        const once = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        expect(applyTerminalBlocked(once, true, 2000, 't4')).toBe(once);
    });

    it('gives a second blocked prompt an id of its own', () => {
        const first = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        const cleared = applyTerminalBlocked(first, false, 2000);
        const again = applyTerminalBlocked(cleared, true, 3000, 't4');
        // A client keys requests by id: reusing one would make the second
        // prompt invisible once the first was answered.
        expect(blockedIds(again)).toEqual([`${TERMINAL_BLOCKED_REQUEST}:3000`]);
        expect(blockedIds(first)).toEqual([`${TERMINAL_BLOCKED_REQUEST}:1000`]);
    });

    it('never reuses an id, even in the same millisecond', () => {
        // Queued terminal events can clear and re-block in one tick; a
        // reused id would hide the new prompt behind the canceled entry.
        const first = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        const cleared = applyTerminalBlocked(first, false, 1000);
        const again = applyTerminalBlocked(cleared, true, 1000, 't4');
        const [id] = blockedIds(again);
        expect(id).not.toBe(`${TERMINAL_BLOCKED_REQUEST}:1000`);
        expect(again.requests?.[id]?.createdAt).toBe(1000);
        expect(cleared.completedRequests?.[`${TERMINAL_BLOCKED_REQUEST}:1000`]).toBeDefined();
    });
});
