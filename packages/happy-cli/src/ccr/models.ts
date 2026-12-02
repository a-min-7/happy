/**
 * The models this machine can be asked for: its claude-code-router gateway's
 * catalogue, as `/v1/models` serves it.
 *
 * A machine's models are the machine's, not the account's: each host runs its
 * own gateway, and a federated machine can offer a different set. The phone
 * cannot reach the gateway (loopback on the daemon host, and the relay is a
 * blind pipe), so the daemon publishes the list and the app builds its picker
 * from it.
 *
 * The list is taken as it is. A model whose backend is down is still listed —
 * the fleet's owner runs the gateway and decides what belongs in it — and a
 * spawn against it shows the gateway's own error in the chat.
 *
 * The gateway needs a key: the daemon's environment usually has only the base
 * URL, so the token is read the way `pa` reads it (`ANTHROPIC_API_KEY`, then
 * CCR's installed Claude Code token file). Without a gateway URL or a token
 * there is no catalogue, and the app falls back to its own model list.
 */
import { readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

export interface CcrModel {
    id: string;
    /** The catalogue's provider prefix: `wangfu`, `grace`, `anthropic`, … */
    provider: string;
}

export interface CcrCatalogue {
    models: CcrModel[];
    /** What a new session starts on when the person picks nothing. */
    defaultModel: string;
    /** When the list was read, ms since the epoch. */
    fetchedAt: number;
}

/** The fleet's everyday local model, and the default of a new session. */
export const DEFAULT_MODEL = 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp';

/** How long a catalogue is trusted before the daemon reads it again. */
export const CACHE_MS = 5 * 60_000;

/**
 * The gateway's address, when the daemon runs beside one.
 *
 * `env` is the daemon's own environment by default; a session born from
 * `happy --claude-env ANTHROPIC_BASE_URL=…` passes the merged environment,
 * because its turns reach a gateway the process environment alone does not
 * name.
 */
export function gatewayUrl(env: NodeJS.ProcessEnv = process.env): string | null {
    const value = env.ANTHROPIC_BASE_URL;
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString().replace(/\/$/, '') : null;
    } catch {
        return null;
    }
}

/**
 * The gateway's key: the environment first, then the token file CCR installs
 * for Claude Code (the same lookup `pa` documents). A missing file is not an
 * error — a machine without CCR simply has no catalogue.
 */
export function gatewayToken(env: NodeJS.ProcessEnv = process.env): string | null {
    if (env.ANTHROPIC_API_KEY) return env.ANTHROPIC_API_KEY;
    const file = join(homedir(), '.claude-code-router', 'bin', 'ccr-claude-code-wif-token-cloud');
    try {
        const token = readFileSync(file, 'utf8').split('\n')[0]?.trim();
        return token ? token : null;
    } catch {
        return null;
    }
}

/** One model per catalogue entry, provider-prefixed ids kept whole. */
function toModels(body: unknown): CcrModel[] {
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) return [];
    const seen = new Set<string>();
    const models: CcrModel[] = [];
    for (const entry of data) {
        const id = (entry as { id?: unknown } | null)?.id;
        if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
        seen.add(id);
        const slash = id.indexOf('/');
        models.push({ id, provider: slash > 0 ? id.slice(0, slash) : 'other' });
    }
    return models;
}

/** One row of the session metadata's `models`, as the app's picker reads it. */
export interface CatalogueModelRow {
    /** The id a spawn or a message asks for: `wangfu/Qwen3.6-35B-A3B-oQ4-mtp`. */
    code: string;
    /** What the picker shows: the id without its provider prefix. */
    value: string;
    /** The provider section the app groups it under. */
    description?: string;
}

/**
 * The catalogue as `metadata.models`, the shape every Happy client already
 * reads for a session's own model list (the ACP agents publish the same
 * rows). Writing it into the session's metadata is what lets the chat's
 * picker offer the gateway's models, not only the app's shipped aliases.
 */
export function catalogueMetadata(models: CcrModel[]): CatalogueModelRow[] {
    return models.map((model) => {
        const slash = model.id.indexOf('/');
        const row: CatalogueModelRow = {
            code: model.id,
            value: slash > 0 ? model.id.slice(slash + 1) : model.id,
        };
        if (model.provider !== 'other') row.description = model.provider;
        return row;
    });
}

/**
 * Reads the catalogue now. `null` when there is no gateway to ask, no key to
 * ask with, or the gateway does not answer — the caller keeps what it had.
 * `env` is process.env unless a session's own `--claude-env` names a gateway.
 */
export async function fetchCcrCatalogue(
    options: { timeoutMs?: number; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {},
): Promise<CcrCatalogue | null> {
    const env = options.env ?? process.env;
    const base = gatewayUrl(env);
    const token = gatewayToken(env);
    if (!base || !token) return null;
    const request = options.fetchImpl ?? fetch;
    try {
        const response = await request(`${base}/v1/models`, {
            headers: { 'x-api-key': token },
            signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
        });
        if (!response.ok) return null;
        const models = toModels(await response.json());
        if (models.length === 0) return null;
        return { models, defaultModel: env.HAPPY_DEFAULT_MODEL || DEFAULT_MODEL, fetchedAt: Date.now() };
    } catch {
        return null;
    }
}

let cached: CcrCatalogue | null = null;
let cachedAt = 0;

/** The catalogue, re-read when older than `maxAgeMs`; `null` when none was ever read. */
export async function ccrCatalogue(maxAgeMs: number = CACHE_MS): Promise<CcrCatalogue | null> {
    if (cached && Date.now() - cachedAt < maxAgeMs) return cached;
    const fresh = await fetchCcrCatalogue();
    if (fresh) {
        cached = fresh;
        cachedAt = fresh.fetchedAt;
    }
    return cached;
}

/** Tests only: forget what was read. */
export function resetCcrCache(): void {
    cached = null;
    cachedAt = 0;
}
