/**
 * An attach a phone can poll: the core's terminal stream, buffered on the
 * daemon and handed out in order.
 *
 * The relay's machine RPC is request/response and has no stream semantics, so
 * the stream becomes a session: `start` opens `terminal.attach` (observe) on a
 * connection of its own, `poll` returns the bytes after a cursor (waiting up to
 * a second for more), and `stop` closes that connection, which detaches.
 * Credit is granted back for exactly what a poll delivered, once per chunk, so
 * a phone that stops polling stops the core from sending instead of filling
 * memory here, and a retried poll cannot credit the same bytes twice.
 *
 * The buffer is capped. Past it the session closes and says so on the poll
 * that collects the tail; a session closes on its own after a minute without
 * a poll, and either way the slot it held is freed.
 */
import { randomUUID } from 'crypto';
import type { CoreSession } from './connect';
import { FrameKind, type Frame } from './frames';
import type { TerminalRow } from './terminals';

export interface AttachDeps {
    rows: () => TerminalRow[];
    /** A connection of its own: the attach channel dies with it. */
    connect: () => Promise<CoreSession>;
}

export interface AttachChunk {
    seq: number;
    /** The core's bytes, base64: the phone feeds them to its terminal engine. */
    data: string;
}

export interface AttachVerbs {
    start: (params: unknown) => Promise<{ id: string }>;
    poll: (params: unknown) => Promise<{ chunks: AttachChunk[]; next: number; closed: boolean }>;
    stop: (params: unknown) => Promise<{ stopped: boolean }>;
}

/** Attaches one daemon will hold at once: phones, not a viewer farm. */
export const MAX_ATTACHES = 4;

/** Bytes buffered per attach before the session gives up. */
export const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;

/** How long a poll waits for new bytes before answering empty-handed. */
export const POLL_WAIT_MS = 1000;

/** An attach nothing polls for this long is closed and its slot freed. */
export const IDLE_MS = 60_000;

interface Chunk extends AttachChunk {
    bytes: number;
}

