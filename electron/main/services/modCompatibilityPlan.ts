import { readFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import type { CompLockSafetyReview, ModCompatibilityFinding } from '../../../src/types/complock';
import type { ModSafetyReport } from '../../../src/types/modSafety';
import { conflictFileIndex, shouldIgnoreFile } from './conflicts';
import { crashResourceOwners } from './crashConfiguration';
import { getGameinfoPath, isReservedPriorityVpkPath } from './deadlock';
import { gameSearchPaths } from './gameinfoSearchPaths';
import { resourcePath } from './gameBuild';
import { hashFileSha256, loadMetadataStrict } from './metadata';
import { parseVpkPriority, scanModsReadOnly, type Mod } from './mods';
import { inspectVpkSafety, isModSafetyTrusted } from './modSafety';
import { parseVpkEntryStats, readVpkEntryBytes } from './vpk';

export interface CompatibilityCandidate {
    componentId: string;
    path: string;
    name: string;
    /** A slot is used only for a proposed mount, never for identification. */
    destination: string;
    replacing?: string;
    unsupportedWith?: string[];
    gameChanged?: string[];
}

export function isHudResource(path: string) {
    return /^panorama\/(?:layout|scripts|styles)\//.test(path);
}

export function sensitiveResource(path: string) {
    return isHudResource(path) || /^(?:soundstacks\/|scripts\/soundstacks\/)|\.vsndstck_c$/.test(path);
}

function provider(path: string, destination: string, id: string, name: string) {
    const stats = parseVpkEntryStats(path);
    const entries = new Map(stats?.map(stat => [resourcePath(stat.path), stat]));
    return {
        path, entries, name, fingerprint: id, readable: !!stats?.length,
        root: 'citadel/' + basename(dirname(destination)).toLowerCase(),
        priority: parseVpkPriority(basename(destination)) ?? 50,
        files: Object.fromEntries([...entries].map(([key, stat]) => [key, stat.crc32 + '/' + stat.size])),
    };
}

function identical(a: ReturnType<typeof provider>, b: ReturnType<typeof provider>, path: string) {
    const entry = a.entries.get(path);
    if (!entry || a.files[path] !== b.files[path]) return false;
    if (entry.size > 8 * 1024 ** 2) return entry.crc32 !== 0;
    const left = readVpkEntryBytes(a.path, path);
    const right = readVpkEntryBytes(b.path, path);
    return !!left && !!right && left.equals(right);
}

/** Dry-run across all mounted providers, including reserved Locker artifacts.
 * The same owner index filters non-game metadata in the Installed conflict view. */
export async function modCompatibilityPlan(root: string, candidates: CompatibilityCandidate[], mods?: Mod[]) {
    if (!candidates.length) return [];
    const mounts = gameSearchPaths(readFileSync(getGameinfoPath(root), 'utf8'));
    const metadata = loadMetadataStrict();
    const existing = (mods ?? await scanModsReadOnly(root)).filter(m =>
        m.enabled && !candidates.some(c => c.replacing === m.path) &&
        (!mounts || mounts.includes('citadel/' + basename(dirname(m.path)).toLowerCase())));
    const providers = [
        ...existing.map(m => provider(m.path, m.path, m.id, metadata[m.metaKey]?.modName ?? m.name)),
        ...candidates.map(c => provider(c.path, c.destination, 'candidate:' + c.componentId, c.name)),
    ];
    const { ownersByFile } = conflictFileIndex(providers.map(p => [...p.entries.keys()]));
    const relevant = mounts?.filter(m => m !== 'citadel/deadworks_addons/vpks') ?? [];
    const stockFirst = relevant.some((m, i) => (m === 'core' || m === 'citadel') &&
        providers.some(p => relevant.indexOf(p.root) > i));
    const stock = stockFirst ? parseVpkEntryStats(join(root, 'game/citadel/pak01_dir.vpk')) : [];
    const winners = crashResourceOwners(providers, relevant, new Set(stock?.map(e => resourcePath(e.path))));
    const findings: ModCompatibilityFinding[] = [];
    for (const [index, candidate] of candidates.entries()) {
        const { componentId } = candidate;
        const position = existing.length + index;
        const current = providers[position];
        const start = findings.length;
        if (!current.readable || !mounts?.includes(current.root) || !stock) {
            findings.push({ componentId, kind: 'unreadable', paths: [] });
        }
        if (candidate.gameChanged?.length) findings.push({ componentId, kind: 'game-changed', paths: candidate.gameChanged });
        const files = [...current.entries.keys()].filter(p => !shouldIgnoreFile(p));
        const shared = new Map<number, string[]>();
        for (const path of files) {
            for (const owner of ownersByFile.get(path) ?? []) {
                if (owner === position) continue;
                const paths = shared.get(owner) ?? [];
                paths.push(path);
                shared.set(owner, paths);
            }
        }
        for (const [i, other] of providers.entries()) {
            if (i === position) continue;
            const mod = existing[i];
            const locker = !!mod && isReservedPriorityVpkPath(mod.path);
            const detail = { componentId, modId: mod?.id, name: other.name, locker };
            const name = other.name.toLowerCase();
            const incompatible = candidate.unsupportedWith?.some(id =>
                id.toLowerCase() === name || id === (mod ? metadata[mod.metaKey]?.complock?.componentId : candidates[i - existing.length].componentId));
            if (incompatible) findings.push({ ...detail, kind: 'documented-unsupported', paths: [] });
            if (!other.readable) {
                findings.push({ ...detail, kind: 'unreadable', paths: [] });
                continue;
            }
            const paths = shared.get(i) ?? [];
            const same = paths.filter(p => identical(current, other, p));
            const matching = new Set(same);
            const different = paths.filter(p => !matching.has(p));
            if (same.length) findings.push({ ...detail, kind: 'identical', paths: same });
            const coupled = componentId === 'hud' && (different.some(isHudResource) ||
                (/\bqol[\s_-]*lock\b/i.test(name) && [...other.entries.keys()].some(isHudResource)));
            const winning = different.filter(p => winners[p]?.fingerprint === other.fingerprint);
            const winner = winning.length ? 'existing' : different.every(p => winners[p]?.fingerprint === current.fingerprint)
                ? 'candidate' : undefined;
            if (coupled || different.length) findings.push({
                ...detail, kind: coupled ? 'coupled-hud' : 'asset-overlap', paths: different, winner,
            });
            if (!coupled && winning.length && winning.length === files.length) {
                findings.push({ ...detail, kind: 'shadowed', winner: 'existing', paths: winning });
            }
        }
        if (files.length && stockFirst && files.every(p => !winners[p] && stock?.some(e => resourcePath(e.path) === p))) {
            findings.push({ componentId, kind: 'shadowed', winner: 'existing', paths: files });
        }
        if (findings.length === start) findings.push({ componentId, kind: 'none', paths: [] });
    }
    return findings;
}

export async function reviewComplockSafety(
    path: string, componentId: string, revision: number, publishedArtifactSha256: string, previous?: ModSafetyReport, custom = false,
): Promise<CompLockSafetyReview> {
    // A signature authenticates the publisher. It cannot approve a script.
    const report = await inspectVpkSafety(path, componentId === 'hud' || custom);
    const installedByteSha256 = await hashFileSha256(path);
    const diff = (a: ModSafetyReport, b?: ModSafetyReport) => a.findings.filter(f =>
        !b?.findings.some(o => o.entry === f.entry && o.reason === f.reason));
    const added = diff(report, previous);
    const removed = previous ? diff(previous, report) : [];
    const unchangedProfile = previous?.policyVersion === report.policyVersion && previous?.verdict === report.verdict &&
        !added.length && !removed.length && !!previous.fingerprint && await isModSafetyTrusted(previous);
    return {
        componentId, signed: installedByteSha256 === publishedArtifactSha256, publishedArtifactSha256,
        installedByteSha256, revision, report, trusted: await isModSafetyTrusted(report),
        unchangedProfile, added, removed,
    };
}
