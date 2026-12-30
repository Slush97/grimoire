import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
    configurePerformanceHistory, PerformanceHistory, readPerformanceFile, type PerformanceFileChange,
} from './performanceHistory';
import { getGameinfoPath } from './deadlock';
import { getVideoPath } from './performanceVideo';
import { applyPerformanceConfig, getPerformanceConfigStatus, getPerformanceHistory } from './performanceConfig';

vi.mock('./steamRoots', () => ({ getSteamRoots: () => [] }));
const fault = vi.hoisted(() => ({ target: '', step: '' }));
vi.mock('fs', async (original) => {
    const fs = await original<typeof import('fs')>();
    return {
        ...fs,
        renameSync(from: string, to: string) {
            if (fault.step === 'swap' && to === fault.target) {
                fault.step = '';
                throw new Error('injected rename failure');
            }
            fs.renameSync(from, to);
        },
        writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
            if (fault.step === 'stage' && String(args[0]).startsWith(fault.target + '.grimoire-')) {
                fault.step = '';
                throw new Error('injected write failure');
            }
            fs.writeFileSync(...args);
        },
    };
});

let root: string;
let gameinfo: string;
let video: string;
let state: string;
let history: PerformanceHistory;
const stock = readFileSync(join(__dirname, '__fixtures__', 'stock-gameinfo.gi'), 'utf8');
const originalVideo = '"video.cfg"\n{\n\t"VendorID" "4098"\n\t"setting.shaderquality" "3"\n}\n';
const files = () => [gameinfo, video, state].map(readPerformanceFile);

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'grimoire-performance-history-'));
    configurePerformanceHistory(() => join(root, 'appData'));
    history = new PerformanceHistory(root);
    gameinfo = getGameinfoPath(root);
    state = join(dirname(gameinfo), 'grimoire-performance.json');
    video = getVideoPath(root);
    mkdirSync(dirname(video), { recursive: true });
    writeFileSync(gameinfo, stock);
    writeFileSync(video, originalVideo);
});

afterEach(() => {
    fault.step = '';
    rmSync(root, { recursive: true, force: true });
});

describe('performance write journal', () => {
    it.each(['stage', 'swap'].flatMap((step) => ['video', 'sidecar', 'index'].map((file) => [step, file])))(
        'rolls back the entire apply on %s failure for %s', (step, file) => {
            expect(applyPerformanceConfig(root).state).toBe('applied');
            const before = files();
            const entries = getPerformanceHistory(root);
            fault.step = step;
            fault.target = file === 'sidecar' ? state : file === 'index' ? join(history.dir, 'index.json') : video;
            const result = applyPerformanceConfig(root, { presetId: 'optilock-fps' });
            expect(result).toMatchObject({ state: 'error', message: expect.stringContaining('injected') });
            expect(fault.step).toBe('');
            expect(files()).toEqual(before);
            expect(getPerformanceHistory(root)).toEqual(entries);
            expect(existsSync(history.pending)).toBe(false);
            expect(readdirSync(root, { recursive: true }).filter((name) => String(name).endsWith('.tmp'))).toEqual([]);
        });

    it('recovers an interrupted swap on the next read, including absent files and leftover staging files', () => {
        const id = randomUUID();
        const changes = [
            { path: gameinfo, before: stock, after: 'partly written' },
            { path: state, before: null, after: 'new sidecar' },
            { path: video, before: originalVideo, after: 'not swapped yet' },
        ];
        mkdirSync(history.dir, { recursive: true });
        writeFileSync(history.pending, JSON.stringify({ id, files: changes }));
        writeFileSync(gameinfo, changes[0].after);
        writeFileSync(state, changes[1].after);
        const temp = video + '.grimoire-' + id + '.tmp';
        writeFileSync(temp, changes[2].after);
        expect(getPerformanceConfigStatus(root).state).toBe('not-applied');
        expect(files()).toEqual([stock, originalVideo, null]);
        expect(existsSync(temp)).toBe(false);
        expect(existsSync(history.pending)).toBe(false);
        expect(() => history.recover()).not.toThrow();
    });

    it('recovers independent targets without overwriting a newer external change', () => {
        const changes = [
            { path: gameinfo, before: stock, after: 'swapped' },
            { path: video, before: originalVideo, after: 'expected' },
        ];
        mkdirSync(history.dir, { recursive: true });
        writeFileSync(history.pending, JSON.stringify({ id: randomUUID(), files: changes }));
        writeFileSync(gameinfo, 'swapped');
        writeFileSync(video, 'external change');
        expect(() => history.recover()).toThrow('PERFORMANCE_RECOVERY_CONFLICT');
        expect(files()).toEqual([stock, 'external change', null]);
        expect(existsSync(history.pending)).toBe(true);
        writeFileSync(video, originalVideo);
        history.recover();
        expect(existsSync(history.pending)).toBe(false);
    });

    it('rejects duplicate, unrelated or changed targets before the first swap', () => {
        const valid: PerformanceFileChange = { path: gameinfo, before: stock, after: 'new' };
        expect(() => history.transaction([valid, valid])).toThrow('INVALID_TARGET');
        expect(() => history.transaction([valid, { path: join(root, 'elsewhere'), before: null, after: 'x' }]))
            .toThrow('INVALID_TARGET');
        expect(() => history.transaction([valid, { path: video, before: null, after: 'x' }])).toThrow('PLAN_STALE');
        expect(files()).toEqual([stock, originalVideo, null]);
    });

    it('checks immutable approvals by digest and isolates histories per installation under app data', () => {
        expect(applyPerformanceConfig(root).state).toBe('applied');
        expect(history.dir.startsWith(join(root, 'appData'))).toBe(true);
        const digest = history.list()[0].approvedDigest!;
        expect(history.approved(digest).preset.id).toBe('grimoire-clean');
        expect(new PerformanceHistory(join(root, 'another')).list()).toEqual([]);
        expect(() => history.approved('../foreign')).toThrow('INVALID_DIGEST');
        const path = join(history.dir, digest + '.json');
        writeFileSync(path, '{}');
        const before = files();
        expect(applyPerformanceConfig(root)).toMatchObject({ state: 'error', errorKey: 'recovery' });
        expect(files()).toEqual(before);
        expect(readFileSync(path, 'utf8')).toBe('{}');
    });

    it('bounds history while retaining the last confirmed approval and its source body', () => {
        for (let i = 0; i < 23; i++) {
            expect(applyPerformanceConfig(root, { pinnedUpdates: { r_aspectratio: { value: String(i + 1) } } }).state)
                .toBe('applied');
            if (!i) history.markWorking(history.list()[0].approvedDigest!);
        }
        expect(history.list()).toHaveLength(20);
        const first = history.workingTarget()!;
        expect(history.approved(first.approvedDigest!).plan.effectiveConvars).toContainEqual(['r_aspectratio', '1']);
        expect(history.list().filter((e) => e.working)).toHaveLength(1);
    });
});
