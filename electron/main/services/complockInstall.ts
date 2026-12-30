import { randomUUID } from 'crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import type {
    CompLockInstallRequest, CompLockModuleMeta, CompLockPreview, CompLockSelection, HudOwnership,
} from '../../../src/types/complock';
import { checkRevision, validateArtifact, type CompLockCatalogClient, type VerifiedCatalog } from './complockCatalog';
import {
    getComplockSetup, moduleMetadata, readComplockLibrary, type CompLockLibrary, type LibraryComponent,
} from './complockLibrary';
import { assertUserOwnedVpk, readOfficialInstall } from './complockOwnership';
import { readComplockPack, type CompLockPack } from './complockPack';
import { resolveComplockComponent, resolveComplockPackCode, type ResolvedComponent } from './complockResolver';
import { CompLockBatch, lowPriorityComponent, mountOf, withComplockMutation } from './complockBatch';
import { assertComplockIdle, CompLockTransaction, complockDirectory } from './complockTransaction';
import { compatibleBuild, recordStockValidation } from './patchGuard';
import { modCompatibilityPlan, reviewComplockSafety, type CompatibilityCandidate } from './modCompatibilityPlan';
import { approveVpkSafety, assertVpkSafety } from './modSafety';
import { hashFileSha256, type ModMetadata } from './metadata';
import { getActiveDeadlockPath } from './settings';
import { resolveVpkIdentity } from './vpkIdentity';
import { findChunkSiblingNames, validateImportVpk } from './vpk';
import type { Mod } from './mods';

type PreviewMode = 'install' | 'adopt' | 'standalone' | 'update' | 'restore';
interface PreviewOptions {
    mode?: PreviewMode | 'resume' | 'enable';
    pack?: CompLockPack;
    ledgerToken?: string;
    replaceChanged?: boolean;
}
interface Prepared {
    preview: CompLockPreview;
    request: CompLockInstallRequest;
    options: PreviewOptions;
    work: string;
    created: number;
    batch: CompLockBatch;
    catalog?: VerifiedCatalog;
    client: CompLockCatalogClient;
    reviewPaths: Map<string, string>;
    validate: { path: string; meta: CompLockModuleMeta }[];
}
const pending = new Map<string, Prepared>();
const MAX_AGE = 20 * 60_000;

function discard(id: string) {
    const item = pending.get(id);
    pending.delete(id);
    if (item) rmSync(item.work, { recursive: true, force: true });
}

export function cancelComplockPlan(id: string) { discard(id); }

export function complockPlanComponents(id: string) {
    return pending.get(id)?.preview.changes.map(c => c.componentId);
}

/** Keep the original ZIP, adoption or update context when resolving a HUD
 * conflict. Re-run preflight with the new choice and retire the old token. */
export async function chooseComplockHud(root: string, id: string, hudOwnership: HudOwnership) {
    const plan = pending.get(id);
    if (!plan || plan.batch.library.root !== root || Date.now() - plan.created > MAX_AGE ||
        !plan.preview.blockers.includes('COMPLOCK_HUD_CHOICE') || plan.client.cached()?.digest !== plan.catalog?.digest) {
        throw new Error('COMPLOCK_STALE');
    }
    discard(id);
    return prepare(root, plan.client, plan.catalog, { ...plan.request, hudOwnership }, plan.options);
}

function staging(root: string) {
    for (const [id, plan] of pending) if (Date.now() - plan.created > MAX_AGE || pending.size >= 3) discard(id);
    const dir = join(complockDirectory(root), 'staging');
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
        if (!/^review-[a-zA-Z0-9]+$/.test(name)) continue;
        const path = join(dir, name);
        if (Date.now() - statSync(path).mtimeMs > MAX_AGE && ![...pending.values()].some(p => p.work === path)) {
            rmSync(path, { recursive: true, force: true });
        }
    }
    return mkdtempSync(join(dir, 'review-'));
}

function currentComponent(library: CompLockLibrary, componentId: string, expectedMod?: Mod) {
    const matches = library.components.filter(c => c.info.componentId === componentId &&
        (!expectedMod || c.mod?.path === expectedMod.path));
    if (!expectedMod && matches.length > 1) {
        const standard = matches.filter(c => !c.info.customVariant);
        if (standard.length === 1) return standard[0];
    }
    if (matches.length > 1) throw new Error('COMPLOCK_AMBIGUOUS_COMPONENT');
    return matches[0] as LibraryComponent | undefined;
}

