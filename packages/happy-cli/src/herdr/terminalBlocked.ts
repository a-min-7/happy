/**
 * The one thing a phone cannot see for itself: a session waiting on its own
 * terminal. A herdr terminal in local mode owns its permissions, so the phone
 * shows "permissions are answered in the terminal" and nothing else — a chat
 * that looks idle while the agent is actually blocked.
 *
 * This turns the core's `blocked` into an agent-state request, with an id of
 * its own so it can never collide with a real permission request. It is pure
 * and idempotent: the caller applies whatever the watch last said, as often as
 * it likes, and the state only changes when the answer does.
 *
 * The request is not a decision: nothing is allowed or denied, and the answer
 * is in the terminal. `arguments.terminal` carries the address the daemon
 * watches (`HC_TERMINAL_ID`), so a client that has the machine — the session's
 * own metadata names it — can open that terminal instead of offering buttons.
 */

/** Deliberately not a tool name: nothing dispatches on it. */
export const TERMINAL_BLOCKED_REQUEST = 'herdr:terminal-blocked';

export interface AgentStateWithRequests {
    requests?: Record<string, { tool: string; arguments: unknown; createdAt: number }>;
}

export function applyTerminalBlocked<State extends AgentStateWithRequests>(
    state: State,
    blocked: boolean,
    now: number = Date.now(),
    terminal?: string,
): State {
    const requests = { ...(state.requests ?? {}) };
    if (!blocked) {
        if (!(TERMINAL_BLOCKED_REQUEST in requests)) return state;
        delete requests[TERMINAL_BLOCKED_REQUEST];
        return { ...state, requests };
    }
    if (TERMINAL_BLOCKED_REQUEST in requests) return state;
    requests[TERMINAL_BLOCKED_REQUEST] = {
        tool: 'terminal',
        arguments: {
            note: 'This session is waiting in its terminal. Answer there, or switch it to remote to answer from here.',
            ...(terminal ? { terminal } : {}),
        },
        createdAt: now,
    };
    return { ...state, requests };
}
