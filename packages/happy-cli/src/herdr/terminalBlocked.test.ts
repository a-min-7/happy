/**
 * Applying a blocked terminal to an agent state: it appears while blocked,
 * disappears when not, never collides with a real request, and leaves the
 * state object alone when nothing about it changes.
 */
import { describe, expect, it } from 'vitest';
import { applyTerminalBlocked, TERMINAL_BLOCKED_REQUEST, type AgentStateWithRequests } from './terminalBlocked';

const realRequest = { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 1 };

describe('applyTerminalBlocked', () => {
    it('adds a request of its own while blocked', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000);
        expect(Object.keys(state.requests ?? {})).toEqual([TERMINAL_BLOCKED_REQUEST]);
        expect(state.requests?.[TERMINAL_BLOCKED_REQUEST]).toMatchObject({ tool: 'terminal', createdAt: 1000 });
    });

    it('keeps an agent’s own requests untouched', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({ requests: { real: realRequest } }, true, 1000);
        expect(state.requests?.real).toEqual(realRequest);
        expect(state.requests?.[TERMINAL_BLOCKED_REQUEST]).toBeDefined();
    });

    it('removes only its own request', () => {
        const blocked = applyTerminalBlocked<AgentStateWithRequests>({ requests: { real: realRequest } }, true, 1000);
        const cleared = applyTerminalBlocked(blocked, false);
        expect(cleared.requests).toEqual({ real: realRequest });
    });

    it('is idempotent, returning the same object when nothing changes', () => {
        const once = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000);
        expect(applyTerminalBlocked(once, true, 2000)).toBe(once);
        const empty: AgentStateWithRequests = {};
        expect(applyTerminalBlocked(empty, false)).toBe(empty);
    });

    it('names the terminal, so a client can open it instead of answering', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000, 't4');
        const request = state.requests?.[TERMINAL_BLOCKED_REQUEST];
        expect(request?.arguments).toMatchObject({ terminal: 't4' });
        expect(typeof (request?.arguments as { note?: unknown })?.note).toBe('string');
    });

    it('leaves the address out when the daemon does not know one', () => {
        const state = applyTerminalBlocked<AgentStateWithRequests>({}, true, 1000);
        expect(state.requests?.[TERMINAL_BLOCKED_REQUEST]?.arguments).not.toHaveProperty('terminal');
    });
});
