/**
 * The core's event stream.
 *
 * `events.subscribe` answers with the channel events arrive on; from then on
 * DATA frames on that channel carry newline-delimited JSON, each line one
 * event, and a chunk may end anywhere (measured against `hc 0.1.22`: the
 * reply is `{channel, seq, terminals}` and the stream is lines, not frames).
 *
 * A line that does not parse is dropped rather than thrown: an event this
 * client cannot read is not a reason to lose the ones after it.
 */
import { FrameKind, type Frame } from './frames';
import type { CoreSession } from './connect';

export type CoreEvent = Record<string, unknown>;

/** Subscribes and resolves with the channel the events arrive on. */
export function subscribeEvents(
    session: CoreSession,
    onEvent: (event: CoreEvent) => void,
): Promise<number> {
    let channel = -1;
    let pending: Frame[] = [];
    let buffer = '';

    const deliver = (frame: Frame): void => {
        if (frame.channel !== channel || frame.kind !== FrameKind.data) return;
        buffer += frame.payload.toString('utf8');
        for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            if (line.trim().length === 0) continue;
            try {
                onEvent(JSON.parse(line) as CoreEvent);
            } catch {
                // Unreadable line: skip it, keep the stream.
            }
        }
    };

    // Frames can beat the subscribe reply, so anything that arrives before the
    // channel is known is held rather than dropped.
    session.onFrame((frame) => {
        if (channel === -1) pending.push(frame);
        else deliver(frame);
    });

    return session.call('events.subscribe', {}).then((reply) => {
        const value = (reply as { channel?: unknown } | null)?.channel;
        if (typeof value !== 'number') throw new Error('events.subscribe returned no channel');
        channel = value;
        const held = pending;
        pending = [];
        for (const frame of held) deliver(frame);
        return channel;
    });
}
