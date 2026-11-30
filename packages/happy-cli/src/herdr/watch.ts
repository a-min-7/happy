/**
 * Watching one terminal's reported state.
 *
 * A core event is a JSON-RPC notification, measured against `hc 0.1.22`:
 *
 *     {"jsonrpc":"2.0","method":"event","params":{"terminal":"t2s","seq":777,
 *      "type":"foreground","data":{ … }}}
 *
 * and an agent's terminal carries `data.status.state` (`working`, `blocked`,
 * …) with `data.turn`. Only events for the watched terminal count, and only a
 * changed state is reported: the caller acts on transitions, not on the
 * stream.
 */
import { subscribeEvents, type CoreEvent } from './events';
import type { CoreSession } from './connect';

/** The parts of an event this client reads. */
interface EventParams {
    terminal?: unknown;
    data?: { status?: { state?: unknown }; turn?: unknown };
}

/** The state a core reported for `terminal` in this event, if it reported one. */
export function reportedState(event: CoreEvent, terminal: string): string | null {
    const params = event.params as EventParams | undefined;
    if (params?.terminal !== terminal) return null;
    const state = params.data?.status?.state;
    return typeof state === 'string' ? state : null;
}

/**
 * Calls `onChange` with the terminal's state whenever it changes, and resolves
 * with the stream's channel. The first report always counts as a change.
 */
export async function watchTerminalState(
    session: CoreSession,
    terminal: string,
    onChange: (state: string) => void,
): Promise<number> {
    let last: string | null = null;
    return subscribeEvents(session, (event) => {
        const state = reportedState(event, terminal);
        if (state === null || state === last) return;
        last = state;
        onChange(state);
    });
}
