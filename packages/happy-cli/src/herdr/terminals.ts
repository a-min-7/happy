/**
 * The core's terminals, as rows a client can draw.
 *
 * A pa or piccr session is not a Happy session — it has no keys and no
 * messages — so what a client can honestly show is the terminal: where it
 * works, which program runs in it, what that program last said, and whether a
 * person has looked at it.
 *
 * Three sources, kept apart on purpose:
 *
 *   - the program's state and the turn counter come from the core's events
 *     (`status` carries `{state, app}`, `turn` carries `{turn, state}`);
 *   - `herdr.seen` and the launcher labels come from the label map, which is
 *     shared with every other client (`herdr-app/docs/labels.md`);
 *   - everything else comes from the terminal record.
 *
 * `seenTurn` is optional and its absence means *unknown*, never zero: a
 * terminal nobody has read reports no label, and writing 0 there would claim
 * the person had seen turn zero.
 */
import { subscribeEventsWithSnapshot, type CoreEvent } from './events';
import type { CoreSession } from './connect';

export interface TerminalRow {
    address: string;
    cwd: string;
    name?: string;
    /** The program's own name from its status report, e.g. `claude-code`. */
    agent?: string;
    /** Its state word: working, idle, done, blocked, error. */
    word?: string;
    turn: number;
    /** The last turn a person looked at, from the `herdr.seen` label. */
    seenTurn?: number;
    /** `pa`, `piccr`, … — set by the launcher, when it is one of ours. */
    launcher?: string;
    model?: string;
    /** When the state last changed, ms since the epoch. */
    since: number;
    /** The core's grid, when its record reports one: what a viewer parses at. */
    cols?: number;
    rows?: number;
}

/** More than this many live terminals is a machine running scripts, not a person's work. */
export const MAX_TERMINALS = 50;

/** Events that change the set of terminals rather than one of their facts. */
const STRUCTURAL = new Set(['created', 'removed', 'finished', 'lost', 'restarted', 'keep', 'missed']);

