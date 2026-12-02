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
 * Nothing is invented and nothing is probed: a machine without a gateway
 * writes no list, and the app keeps the one it ships. The read is cached and
 * bounded, and it runs beside the session rather than before its first turn.
 */
import type { ApiSessionClient } from '@/api/apiSession';
import { catalogueMetadata, ccrCatalogue, type CatalogueModelRow } from '@/ccr/models';
import { logger } from '@/ui/logger';

/** Same list, same order: metadata that already says this needs no write. */
function sameModels(current: unknown, next: CatalogueModelRow[]): boolean {
    return JSON.stringify(current ?? null) === JSON.stringify(next);
}

/**
 * Writes the machine's catalogue into the session's `metadata.models`, once
 * it is read. Never throws: a session without a model list is a session whose
 * picker shows the shipped aliases, not a session that failed.
 */
export async function publishModelCatalogue(
    session: Pick<ApiSessionClient, 'getMetadata' | 'updateMetadata'>,
): Promise<void> {
    try {
        const catalogue = await ccrCatalogue();
        if (!catalogue) return;
        const models = catalogueMetadata(catalogue.models);
        if (sameModels(session.getMetadata()?.models, models)) return;
        session.updateMetadata((meta) => ({ ...meta, models }));
        logger.debug(`[START] Published ${models.length} models to the chat's picker`);
    } catch (error) {
        logger.debug('[START] Model catalogue not published:', error);
    }
}
