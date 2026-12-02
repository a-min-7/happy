/**
 * The chat's model list as the CLI publishes it: the gateway's catalogue into
 * `metadata.models`, written only when it differs from what the session says,
 * cleared on a host that has no gateway, kept when the gateway is merely
 * unreachable — and never at the price of the session.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';

const { mockFetchCcrCatalogue } = vi.hoisted(() => ({ mockFetchCcrCatalogue: vi.fn() }));

vi.mock('@/ccr/models', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/ccr/models')>();
    return { ...actual, fetchCcrCatalogue: mockFetchCcrCatalogue };
});

import { publishModelCatalogue } from './modelCatalogue';

const GATEWAY = { ANTHROPIC_BASE_URL: 'http://gateway.test', ANTHROPIC_API_KEY: 'key' } as NodeJS.ProcessEnv;

function sessionWith(metadata: Partial<Metadata>) {
    let current = { path: '/tmp', ...metadata } as Metadata;
    let applied: Metadata | null = null;
    return {
        writes: () => applied,
        /** What the session would look like afterwards, for a second write. */
        apply: (meta: Metadata) => { current = meta; },
        session: {
            getMetadata: () => current,
            updateMetadata: (handler: (meta: Metadata) => Metadata) => {
                applied = handler(current);
                current = applied;
            },
        },
    };
}

describe('publishModelCatalogue', () => {
    afterEach(() => mockFetchCcrCatalogue.mockReset());

    it('writes the catalogue as the rows the picker reads', async () => {
        mockFetchCcrCatalogue.mockResolvedValue({
            models: [
                { id: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', provider: 'wangfu' },
                { id: 'solo', provider: 'other' },
            ],
            defaultModel: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp',
            fetchedAt: 1,
        });
        const { session, writes } = sessionWith({});
        await publishModelCatalogue(session, GATEWAY);
        expect(writes()?.models).toEqual([
            { code: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', value: 'Qwen3.6-35B-A3B-oQ4-mtp', description: 'wangfu' },
            { code: 'solo', value: 'solo' },
        ]);
    });

    it('reads the gateway the session’s own environment names', async () => {
        mockFetchCcrCatalogue.mockResolvedValue({ models: [{ id: 'a/one', provider: 'a' }], defaultModel: 'a/one', fetchedAt: 1 });
        const { session } = sessionWith({});
        await publishModelCatalogue(session, GATEWAY);
        expect(mockFetchCcrCatalogue).toHaveBeenCalledWith(expect.objectContaining({ env: GATEWAY }));
    });

    it('writes nothing when the session already lists exactly that', async () => {
        mockFetchCcrCatalogue.mockResolvedValue({ models: [{ id: 'a/one', provider: 'a' }], defaultModel: 'a/one', fetchedAt: 1 });
        const { session, writes } = sessionWith({
            models: [{ code: 'a/one', value: 'one', description: 'a' }],
        });
        await publishModelCatalogue(session, GATEWAY);
        expect(writes()).toBeNull();
    });

    it('leaves a list alone when the gateway exists but does not answer', async () => {
        mockFetchCcrCatalogue.mockResolvedValue(null);
        const { session, writes } = sessionWith({
            models: [{ code: 'a/one', value: 'one', description: 'a' }],
        });
        await publishModelCatalogue(session, GATEWAY);
        expect(writes()).toBeNull();
    });

    it('says it offers no models when this host has no gateway', async () => {
        const { session, writes } = sessionWith({
            models: [{ code: 'a/one', value: 'one', description: 'a' }],
        });
        await publishModelCatalogue(session, { ANTHROPIC_BASE_URL: '' } as NodeJS.ProcessEnv);
        // `[]`, not an absent key: the app falls back to its machine's
        // catalogue on absence, and this session routes through no gateway.
        expect(writes()?.models).toEqual([]);
        expect(mockFetchCcrCatalogue).not.toHaveBeenCalled();
    });

    it('writes once on a gateway-less host, then leaves it alone', async () => {
        const { session, writes } = sessionWith({});
        await publishModelCatalogue(session, {} as NodeJS.ProcessEnv);
        expect(writes()?.models).toEqual([]);
        const applied = writes();
        // A second run over the same metadata changes nothing.
        const again = sessionWith({ models: [] });
        await publishModelCatalogue(again.session, {} as NodeJS.ProcessEnv);
        expect(again.writes()).toBeNull();
        expect(applied?.models).toEqual([]);
    });

    it('leaves a list that already matches when another writer set it first', async () => {
        mockFetchCcrCatalogue.mockResolvedValue({ models: [{ id: 'a/one', provider: 'a' }], defaultModel: 'a/one', fetchedAt: 1 });
        const { session, writes, apply } = sessionWith({ models: [{ code: 'old/one', value: 'one' }] });
        const newerMeta = {
            path: '/tmp',
            models: [{ code: 'a/one', value: 'one', description: 'a' }],
        } as Metadata;
        // A version-mismatch retry runs the handler against a meta another
        // writer changed after publishCatalogue's own read.
        const original = session.updateMetadata;
        session.updateMetadata = (handler) => {
            apply(newerMeta);
            original(handler);
        };
        await publishModelCatalogue(session, GATEWAY);
        // The handler returned the newer object untouched — not a fresh copy
        // carrying the list read before the race.
        expect(writes()).toBe(newerMeta);
    });

    it('leaves the session intact when the catalogue read throws', async () => {
        mockFetchCcrCatalogue.mockRejectedValue(new Error('gateway unreachable'));
        const { session, writes } = sessionWith({});
        await expect(publishModelCatalogue(session, GATEWAY)).resolves.toBeUndefined();
        expect(writes()).toBeNull();
    });
});
