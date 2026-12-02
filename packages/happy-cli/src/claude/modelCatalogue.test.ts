/**
 * The chat's model list as the CLI publishes it: the gateway's catalogue into
 * `metadata.models`, written only when it differs from what the session says,
 * and never at the price of the session.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';

const { mockCcrCatalogue } = vi.hoisted(() => ({ mockCcrCatalogue: vi.fn() }));

vi.mock('@/ccr/models', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/ccr/models')>();
    return { ...actual, ccrCatalogue: mockCcrCatalogue };
});

import { publishModelCatalogue } from './modelCatalogue';

function sessionWith(metadata: Partial<Metadata>) {
    let applied: Metadata | null = null;
    return {
        writes: () => applied,
        session: {
            getMetadata: () => ({ path: '/tmp', ...metadata }) as Metadata,
            updateMetadata: (handler: (meta: Metadata) => Metadata) => { applied = handler({ path: '/tmp', ...metadata } as Metadata); },
        },
    };
}

describe('publishModelCatalogue', () => {
    afterEach(() => mockCcrCatalogue.mockReset());

    it('writes the catalogue as the rows the picker reads', async () => {
        mockCcrCatalogue.mockResolvedValue({
            models: [
                { id: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', provider: 'wangfu' },
                { id: 'solo', provider: 'other' },
            ],
            defaultModel: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp',
            fetchedAt: 1,
        });
        const { session, writes } = sessionWith({});
        await publishModelCatalogue(session);
        expect(writes()?.models).toEqual([
            { code: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', value: 'Qwen3.6-35B-A3B-oQ4-mtp', description: 'wangfu' },
            { code: 'solo', value: 'solo' },
        ]);
    });

    it('writes nothing when the session already lists exactly that', async () => {
        mockCcrCatalogue.mockResolvedValue({
            models: [{ id: 'a/one', provider: 'a' }],
            defaultModel: 'a/one',
            fetchedAt: 1,
        });
        const { session, writes } = sessionWith({
            models: [{ code: 'a/one', value: 'one', description: 'a' }],
        });
        await publishModelCatalogue(session);
        expect(writes()).toBeNull();
    });

    it('writes nothing when the machine has no gateway catalogue', async () => {
        mockCcrCatalogue.mockResolvedValue(null);
        const { session, writes } = sessionWith({});
        await publishModelCatalogue(session);
        expect(writes()).toBeNull();
    });

    it('leaves the session intact when the catalogue read throws', async () => {
        mockCcrCatalogue.mockRejectedValue(new Error('gateway unreachable'));
        const { session, writes } = sessionWith({});
        await expect(publishModelCatalogue(session)).resolves.toBeUndefined();
        expect(writes()).toBeNull();
    });
});
