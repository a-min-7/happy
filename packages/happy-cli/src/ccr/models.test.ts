/**
 * The catalogue as the daemon publishes it: the gateway's /v1/models list,
 * one entry per model, the fleet's default first only by name (the client
 * pins it), and nothing invented when the gateway cannot be asked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogueMetadata, DEFAULT_MODEL, ccrCatalogue, fetchCcrCatalogue, gatewayToken, gatewayUrl, resetCcrCache } from './models';

function body(ids: string[]): Response {
    return new Response(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
}

describe('catalogueMetadata', () => {
    it('is the session metadata the app’s picker reads: code, short value, provider', () => {
        expect(catalogueMetadata([
            { id: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', provider: 'wangfu' },
            { id: 'solo', provider: 'other' },
        ])).toEqual([
            { code: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', value: 'Qwen3.6-35B-A3B-oQ4-mtp', description: 'wangfu' },
            { code: 'solo', value: 'solo' },
        ]);
    });

    it('keeps the catalogue’s order and every id whole', () => {
        const rows = catalogueMetadata([
            { id: 'b/two', provider: 'b' },
            { id: 'a/one', provider: 'a' },
        ]);
        expect(rows.map((row) => row.code)).toEqual(['b/two', 'a/one']);
    });
});

describe('gatewayUrl', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('is the daemon’s own base URL, without its trailing slash', () => {
        vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:3456/');
        expect(gatewayUrl()).toBe('http://127.0.0.1:3456');
    });
    it('is null without one, or with something that is not a URL', () => {
        vi.stubEnv('ANTHROPIC_BASE_URL', '');
        expect(gatewayUrl()).toBeNull();
        vi.stubEnv('ANTHROPIC_BASE_URL', 'not a url');
        expect(gatewayUrl()).toBeNull();
        vi.stubEnv('ANTHROPIC_BASE_URL', 'ftp://x');
        expect(gatewayUrl()).toBeNull();
    });
    it('reads the environment it is given, for a session’s own --claude-env', () => {
        expect(gatewayUrl({ ANTHROPIC_BASE_URL: 'http://gw.other/' } as NodeJS.ProcessEnv)).toBe('http://gw.other');
    });
});

describe('gatewayToken', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('prefers the environment’s key', () => {
        vi.stubEnv('ANTHROPIC_API_KEY', 'env-key');
        expect(gatewayToken()).toBe('env-key');
    });
    it('reads the key from the environment it is given', () => {
        expect(gatewayToken({ ANTHROPIC_API_KEY: 'session-key' } as NodeJS.ProcessEnv)).toBe('session-key');
    });
});

describe('fetchCcrCatalogue', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        resetCcrCache();
    });

    function stub(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
        vi.stubEnv('ANTHROPIC_BASE_URL', 'http://gateway.test');
        vi.stubEnv('ANTHROPIC_API_KEY', 'key');
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const fetchImpl = (async (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            return handler(url, init);
        }) as unknown as typeof fetch;
        return { fetchImpl, calls };
    }

    it('reads every model, its provider split from the id', async () => {
        const { fetchImpl, calls } = stub(() => body(['wangfu/Qwen3.6-35B-A3B-oQ4-mtp', 'DeepSeek/deepseek-flash', 'solo']));
        const catalogue = await fetchCcrCatalogue({ fetchImpl });
        expect(catalogue?.models).toEqual([
            { id: 'wangfu/Qwen3.6-35B-A3B-oQ4-mtp', provider: 'wangfu' },
            { id: 'DeepSeek/deepseek-flash', provider: 'DeepSeek' },
            { id: 'solo', provider: 'other' },
        ]);
        expect(catalogue?.defaultModel).toBe(DEFAULT_MODEL);
        expect(calls[0].url).toBe('http://gateway.test/v1/models');
        expect((calls[0].init?.headers as Record<string, string>)['x-api-key']).toBe('key');
    });

    it('keeps one entry per id', async () => {
        const { fetchImpl } = stub(() => body(['a/one', 'a/one', 'b/two']));
        const catalogue = await fetchCcrCatalogue({ fetchImpl });
        expect(catalogue?.models.map((model) => model.id)).toEqual(['a/one', 'b/two']);
    });

    it('takes the fleet’s default, or the one the environment names', async () => {
        const { fetchImpl } = stub(() => body(['a/one']));
        expect((await fetchCcrCatalogue({ fetchImpl }))?.defaultModel).toBe(DEFAULT_MODEL);
        vi.stubEnv('HAPPY_DEFAULT_MODEL', 'b/two');
        expect((await fetchCcrCatalogue({ fetchImpl }))?.defaultModel).toBe('b/two');
    });

    it('is null when the gateway refuses, fails, or has nothing', async () => {
        const refused = stub(() => new Response('{}', { status: 401 }));
        expect(await fetchCcrCatalogue({ fetchImpl: refused.fetchImpl })).toBeNull();
        const failed = stub(() => {
            throw new Error('connection refused');
        });
        expect(await fetchCcrCatalogue({ fetchImpl: failed.fetchImpl })).toBeNull();
        const empty = stub(() => body([]));
        expect(await fetchCcrCatalogue({ fetchImpl: empty.fetchImpl })).toBeNull();
    });

    it('is null without a gateway or a key', async () => {
        vi.stubEnv('ANTHROPIC_BASE_URL', '');
        vi.stubEnv('ANTHROPIC_API_KEY', 'key');
        expect(await fetchCcrCatalogue()).toBeNull();
    });

    it('asks the gateway its own environment names', async () => {
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const fetchImpl = (async (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            return body(['x/y']);
        }) as unknown as typeof fetch;
        const catalogue = await fetchCcrCatalogue({
            fetchImpl,
            env: { ANTHROPIC_BASE_URL: 'http://other.test', ANTHROPIC_API_KEY: 'k', HAPPY_DEFAULT_MODEL: 'x/y' } as NodeJS.ProcessEnv,
        });
        expect(calls[0].url).toBe('http://other.test/v1/models');
        expect((calls[0].init?.headers as Record<string, string>)['x-api-key']).toBe('k');
        expect(catalogue?.defaultModel).toBe('x/y');
    });

    it('caches until asked to refresh past its age', async () => {
        const { fetchImpl, calls } = stub(() => body(['a/one']));
        vi.stubEnv('HAPPY_DEFAULT_MODEL', '');
        // The cache is module state: reset it, then read through the real fetch.
        resetCcrCache();
        vi.stubGlobal('fetch', fetchImpl);
        const first = await ccrCatalogue();
        const second = await ccrCatalogue();
        expect(first).toBe(second);
        expect(calls).toHaveLength(1);
        await ccrCatalogue(0);
        expect(calls).toHaveLength(2);
        vi.unstubAllGlobals();
    });
});
