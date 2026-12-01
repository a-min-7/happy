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
 *
 * Each blocked episode has an id of its own (`herdr:terminal-blocked:<ms>`).
 * A client keys a request by its id, so reusing one id for every prompt would
 * make the second prompt invisible once the first was answered; and a request
 * that simply vanished is never reprocessed, so clearing moves it to
 * `completedRequests` as canceled — the shape clients already reconcile.
 */

/** The prefix of the request's ids: one per blocked episode. */
export const TERMINAL_BLOCKED_REQUEST = 'herdr:terminal-blocked';

export interface AgentStateWithRequests {
    requests?: Record<string, { tool: string; arguments: unknown; createdAt: number }>;
    completedRequests?: Record<string, unknown>;
}

function isBlockedRequest(id: string): boolean {
    return id === TERMINAL_BLOCKED_REQUEST || id.startsWith(`${TERMINAL_BLOCKED_REQUEST}:`);
}

/** An episode id nothing in the state has used: clocks repeat and go back. */
function freeId(state: AgentStateWithRequests, now: number): string {
    const taken = new Set([...Object.keys(state.requests ?? {}), ...Object.keys(state.completedRequests ?? {})]);
    let millis = now;
    while (taken.has(`${TERMINAL_BLOCKED_REQUEST}:${millis}`)) millis += 1;
    return `${TERMINAL_BLOCKED_REQUEST}:${millis}`;
}

function request(now: number, terminal?: string): { tool: string; arguments: unknown; createdAt: number } {
    return {
        tool: 'terminal',
        arguments: {
            note: 'This session is waiting in its terminal. Answer there, or switch it to remote to answer from here.',
            ...(terminal ? { terminal } : {}),
        },
        createdAt: now,
    };
}

export function applyTerminalBlocked<State extends AgentStateWithRequests>(
    state: State,
    blocked: boolean,
    now: number = Date.now(),
    terminal?: string,
): State {
    const requests = { ...(state.requests ?? {}) };
    const activeId = Object.keys(requests).find(isBlockedRequest);

    if (!blocked) {
        if (!activeId) return state;
        const existing = requests[activeId];
        delete requests[activeId];
        const completed = { ...(state.completedRequests ?? {}) };
        completed[activeId] = { ...existing, status: 'canceled', completedAt: now };
        return { ...state, requests, completedRequests: completed };
    }

    if (activeId) {
        const existing = requests[activeId];
        const arguments_ = (existing.arguments ?? {}) as Record<string, unknown>;
        if (!terminal || arguments_.terminal === terminal) return state;
        // A request left over from a previous process names another
        // terminal, and a client keys a request's row by its id: it would
        // never revisit the address it already applied. A different
        // terminal is a different episode — the old one ends, a new one
        // begins with the address this process actually watches.
        delete requests[activeId];
        const completed = { ...(state.completedRequests ?? {}) };
        completed[activeId] = { ...existing, status: 'canceled', completedAt: now };
        const id = freeId({ ...state, requests, completedRequests: completed }, now);
        requests[id] = request(now, terminal);
        return { ...state, requests, completedRequests: completed };
    }

    requests[freeId(state, now)] = request(now, terminal);
    return { ...state, requests };
}
