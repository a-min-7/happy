/**
 * Finding herdr-core: the first `hc` (or `herdr-core`) binary that answers
 * `--version`.
 *
 * Ported from herdr-app's `src/core_bin.rs` (`find`, `version`,
 * `usual_dirs`, Apache-2.0, © the Herdr authors). The precedence is the
 * same: an explicit path, then `HERDR_CORE_DIRS`, then PATH, then the
 * places the installers put it. The login-shell PATH probe is left out —
 * the CLI already runs under a shell that has one.
 */
import { execFile } from 'child_process';
import { existsSync } from 'fs';
import { connect as netConnect } from 'net';
import { homedir } from 'os';
import { join, win32 } from 'path';

export interface CoreSearch {
    env: NodeJS.ProcessEnv;
    home: string;
    platform: NodeJS.Platform;
    isFile: (path: string) => boolean;
    /** The version a binary reports, or null if it is not herdr-core. */
    version: (bin: string) => Promise<string | null>;
}

export interface FoundCore {
    path: string;
    /** Just the number: `1.6.0` for `hc 1.6.0`. */
    version: string;
}

function pathSeparator(platform: NodeJS.Platform): string {
    return platform === 'win32' ? ';' : ':';
}

/** Windows-style joins even when the search is being reasoned about on a Mac. */
function joiner(platform: NodeJS.Platform): (...parts: string[]) => string {
    return platform === 'win32' ? win32.join : join;
}

export function coreNames(platform: NodeJS.Platform = process.platform): string[] {
    const suffix = platform === 'win32' ? '.exe' : '';
    return [`herdr-core${suffix}`, `hc${suffix}`];
}

