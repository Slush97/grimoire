import { createHash } from 'crypto';
import { lstatSync, readFileSync, readdirSync } from 'fs';
import { basename, dirname, join } from 'path';
import { z } from 'zod';
import { peekModFolders } from './deadlock';

const officialSchema = z.object({
    app: z.number().int().positive().optional(),
    pack: z.string().max(2048).optional(),
    revision: z.number().int().nonnegative().optional(),
    digest: z.string().optional(),
    files: z.record(z.unknown()).optional(),
});
const fileSchema = z.object({
    // Source paths are just publisher labels. Never resolve one on disk.
    src: z.string().max(4096).transform(value => basename(value.replaceAll('\\', '/')))
        .refine(name => /^[\w.-]+\.vpk$/i.test(name)),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal('')).optional(),
});

export function officialPath(root: string) {
    return join(peekModFolders(root).addonsPath, 'complock.json');
}

export function readOfficialInstall(root: string) {
    const path = officialPath(root);
    const ledger = readLedger(path);
    if (!ledger?.valid) return ledger;
    // A removed or disabled module is no longer an adoption candidate. Keep
    // its old name reserved so a new install cannot reanimate the ledger.
    const reserved = new Set(Object.keys(ledger.files));
    const present = new Set(readdirSync(dirname(path)).map(name => name.toLowerCase()));
    const files: Record<string, z.infer<typeof fileSchema>> = {};
    for (const [name, file] of Object.entries(ledger.files)) {
        if (!present.has(name)) continue;
        const parsed = fileSchema.safeParse(file);
        if (!parsed.success) return { valid: false as const, bytes: ledger.bytes, token: ledger.token };
        files[name] = parsed.data;
    }
    return { ...ledger, files, reserved, empty: !Object.keys(files).length };
}

function readLedger(path: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    const fingerprint = createHash('sha256').update(path).update('\0');
    const unreadable = () => ({ valid: false as const,
        token: fingerprint.update(JSON.stringify([stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])).digest('hex') });
    if (!stat.isFile() || stat.size > 1024 ** 2) return unreadable();
    let bytes: Buffer;
    try { bytes = readFileSync(path); } catch { return unreadable(); }
    const token = fingerprint.update(bytes).digest('hex');
    try {
        const parsed = officialSchema.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
        const files: Record<string, unknown> = {};
        for (const [name, file] of Object.entries(parsed.files ?? {})) {
            if (!/\.vpk$/i.test(name)) continue;
            const key = name.toLowerCase();
            if (!/^[^/\\:\0]+\.vpk$/i.test(key) || Object.hasOwn(files, key)) return { valid: false as const, bytes, token };
            files[key] = file;
        }
        return { valid: true as const, bytes, token, ...parsed, files };
    } catch { return { valid: false as const, bytes, token }; }
}

/** An installer's ledger reserves its files even if their contents change.
 * Only explicit adoption or archiving the ledger releases that ownership. */
export function assertUserOwnedVpk(path: string) {
    const folder = dirname(path);
    if (basename(folder).toLowerCase() !== 'addons') return;
    const external = readLedger(join(folder, 'complock.json'));
    if (external && (!external.valid || Object.hasOwn(external.files, basename(path).toLowerCase()))) throw new Error('COMPLOCK_EXTERNAL');
}