function markEnabled(meta: CompLockModuleMeta, enabled: boolean) {
    meta.wantedEnabled = enabled;
    meta.pauseState = enabled ? 'active' : 'disabled';
    delete meta.pausedAtBuild;
    delete meta.pausedReason;
    delete meta.pausedPaths;
    if (enabled) delete meta.previousMount;
}

async function stageComponent(plan: Prepared, resolved: ResolvedComponent, mode: PreviewMode, pack?: CompLockPack) {
    const { batch, catalog, preview, reviewPaths, work, client } = plan;
    if (!catalog) throw new Error('COMPLOCK_OFFLINE');
    const { component, variant, configDigest } = resolved;
    const { artifact } = variant;
    const { library } = batch;
    const { state, metadata, build } = library;
    const componentId = component.id;
    const existing = currentComponent(library, componentId);
    const info = existing?.info;
    const mod = existing?.mod;
    if (info?.catalogRevision) checkRevision(catalog, { revision: info.catalogRevision, digest: info.catalogDigest ?? catalog.digest });
    const paused = info?.pauseState === 'paused-patch';
    const blocked = (reason: string) => { preview.blockers.push(reason + ':' + componentId); };
    if (mode === 'standalone' && (info?.detected !== 'published' || !artifact ||
        existing?.byteHash !== artifact.sha256)) return blocked('COMPLOCK_ADOPTION_MISMATCH');
    if (info?.externallyManaged && mode !== 'adopt') return blocked('COMPLOCK_EXTERNAL');
    if (info?.detected === 'embedded' && info.enabled && info.variantId === variant.id && mode === 'install') {
        // An embedded identity is a useful duplicate hint, never proof that
        // a locally repacked VPK carries exactly the signed publisher bytes.
        preview.changes.push({ componentId, action: 'already-installed' });
        return;
    }
    const adopting = mode === 'adopt' && artifact ? mod : undefined;
    if (mode === 'adopt' && artifact && (!adopting || info?.detected !== 'external' || info.variantId !== variant.id)) {
        throw new Error('COMPLOCK_ADOPTION_MISMATCH');
    }
    const replacing = adopting && plan.options.replaceChanged;
    if (info?.customVariant || (info?.locallyModified && !replacing)) return blocked('COMPLOCK_LOCALLY_MODIFIED');
    if (mode === 'restore' && (!paused || !info?.wantedEnabled)) return blocked('COMPLOCK_NOT_PAUSED');
    if (paused && mode !== 'restore') return blocked('COMPLOCK_RESTORE_REQUIRED');
    const sameArtifact = adopting ? existing?.byteHash === artifact?.sha256 : info?.publishedArtifactSha256 === artifact?.sha256;
    const sameConfig = info?.configDigest === configDigest;
    const same = info && info.variantId === variant.id && sameArtifact && sameConfig;
    if (info?.pinnedRevision && !same) return blocked('COMPLOCK_PINNED');
    if (same && !info.detected && (info.enabled || mode === 'update')) {
        preview.changes.push({ componentId, action: 'already-installed' });
        return;
    }
    if (!compatibleBuild(component, build, !!paused)) {
        preview.compatibility.push({ componentId, kind: 'game-changed', paths: info?.pausedPaths ?? [] });
        return blocked('COMPLOCK_INCOMPATIBLE_BUILD');
    }
    const enabled = (mode === 'update' || mode === 'adopt' || mode === 'standalone') && info ? info.enabled : true;
    const meta = moduleMetadata(catalog, resolved);
    if (info?.pinnedRevision) meta.pinnedRevision = info.pinnedRevision;
    markEnabled(meta, enabled);
    if (!enabled) meta.previousMount = info?.previousMount;
    if (resolved.source) state.sources[componentId] = resolved.source;
    else delete state.sources[componentId];
    if (adopting && !sameArtifact) {
        preview.changes.push({ componentId, action: info?.locallyModified ? 'replace' : 'update', fileName: adopting.fileName });
    } else {
        const action = info?.detected ? 'adopt' : same ? 'enable' : info ? 'update' : 'install';
        preview.changes.push({ componentId, action });
    }
    if (!artifact) {
        if (mod) throw new Error('COMPLOCK_COMPONENT_TYPE_CHANGED');
        state.config = state.config.filter(c => c.componentId !== componentId);
        state.config.push({ ...meta, name: component.title, enabled });
        return;
    }
    if (info && !mod) throw new Error('COMPLOCK_COMPONENT_TYPE_CHANGED');
    let source: string;
    const retain = sameArtifact && mod && existing?.byteHash === info?.installedByteSha256;
    if (retain) source = mod.path;
    else {
        const bytes = pack?.artifacts.get(artifact.sha256) ?? await client.download(artifact);
        validateArtifact(bytes, artifact);
        source = join(work, componentId + '_dir.vpk');
        writeFileSync(source, bytes, { flag: 'wx' });
    }
    validateImportVpk(source);
    const canonical = (await resolveVpkIdentity(source)).sha256;
    const destination = mod && mod.enabled === enabled ? mod.path : batch.allocate(componentId, info?.previousMount);
    if (mod && findChunkSiblingNames(mod.fileName, readdirSync(dirname(mod.path))).length) {
        throw new Error('COMPLOCK_UNEXPECTED_CHUNKS');
    }
    const safety = await reviewComplockSafety(source, componentId, catalog.revision, artifact.sha256, info?.safetyProfile);
    if (safety.installedByteSha256 !== (retain ? existing.byteHash : artifact.sha256)) throw new Error('COMPLOCK_STALE');
    preview.safety.push(safety);
    if (safety.report.verdict === 'incomplete' || safety.report.verdict === 'blocked') blocked('COMPLOCK_SAFETY_INCOMPLETE');
    reviewPaths.set(componentId, source);
    meta.safetyProfile = safety.report;
    meta.installedByteSha256 = safety.installedByteSha256;
    const previous = mod && metadata[mod.metaKey];
    const row: ModMetadata = {
        ...previous, modName: previous?.modName ?? component.title, author: component.by ?? catalog.credits.join(', '),
        sourceFileName: artifact.file, localImport: true, sha256: canonical, complock: meta,
        lastPriority: enabled ? undefined : previous?.lastPriority,
    };
    batch.putMod(destination, source, meta.installedByteSha256, row, mod, existing?.byteHash);
    plan.validate.push({ path: source, meta });
    if (enabled) return {
        componentId, path: source, destination, name: component.title, replacing: mod?.path, unsupportedWith: component.unsupportedWith,
    } satisfies CompatibilityCandidate;
}