/** Where the installers put it: the CLI's own installer first, then the usual bins. */
export function usualCoreDirs(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
    const j = joiner(platform);
    if (platform === 'win32') {
        const local = env.LOCALAPPDATA ?? j(home, 'AppData', 'Local');
        return [j(local, 'Programs', 'herdr-core'), j(home, '.cargo', 'bin')];
    }
    const dirs = [
        j(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        j(home, '.local', 'share', 'mise', 'shims'),
        j(home, '.nix-profile', 'bin'),
        '/run/current-system/sw/bin',
        j(home, '.cargo', 'bin'),
    ];
    if (platform === 'darwin') {
        dirs.push(j(home, '.local', 'share', 'herdr-core', 'current', 'Contents', 'MacOS'));
        // Older installers placed the bundle directly in herdr-core.
        dirs.push(j(home, '.local', 'share', 'herdr-core', 'Herdr Core.app', 'Contents', 'MacOS'));
    }
    return dirs;
}

/** PATH first, then the usual places, each directory once. */
export function coreDirs(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string[] {
    const fromPath = (env.PATH ?? '').split(pathSeparator(platform));
    const seen = new Set<string>();
    return [...fromPath, ...usualCoreDirs(home, platform, env)].filter((dir) => {
        if (!dir || seen.has(dir)) return false;
        seen.add(dir);
        return true;
    });
}

/** `X.Y.Z` from `hc X.Y.Z`, or null when the binary is something else. */
export async function coreVersion(bin: string): Promise<string | null> {
    return new Promise((resolve) => {
        execFile(bin, ['--version'], { timeout: 5000 }, (error, stdout) => {
            const text = (stdout ?? '').trim();
            resolve(!error && text.startsWith('hc ') ? text.slice(3) : null);
        });
    });
}

/**
 * The first herdr-core that is a file and answers `--version`. Null when
 * herdr-core is not installed, which is the normal case for most people.
 */
export async function findCore(options: Partial<CoreSearch> = {}): Promise<FoundCore | null> {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? existsSync;
    const version = options.version ?? coreVersion;

    const explicit = env.HAPPY_HERDR_CORE ? [env.HAPPY_HERDR_CORE] : [];
    const listed = env.HERDR_CORE_DIRS ? env.HERDR_CORE_DIRS.split(pathSeparator(platform)).filter(Boolean) : [];
    const dirs = listed.length > 0 ? listed : coreDirs(env, home, platform);
    const j = joiner(platform);
    const candidates = [...explicit, ...dirs.flatMap((dir) => coreNames(platform).map((name) => j(dir, name)))];

    for (const candidate of candidates) {
        if (!isFile(candidate)) continue;
        const found = await version(candidate);
        if (found) return { path: candidate, version: found };
    }
    return null;
}

/** The session name herdr-core would use, or null when it would refuse it. */
function sessionName(env: NodeJS.ProcessEnv): string | null {
    const session = (env.HC_SESSION ?? '').trim() || 'default';
    if (session === '.' || session === '..' || /[\u0000-\u001f/\\:*?"<>|]/.test(session)) return null;
    return session;
}

/** Where one session's state lives: `$XDG_STATE_HOME` (or the data dir), then `herdr-core/<session>`. */
export function coreStateDir(
    env: NodeJS.ProcessEnv = process.env,
    home: string = homedir(),
): string | null {
    const session = sessionName(env);
    if (!session) return null;
    return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'herdr-core', session);
}

/**
 * Where herdr-core keeps the socket for the session this process would reach.
 *
 * The rule is herdr-core's own (`crates/herdr-core/src/paths.rs`):
 * `HC_SESSION` (trimmed, `default` when unset) names the session; `HC_SOCKET`
 * overrides the path entirely; otherwise the socket sits in the runtime dir
 * when there is one, else beside the state (`$XDG_STATE_HOME` or
 * `~/.local/state/herdr-core/<session>/<session>.sock`).
 *
 * The runtime dir mirrors herdr-core exactly: `XDG_RUNTIME_DIR` is used
 * whenever it is set, while `/run/user/<uid>` only counts when it exists.
 * Testing existence for `XDG_RUNTIME_DIR` would look in the state dir on a
 * host whose runtime dir is late or a symlink, and switch the watch off there
 * with no error.
 *
 * Null where it cannot be computed — a Windows named pipe, or a session name
 * herdr-core itself would refuse. A `socket` set in herdr-core's
 * `config.toml` is not read here, so the watch then behaves as if no core is
 * running: no rows, and no core started. That is the safe direction.
 */
export function coreSocketPath(
    env: NodeJS.ProcessEnv = process.env,
    home: string = homedir(),
    platform: NodeJS.Platform = process.platform,
    isDirectory: (path: string) => boolean = existsSync,
): string | null {
    if (platform === 'win32') return null;
    const session = sessionName(env);
    if (!session) return null;
    if (env.HC_SOCKET) return env.HC_SOCKET;
    const state = coreStateDir(env, home);
    if (!state) return null;
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
    const runtime = env.XDG_RUNTIME_DIR
        ? env.XDG_RUNTIME_DIR
        : isDirectory(`/run/user/${uid}`) ? `/run/user/${uid}` : null;
    const run = runtime ? join(runtime, 'herdr-core') : state;
    return join(run, `${session}.sock`);
}

/**
 * Whether the state a running core would have written is on disk. An idle
 * host has neither; state without a listener means the socket path rule has
 * moved, which is worth a debug line rather than a silently absent list.
 */
export function coreStatePresent(
    env: NodeJS.ProcessEnv = process.env,
    home: string = homedir(),
): boolean {
    const state = coreStateDir(env, home);
    return state !== null && existsSync(join(state, 'core.json')) && existsSync(join(state, 'core.lock'));
}

/** herdr-core's own config file, whose `socket` override this build does not read. */
export function coreConfigPath(
    env: NodeJS.ProcessEnv = process.env,
    home: string = homedir(),
): string {
    return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'herdr-core', 'config.toml');
}

/**
 * Why "no listener" may not mean "no core": state on disk means the socket
 * rule has moved, and a config file may set a socket this build does not
 * read. Empty when neither is true — an idle host with nothing configured.
 */
export function coreAbsenceHint(
    env: NodeJS.ProcessEnv = process.env,
    home: string = homedir(),
): string {
    const reasons: string[] = [];
    if (coreStatePresent(env, home)) reasons.push('its state is on disk');
    if (existsSync(coreConfigPath(env, home))) reasons.push('herdr-core/config.toml exists (a socket set there is not read)');
    return reasons.length === 0 ? '' : ` (${reasons.join('; ')})`;
}

/**
 * Whether a core is already listening — and never whether it could be
 * started. `hc server status` is not this question: it starts a core when
 * none runs (measured 2026-12-01, hc 0.1.22), so the only side-effect-free
 * probe is the socket itself. A connection that is closed at once is a
 * client that said nothing, which the core drops.
 */
export async function coreIsRunning(
    socketPath: string | null = coreSocketPath(),
    timeoutMs = 300,
): Promise<boolean> {
    if (!socketPath) return false;
    return new Promise((resolve) => {
        const socket = netConnect({ path: socketPath });
        const finish = (running: boolean): void => {
            socket.destroy();
            resolve(running);
        };
        socket.setTimeout(timeoutMs, () => finish(false));
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}
