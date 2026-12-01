/**
 * The three verbs the phone needs to answer a terminal: read its screen, type
 * into it, and press a key.
 *
 * They are the smallest interaction surface that can answer "the agent needs
 * me" without pretending a terminal is a chat: no streaming, no session, no
 * store. Each one is the core's own verb — `terminal.read`, `terminal.send`,
 * `terminal.keys` — behind the same guards the seen write-back has: a known
 * address only, and a connection that never starts a core.
 *
 * Unlike the seen write, a failure here is thrown to the caller: a person
 * reading or typing needs to know that nothing happened, where a background
 * attention mark may be dropped silently.
 */
import type { CoreSession } from './connect';
import type { TerminalRow } from './terminals';

export interface TerminalOpDeps {
    /** The rows the daemon publishes now — the only terminals it acts on. */
    rows: () => TerminalRow[];
    /** The daemon's one core connection, guarded against starting a core. */
    connection: () => Promise<CoreSession>;
}

export interface TerminalVerbs {
    read: (params: unknown) => Promise<unknown>;
    send: (params: unknown) => Promise<unknown>;
    keys: (params: unknown) => Promise<unknown>;
}

/** History lines a read may ask for. More is a client bug, not a person reading. */
export const MAX_READ_LINES = 500;

/** What one read may return: the relay carries 8 MB, but a phone screen needs far less. */
export const MAX_READ_CHARS = 256 * 1024;

/** What one send may carry. A person types a message, not a file. */
export const MAX_SEND_CHARS = 64 * 1024;

/** Keys one call may press. More is a client bug, and every one lands in the terminal. */
export const MAX_KEYS = 16;

/**
 * The keys the phone may press, in the core's own spelling. This is what a
 * permission dialog, an editor or a stopped agent needs; everything else is
 * typing, which `send` carries.
 */
export const ALLOWED_KEYS = ['enter', 'esc', 'tab', 'up', 'down', 'left', 'right', 'ctrl+c'] as const;

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** The row a request names, or a refusal: an interactive verb must not guess. */
function knownRow(deps: TerminalOpDeps, address: unknown): TerminalRow {
    const name = typeof address === 'string' ? address : '';
    const row = name.length > 0 ? deps.rows().find((candidate) => candidate.address === name) : undefined;
    if (!row) throw new Error(`unknown terminal ${name.length > 0 ? name : '(none)'}`);
    return row;
}

export function terminalVerbs(deps: TerminalOpDeps): TerminalVerbs {
    const call = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
        const core = await deps.connection();
        return core.call(method, params);
    };

    return {
        /** The screen plus `lines` of history, truncated to what a phone can show. */
        async read(params) {
            const request = record(params);
            const row = knownRow(deps, request.address);
            const asked = typeof request.lines === 'number' && Number.isFinite(request.lines) ? Math.floor(request.lines) : 0;
            const lines = Math.min(Math.max(asked, 0), MAX_READ_LINES);
            const reply = record(await call('terminal.read', { terminal: row.address, lines }));
            const text = typeof reply.text === 'string' ? reply.text : '';
            if (text.length <= MAX_READ_CHARS) return { ...reply, text };
            // Never cut between the halves of a surrogate pair: the phone
            // would draw a replacement glyph where the cut landed.
            const last = text.charCodeAt(MAX_READ_CHARS - 1);
            const cut = last >= 0xd800 && last <= 0xdbff ? MAX_READ_CHARS - 1 : MAX_READ_CHARS;
            return { ...reply, text: text.slice(0, cut), complete: false };
        },

        /** Text and Enter, as `hc send` does; refused while the agent is working unless forced. */
        async send(params) {
            const request = record(params);
            const row = knownRow(deps, request.address);
            const text = typeof request.text === 'string' ? request.text : '';
            if (text.length === 0) throw new Error('text is required');
            if (text.length > MAX_SEND_CHARS) throw new Error(`text is longer than ${MAX_SEND_CHARS} characters`);
            const force = request.force === true;
            if (row.word === 'working' && !force) {
                throw new Error(`${row.address} is working; send again with force to queue it`);
            }
            const payload: Record<string, unknown> = { terminal: row.address, text };
            if (force) payload.force = true;
            return call('terminal.send', payload);
        },

        /** One or more whitelisted keys, never arbitrary input. */
        async keys(params) {
            const request = record(params);
            const row = knownRow(deps, request.address);
            if (!Array.isArray(request.keys) || request.keys.length === 0) throw new Error('keys are required');
            if (request.keys.length > MAX_KEYS) throw new Error(`at most ${MAX_KEYS} keys per call`);
            const keys = request.keys.map((key) => String(key));
            const refused = keys.find((key) => !(ALLOWED_KEYS as readonly string[]).includes(key));
            if (refused !== undefined) throw new Error(`key ${refused} is not allowed`);
            return call('terminal.keys', { terminal: row.address, keys });
        },
    };
}
