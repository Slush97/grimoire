import { ipcMain } from 'electron';
import { z } from 'zod';
import { getMainWindow } from '../index';
import { catalogClient, complockRoot, component } from './complockContext';
import { performanceRequest } from './performanceRequest';
import { showOpenDialog } from '../services/dialogs';
import { getComplockSetup } from '../services/complockLibrary';
import { classifyComplockUpdate } from '../services/complockUpdates';
import {
    adoptComplockInstall, archiveExternalComplockLedger, cancelComplockPlan, chooseComplockHud, commitComplockPlan, complockPlanComponents,
    importComplockPackZip, pinComplockRevision,
    previewComplockInstall, previewPausedComplockModules, resolveHudOwnership, rollbackComplockUpdate, setComplockEnabled,
} from '../services/complockInstall';
import { runPatchGuard, setPatchGuardPolicy } from '../services/patchGuard';
import { modUpdates } from '../services/modUpdates';

const id = z.string().uuid();
const ledgerToken = z.string().regex(/^[a-f0-9]{64}$/);
const ownership = z.enum(['keep-existing', 'switch-to-complock']);
const approvals = z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(128).optional();
const install = z.object({
    selections: z.array(z.object({
        componentId: component, variantId: component.optional(), fov: z.string().max(12).optional(),
    }).strict()).max(128),
    disable: z.array(component).max(128).optional(),
    installedOnly: z.boolean().optional(),
    performance: performanceRequest.optional(),
    hudOwnership: ownership.optional(),
}).strict();

ipcMain.handle('get-complock-catalog', async (_, force?: unknown) => {
    const { engineTemplate: _template, ...catalog } = await catalogClient().load(force === true);
    return catalog;
});
ipcMain.handle('get-complock-setup', async () => {
    const catalog = catalogClient().cached();
    const setup = await getComplockSetup(await complockRoot(false), catalog);
    // A status read must never fetch a feed or offer an older cached revision.
    setup.cachedUpdates = catalog ? setup.installed.flatMap(info => {
        if (info.detected || info.catalogRevision > catalog.revision ||
            (info.catalogRevision === catalog.revision && info.catalogDigest && info.catalogDigest !== catalog.digest)) return [];
        if (!info.customVariant) {
            const component = catalog.components.find(c => c.id === info.componentId);
            info.variantTitle = component?.variants.find(v => v.id === info.variantId)?.title;
        }
        return [classifyComplockUpdate(catalog, info, setup.build)];
    }) : [];
    return setup;
});
ipcMain.handle('preview-complock-install', async (_, input: unknown) => {
    const request = install.parse(input);
    return previewComplockInstall(await complockRoot(), catalogClient(), request);
});
ipcMain.handle('preview-paused-complock-modules', async (_, input: unknown) => {
    const ids = z.array(component).min(1).max(128).parse(input);
    return previewPausedComplockModules(await complockRoot(false), catalogClient(), ids);
});
ipcMain.handle('commit-complock-plan', async (event, token: unknown, approved?: unknown) => {
    if (event.sender !== getMainWindow()?.webContents) throw new Error('COMPLOCK_INVALID_SENDER');
    const plan = id.parse(token);
    const fingerprints = approvals.parse(approved);
    const root = await complockRoot();
    return modUpdates.runComplock(complockPlanComponents(plan), active => {
        if (active !== root) throw new Error('COMPLOCK_STALE');
        return commitComplockPlan(root, plan, fingerprints);
    });
});
ipcMain.handle('cancel-complock-plan', (_, token: unknown) => cancelComplockPlan(id.parse(token)));
ipcMain.handle('choose-complock-hud', async (_, token: unknown, choice: unknown) =>
    chooseComplockHud(await complockRoot(), id.parse(token), ownership.parse(choice)));
ipcMain.handle('adopt-complock-install', async (_, choice?: unknown, replaceChanged?: unknown) =>
    adoptComplockInstall(await complockRoot(), catalogClient(), ownership.optional().parse(choice), ledgerToken.optional().parse(replaceChanged)));
ipcMain.handle('archive-external-complock-ledger', async (event, token: unknown) => {
    if (event.sender !== getMainWindow()?.webContents) throw new Error('COMPLOCK_INVALID_SENDER');
    const expected = ledgerToken.parse(token);
    return archiveExternalComplockLedger(await complockRoot(false), expected, catalogClient().cached());
});
ipcMain.handle('import-complock-pack-zip', async (_, choice?: unknown) => {
    const hud = ownership.optional().parse(choice);
    const root = await complockRoot(false);
    const picked = await showOpenDialog({
        properties: ['openFile'], filters: [{ name: '*.zip, mods.txt', extensions: ['zip', 'txt'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    if (root !== await complockRoot()) throw new Error('COMPLOCK_STALE');
    return importComplockPackZip(root, catalogClient(), picked.filePaths[0], hud);
});
ipcMain.handle('set-complock-enabled', async (_, key: unknown, enabled: unknown) =>
    setComplockEnabled(await complockRoot(), component.parse(key), z.boolean().parse(enabled)));
ipcMain.handle('resolve-hud-ownership', async (event, choice: unknown, variant?: unknown, approved?: unknown) => {
    if (event.sender !== getMainWindow()?.webContents) throw new Error('COMPLOCK_INVALID_SENDER');
    return resolveHudOwnership(await complockRoot(), catalogClient(), ownership.parse(choice),
        component.optional().parse(variant), approvals.parse(approved));
});
ipcMain.handle('pin-complock-revision', async (_, key: unknown, pinned: unknown) =>
    pinComplockRevision(await complockRoot(false), component.parse(key), z.boolean().parse(pinned)));
ipcMain.handle('rollback-complock-update', (_, expected?: unknown) => {
    const token = id.optional().parse(expected);
    return modUpdates.runComplock(undefined, root => rollbackComplockUpdate(root, token));
});
ipcMain.handle('run-patch-guard', async () => runPatchGuard(await complockRoot(false)));
ipcMain.handle('set-patch-guard-policy', async (_, policy: unknown) =>
    setPatchGuardPolicy(await complockRoot(false), z.enum(['protective', 'warn-only', 'strict']).parse(policy)));
