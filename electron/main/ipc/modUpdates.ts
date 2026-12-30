import { ipcMain } from 'electron';
import type { ChooseModUpdateReplacementArgs, StartModUpdatesArgs } from '../../../src/types/modUpdates';
import { modUpdates } from '../services/modUpdates';
import { catalogClient, complockRoot, components } from './complockContext';
import {
    checkComplockUpdates, previewComplockUpdates, updateAndRestorePatchPausedModules, updateComplockComponents,
} from '../services/complockUpdates';
import { getHardwareProfile } from '../services/performanceHardware';

ipcMain.handle('start-mod-updates', (_, args: StartModUpdatesArgs) => modUpdates.start(args.modIds));
ipcMain.handle('get-mod-update-state', () => modUpdates.getState());
ipcMain.handle('choose-mod-update-replacement', (_, args: ChooseModUpdateReplacementArgs) => modUpdates.choose(args));
ipcMain.handle('remove-mod-update-request', (_, requestId: string) => modUpdates.remove(requestId));

ipcMain.handle('check-complock-updates', async (_, force?: unknown) =>
    checkComplockUpdates(await complockRoot(false), catalogClient(), force === true));
ipcMain.handle('preview-complock-updates', async (_, ids?: unknown, restore?: unknown) =>
    previewComplockUpdates(await complockRoot(), catalogClient(), components.parse(ids), restore === true));

function updateComponents(ids: unknown, restore: boolean) {
    const selected = components.parse(ids);
    return modUpdates.runComplock(selected, async root => {
        await getHardwareProfile(root);
        const update = restore ? updateAndRestorePatchPausedModules : updateComplockComponents;
        return update(root, catalogClient(), selected);
    });
}

ipcMain.handle('update-complock-components', (_, ids?: unknown) => updateComponents(ids, false));
ipcMain.handle('update-and-restore-patch-paused-modules', (_, ids?: unknown) => updateComponents(ids, true));