/** Resume or enable the installed bytes without upgrading the catalog revision.
 * Only a patch override preserves the already active engine settings. */
async function stageInstalled(plan: Prepared, componentId: string): Promise<CompatibilityCandidate> {
    const { batch, preview, catalog } = plan;
    const { library } = batch;
    const current = currentComponent(library, componentId);
    const resume = plan.options.mode === 'resume';
    if (!current?.mod || current.mod.enabled || (resume
        ? !current.info.wantedEnabled || current.info.pauseState !== 'paused-patch'
        : current.info.wantedEnabled || current.info.pauseState !== 'disabled' || current.info.customVariant)) {
        throw new Error(resume ? 'COMPLOCK_NOT_PAUSED' : 'COMPLOCK_STALE');
    }
    const { mod, info, byteHash } = current;
    if (info.externallyManaged || info.detected) throw new Error('COMPLOCK_EXTERNAL');
    if (info.locallyModified || !byteHash || info.installedByteSha256 !== byteHash) throw new Error('COMPLOCK_LOCALLY_MODIFIED');
    if (findChunkSiblingNames(mod.fileName, readdirSync(dirname(mod.path))).length) throw new Error('COMPLOCK_UNEXPECTED_CHUNKS');
    assertUserOwnedVpk(mod.path);
    validateImportVpk(mod.path);
    const safety = await reviewComplockSafety(mod.path, componentId, info.catalogRevision,
        info.publishedArtifactSha256 ?? '', info.safetyProfile, !!info.customVariant);
    if (safety.installedByteSha256 !== byteHash) throw new Error('COMPLOCK_STALE');
    preview.safety.push(safety);
    if (safety.report.verdict === 'incomplete' || safety.report.verdict === 'blocked') {
        preview.blockers.push('COMPLOCK_SAFETY_INCOMPLETE:' + componentId);
    }
    plan.reviewPaths.set(componentId, mod.path);
    const row = library.metadata[mod.metaKey];
    const meta = row.complock!;
    const previous = meta.previousMount;
    meta.safetyProfile = safety.report;
    markEnabled(meta, true);
    const moved = await batch.move(mod, true, row, previous);
    plan.validate.push({ path: mod.path, meta });
    preview.changes.push({ componentId, action: 'enable' });
    preview.selections.push({ componentId, variantId: info.variantId, fov: info.fov });
    return { componentId, path: mod.path, destination: moved.path, name: info.name,
        unsupportedWith: catalog?.components.find(item => item.id === componentId)?.unsupportedWith };
}

