/**
 * The wire: a 9-byte header and a payload. These are the bytes herdr-app's
 * `hc.rs` writes and reads, so a frame from either side is the same frame.
 */
import { describe, expect, it } from 'vitest';
import { encodeFrame, FrameKind, FrameReader, HEADER, RPC_CHANNEL } from './frames';

describe('encodeFrame', () => {
    it('writes channel, kind and length little-endian with the payload after the header', () => {
        const frame = encodeFrame(RPC_CHANNEL, FrameKind.data, Buffer.from('hi'));
        expect([...frame]).toEqual([
            0x00, 0x00, 0x00, 0x00, // channel 0
            0x00, // DATA
            0x02, 0x00, 0x00, 0x00, // length 2
            0x68, 0x69, // "hi"
        ]);
    });

    it('writes a channel above 255 in little-endian order', () => {
        const frame = encodeFrame(0x0102_0304, FrameKind.credit, Buffer.alloc(0));
        expect([...frame.subarray(0, 9)]).toEqual([0x04, 0x03, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00]);
    });

    it('round-trips an empty payload', () => {
        const frames = new FrameReader().push(encodeFrame(7, FrameKind.close, Buffer.alloc(0)));
        expect(frames).toHaveLength(1);
        expect(frames[0].channel).toBe(7);
        expect(frames[0].kind).toBe(FrameKind.close);
        expect(frames[0].payload).toHaveLength(0);
    });
});

describe('FrameReader', () => {
    const a = encodeFrame(0, FrameKind.data, Buffer.from('first'));
    const b = encodeFrame(3, FrameKind.data, Buffer.from('second'));

    it('reads two frames out of one chunk', () => {
        const frames = new FrameReader().push(Buffer.concat([a, b]));
        expect(frames.map((f) => [f.channel, f.payload.toString()])).toEqual([
            [0, 'first'],
            [3, 'second'],
        ]);
    });

    it('completes frames across every split point', () => {
        const whole = Buffer.concat([a, b]);
        for (let split = 0; split <= whole.length; split += 1) {
            const reader = new FrameReader();
            const frames = [
                ...reader.push(whole.subarray(0, split)),
                ...reader.push(whole.subarray(split)),
            ];
            expect(frames.map((f) => f.payload.toString()), `split at ${split}`).toEqual(['first', 'second']);
            expect(reader.pending, `split at ${split}`).toBe(0);
        }
    });

    it('holds a partial header until the rest arrives', () => {
        const reader = new FrameReader();
        expect(reader.push(a.subarray(0, 4))).toEqual([]);
        expect(reader.pending).toBe(4);
        expect(reader.push(a.subarray(4))).toHaveLength(1);
    });

    it('holds a partial payload without reporting a frame', () => {
        const reader = new FrameReader();
        expect(reader.push(a.subarray(0, HEADER + 2))).toEqual([]);
        expect(reader.pending).toBe(HEADER + 2);
        const frames = reader.push(a.subarray(HEADER + 2));
        expect(frames).toHaveLength(1);
        expect(frames[0].payload.toString()).toBe('first');
    });

    it('keeps a header-only frame pending', () => {
        const reader = new FrameReader();
        expect(reader.push(a.subarray(0, HEADER))).toEqual([]);
        expect(reader.pending).toBe(HEADER);
    });
});