/** Events that patch a row in place. Anything else is ignored. */
const PATCHES = new Set(['status', 'turn', 'labels']);

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function fields(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

/** `herdr.seen` as a number; absent or unreadable stays absent. */
export function seenTurnOf(labels: unknown): number | undefined {
    const raw = fields(labels)['herdr.seen'];
    // An empty value is how a label is removed (`key=`), and `Number('')` is 0 —
    // the very claim this function exists to avoid.
    const value = typeof raw === 'number' ? raw
        : typeof raw === 'string' && raw.trim().length > 0 ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * One row from a terminal record, or null when it is not a live terminal.
 * Finished ones are left out: the core hides them from a plain list too.
 */
export function terminalRow(record: unknown, now: number = Date.now()): TerminalRow | null {
    const terminal = fields(record);
    const address = text(terminal.address);
    if (!address) return null;
    if (terminal.state === 'finished') return null;

    const labels = fields(terminal.labels);
    const status = fields(terminal.status);
    const turn = typeof terminal.turn === 'number' ? terminal.turn : 0;
    const since = typeof terminal.status_ms === 'number' ? terminal.status_ms
        : typeof terminal.created_ms === 'number' ? terminal.created_ms : now;

    const row: TerminalRow = { address, cwd: text(terminal.cwd) ?? '', turn, since };
    const name = text(terminal.name);
    if (name) row.name = name;
    const agent = text(status.app);
    if (agent) row.agent = agent;
    const word = text(status.state);
    if (word) row.word = word;
    const seen = seenTurnOf(labels);
    if (seen !== undefined) row.seenTurn = seen;
    const launcher = text(labels.launcher);
    if (launcher) row.launcher = launcher;
    const model = text(labels.model);
    if (model) row.model = model;
    const cols = terminal.cols;
    const rows = terminal.rows;
    if (typeof cols === 'number' && cols > 0) row.cols = cols;
    if (typeof rows === 'number' && rows > 0) row.rows = rows;
    return row;
}

/** The event's type, when it has one we know. */
export function eventType(event: CoreEvent): string | undefined {
    return text(fields(event.params).type);
}

export function isStructuralEvent(event: CoreEvent): boolean {
    const type = eventType(event);
    return type !== undefined && STRUCTURAL.has(type);
}

/**
 * Applies one patch event to a row, returning a new row, or null when the
 * event changes nothing this row shows.
 */
export function rowAfterEvent(row: TerminalRow, event: CoreEvent, now: number = Date.now()): TerminalRow | null {
    const params = fields(event.params);
    if (text(params.terminal) !== row.address) return null;
    const type = eventType(event);
    if (type === undefined || !PATCHES.has(type)) return null;
    const data = fields(params.data);

    if (type === 'status') {
        const status = fields(data.status);
        const word = text(status.state);
        const agent = text(status.app);
        if (word === row.word && agent === row.agent) return null;
        const next = { ...row, since: now };
        if (word) next.word = word; else delete next.word;
        if (agent) next.agent = agent; else delete next.agent;
        return next;
    }

    if (type === 'turn') {
        const turn = typeof data.turn === 'number' ? data.turn : row.turn;
        const word = text(data.state) ?? row.word;
        if (turn === row.turn && word === row.word) return null;
        const next = { ...row, turn, since: now };
        if (word) next.word = word; else delete next.word;
        return next;
    }

    // labels: the event carries the whole map, so it replaces what we had.
    const labels = data.labels;
    const next = { ...row };
    const seen = seenTurnOf(labels);
    if (seen === undefined) delete next.seenTurn; else next.seenTurn = seen;
    const launcher = text(fields(labels).launcher);
    if (launcher) next.launcher = launcher; else delete next.launcher;
    const model = text(fields(labels).model);
    if (model) next.model = model; else delete next.model;
    return JSON.stringify(next) === JSON.stringify(row) ? null : next;
}

/**
 * Attention first, then the most recent change. Blocked terminals are the ones
 * a person owes an answer to; a client draws them at the top for that reason.
 */
export function publishable(rows: Iterable<TerminalRow>): TerminalRow[] {
    const rank = (row: TerminalRow): number => row.word === 'blocked' ? 2 : row.word === 'working' ? 1 : 0;
    return [...rows]
        .sort((a, b) => rank(b) - rank(a) || b.since - a.since || a.address.localeCompare(b.address))
        .slice(0, MAX_TERMINALS);
}

export interface TerminalWatch {
    rows(): TerminalRow[];
    close(): void;
}

export interface TerminalWatchOptions {
    /** At most one publish per window, and only when the rows changed. */
    debounceMs?: number;
    /**
     * A fresh connection for a core that went away. Without one the watch
     * cannot recover: the channel it subscribed on died with the old core, and
     * every later list would reject while the last rows stayed published.
     */
    reconnect?: () => Promise<CoreSession>;
}

/**
 * Subscribes to the core and keeps the rows current.
 *
 * `onChange` is called with the publishable rows at most once per debounce
 * window, and only when they actually differ: a working agent emits events
 * continuously, and every one of them must not become a state update.
 */
export async function watchTerminals(
    session: CoreSession,
    onChange: (rows: TerminalRow[]) => void,
    options: TerminalWatchOptions = {},
): Promise<TerminalWatch> {
    const debounceMs = options.debounceMs ?? 1000;
    const rows = new Map<string, TerminalRow>();
    let current = session;
    let lastPublished = '';
    let timer: NodeJS.Timeout | null = null;
    let closed = false;
    let reconnecting = false;
    // Events can arrive before the subscribe reply. A patch applied to an empty
    // map is lost — the snapshot that follows would then overwrite it with the
    // older state — so they are held until the snapshot is in.
    let settled = false;
    let early: CoreEvent[] = [];

    const publish = (): void => {
        if (closed) return;
        const next = publishable(rows.values());
        const serialized = JSON.stringify(next);
        if (serialized === lastPublished) return;
        lastPublished = serialized;
        onChange(next);
    };

    const later = (): void => {
        if (timer) return;
        timer = setTimeout(() => { timer = null; publish(); }, debounceMs);
        timer.unref?.();
    };

    const replace = (terminals: unknown[]): void => {
        rows.clear();
        for (const record of terminals) {
            const row = terminalRow(record);
            if (row) rows.set(row.address, row);
        }
        later();
    };

    /**
     * Reconnects and resubscribes. Only one attempt at a time, and only when
     * the caller supplied a way to get a new connection: a core that is gone
     * must not turn into a reconnect loop.
     */
    const recover = async (): Promise<void> => {
        if (closed || reconnecting || !options.reconnect) return;
        reconnecting = true;
        try {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            if (closed) return;
            current = await options.reconnect();
            await attach(current);
        } catch {
            // Still down. The rows stay as they were; a later event or the
            // daemon's next start tries again.
        } finally {
            reconnecting = false;
        }
    };

    let relisting = false;
    let relistQueued = false;
    const relist = async (): Promise<void> => {
        if (relisting) {
            relistQueued = true;
            return;
        }
        relisting = true;
        try {
            const reply = await current.call('terminal.list', {});
            const terminals = (reply as { terminals?: unknown } | null)?.terminals;
            if (Array.isArray(terminals)) replace(terminals);
        } catch {
            void recover();
        } finally {
            relisting = false;
            if (relistQueued && !closed) {
                relistQueued = false;
                void relist();
            }
        }
    };

    const handle = (event: CoreEvent): void => {
        if (closed) return;
        if (!settled) {
            early.push(event);
            return;
        }
        if (isStructuralEvent(event)) {
            void relist();
            return;
        }
        const address = text(fields(event.params).terminal);
        if (!address) return;
        const row = rows.get(address);
        if (!row) return;
        const next = rowAfterEvent(row, event);
        if (!next) return;
        rows.set(address, next);
        later();
    };

    const attach = async (target: CoreSession): Promise<void> => {
        settled = false;
        const subscription = await subscribeEventsWithSnapshot(target, handle);
        replace(subscription.terminals);
        settled = true;
        const held = early;
        early = [];
        for (const event of held) handle(event);
    };

    try {
        await attach(session);
    } catch (error) {
        void recover();
        throw error;
    }

    return {
        rows: () => publishable(rows.values()),
        close: () => {
            closed = true;
            if (timer) { clearTimeout(timer); timer = null; }
        },
    };
}
