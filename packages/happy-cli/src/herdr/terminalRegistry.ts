/**
 * The herdr terminals this daemon started, remembered past its own lifetime.
 *
 * A tracked session carries its address in memory, but a daemon restart
 * rebuilds such a session from the process scan: it has a pid and no address,
 * so a stop would fall back to the pid kill and leave the core's terminal
 * record behind. Keyed by pid because that is the only key a restored session
 * has; entries for terminals that are gone are harmless, since a kill aimed
 * at a finished terminal fails and the caller falls back to the pid.
 *
 * It is deliberately not part of the session record: that file is written by
 * the session itself, and this is the daemon's own bookkeeping.
 */
import { readFileSync, writeFileSync } from 'fs';

export interface TerminalRegistry {
    remember(pid: number, address: string): void;
    /** The terminal this pid runs in, or null when the daemon never started one for it. */
    addressOf(pid: number): string | null;
    forget(pid: number): void;
}

/** A file that does not exist or does not parse is an empty registry. */
export function loadTerminalRegistry(file: string): TerminalRegistry {
    let entries: Record<string, string> = {};
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            entries = Object.fromEntries(
                Object.entries(parsed as Record<string, unknown>).filter(
                    (entry): entry is [string, string] => typeof entry[1] === 'string',
                ),
            );
        }
    } catch {
        entries = {};
    }

    const save = (): void => {
        try {
            writeFileSync(file, JSON.stringify(entries));
        } catch {
            // Losing this file only costs a keystroke after a restart, never a
            // session: the pid kill is still there.
        }
    };

    return {
        remember(pid: number, address: string) {
            entries[String(pid)] = address;
            save();
        },
        addressOf(pid: number) {
            return entries[String(pid)] ?? null;
        },
        forget(pid: number) {
            if (String(pid) in entries) {
                delete entries[String(pid)];
                save();
            }
        },
    };
}
