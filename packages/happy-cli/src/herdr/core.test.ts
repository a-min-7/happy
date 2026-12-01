/**
 * Where herdr-core is looked for, and which candidate counts. The searches
 * are injected so these tests never need herdr-core installed.
 */
import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { coreAbsenceHint, coreDirs, coreIsRunning, coreNames, coreSocketPath, coreStatePresent, coreVersion, findCore, usualCoreDirs } from './core';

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

describe('coreSocketPath', () => {
    it('puts the default session beside the state when there is no runtime dir', () => {
        expect(coreSocketPath({}, '/Users/me', 'darwin', () => false))
            .toBe('/Users/me/.local/state/herdr-core/default/default.sock');
    });

    it('names the session from HC_SESSION, trimmed', () => {
        expect(coreSocketPath({ HC_SESSION: '  probe ' }, '/Users/me', 'darwin', () => false))
            .toBe('/Users/me/.local/state/herdr-core/probe/probe.sock');
    });

    it('lets HC_SOCKET win over every other rule', () => {
        expect(coreSocketPath({ HC_SOCKET: '/tmp/x.sock', HC_SESSION: 'zz' }, '/Users/me', 'darwin', () => false))
            .toBe('/tmp/x.sock');
    });

    it('uses the runtime dir when one exists: herdr-core drops the session subdirectory there', () => {
        expect(coreSocketPath({ XDG_RUNTIME_DIR: '/run/user/501' }, '/Users/me', 'linux', (path) => path === '/run/user/501'))
            .toBe('/run/user/501/herdr-core/default.sock');
    });

    it('uses XDG_RUNTIME_DIR whenever it is set, as herdr-core does', () => {
        // herdr-core does not test that dir for existence; testing it would
        // look in the state dir on a host whose runtime dir is late.
        expect(coreSocketPath({ XDG_RUNTIME_DIR: '/tmp/run' }, '/Users/me', 'linux', () => false))
            .toBe('/tmp/run/herdr-core/default.sock');
    });

    it('honours XDG_STATE_HOME', () => {
        expect(coreSocketPath({ XDG_STATE_HOME: '/tmp/state' }, '/Users/me', 'darwin', () => false))
            .toBe('/tmp/state/herdr-core/default/default.sock');
    });

    it('is null where herdr-core would refuse the session name, and on Windows', () => {
        expect(coreSocketPath({ HC_SESSION: 'a/b' }, '/Users/me', 'darwin', () => false)).toBeNull();
        expect(coreSocketPath({ HC_SESSION: '..' }, '/Users/me', 'darwin', () => false)).toBeNull();
        expect(coreSocketPath({}, 'C:\\Users\\me', 'win32', () => false)).toBeNull();
    });
});

describe('coreIsRunning', () => {
    it('is true only while something listens on the socket', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hc-core-'));
        const socketPath = join(dir, 'default.sock');
        const server = createServer();
        await new Promise<void>((resolve) => server.listen(socketPath, resolve));
        try {
            await expect(coreIsRunning(socketPath)).resolves.toBe(true);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        // The stale file may remain; a listener that is gone is not a core.
        await expect(coreIsRunning(socketPath)).resolves.toBe(false);
        await rm(dir, { recursive: true, force: true });
    });

    it('is false when there is no path to probe', async () => {
        await expect(coreIsRunning(null)).resolves.toBe(false);
    });
});

describe('coreStatePresent', () => {
    it('tells state on disk from an idle host', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hc-state-'));
        const env = { XDG_STATE_HOME: dir };
        const state = join(dir, 'herdr-core', 'default');
        await mkdir(state, { recursive: true });
        try {
            expect(coreStatePresent(env, '/Users/me')).toBe(false);
            await writeFile(join(state, 'core.json'), '{}');
            await writeFile(join(state, 'core.lock'), '1');
            expect(coreStatePresent(env, '/Users/me')).toBe(true);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('coreAbsenceHint', () => {
    it('is empty for an idle host with nothing configured', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hc-hint-'));
        try {
            expect(coreAbsenceHint({ XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir }, '/Users/me')).toBe('');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('names state on disk and a config file that exists', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hc-hint-'));
        const env = { XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir };
        try {
            await mkdir(join(dir, 'herdr-core', 'default'), { recursive: true });
            await writeFile(join(dir, 'herdr-core', 'default', 'core.json'), '{}');
            await writeFile(join(dir, 'herdr-core', 'default', 'core.lock'), '1');
            expect(coreAbsenceHint(env, '/Users/me')).toContain('state is on disk');
            await mkdir(join(dir, 'herdr-core'), { recursive: true });
            await writeFile(join(dir, 'herdr-core', 'config.toml'), '');
            expect(coreAbsenceHint(env, '/Users/me')).toContain('config.toml');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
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