interface Attach {
    id: string;
    address: string;
    core: CoreSession;
    channel: number;
    chunks: Chunk[];
    bytes: number;
    next: number;
    /** The first seq not yet credited back to the core. */
    credited: number;
    waiters: Set<() => void>;
    closed: boolean;
    timer: NodeJS.Timeout | null;
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function whole(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function terminalAttach(deps: AttachDeps): AttachVerbs {
    const attaches = new Map<string, Attach>();
    /** Slots reserved by starts still waiting for their connection. */
    let pending = 0;

    /**
     * Ends an attach. `purge` frees its slot now (idle, stop); otherwise the
     * buffered tail is kept for the poll that will report `closed`, and a
     * timer frees the slot if that poll never comes.
     */
    const close = (attach: Attach, purge: boolean): void => {
        if (attach.closed) {
            // Already closed (overflow, the core's CLOSE, a lost connection);
            // stop still frees the tail it was keeping for a final poll.
            if (purge) {
                attaches.delete(attach.id);
                if (attach.timer) {
                    clearTimeout(attach.timer);
                    attach.timer = null;
                }
                attach.chunks = [];
                attach.bytes = 0;
            }
            return;
        }
        attach.closed = true;
        if (attach.timer) {
            clearTimeout(attach.timer);
            attach.timer = null;
        }
        attach.core.close();
        for (const wake of attach.waiters) wake();
        attach.waiters.clear();
        if (purge) {
            attaches.delete(attach.id);
            attach.chunks = [];
            attach.bytes = 0;
            return;
        }
        attach.timer = setTimeout(() => {
            attaches.delete(attach.id);
            attach.chunks = [];
            attach.bytes = 0;
        }, IDLE_MS);
        attach.timer.unref?.();
    };

    const touch = (attach: Attach): void => {
        if (attach.closed) return;
        if (attach.timer) clearTimeout(attach.timer);
        attach.timer = setTimeout(() => close(attach, true), IDLE_MS);
        attach.timer.unref?.();
    };

    const pendingFrom = (attach: Attach, cursor: number): Chunk[] =>
        attach.chunks.filter((chunk) => chunk.seq >= cursor);

    return {
        /** Opens the attach and returns the id the next polls use. */
        async start(params) {
            const request = record(params);
            const address = typeof request.address === 'string' ? request.address : '';
            const row = address.length > 0 ? deps.rows().find((candidate) => candidate.address === address) : undefined;
            if (!row) throw new Error(`unknown terminal ${address.length > 0 ? address : '(none)'}`);
            if (attaches.size + pending >= MAX_ATTACHES) throw new Error('too many attaches; stop one first');

            // Reserve the slot before the first await, so two starts cannot
            // both pass the check.
            pending += 1;
            try {
                const core = await deps.connect();

                // Frames can arrive in the same read as the reply, before this
                // function resumes; hold them until the channel is known.
                const early: Frame[] = [];
                let collecting = true;
                core.onFrame((frame) => {
                    if (collecting) early.push(frame);
                });

                let answered: Record<string, unknown>;
                try {
                    answered = record(await core.call('terminal.attach', {
                        terminal: row.address,
                        observe: true,
                        cols: whole(request.cols, 80),
                        rows: whole(request.rows, 24),
                    }));
                } catch (error) {
                    core.close();
                    throw error;
                }
                const channel = typeof answered.channel === 'number' ? answered.channel : null;
                if (channel === null) {
                    core.close();
                    throw new Error('terminal.attach returned no channel');
                }

                const attach: Attach = {
                    id: randomUUID(),
                    address: row.address,
                    core,
                    channel,
                    chunks: [],
                    bytes: 0,
                    next: 0,
                    credited: 0,
                    waiters: new Set(),
                    closed: false,
                    timer: null,
                };
                const deliver = (frame: Frame): void => {
                    if (attach.closed || frame.channel !== attach.channel) return;
                    // The core ends the stream with CLOSE, after the output
                    // it still owed (a finished program's last screen). The
                    // tail stays for the poll that reports `closed`.
                    if (frame.kind === FrameKind.close) {
                        close(attach, false);
                        return;
                    }
                    if (frame.kind !== FrameKind.data) return;
                    attach.chunks.push({
                        seq: attach.next,
                        data: frame.payload.toString('base64'),
                        bytes: frame.payload.length,
                    });
                    attach.next += 1;
                    attach.bytes += frame.payload.length;
                    if (attach.bytes > MAX_BUFFERED_BYTES) close(attach, false);
                    for (const wake of attach.waiters) wake();
                    attach.waiters.clear();
                };
                core.onFrame(deliver);
                // A lost `hc connect` has no pending call to fail: without
                // this the attach would answer empty polls for ever.
                core.onClose(() => close(attach, false));
                collecting = false;
                for (const frame of early) deliver(frame);

                attaches.set(attach.id, attach);
                touch(attach);
                return { id: attach.id };
            } finally {
                pending -= 1;
            }
        },

        /** Bytes after `cursor`, waiting up to a second; `closed` ends the attach. */
        async poll(params) {
            const request = record(params);
            const id = typeof request.id === 'string' ? request.id : '';
            const attach = attaches.get(id);
            if (!attach) throw new Error(`unknown attach ${id.length > 0 ? id : '(none)'}`);
            touch(attach);

            // A caller never asks for what it already has again. A cursor
            // past `next` is a client bug (sequence numbers restart with
            // each attach): read as 0, it replays the buffer instead of
            // pruning the new attach's paint and moving `credited` past
            // bytes the core was never given back.
            const asked = whole(request.cursor, 0);
            const cursor = asked > attach.next ? 0 : asked;
            attach.chunks = pendingFrom(attach, cursor);
            attach.bytes = attach.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);

            if (attach.chunks.length === 0 && !attach.closed) {
                await new Promise<void>((resolve) => {
                    const wake = (): void => {
                        attach.waiters.delete(wake);
                        clearTimeout(timer);
                        resolve();
                    };
                    const timer = setTimeout(wake, POLL_WAIT_MS);
                    attach.waiters.add(wake);
                });
                attach.chunks = pendingFrom(attach, cursor);
            }

            const chunks = attach.chunks.map(({ seq, data }) => ({ seq, data }));
            const next = chunks.length > 0 ? chunks[chunks.length - 1].seq + 1 : cursor;
            if (!attach.closed && next > attach.credited) {
                // Credit each chunk once: a retried poll re-serves the bytes
                // but must not hand the core the same window twice.
                const granted = attach.chunks
                    .filter((chunk) => chunk.seq >= attach.credited && chunk.seq < next)
                    .reduce((sum, chunk) => sum + chunk.bytes, 0);
                if (granted > 0) {
                    const payload = Buffer.allocUnsafe(4);
                    payload.writeUInt32LE(Math.min(granted, 0xffffffff), 0);
                    attach.core.sendFrame(attach.channel, FrameKind.credit, payload);
                }
                attach.credited = next;
            }

            const closed = attach.closed;
            if (closed) {
                attaches.delete(attach.id);
                if (attach.timer) {
                    clearTimeout(attach.timer);
                    attach.timer = null;
                }
            }
            return { chunks, next, closed };
        },

        /** Detaches by closing the attach's own connection. */
        async stop(params) {
            const request = record(params);
            const id = typeof request.id === 'string' ? request.id : '';
            const attach = attaches.get(id);
            if (!attach) return { stopped: false };
            close(attach, true);
            return { stopped: true };
        },
    };
}