function adoptionSelections(library: CompLockLibrary, catalog: VerifiedCatalog | undefined,
    options: PreviewOptions, hudOwnership?: HudOwnership): CompLockSelection[] {
    const { official, externalLedger, components } = library;
    if (!official?.valid || !externalLedger) throw new Error('COMPLOCK_INVALID_EXTERNAL');
    if (official.token !== options.ledgerToken) throw new Error('COMPLOCK_STALE');
    if (official.empty) return [];
    if (!catalog) throw new Error('COMPLOCK_OFFLINE');
    if (externalLedger.state === 'unrecognized' || (externalLedger.state === 'changed' && !options.replaceChanged)) {
        throw new Error('COMPLOCK_ADOPTION_MISMATCH');
    }
    // Pack codes include default modules and can outlive deleted VPKs.
    // Only config-only choices come from the pack. Match VPKs on disk.
    let selections: CompLockSelection[] = [];
    if (official.pack !== undefined) {
        try {
            selections = resolveComplockPackCode(catalog, official.pack)
                .filter(choice => !resolveComplockComponent(catalog, choice).variant.artifact);
        } catch { throw new Error('COMPLOCK_INVALID_EXTERNAL'); }
    }
    for (const { info } of components) {
        if (info.detected !== 'external') continue;
        if (info.componentId === 'hud' && hudOwnership === 'keep-existing') throw new Error('COMPLOCK_ADOPTION_MISMATCH');
        selections.push({ componentId: info.componentId, variantId: info.variantId });
    }
    return selections;
}

