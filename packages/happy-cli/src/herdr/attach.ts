/**
 * An attach a phone can poll: the core's terminal stream, buffered on the
 * daemon and handed out in order.
 *
 * The relay's machine RPC is request/response and has no stream semantics, so
 * the stream becomes a session: `start` opens `terminal.attach` (observe) on a
 * connection of its own, `poll` returns the bytes after a cursor (waiting up to
 * a second for more), and `stop` closes that connection, which detaches.
 * Credit is granted back for exactly what a poll delivered, so a phone that
 * stops polling stops the core from sending instead of filling memory here.
 *
 * The buffer is capped. Past it the session closes and says so; the phone
 * starts a new attach rather than silently missing bytes.
 */
import { randomUUID } from 'crypto';
import type { CoreSession } from './connect';
import { FrameKind } from './frames';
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

/** An attach nothing polls for this long is closed. */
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

    const close = (attach: Attach): void => {
        if (attach.closed) return;
        attach.closed = true;
        if (attach.timer) {
            clearTimeout(attach.timer);
            attach.timer = null;
        }
        attach.core.close();
        for (const wake of attach.waiters) wake();
        attach.waiters.clear();
    };

    const touch = (attach: Attach): void => {
        if (attach.timer) clearTimeout(attach.timer);
        attach.timer = setTimeout(() => close(attach), IDLE_MS);
        attach.timer.unref?.();
    };

    const pending = (attach: Attach, cursor: number): Chunk[] =>
        attach.chunks.filter((chunk) => chunk.seq >= cursor);

    return {
        /** Opens the attach and returns the id the next polls use. */
        async start(params) {
            const request = record(params);
            const address = typeof request.address === 'string' ? request.address : '';
            const row = address.length > 0 ? deps.rows().find((candidate) => candidate.address === address) : undefined;
            if (!row) throw new Error(`unknown terminal ${address.length > 0 ? address : '(none)'}`);
            if (attaches.size >= MAX_ATTACHES) throw new Error('too many attaches; stop one first');

            const core = await deps.connect();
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
                waiters: new Set(),
                closed: false,
                timer: null,
            };
            core.onFrame((frame) => {
                if (attach.closed || frame.channel !== attach.channel || frame.kind !== FrameKind.data) return;
                attach.chunks.push({ seq: attach.next, data: frame.payload.toString('base64'), bytes: frame.payload.length });
                attach.next += 1;
                attach.bytes += frame.payload.length;
                if (attach.bytes > MAX_BUFFERED_BYTES) close(attach);
                for (const wake of attach.waiters) wake();
                attach.waiters.clear();
            });
            attaches.set(attach.id, attach);
            touch(attach);
            return { id: attach.id };
        },

        /** Bytes after `cursor`, waiting up to a second; `closed` ends the attach. */
        async poll(params) {
            const request = record(params);
            const id = typeof request.id === 'string' ? request.id : '';
            const attach = attaches.get(id);
            if (!attach) throw new Error(`unknown attach ${id.length > 0 ? id : '(none)'}`);
            touch(attach);

            // A caller never asks for what it already has again.
            const cursor = whole(request.cursor, 0);
            attach.chunks = pending(attach, cursor);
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
                attach.chunks = pending(attach, cursor);
            }

            const chunks = attach.chunks.map(({ seq, data }) => ({ seq, data }));
            const next = chunks.length > 0 ? chunks[chunks.length - 1].seq + 1 : cursor;
            const granted = attach.chunks
                .filter((chunk) => chunk.seq < next)
                .reduce((sum, chunk) => sum + chunk.bytes, 0);
            if (granted > 0 && !attach.closed) {
                // Credit what the phone now holds, so the core keeps sending.
                const payload = Buffer.allocUnsafe(4);
                payload.writeUInt32LE(Math.min(granted, 0xffffffff), 0);
                attach.core.sendFrame(attach.channel, FrameKind.credit, payload);
            }

            const closed = attach.closed;
            if (closed) attaches.delete(attach.id);
            return { chunks, next, closed };
        },

        /** Detaches by closing the attach's own connection. */
        async stop(params) {
            const request = record(params);
            const id = typeof request.id === 'string' ? request.id : '';
            const attach = attaches.get(id);
            if (!attach) return { stopped: false };
            close(attach);
            attaches.delete(attach.id);
            return { stopped: true };
        },
    };
}
