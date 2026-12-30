import { existsSync, readFileSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { readOfficialInstall } from './complockOwnership';
import type { CompLockInstalled, CompLockModuleMeta, CompLockSetup, PatchPolicy } from '../../../src/types/complock';
import { readGameBuild } from './gameBuild';
import { isReservedPriorityVpkPath, peekModFolders } from './deadlock';
import { getMetadataPath, hashFileSha256, loadMetadataStrict, type ModMetadata } from './metadata';
import { scanModsReadOnly, type Mod } from './mods';
import { resolveVpkIdentity, carryForwardOriginalIdentity, readEmbeddedAddonInfo } from './vpkIdentity';
import { performanceDigest, type PerformancePlanSource } from './performancePlan';
import { readPerformanceFile } from './performanceHistory';
import { CompLockTransaction, complockDirectory } from './complockTransaction';
import { checkRevision, type VerifiedCatalog } from './complockCatalog';
import { findPublishedVariant, type ResolvedComponent } from './complockResolver';
import { packLink } from './complockPack';

export interface HudBackup {
    digest: string;
    disabledFile: string;
    root: string;
    fileName: string;
    priority: number;
}
export interface ModuleState {
    policy: PatchPolicy;
    /** Config-only components have no VPK metadata row. */
    config: CompLockInstalled[];
    sources: Record<string, PerformancePlanSource>;
    hud?: HudBackup[];
    builderLink?: string;
}

export function moduleStatePath(root: string) {
    return join(complockDirectory(root), 'state.json');
}

function readState(bytes: string | null): ModuleState {
    if (!bytes) return { policy: 'protective', config: [], sources: {} };
    const state = JSON.parse(bytes) as ModuleState;
    if (!['protective', 'warn-only', 'strict'].includes(state.policy) || !Array.isArray(state.config) ||
        !state.sources || typeof state.sources !== 'object') throw new Error('COMPLOCK_INVALID_STATE');
    return state;
}

export function readPatchPolicy(root: string) {
    return readState(readPerformanceFile(moduleStatePath(root))).policy;
}

export function moduleMetadata(catalog: VerifiedCatalog, resolved: ResolvedComponent): CompLockModuleMeta {
    return {
        componentId: resolved.component.id, variantId: resolved.variant.id, configDigest: resolved.configDigest,
        catalogRevision: catalog.revision, catalogDigest: catalog.digest, publishedArtifactSha256: resolved.variant.artifact?.sha256,
        patchFragility: resolved.component.patchFragility, fov: resolved.selection.fov,
        wantedEnabled: true, pauseState: 'active',
    };
}

export interface LibraryComponent {
    info: CompLockInstalled;
    mod?: Mod;
    byteHash?: string;
}

function describeLedger(official: ReturnType<typeof readOfficialInstall>, components: LibraryComponent[],
    metadata: Record<string, ModMetadata>, catalog?: VerifiedCatalog): CompLockSetup['externalLedger'] {
    if (!official) return;
    const { token } = official;
    if (!official.valid) return { token, state: 'unrecognized' };
    if (official.empty) return { token, state: 'empty' };
    if (!catalog) return { token, state: 'ready' };
    if (official.revision) {
        try {
            checkRevision(catalog, { revision: official.revision, digest: official.digest?.toLowerCase() || catalog.digest });
        } catch {
            // A conflicting or newer installer record cannot authorize a downgrade.
            return { token, state: 'unrecognized' };
        }
    }
    const owned = components.filter(c => c.info.detected === 'external');
    // Never let a second installer claim a managed, custom or ambiguous file.
    if (owned.length !== Object.keys(official.files).length || owned.some(({ info, mod }) =>
        !mod || metadata[mod.metaKey]?.complock ||
        components.filter(c => c.info.componentId === info.componentId && !c.info.customVariant).length !== 1)) {
        return { token, state: 'unrecognized' };
    }
    return { token, state: owned.some(c => c.info.locallyModified) ? 'changed' : 'ready' };
}

export async function readComplockLibrary(root: string, catalog?: VerifiedCatalog, detect = true) {
    const stateText = readPerformanceFile(moduleStatePath(root));
    const state = readState(stateText);
    const metadataText = readPerformanceFile(getMetadataPath());
    const metadata: Record<string, ModMetadata> = structuredClone(loadMetadataStrict());
    const official = readOfficialInstall(root);
    const { addonsPath } = peekModFolders(root);
    const mods = await scanModsReadOnly(root);
    const sizes = new Set(catalog?.components.flatMap(c => c.variants.map(v => v.artifact?.size)));
    const components: LibraryComponent[] = state.config.map(info => ({ info: { ...info } }));
    for (const mod of mods) {
        if (isReservedPriorityVpkPath(mod.path)) continue;
        const meta = metadata[mod.metaKey];
        const local = meta?.complock;
        if (!local && (!detect || !catalog)) continue;
        const owned = official?.valid && dirname(mod.path) === addonsPath ? official.files[mod.fileName.toLowerCase()] : undefined;
        if (!local && !owned && !sizes.has(mod.size)) {
            // Inspect only the small embedded identity before considering a
            // whole-file read of a large skin or map.
            const embedded = readEmbeddedAddonInfo(mod.path);
            const sha = embedded && carryForwardOriginalIdentity(embedded)?.sha256;
            if (!catalog || !sha || !findPublishedVariant(catalog, sha)) continue;
        }
        const byteHash = await hashFileSha256(mod.path);
        const canonical = (await resolveVpkIdentity(mod.path)).sha256;
        const published = catalog && !local ? findPublishedVariant(catalog, byteHash) : undefined;
        // An embedded identity cannot authorize replacing an installer file.
        const found = published ?? (catalog && !local && !owned ? findPublishedVariant(catalog, canonical) : undefined);
        const src = owned?.src.toLowerCase();
        const managed = src ? catalog?.components.find(c => c.variants.some(v => v.artifact?.file.toLowerCase() === src)) : undefined;
        const externalVariant = managed && managed.variants.find(v => v.artifact?.file.toLowerCase() === src);
        const external = !!owned || (!!official && !official.valid && dirname(mod.path) === addonsPath);
        let data: CompLockModuleMeta;
        if (local) data = local;
        else if (found && catalog) {
            data = { ...moduleMetadata(catalog, found), installedByteSha256: byteHash, wantedEnabled: mod.enabled,
                pauseState: mod.enabled ? 'active' : 'disabled' };
        } else if (managed && externalVariant && owned && official?.valid) {
            data = {
                componentId: managed.id, variantId: externalVariant.id, catalogRevision: official.revision ?? 0,
                publishedArtifactSha256: owned.sha256, installedByteSha256: byteHash,
                patchFragility: managed.patchFragility, wantedEnabled: mod.enabled,
                pauseState: mod.enabled ? 'active' : 'disabled', configDigest: '',
            };
        } else continue;
        const locallyModified = local ? local.installedByteSha256 !== byteHash :
            !published && (!owned || owned.sha256?.toLowerCase() !== byteHash);
        components.push({ mod, byteHash, info: {
            ...data, name: meta?.modName ?? found?.component.title ?? managed?.title ?? mod.name,
            modId: mod.id, enabled: mod.enabled, priority: mod.enabled ? mod.priority : meta?.lastPriority,
            canonicalSha256: canonical, locallyModified, externallyManaged: external || data.externallyManaged,
            detected: external ? 'external' : local ? undefined : published ? 'published' : 'embedded',
        } });
    }
    const build = readGameBuild(root);
    const externalLedger = describeLedger(official, components, metadata, catalog);
    const externallyManaged = !!externalLedger && externalLedger.state !== 'empty';
    const signature = performanceDigest([
        stateText, metadataText, externalLedger, build,
        mods.map(m => [m.path, m.size, m.installedAt, m.enabled]), components.map(c => c.byteHash),
    ]);
    return { root, state, stateText, metadata, metadataText, official, externalLedger, externallyManaged, mods, components, signature, build };
}
export type CompLockLibrary = Awaited<ReturnType<typeof readComplockLibrary>>;

export async function getComplockSetup(root: string, catalog?: VerifiedCatalog): Promise<CompLockSetup> {
    const { build, components, state, externalLedger, externallyManaged } = await readComplockLibrary(root, catalog);
    const textPath = join(peekModFolders(root).addonsPath, 'mods.txt');
    let link: string | undefined;
    try {
        if (existsSync(textPath) && statSync(textPath).size <= 1024 ** 2) link = packLink(readFileSync(textPath, 'utf8'));
    } catch { /* An unrelated or broken mods.txt must not hide the installed library. */ }
    return {
        build, installed: components.map(c => c.info), externallyManaged, externalLedger,
        builderLink: state.builderLink ?? link, policy: state.policy, canRestoreHud: !!state.hud,
        ...new CompLockTransaction(root).rollbackInfo(),
    };
}
