/**
 * The frames a `hc connect` stream carries: a 9-byte header and a payload.
 *
 * Ported from herdr-app's `src/hc.rs` (`encode` / `read_frame`, Apache-2.0,
 * © the Herdr authors): channel 0 is JSON-RPC, every other channel is one
 * terminal's byte stream.
 *
 *     [channel: u32 LE][kind: u8][length: u32 LE][payload: length bytes]
 *
 * DATA/CREDIT/CLOSE belong to a terminal channel; RESIZE, FOCUS, FACTS and
 * AUTOMATIC_INPUT go the other way. Nothing here interprets a payload.
 */

export const HEADER = 9;

export const RPC_CHANNEL = 0;

export const FrameKind = {
    data: 0,
    credit: 1,
    close: 2,
    resize: 3,
    focus: 4,
    facts: 5,
    automaticInput: 6,
} as const;

export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

export interface Frame {
    channel: number;
    kind: number;
    payload: Buffer;
}

export function encodeFrame(channel: number, kind: number, payload: Buffer): Buffer {
    const frame = Buffer.allocUnsafe(HEADER + payload.length);
    frame.writeUInt32LE(channel, 0);
    frame.writeUInt8(kind, 4);
    frame.writeUInt32LE(payload.length, 5);
    payload.copy(frame, HEADER);
    return frame;
}

/**
 * Splits a byte stream into frames. A chunk may end anywhere — mid-header,
 * mid-payload, or after several whole frames — so incomplete input is kept
 * until the next chunk completes it.
 */
export class FrameReader {
    // `Buffer<ArrayBufferLike>` because a chunk from a socket is not tied to
    // one ArrayBuffer; a plain `Buffer` is the narrower `Buffer<ArrayBuffer>`.
    private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

    /** Frames completed by this chunk, in order. */
    push(chunk: Buffer): Frame[] {
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        const frames: Frame[] = [];
        while (this.buffer.length >= HEADER) {
            const channel = this.buffer.readUInt32LE(0);
            const kind = this.buffer.readUInt8(4);
            const length = this.buffer.readUInt32LE(5);
            if (this.buffer.length < HEADER + length) break;
            frames.push({
                channel,
                kind,
                payload: Buffer.from(this.buffer.subarray(HEADER, HEADER + length)),
            });
            this.buffer = this.buffer.subarray(HEADER + length);
        }
        return frames;
    }

    /** Bytes held back for the next chunk. */
    get pending(): number {
        return this.buffer.length;
    }
}
