import { ipcMain } from 'electron';
import { open, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { getCitadelPath } from '../services/deadlock';
import { showOpenDialog, showSaveDialog } from '../services/dialogs';
import { MODEL_ENTRY_OVERRIDES } from '../services/heroPoseModels';
import { exportModelAttachments } from '../services/modelAttachments';
import { getActiveDeadlockPath } from '../services/settings';
import {
    MOTION_EXTENSIONS, motionExtension, validCapture, type CaptureFormat, type MotionFile,
} from '../../../src/lib/studio/files';

// No renderer-supplied paths. Read at most the handle's validated size even if
// the selected file grows while the dialog is closing.
ipcMain.handle('studio:pickMotion', async (): Promise<MotionFile | null> => {
    const { canceled, filePaths } = await showOpenDialog({
        filters: [{ name: 'GLB, glTF, BVH, FBX', extensions: [...MOTION_EXTENSIONS] }],
        properties: ['openFile'],
    });
    if (canceled || !filePaths[0]) return null;
    const name = basename(filePaths[0]);
    const file = await open(filePaths[0], 'r');
    try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error('invalid');
        motionExtension(name, info.size);
        const bytes = new Uint8Array(info.size);
        let offset = 0;
        while (offset < bytes.length) {
            const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) throw new Error('invalid');
            offset += bytesRead;
        }
        return { name, bytes };
    } finally {
        await file.close();
    }
});

ipcMain.handle('studio:attachments', async (_event, hero: unknown) => {
    const path = getActiveDeadlockPath();
    if (!path || typeof hero !== 'string' || !Object.hasOwn(MODEL_ENTRY_OVERRIDES, hero)) return [];
    const pak = join(getCitadelPath(path), 'pak01_dir.vpk');
    return exportModelAttachments(pak, pak, MODEL_ENTRY_OVERRIDES[hero]);
});

ipcMain.handle('studio:save', async (_event, format: CaptureFormat, bytes: Uint8Array) => {
    if (!validCapture(format, bytes)) throw new Error('Invalid capture');
    const { filePath, canceled } = await showSaveDialog({
        defaultPath: `Grimoire.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (canceled || !filePath) return false;
    const extension = extname(filePath).toLowerCase();
    if (extension && extension !== `.${format}`) throw new Error('Incorrect capture extension');
    if (extension) await writeFile(filePath, bytes);
    else await writeFile(`${filePath}.${format}`, bytes, { flag: 'wx' });
    return true;
});
