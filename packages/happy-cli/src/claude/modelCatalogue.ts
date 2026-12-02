/**
 * The models a Claude Code session can be switched to, published into the
 * session's metadata so the app's chat picker offers them.
 *
 * Claude Code's model is whatever its gateway routes, and this machine's
 * gateway is the fleet's CCR — the same catalogue the start screen already
 * offers, read from `ANTHROPIC_BASE_URL`'s `/v1/models` (`@/ccr/models`).
 * The chat's picker reads a session's own list from `metadata.models` (the
 * ACP agents publish theirs the same way), so writing it here is all a chat
 * needs: the app then shows these models instead of the handful of shipped
 * Claude aliases, and a pick travels as the next message's `meta.model`,
 * which the turn loop applies.
 *
 * Nothing is invented and nothing is probed: a gateway that cannot be asked
 * leaves the session's list as it was, and a host that has no gateway at all
 * clears it — a list an earlier host published names models this one cannot
 * run. The read is bounded and runs beside the session, never before its
 * first turn.
 */
import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';
import { catalogueMetadata, fetchCcrCatalogue, gatewayUrl, type CatalogueModelRow } from '@/ccr/models';
import { logger } from '@/ui/logger';

/** Same list, same order: metadata that already says this needs no write. */
function sameModels(current: unknown, next: CatalogueModelRow[]): boolean {
    return JSON.stringify(current ?? null) === JSON.stringify(next);
}

/** The metadata saying it has no models to offer, rather than saying nothing. */
function withNoModels(metadata: Metadata): Metadata {
    return { ...metadata, models: [] };
}

/**
 * Writes the machine's catalogue into the session's `metadata.models`, once
 * it is read. Never throws: a session without a model list is a session whose
 * picker shows the shipped aliases, not a session that failed.
 *
 * `env` is the session's environment: `--claude-env` names a gateway that the
 * process environment alone does not, and a session that runs against one
 * must offer that one's models.
 */
export async function publishModelCatalogue(
    session: Pick<ApiSessionClient, 'getMetadata' | 'updateMetadata'>,
    env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
    try {
        if (!gatewayUrl(env)) {
            // No gateway here: whatever an earlier host published is not a
            // model this host can run, so the session says it offers none —
            // `[]`, not an absent key, which would leave the app guessing
            // from its machine's catalogue instead of falling back itself.
            if (sameModels(session.getMetadata()?.models, [])) return;
            session.updateMetadata((meta) => (sameModels(meta.models, []) ? meta : withNoModels(meta)));
            logger.debug('[START] No gateway on this host; the chat offers the app’s own models');
            return;
        }
        const catalogue = await fetchCcrCatalogue({ env });
        // The gateway exists but did not answer: keep what the session
        // already offers rather than clearing a list that was right.
        if (!catalogue) return;
        const models = catalogueMetadata(catalogue.models);
        if (sameModels(session.getMetadata()?.models, models)) return;
        // Checked again inside the lock: another writer may have replaced the
        // list between the read above and this write.
        session.updateMetadata((meta) => (sameModels(meta.models, models) ? meta : { ...meta, models }));
        logger.debug(`[START] Publishing ${models.length} models for the chat's picker`);
    } catch (error) {
        logger.debug('[START] Model catalogue not published:', error);
    }
}
