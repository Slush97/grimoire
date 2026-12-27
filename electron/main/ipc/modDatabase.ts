import { ipcMain } from 'electron';
import { getModById, getModCount, wipeDatabase, getModsNsfwStatus, updateModNsfw, getModsDownloadCounts, updateModDownloadCount, getHiddenContentPreviews } from '../services/modDatabase';
import { searchMods, getCategories, getSectionStats, type SearchOptions } from '../services/searchService';
import { syncAllSections, syncSingleSection, syncCatalogHead, getSyncStatus, needsSync, isSyncInProgress } from '../services/syncService';

// Database initializes lazily on the first service call so importing IPC
// handlers before app.whenReady() never blocks main-process startup.

// Sync handlers
ipcMain.handle('sync-all-mods', async () => {
    await syncAllSections();
    return { success: true };
});

ipcMain.handle('sync-section', async (_, section: string) => {
    await syncSingleSection(section);
    return { success: true };
});

ipcMain.handle('refresh-catalog-head', async (_, sections?: string[]) => {
    await syncCatalogHead(sections);
    return { success: true };
});

ipcMain.handle('wipe-mod-cache', () => {
    if (isSyncInProgress()) {
        throw new Error('Cannot wipe cache while sync is in progress.');
    }
    wipeDatabase();
    return { success: true };
});

ipcMain.handle('get-sync-status', () => {
    return getSyncStatus();
});

ipcMain.handle('needs-sync', () => {
    return needsSync();
});

ipcMain.handle('is-sync-in-progress', () => {
    return isSyncInProgress();
});

// Search handlers
ipcMain.handle('search-local-mods', (_, options: SearchOptions) => {
    return searchMods(options);
});

ipcMain.handle('get-cached-mod', (_, id: number, section?: string) => {
    return getModById(id, section);
});

ipcMain.handle('get-hidden-content-previews', (_, creatorIds: unknown, mods: unknown) => {
    return getHiddenContentPreviews(creatorIds, mods);
});

ipcMain.handle('get-local-mod-count', (_, section?: string) => {
    return getModCount(section);
});

ipcMain.handle('get-local-categories', (_, section?: string) => {
    return getCategories(section);
});

ipcMain.handle('get-section-stats', () => {
    return getSectionStats();
});

// NSFW status handlers
ipcMain.handle('get-mods-nsfw-status', (_, ids: number[], section?: string) => {
    return getModsNsfwStatus(ids, section);
});

ipcMain.handle('update-mod-nsfw', (_, modId: number, isNsfw: boolean, section?: string) => {
    updateModNsfw(modId, isNsfw, section);
});

// Download count handlers
ipcMain.handle('get-mods-download-counts', (_, ids: number[], section?: string) => {
    return getModsDownloadCounts(ids, section);
});

ipcMain.handle('update-mod-download-count', (_, modId: number, downloadCount: number, section?: string) => {
    updateModDownloadCount(modId, downloadCount, section);
});

console.log('[ModDatabase] IPC handlers registered');