async function prepare(root: string, client: CompLockCatalogClient, catalog: VerifiedCatalog | undefined,
    request: CompLockInstallRequest, options: PreviewOptions = {}) {
    const mode = options.mode ?? 'install';
    const installedOnly = mode === 'resume' || mode === 'enable';
    if (!installedOnly && mode !== 'adopt' && !catalog) throw new Error('COMPLOCK_OFFLINE');
    const library = await readComplockLibrary(root, catalog);
    if (library.externallyManaged && mode !== 'adopt') throw new Error('COMPLOCK_EXTERNAL');
    if (mode === 'adopt') {
        request = { ...request, selections: adoptionSelections(library, catalog, options, request.hudOwnership) };
    }
    const batch = new CompLockBatch(library, request.performance);
    if (mode === 'adopt') batch.adoptOfficial();
    const selections = request.selections;
    const ids = [...selections.map(s => s.componentId), ...(request.disable ?? [])];
    if ((!ids.length && mode !== 'adopt') || ids.length > 128 || new Set(ids).size !== ids.length) {
        throw new Error('COMPLOCK_INVALID_SELECTION');
    }
    const resolved = catalog && !installedOnly ? selections.map(s => resolveComplockComponent(catalog, s)) : [];
    const preview: CompLockPreview = {
        id: randomUUID(), selections: resolved.map(r => r.selection), builderLink: options.pack?.builderLink,
        ...(mode === 'adopt' && { adoption: { revision: catalog?.revision } }),
        changes: [], compatibility: [], safety: [], blockers: [],
    };
    const work = staging(root);
    const plan: Prepared = { preview, request, options, work, created: Date.now(), batch, catalog, client,
        reviewPaths: new Map(), validate: [] };
    try {
        const disabled = new Set<string>();
        for (const componentId of request.disable ?? []) {
            const item = currentComponent(library, componentId);
            if (!item || item.info.detected || item.info.customVariant || item.info.externallyManaged) {
                throw new Error('COMPLOCK_STALE');
            }
            await stageEnabled(batch, item, false);
            if (item.mod) disabled.add(item.mod.id);
            preview.changes.push({ componentId, action: 'disable' });
        }
        if (preview.builderLink) library.state.builderLink = preview.builderLink;
        const candidates: CompatibilityCandidate[] = [];
        if (installedOnly) {
            for (const { componentId } of selections) {
                if (componentId === 'hud' && request.hudOwnership === 'keep-existing') {
                    preview.changes.push({ componentId, action: 'keep-existing' });
                } else candidates.push(await stageInstalled(plan, componentId));
            }
        } else {
            let total = 0;
            for (const entry of resolved) {
                if (entry.component.id === 'hud' && request.hudOwnership === 'keep-existing') {
                    preview.changes.push({ componentId: 'hud', action: 'keep-existing' });
                    continue;
                }
                total += entry.variant.artifact?.size ?? 0;
                if (total > 512 * 1024 ** 2) throw new Error('COMPLOCK_TOO_LARGE');
                const candidate = await stageComponent(plan, entry, mode, options.pack);
                if (candidate) candidates.push(candidate);
            }
        }
        const conflicts = await modCompatibilityPlan(root, candidates, library.mods.filter(mod => !disabled.has(mod.id)));
        preview.compatibility.push(...conflicts);
        const hud = conflicts.filter(f => f.kind === 'coupled-hud');
        if (hud.length) {
            if (request.hudOwnership !== 'switch-to-complock') preview.blockers.push('COMPLOCK_HUD_CHOICE');
            else if (hud.some(f => f.locker || !f.modId)) preview.blockers.push('COMPLOCK_HUD_OWNED');
            else await batch.displaceHud(library.mods.filter(m => hud.some(f => f.modId === m.id)));
        }
        for (const finding of conflicts) {
            // Do not take a skin's resources if the bottom slot is already
            // occupied and no lower mounted folder is available.
            if (finding.kind === 'asset-overlap' && finding.winner === 'candidate' && finding.modId &&
                lowPriorityComponent(finding.componentId) && preview.changes.some(change =>
                    change.componentId === finding.componentId && change.action === 'install')) {
                preview.blockers.push('COMPLOCK_NO_LOWER_SLOT:' + finding.componentId);
            }
            if (finding.kind === 'documented-unsupported' || (finding.kind === 'unreadable' && !finding.modId)) {
                preview.blockers.push('COMPLOCK_INCOMPATIBLE:' + finding.componentId);
            }
        }
        if (mode !== 'resume' && ids.length) preview.performance = batch.performance()?.preview;
        // The files are already staged. Only the HUD chooser needs the
        // original pack to repeat preflight with a different selection.
        if (!preview.blockers.includes('COMPLOCK_HUD_CHOICE')) plan.options = { mode };
        pending.set(preview.id, plan);
        return structuredClone(preview);
    } catch (error) {
        rmSync(work, { recursive: true, force: true });
        throw error;
    }
}

export async function previewComplockInstall(root: string, client: CompLockCatalogClient, request: CompLockInstallRequest,
    mode: PreviewMode = 'install') {
    if (request.installedOnly) {
        if (mode !== 'install' || request.disable || request.performance || request.hudOwnership ||
            request.selections.length !== 1 || request.selections[0].variantId != null || request.selections[0].fov != null) {
            throw new Error('COMPLOCK_INVALID_SELECTION');
        }
        return prepare(root, client, client.cached(), request, { mode: 'enable' });
    }
    return prepare(root, client, await client.load(), request, { mode });
}

export async function previewPausedComplockModules(root: string, client: CompLockCatalogClient, ids: string[]) {
    return prepare(root, client, client.cached(), { selections: ids.map(componentId => ({ componentId })) }, { mode: 'resume' });
}

export async function importComplockPackZip(root: string, client: CompLockCatalogClient, path: string, hudOwnership?: HudOwnership) {
    const catalog = await client.load();
    const pack = readComplockPack(path, catalog);
    return prepare(root, client, catalog, { selections: pack.selections, hudOwnership }, { pack });
}

