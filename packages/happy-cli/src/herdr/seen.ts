/**
 * A person looked at a terminal: the phone's `herdr.seen` write-back.
 *
 * The phone has no core connection — its socket reaches the relay — so "I
 * looked" is an instruction to the daemon, which holds the one `hc connect`
 * and writes the label. That is the same division of labour the machine state
 * already uses.
 *
 * The contract is `herdr-app/docs/labels.md`: write only to raise, so a
 * "mark unread" from another client is not overruled by a screen nobody
 * watches, and never write a turn the daemon has not seen — a client claiming
 * "I saw turn 999" would otherwise swallow the next 900 turns.
 *
 * Nothing here is a queue: a write that fails is logged and dropped, because
 * the next time the rows are on screen the phone sends them again, and a
 * stale write is worth less than a simple failure path.
 */
import { logger } from '@/ui/logger';
import type { CoreSession } from './connect';
import { MAX_TERMINALS, type TerminalRow } from './terminals';

/** One row of the client's batch. */
export interface SeenRequest {
    address: string;
    turn: number;
}

/** What the marker may see and reach. */
export interface SeenDeps {
    /** The rows the daemon publishes now — the only terminals it may label. */
    rows: () => TerminalRow[];
    /** The daemon's one core connection. A failure drops the batch. */
    connection: () => Promise<CoreSession>;
}

/** The largest whole turn the phone's number can carry without losing it. */
const MAX_TURN = 2 ** 53;

function wholeTurn(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MAX_TURN
        ? value
        : undefined;
}

/**
 * The batch's rows, malformed ones dropped so one bad row never fails the
 * call, and one row per address kept — the highest turn it names.
 */
export function seenRequests(params: unknown): SeenRequest[] {
    const rows = (params as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(rows)) return [];
    const highest = new Map<string, number>();
    // The daemon publishes at most MAX_TERMINALS rows, so a longer batch is a
    // client bug, not more terminals.
    for (const value of rows.slice(0, MAX_TERMINALS)) {
        const row = value as { address?: unknown; turn?: unknown } | null;
        const address = row?.address;
        const turn = wholeTurn(row?.turn);
        if (typeof address !== 'string' || address.length === 0 || turn === undefined) continue;
        highest.set(address, Math.max(turn, highest.get(address) ?? 0));
    }
    return [...highest].map(([address, turn]) => ({ address, turn }));
}

/**
 * The marker the daemon exposes as `terminal-seen`.
 *
 * Writes are serialised per address, so two visits cannot interleave, and one
 * row's failure never reaches another: a terminal that vanished between the
 * screen and the call is skipped, and a core that refuses a label is logged
 * and dropped.
 */
export function seenMarker(deps: SeenDeps): (params: unknown) => Promise<{ applied: number }> {
    const queues = new Map<string, Promise<void>>();
    /** The highest this marker wrote per address, for writes still in flight. */
    const written = new Map<string, number>();

    const mark = async (address: string, turn: number): Promise<boolean> => {
        const row = deps.rows().find((candidate) => candidate.address === address);
        if (!row) return false;
        // An address can outlive its terminal (`t4` stops, `t4` runs again),
        // and only a turn that moved backwards says so.
        const remembered = written.get(address);
        if (remembered !== undefined && row.turn < remembered) written.delete(address);
        const floor = Math.max(row.seenTurn ?? -1, written.get(address) ?? -1);
        // The highest turn the daemon has observed is the highest that can
        // honestly have been seen; a client claiming more is clamped to it.
        const clamped = Math.min(turn, row.turn);
        if (clamped <= floor) return false;
        try {
            const core = await deps.connection();
            await core.call('terminal.label', { terminal: address, labels: { 'herdr.seen': String(clamped) } });
            written.set(address, clamped);
            return true;
        } catch (error) {
            // A `denied` is a deterministic answer on the same connection,
            // not a transport failure: drop it, and never treat it as a
            // reason to reconnect.
            logger.debug(`[SEEN] Writing herdr.seen=${clamped} on ${address} failed:`, error);
            return false;
        }
    };

    const queued = (address: string, turn: number): Promise<boolean> => {
        const previous = queues.get(address) ?? Promise.resolve();
        const next = previous.then(() => mark(address, turn)).catch(() => false);
        const tail = next.then(() => undefined, () => undefined);
        queues.set(address, tail);
        void tail.then(() => { if (queues.get(address) === tail) queues.delete(address); });
        return next;
    };

    return async (params) => {
        const requests = seenRequests(params);
        const outcomes = await Promise.all(requests.map(({ address, turn }) => queued(address, turn)));
        const applied = outcomes.filter(Boolean).length;
        if (applied > 0) logger.debug(`[SEEN] Marked ${applied} of ${requests.length} terminals seen`);
        return { applied };
    };
}
