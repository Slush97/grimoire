import AdmZip from 'adm-zip';
import { readFileSync, statSync } from 'fs';
import { basename, extname } from 'path';
import { crc32, inflateRawSync } from 'zlib';
import type { CompLockSelection } from '../../../src/types/complock';
import { byteDigest, COMPLOCK_ORIGIN, MAX_ARTIFACT, validateArtifact, type VerifiedCatalog } from './complockCatalog';
import { findPublishedVariant, resolveComplockComponent, resolveComplockPackCode } from './complockResolver';
import { parseConfig } from './performancePresetGen';

const MAX_TEXT = 1024 ** 2;
const MAX_PACK = MAX_ARTIFACT * 2;

export interface CompLockPack {
    selections: CompLockSelection[];
    artifacts: Map<string, Buffer>;
    builderLink?: string;
}

export function packLink(text: string): string | undefined {
    const match = text.match(/https:\/\/deadlockconfig\.com\/\?pack=[^\s#]*(?:#build)?/i);
    if (!match) return;
    const url = new URL(match[0]);
    if (url.origin !== COMPLOCK_ORIGIN || url.searchParams.size !== 1 ||
        !/^[a-z0-9_.,:-]{1,2048}$/i.test(url.searchParams.get('pack') ?? '')) {
        throw new Error('COMPLOCK_INVALID_LINK');
    }
    return url.href;
}

function selectedFromText(catalog: VerifiedCatalog, mods: string, gi: string | undefined): CompLockSelection[] {
    const link = packLink(mods);
    const chosen = new Map<string, CompLockSelection>();
    for (const match of mods.matchAll(/\(([\w.-]+\.vpk)\)\s*$/gim)) {
        const file = match[1].toLowerCase();
        const component = catalog.components.find(c => c.variants.some(v => v.artifact?.file.toLowerCase() === file));
        if (!component) throw new Error('COMPLOCK_UNKNOWN_ARTIFACT');
        if (chosen.has(component.id)) throw new Error('COMPLOCK_PACK_MISMATCH');
        chosen.set(component.id, { componentId: component.id,
            variantId: component.variants.find(v => v.artifact?.file.toLowerCase() === file)!.id });
    }
    if (link) {
        const selections = resolveComplockPackCode(catalog, new URL(link).searchParams.get('pack')!);
        for (const declared of chosen.values()) {
            const selection = selections.find(s => s.componentId === declared.componentId);
            if (!selection || resolveComplockComponent(catalog, selection).variant.artifact?.sha256 !==
                resolveComplockComponent(catalog, declared).variant.artifact?.sha256) throw new Error('COMPLOCK_PACK_MISMATCH');
        }
        return selections;
    }
    const values = new Map<string, string>();
    if (gi) {
        for (const { path, key, value } of parseConfig(gi).entries.values()) {
            if (path.length === 1 && path[0] === 'ConVars') values.set(key, value);
        }
    }
    for (const match of mods.matchAll(/^[ \t]*"(\w+)"\s+"([^"\r\n]+)"[ \t]*\r?$/gm)) values.set(match[1], match[2]);
    for (const c of catalog.components) {
        if (c.id === 'gameinfo' && (gi || /^gameinfo\.gi:/mi.test(mods))) {
            chosen.set(c.id, { componentId: c.id, fov: values.get('r_aspectratio') });
        } else if (!c.base && !chosen.has(c.id)) {
            const v = c.variants.find(v => !v.artifact && Object.keys(v.convars).length &&
                Object.entries(v.convars).every(([key, value]) => values.get(key) === value));
            if (v) chosen.set(c.id, { componentId: c.id, variantId: v.id });
        }
    }
    return [...chosen.values()];
}

/** Read entries as data, never extract using a path supplied by the zip.
 * The local template and mods.txt describe choices only. Actual operations,
 * URLs and acceptable VPK hashes come from the verified catalog. */
export function readComplockPack(path: string, catalog: VerifiedCatalog): CompLockPack {
    const archive = extname(path).toLowerCase() === '.zip';
    if (!archive && basename(path).toLowerCase() !== 'mods.txt') throw new Error('COMPLOCK_PACK_TYPE');
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > (archive ? MAX_PACK : MAX_TEXT)) throw new Error('COMPLOCK_TOO_LARGE');
    const artifacts = new Map<string, Buffer>();
    let mods = archive ? '' : readFileSync(path, 'utf8');
    let gi: string | undefined;
    if (archive) {
        const zip = new AdmZip(path);
        const entries = zip.getEntries();
        if (entries.length > 256) throw new Error('COMPLOCK_TOO_LARGE');
        const seen = new Set<string>();
        let total = 0;
        for (const entry of entries) {
            const name = entry.entryName.replace(/\\/g, '/');
            if (name.length > 512 || name.startsWith('/') || /[:\0]/.test(name) || name.split('/').some(s => s === '..' || s === '.') ||
                entry.header.encrypted || ((entry.attr >>> 16) & 0o170000) === 0o120000) throw new Error('COMPLOCK_UNSAFE_PACK');
            if (entry.isDirectory) continue;
            const leaf = basename(name).toLowerCase();
            const vpk = leaf.endsWith('.vpk');
            if (!vpk && leaf !== 'gameinfo.gi' && leaf !== 'mods.txt') continue;
            const { size, method, crc } = entry.header;
            if (seen.has(leaf) || (method !== 0 && method !== 8)) throw new Error('COMPLOCK_INVALID_PACK');
            seen.add(leaf);
            total += size;
            if (size <= 0 || size > (vpk ? MAX_ARTIFACT : MAX_TEXT) || total > MAX_PACK) throw new Error('COMPLOCK_TOO_LARGE');
            const compressed = entry.getCompressedData();
            const bytes = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: size });
            if (bytes.length !== size || crc32(bytes) !== crc) throw new Error('COMPLOCK_INVALID_PACK');
            if (leaf === 'gameinfo.gi') gi = bytes.toString('utf8');
            else if (leaf === 'mods.txt') mods = bytes.toString('utf8');
            else {
                const digest = byteDigest(bytes);
                const match = findPublishedVariant(catalog, digest);
                if (!match || artifacts.has(digest)) throw new Error('COMPLOCK_UNKNOWN_ARTIFACT');
                validateArtifact(bytes, match.variant.artifact!);
                artifacts.set(digest, bytes);
            }
        }
    }
    const builderLink = packLink(mods);
    const selections = selectedFromText(catalog, mods, gi);
    const referenced = new Set<string>();
    for (const selection of selections) {
        const artifact = resolveComplockComponent(catalog, selection).variant.artifact;
        if (!artifact) continue;
        if (archive && !artifacts.has(artifact.sha256)) throw new Error('COMPLOCK_PACK_MISMATCH');
        referenced.add(artifact.sha256);
    }
    for (const [digest] of artifacts) {
        if (referenced.has(digest)) continue;
        const match = findPublishedVariant(catalog, digest)!;
        if (builderLink || selections.some(s => s.componentId === match.component.id)) throw new Error('COMPLOCK_PACK_MISMATCH');
        selections.push(match.selection);
    }
    if (!selections.length || (!mods.trim() && !artifacts.size)) throw new Error('COMPLOCK_EMPTY_PACK');
    return { selections, artifacts, builderLink };
}