export async function adoptComplockInstall(root: string, client: CompLockCatalogClient, hudOwnership?: HudOwnership,
    replaceChangedToken?: string) {
    const official = readOfficialInstall(root);
    if (replaceChangedToken !== undefined && replaceChangedToken !== official?.token) throw new Error('COMPLOCK_STALE');
    if (official && !official.valid) throw new Error('COMPLOCK_INVALID_EXTERNAL');
    if (!official) {
        // Standalone installs have no ledger. Only an exact publisher match
        // is eligible. An embedded identity alone never authorizes adoption.
        const catalog = await client.load();
        const library = await readComplockLibrary(root, catalog);
        const selections = library.components.flatMap(({ info }) => info.detected === 'published'
            ? [{ componentId: info.componentId, variantId: info.variantId }] : []);
        if (!selections.length) throw new Error('COMPLOCK_INVALID_EXTERNAL');
        return prepare(root, client, catalog, { selections, hudOwnership }, { mode: 'standalone' });
    }
    const catalog = official.empty ? client.cached() : await client.load();
    return prepare(root, client, catalog, { selections: [], hudOwnership }, {
        mode: 'adopt', ledgerToken: official.token, replaceChanged: replaceChangedToken !== undefined,
    });
}

export async function archiveExternalComplockLedger(root: string, token: string, catalog?: VerifiedCatalog) {
    return withComplockMutation(root, async () => {
        const transaction = new CompLockTransaction(root);
        try {
            await transaction.archiveOfficial(token);
            if (getActiveDeadlockPath() !== root) throw new Error('COMPLOCK_STALE');
            await transaction.commit(false);
        } finally { transaction.prune(); }
        return getComplockSetup(root, catalog);
    });
}

export async function commitComplockPlan(root: string, id: string, approvedFingerprints: string[] = [],
    beforeWrite?: (index: number) => void) {
    const plan = pending.get(id);
    if (!plan || plan.batch.library.root !== root || Date.now() - plan.created > MAX_AGE) throw new Error('COMPLOCK_STALE');
    if (plan.preview.blockers.length) throw new Error(plan.preview.blockers[0]);
    if (plan.preview.performance?.blockers?.includes('clothConflict')) throw new Error('COMPLOCK_CLOTH_CONFLICT');
    pending.delete(id);
    try {
        return await withComplockMutation(root, async () => {
            const { batch, catalog, preview } = plan;
            if (plan.client.cached()?.digest !== catalog?.digest) throw new Error('COMPLOCK_STALE');
            const current = await readComplockLibrary(root, catalog);
            if (current.signature !== batch.library.signature) throw new Error('COMPLOCK_STALE');
            for (const safety of preview.safety) {
                const path = plan.reviewPaths.get(safety.componentId)!;
                if (await hashFileSha256(path) !== safety.installedByteSha256) throw new Error('COMPLOCK_STALE');
                const requireReview = safety.componentId === 'hud' || !!currentComponent(current, safety.componentId)?.info.customVariant;
                if (!safety.trusted && approvedFingerprints.includes(safety.report.fingerprint)) {
                    await approveVpkSafety(path, safety.report.fingerprint, requireReview);
                }
                await assertVpkSafety(path, { context: 'installation', requireReview,
                    name: catalog?.components.find(c => c.id === safety.componentId)?.title });
            }
            recordStockValidation(root, current.build, plan.validate);
            // Undo a combined apply as one transaction, including newly installed
            // files and disabled modules that engine-only history cannot restore.
            const preserveConfig = plan.options.mode === 'resume' || (!!preview.adoption && !preview.changes.length);
            await batch.commit(true, preview.performance?.planId, beforeWrite, preserveConfig);
            return getComplockSetup(root, catalog);
        });
    } finally { rmSync(plan.work, { recursive: true, force: true }); }
}

export async function setComplockEnabledUnlocked(root: string, componentId: string, enabled: boolean, expectedMod?: Mod) {
    await assertComplockIdle(root);
    const library = await readComplockLibrary(root, undefined, false);
    const current = currentComponent(library, componentId, expectedMod);
    if (!current || (expectedMod && current.mod?.path !== expectedMod.path)) throw new Error('COMPLOCK_STALE');
    if (current.info.externallyManaged) throw new Error('COMPLOCK_EXTERNAL');
    const batch = new CompLockBatch(library);
    const moved = await stageEnabled(batch, current, enabled);
    // Keep the offline toggle, any paired ConVars and HUD moves in one Undo.
    await batch.commit(true, batch.performance()?.preview.planId);
    return moved;
}

