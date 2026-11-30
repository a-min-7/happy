/**
 * A Happy session as a herdr terminal: the P1 host swap, as a value the
 * daemon can hold behind its flag.
 *
 * The session process is unchanged — it still owns the encrypted stream, the
 * resume state and the RPC handlers. What changes is who starts it and who
 * keeps it alive: a core terminal (`keep: true`) instead of a detached child,
 * so the session outlives the daemon and `hc attach` can reach it. The reply's
 * `address` (`tN`) is what a later stop needs, so it is the return value here
 * rather than something the caller digs out.
 *
 * Measured against `hc 0.1.22` and herdr-app's `Core::run`: params are `argv`,
 * `cwd`, `env`, `labels`, `keep`, `display` and `size` when known; unknown
 * params are ignored by the core, so only the ones this client sets are sent.
 */
import { connectCore, type ConnectOptions, type CoreSession } from './connect';

export interface RunRequest {
    /** The session command, argv[0] first, with no shell in between. */
    argv: string[];
    cwd: string;
    labels: Record<string, string>;
    /**
     * The session's environment. A core terminal inherits the *core's*
     * environment, not the daemon's, so the daemon's own credentials only
     * reach the session if they are sent here.
     */
    env?: Record<string, string>;
    size?: { cols: number; rows: number };
}

export interface SessionHost {
    /**
     * Starts the session and returns its terminal address (`tN`) and the
     * pid the session will report to the daemon's webhook, which is how the
     * session is tracked from here on.
     */
    run(request: RunRequest): Promise<StartedSession>;
    kill(address: string): Promise<void>;
    /**
     * Kills the terminal only if `pid` is still the process running in it.
     * False means the address now belongs to something else — a stale
     * registry entry met a reused pid — and the caller must not kill it.
     */
    killOwned(address: string, pid: number): Promise<boolean>;
    /**
     * Whether the core still knows this terminal. False means a core that
     * restarted (or is gone) took it, which is what separates a lost session
     * from one that exited.
     */
    has(address: string): Promise<boolean>;
    close(): void;
}

export interface StartedSession {
    address: string;
    pid: number;
}

/**
 * The labels a hosted session carries. `happy.machine` falls back to the
 * daemon's own id because no caller sends one (measured: the phone's
 * `spawn-in-directory` RPC arrives without it, and `/spawn-session` neither
 * accepts nor forwards one), so requiring it would leave every session
 * unlabelled. `happy.session` only exists when the spawn already had an id;
 * a fresh session is named by the session itself.
 */
export function sessionLabels(
    request: { sessionId?: string; machineId?: string },
    daemonMachineId: string,
): Record<string, string> {
    const labels: Record<string, string> = { 'happy.machine': request.machineId ?? daemonMachineId };
    if (request.sessionId) labels['happy.session'] = request.sessionId;
    return labels;
}

export type Connect = (options: ConnectOptions) => Promise<CoreSession>;

export interface SessionHostOptions {
    bin: string;
    connect?: Connect;
    timeoutMs?: number;
}

export function herdrSessionHost(options: SessionHostOptions): SessionHost {
    const connect = options.connect ?? connectCore;
    let session: CoreSession | null = null;

    // `hc connect` starts a cold core, so the first attempt can lose a race
    // with that start. The retry is the answer either way: a core that is
    // not there fails the spawn rather than producing a session nobody can
    // reach.
    const connected = async (): Promise<CoreSession> => {
        if (session) return session;
        try {
            session = await connect({ bin: options.bin, timeoutMs: options.timeoutMs });
        } catch {
            session = await connect({ bin: options.bin, timeoutMs: options.timeoutMs });
        }
        return session;
    };

    return {
        async run(request: RunRequest): Promise<StartedSession> {
            const core = await connected();
            const params: Record<string, unknown> = {
                argv: request.argv,
                cwd: request.cwd,
                env: { TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'herdr', ...request.env },
                labels: request.labels,
                keep: true,
            };
            if (request.size) params.size = request.size;
            const reply = (await core.call('terminal.run', params)) as { address?: unknown } | null;
            const address = reply?.address;
            if (typeof address !== 'string' || address.length === 0) {
                throw new Error('terminal.run returned no address');
            }
            // The daemon tracks a session by the pid its webhook reports, so a
            // start without one is a session nobody could later stop.
            const record = (await core.call('terminal.get', { terminal: address })) as { pid?: unknown } | null;
            const pid = record?.pid;
            if (typeof pid !== 'number') {
                await core.call('terminal.kill', { terminal: address }).catch(() => {});
                throw new Error(`terminal.get for ${address} returned no pid`);
            }
            return { address, pid };
        },
        async kill(address: string): Promise<void> {
            const core = await connected();
            await core.call('terminal.kill', { terminal: address });
        },
        async has(address: string): Promise<boolean> {
            try {
                const core = await connected();
                await core.call('terminal.get', { terminal: address });
                return true;
            } catch {
                return false;
            }
        },
        async killOwned(address: string, pid: number): Promise<boolean> {
            const core = await connected();
            const record = (await core.call('terminal.get', { terminal: address })) as { pid?: unknown } | null;
            if (record?.pid !== pid) return false;
            await core.call('terminal.kill', { terminal: address });
            return true;
        },
        close(): void {
            session?.close();
            session = null;
        },
    };
}
