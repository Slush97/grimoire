import type { CompLockInstalled, CompLockUpdate, GameBuild } from '../../../src/types/complock';
import type { CompLockCatalogClient, VerifiedCatalog } from './complockCatalog';
import { checkRevision } from './complockCatalog';
import { commitComplockPlan, previewComplockInstall } from './complockInstall';
import { getComplockSetup } from './complockLibrary';
import { resolveComplockComponent } from './complockResolver';
import { compatibleBuild } from './patchGuard';

/** A catalog deployment isn't a module update. Compare the chosen artifact
 * and the resolved settings, independently of version text and VPK identity. */
export function classifyComplockUpdate(catalog: VerifiedCatalog, info: CompLockInstalled, build: GameBuild): CompLockUpdate {
    const { componentId, variantId } = info;
    const update: CompLockUpdate = { componentId, variantId, revision: catalog.revision, state: 'unavailable',
        artifactChanged: false, configChanged: false };
    if (info.externallyManaged) return { ...update, state: 'external' };
    if (info.customVariant) return { ...update, state: 'custom' };
    if (info.locallyModified) return { ...update, state: 'modified' };
    if (info.catalogRevision) checkRevision(catalog, { revision: info.catalogRevision, digest: info.catalogDigest ?? catalog.digest });
    const component = catalog.components.find(c => c.id === componentId);
    if (!component?.variants.some(v => v.id === variantId)) return update;
    let resolved;
    try { resolved = resolveComplockComponent(catalog, info); }
    catch { return update; }
    update.artifactChanged = resolved.variant.artifact?.sha256 !== info.publishedArtifactSha256;
    update.configChanged = resolved.configDigest !== info.configDigest;
    const paused = info.pauseState === 'paused-patch';
    if (info.pinnedRevision) update.state = 'pinned';
    else if (!compatibleBuild(component, build, paused)) update.state = 'incompatible';
    else if (update.artifactChanged || update.configChanged) update.state = 'available';
    else update.state = 'current';
    return update;
}

export async function checkComplockUpdates(root: string, client: CompLockCatalogClient, force = false) {
    const catalog = await client.load(force);
    const setup = await getComplockSetup(root, catalog);
    return setup.installed.map(info => classifyComplockUpdate(catalog, info, setup.build));
}

export async function previewComplockUpdates(root: string, client: CompLockCatalogClient,
    componentIds?: string[], restore = false) {
    const catalog = await client.load();
    const setup = await getComplockSetup(root, catalog);
    const selections = setup.installed.filter(info => {
        if (componentIds && !componentIds.includes(info.componentId)) return false;
        const update = classifyComplockUpdate(catalog, info, setup.build);
        if (restore) return info.wantedEnabled && info.pauseState === 'paused-patch' &&
            (update.state === 'available' || update.state === 'current');
        return info.pauseState !== 'paused-patch' && update.state === 'available';
    }).map(({ componentId, variantId, fov }) => ({ componentId, variantId, fov }));
    if (!selections.length) return null;
    return previewComplockInstall(root, client, { selections }, restore ? 'restore' : 'update');
}

export async function updateComplockComponents(root: string, client: CompLockCatalogClient, componentIds?: string[]) {
    const preview = await previewComplockUpdates(root, client, componentIds);
    return preview ? commitComplockPlan(root, preview.id) : getComplockSetup(root, client.cached());
}

export async function updateAndRestorePatchPausedModules(root: string, client: CompLockCatalogClient, componentIds?: string[]) {
    const preview = await previewComplockUpdates(root, client, componentIds, true);
    return preview ? commitComplockPlan(root, preview.id) : getComplockSetup(root, client.cached());
}