async function stageEnabled(batch: CompLockBatch, current: LibraryComponent, enabled: boolean) {
    const { library } = batch;
    const { root } = library;
    const { mod, info } = current;
    const { componentId } = info;
    if (enabled && info.pauseState === 'paused-patch') throw new Error('COMPLOCK_RESTORE_REQUIRED');
    let moved = mod;
    if (mod) {
        assertUserOwnedVpk(mod.path);
        const row = library.metadata[mod.metaKey];
        const meta = row.complock!;
        if (enabled && !mod.enabled) {
            await assertVpkSafety(mod.path, { name: info.name, requireReview: componentId === 'hud' || !!info.customVariant });
            if (info.customVariant && !info.validatedStockFingerprints) {
                recordStockValidation(root, library.build, [{ path: mod.path, meta }]);
            }
            if (componentId === 'hud') {
                const destination = batch.allocate(componentId, meta.previousMount);
                const findings = await modCompatibilityPlan(root, [{ componentId, name: info.name, path: mod.path, destination }], library.mods);
                if (findings.some(f => f.kind === 'coupled-hud')) throw new Error('COMPLOCK_HUD_CHOICE');
            }
        }
        if (!enabled && mod.enabled) meta.previousMount = mountOf(mod);
        const previous = meta.previousMount;
        markEnabled(meta, enabled);
        moved = await batch.move(mod, enabled, row, previous);
    } else {
        const config = library.state.config.find(c => c.componentId === componentId)!;
        markEnabled(config, enabled);
        config.enabled = enabled;
    }
    if (!enabled && componentId === 'hud' && library.state.hud) await batch.restoreHud();
    return moved;
}

/** Installed already owns the mutation lock and has checked the user's
 * deletion target. Remove its settings and restore any displaced HUD in
 * the same durable transaction as the VPK. */
export async function deleteComplockModUnlocked(root: string, mod: Mod, componentId: string) {
    await assertComplockIdle(root);
    const library = await readComplockLibrary(root, undefined, false);
    const current = currentComponent(library, componentId, mod);
    if (!current?.byteHash || current.info.externallyManaged) throw new Error('COMPLOCK_STALE');
    const batch = new CompLockBatch(library);
    batch.remove(mod, current.byteHash);
    if (!current.info.customVariant) delete library.state.sources[componentId];
    if (componentId === 'hud' && library.state.hud) await batch.restoreHud();
    await batch.commit(false, batch.performance()?.preview.planId);
}

export async function setComplockEnabled(root: string, componentId: string, enabled: boolean) {
    return withComplockMutation(root, async () => {
        await setComplockEnabledUnlocked(root, componentId, enabled);
        return getComplockSetup(root);
    });
}

export async function resolveHudOwnership(root: string, client: CompLockCatalogClient, ownership: HudOwnership,
    variantId?: string, approvals?: string[]) {
    const setup = await getComplockSetup(root);
    const hud = setup.installed.find(c => c.componentId === 'hud');
    if (ownership === 'keep-existing') {
        if (setup.canRestoreHud || hud?.enabled) {
            return setComplockEnabled(root, 'hud', false);
        }
        return setup;
    }
    const preview = await previewComplockInstall(root, client, {
        selections: [{ componentId: 'hud', variantId: variantId ?? hud?.variantId }], hudOwnership: ownership,
    });
    return commitComplockPlan(root, preview.id, approvals);
}

export async function pinComplockRevision(root: string, componentId: string, pinned: boolean) {
    return withComplockMutation(root, async () => {
        const library = await readComplockLibrary(root, undefined, false);
        const current = currentComponent(library, componentId);
        if (!current || current.info.externallyManaged) throw new Error('COMPLOCK_NOT_MANAGED');
        const batch = new CompLockBatch(library);
        const meta = current.mod ? library.metadata[current.mod.metaKey].complock! :
            library.state.config.find(c => c.componentId === componentId)!;
        meta.pinnedRevision = pinned ? meta.catalogRevision : undefined;
        await batch.commit(false, undefined, undefined, true);
        return getComplockSetup(root);
    });
}

export async function rollbackComplockUpdate(root: string, expectedId?: string) {
    return withComplockMutation(root, async () => {
        await new CompLockTransaction(root).restore((path, target) =>
            assertVpkSafety(path, { name: basename(target), requireReview: true }), expectedId);
        return getComplockSetup(root);
    });
}
