/**
 * Where herdr-core is looked for, and which candidate counts. The searches
 * are injected so these tests never need herdr-core installed.
 */
import { describe, expect, it } from 'vitest';
import { coreDirs, coreNames, coreVersion, findCore, usualCoreDirs } from './core';

describe('coreNames', () => {
    it('is herdr-core then hc, with no suffix outside Windows', () => {
        expect(coreNames('darwin')).toEqual(['herdr-core', 'hc']);
        expect(coreNames('linux')).toEqual(['herdr-core', 'hc']);
        expect(coreNames('win32')).toEqual(['herdr-core.exe', 'hc.exe']);
    });
});

describe('usualCoreDirs', () => {
    it('puts ~/.local/bin and the macOS bundle locations in, for a Mac', () => {
        const dirs = usualCoreDirs('/Users/me', 'darwin');
        expect(dirs).toContain('/Users/me/.local/bin');
        expect(dirs).toContain('/opt/homebrew/bin');
        expect(dirs).toContain('/Users/me/.local/share/herdr-core/current/Contents/MacOS');
        expect(dirs).toContain('/Users/me/.local/share/herdr-core/Herdr Core.app/Contents/MacOS');
    });

    it('leaves the bundle locations out on Linux', () => {
        expect(usualCoreDirs('/home/me', 'linux')).not.toContain('/home/me/.local/share/herdr-core/current/Contents/MacOS');
    });

    it('uses LOCALAPPDATA on Windows', () => {
        expect(usualCoreDirs('C:\\Users\\me', 'win32', { LOCALAPPDATA: 'C:\\Local' })).toEqual([
            'C:\\Local\\Programs\\herdr-core',
            'C:\\Users\\me\\.cargo\\bin',
        ]);
    });
});

describe('coreDirs', () => {
    it('reads PATH first, then the usual places, each once', () => {
        const dirs = coreDirs({ PATH: ['/a', '/b', '/a'].join(':') }, '/Users/me', 'darwin');
        expect(dirs.slice(0, 2)).toEqual(['/a', '/b']);
        expect(dirs).toContain('/Users/me/.local/bin');
        expect(dirs.filter((dir) => dir === '/Users/me/.local/bin')).toHaveLength(1);
    });

    it('skips empty PATH entries rather than searching the working directory', () => {
        expect(coreDirs({ PATH: ':/a::' }, '/Users/me', 'linux').slice(0, 1)).toEqual(['/a']);
    });
});

describe('findCore', () => {
    const search = (files: Record<string, string>) => ({
        env: {},
        home: '/Users/me',
        platform: 'darwin' as const,
        isFile: (path: string) => path in files,
        version: async (path: string) => files[path] ?? null,
    });

    it('returns the first candidate that is a file and answers --version', async () => {
        const found = await findCore(search({ '/Users/me/.local/bin/hc': '1.6.0' }));
        expect(found).toEqual({ path: '/Users/me/.local/bin/hc', version: '1.6.0' });
    });

    it('skips a file that is not herdr-core', async () => {
        const found = await findCore({
            ...search({ '/opt/homebrew/bin/hc': '', '/Users/me/.local/bin/hc': '1.6.0' }),
            // Homebrew's directory comes before ~/.local/bin here, so the
            // empty answer must be skipped rather than ending the search.
            env: { HERDR_CORE_DIRS: ['/opt/homebrew/bin', '/Users/me/.local/bin'].join(':') },
        });
        expect(found?.path).toBe('/Users/me/.local/bin/hc');
    });

    it('prefers the explicit HAPPY_HERDR_CORE', async () => {
        const found = await findCore({
            ...search({ '/scratch/hc': '9.9.9', '/Users/me/.local/bin/hc': '1.6.0' }),
            env: { HAPPY_HERDR_CORE: '/scratch/hc' },
        });
        expect(found).toEqual({ path: '/scratch/hc', version: '9.9.9' });
    });

    it('returns null when nothing answers', async () => {
        expect(await findCore(search({}))).toBeNull();
    });
});

describe('coreVersion', () => {
    it('is null for a binary that is not there', async () => {
        expect(await coreVersion('/definitely/not/here/hc')).toBeNull();
    });
});
