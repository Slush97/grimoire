import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../electron/main/ipc/studio';

const api = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  pick: vi.fn(), save: vi.fn(), attachments: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: api.handlers.set.bind(api.handlers) } }));
vi.mock('../../../electron/main/services/dialogs', () => ({ showOpenDialog: api.pick, showSaveDialog: api.save }));
vi.mock('../../../electron/main/services/heroPoseModels', () => ({ MODEL_ENTRY_OVERRIDES: { Abrams: 'models/abrams.vmdl_c' } }));
vi.mock('../../../electron/main/services/modelAttachments', () => ({ exportModelAttachments: api.attachments }));
vi.mock('../../../electron/main/services/deadlock', () => ({ getCitadelPath: () => 'citadel' }));
vi.mock('../../../electron/main/services/settings', () => ({ getActiveDeadlockPath: () => 'game' }));

let folder: string;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const call = (channel: string, ...args: unknown[]) => api.handlers.get('studio:' + channel)!({}, ...args);

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'grimoire-studio-test-')); });
afterEach(async () => {
  for (const name of await readdir(folder)) await unlink(join(folder, name));
  await rmdir(folder);
  vi.clearAllMocks();
});

describe('studio native dialogs', () => {
  it('reads only the selected motion and never returns a directory to the renderer', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const path = join(folder, 'local.GLB');
    await writeFile(path, bytes);
    api.pick.mockResolvedValueOnce({ filePaths: [path] });
    expect(await call('pickMotion', join(folder, 'other.glb'))).toEqual({ name: 'local.GLB', bytes });
    api.pick.mockResolvedValueOnce({ canceled: true, filePaths: [path] });
    expect(await call('pickMotion')).toBeNull();
  });
  it('validates the selected extension and size before reading bytes', async () => {
    for (const [name, error] of [['invalid.glb.exe', 'format'], ['empty.bvh', 'size']]) {
      const path = join(folder, name);
      await writeFile(path, '');
      api.pick.mockResolvedValueOnce({ filePaths: [path] });
      await expect(call('pickMotion')).rejects.toThrow(error);
    }
  });
  it('refuses a false format or a save dialog path with a mismatched extension', async () => {
    await expect(call('save', 'gif', png)).rejects.toThrow('Invalid capture');
    await expect(call('save', 'png', [...png])).rejects.toThrow('Invalid capture');
    expect(api.save).not.toHaveBeenCalled();
    api.save.mockResolvedValueOnce({ filePath: join(folder, 'image.jpg') });
    await expect(call('save', 'png', png)).rejects.toThrow('extension');
    api.save.mockResolvedValueOnce({ canceled: true });
    expect(await call('save', 'png', png)).toBe(false);
    expect(await readdir(folder)).toEqual([]);
  });
  it('appends the true extension without silently replacing an existing file', async () => {
    const filePath = join(folder, 'frame');
    api.save.mockResolvedValue({ filePath });
    expect(await call('save', 'png', png)).toBe(true);
    expect(new Uint8Array(await readFile(filePath + '.png'))).toEqual(png);
    await expect(call('save', 'png', png)).rejects.toMatchObject({ code: 'EEXIST' });
  });
  it('looks up attachment entries from the installed roster only', async () => {
    for (const key of ['constructor', 'toString', '../model.vmdl_c', 1, null])
      expect(await call('attachments', key)).toEqual([]);
    expect(api.attachments).not.toHaveBeenCalled();
    const pak = join('citadel', 'pak01_dir.vpk');
    api.attachments.mockResolvedValueOnce([{ name: 'sole_L' }]);
    expect(await call('attachments', 'Abrams')).toEqual([{ name: 'sole_L' }]);
    expect(api.attachments).toHaveBeenCalledWith(pak, pak, 'models/abrams.vmdl_c');
  });
});
