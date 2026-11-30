/**
 * What the terminal registry promises: an address survives a reload, a pid it
 * never saw has none, and neither a missing file nor a corrupt one is fatal.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTerminalRegistry } from './terminalRegistry';

describe('terminal registry', () => {
    let directory: string;
    let file: string;

    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), 'happy-terminals-'));
        file = join(directory, 'herdr-terminals.json');
    });

    afterEach(() => {
        rmSync(directory, { recursive: true, force: true });
    });

    it('remembers an address past a reload', () => {
        loadTerminalRegistry(file).remember(4242, 't7');
        expect(loadTerminalRegistry(file).addressOf(4242)).toBe('t7');
    });

    it('has none for a pid it never saw', () => {
        expect(loadTerminalRegistry(file).addressOf(99)).toBeNull();
    });

    it('forgets one that is gone', () => {
        const registry = loadTerminalRegistry(file);
        registry.remember(1, 't1');
        registry.forget(1);
        expect(registry.addressOf(1)).toBeNull();
        expect(loadTerminalRegistry(file).addressOf(1)).toBeNull();
    });

    it('treats a missing file as empty', () => {
        expect(loadTerminalRegistry(join(directory, 'never-written.json')).addressOf(1)).toBeNull();
    });

    it('treats a corrupt file as empty rather than throwing', () => {
        writeFileSync(file, '{not json');
        expect(loadTerminalRegistry(file).addressOf(1)).toBeNull();
    });

    it('keeps only string entries from a file it did not write', () => {
        writeFileSync(file, JSON.stringify({ '1': 't1', '2': 5, '3': null }));
        const registry = loadTerminalRegistry(file);
        expect(registry.addressOf(1)).toBe('t1');
        expect(registry.addressOf(2)).toBeNull();
    });
});
