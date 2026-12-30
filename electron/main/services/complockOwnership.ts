import { existsSync, readFileSync, statSync } from 'fs';
import { basename, dirname, join } from 'path';
import { z } from 'zod';
import { peekModFolders } from './deadlock';

const officialSchema = z.object({
    app: z.number().int().min(1).max(6).optional(),
    pack: z.string().max(2048).optional(),
    revision: z.number().int().nonnegative().optional(),
    digest: z.string().optional(),
    files: z.record(z.string().regex(/^pak\d{2}_(dir|\d{3})\.vpk$/i), z.object({
        src: z.string().regex(/^[\w.-]+\.vpk$/i),
        sha256: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal('')).optional(), keep: z.boolean().optional(),
    })).optional(),
});

export function officialPath(root: string) {
    return join(peekModFolders(root).addonsPath, 'complock.json');
}

export function readOfficialInstall(root: string) {
    return readLedger(officialPath(root));
}

function readLedger(path: string) {
    if (!existsSync(path)) return;
    if (statSync(path).size > 1024 ** 2) return { valid: false as const };
    try {
        const bytes = readFileSync(path);
        const parsed = officialSchema.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
        return { valid: true as const, bytes, ...parsed };
    } catch { return { valid: false as const }; }
}

/** An installer's ledger reserves its files even if their contents change.
 * Only explicit, verified adoption may release that ownership. */
export function assertUserOwnedVpk(path: string) {
    const folder = dirname(path);
    if (basename(folder).toLowerCase() !== 'addons') return;
    const descriptor = join(folder, 'complock.json');
    if (!existsSync(descriptor)) return;
    const external = readLedger(descriptor);
    if (!external?.valid || !external.files || Object.keys(external.files).some(file =>
        file.toLowerCase() === basename(path).toLowerCase())) throw new Error('COMPLOCK_EXTERNAL');
}
