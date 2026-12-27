import { ipcMain } from 'electron';
import { gameBananaFileServerSelector } from '../services/gamebananaFileServers';
import { loadSettings } from '../services/settings';

ipcMain.handle('gamebanana-fileservers:getDiagnostics', () =>
    gameBananaFileServerSelector.getDiagnostics(),
);

ipcMain.handle('gamebanana-fileservers:refreshCache', () =>
    gameBananaFileServerSelector.refreshCache(),
);

ipcMain.handle('gamebanana-fileservers:testServers', () =>
    gameBananaFileServerSelector.testServers(undefined, loadSettings().gameBananaFileServer),
);
