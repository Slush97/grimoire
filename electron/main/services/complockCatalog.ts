import { createHash, createPublicKey, randomUUID, verify, type KeyObject } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { crc32, inflateRaw } from 'zlib';
import { z } from 'zod';
import type {
    CompLockArtifact, CompLockBenchmark, CompLockCatalog, CompLockComponent, CompLockVariant,
} from '../../../src/types/complock';
import { complockRateLimiter } from './rateLimiter';
import { validPerformanceValue } from './performancePolicy';

export const COMPLOCK_ORIGIN = 'https://deadlockconfig.com';
const FEED = '/docs/pack/pack-data.json';
const MAX_FEED = 2 * 1024 ** 2;
export const MAX_ARTIFACT = 256 * 1024 ** 2;
const TTL = 6 * 60 * 60_000;
const MIN_INTERVAL = 5 * 60_000;
// jcStanii/Complock-App @ 7e02cbc, assets/manifest-public-key.txt.
// Pin the public key in the app, never download it alongside a candidate.
const KEY = createPublicKey({ format: 'jwk', key: {
    kty: 'OKP', crv: 'Ed25519', x: Buffer.from('H39tHmpMMh5GnB4Kg0EgEs2BAKlSdC2yOrdskMBzTsU=', 'base64').toString('base64url'),
} });
const BASELINE = { revision: 325000001, digest: '8d10169695835db1b6bd2a76ab6a0c55e19c1338f5ef5207d5830235329ce769' };

export function byteDigest(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

const id = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/i).refine(s => !['constructor', 'prototype'].includes(s));
const filename = z.string().regex(/^[\w-][\w.-]{0,120}\.vpk$/i).refine(s => !s.includes('..'));
const text = z.string().max(4096).transform(value => value.replace(/\u2014/g, '-'));
const size = z.number().int().positive().max(MAX_ARTIFACT);
const path = z.string().max(1024).refine(s => /^\/(?!\/)/.test(s) && !/[\\%\s]/.test(s) &&
    !s.includes('..') && !Array.from(s).some(c => c.charCodeAt(0) < 32));
const artifactPath = path.refine(s => /^\/dl\/pack\/[\w.-]+\.z$/.test(s));
const media = path.transform(s => COMPLOCK_ORIGIN + s);
const credits = z.array(text).max(100).optional();
const details = z.object({
    avgPct: z.number().finite().nullish(), onePercentLowPct: z.number().finite().nullish(),
    hardware: text.nullish(), renderer: text.nullish(), gameBuild: text.nullish(), baseline: text.nullish(),
    methodologyUrl: z.string().url().max(1024).refine(s => new URL(s).protocol === 'https:').nullish(),
});
const clip = z.object({ webm: media.optional(), mp4: media.optional(), poster: media.optional() });
const visual = z.object({
    area: id.optional(), title: text.optional(), alt: text.optional(), caption: text.optional(),
    src: media.optional(), w: size.optional(), h: size.optional(), clip: clip.optional(),
});
const convars = z.record(z.string().regex(/^[a-z_][\w.]{0,127}$/i).refine(s => !['__proto__', 'constructor', 'prototype'].includes(s)),
    z.string().max(128).refine(validPerformanceValue));
const choice = z.object({
    id, title: text, text: text.optional(), flag: id.optional(), default: z.boolean().optional(),
    avg: text.optional(), low: text.optional(), vs: text.optional(), benchmark: details.optional(),
    pak: filename.optional(), gameinfo: convars.optional(), gameinfo_off: convars.optional(),
    clip: clip.optional(), shot: z.array(visual).max(64).optional(), pic: z.array(visual).max(64).optional(),
});
const item = choice.extend({
    by: text.optional(), credits, contributors: credits, group: id.optional(), on: z.boolean().optional(),
    choice_label: text.optional(), choice: z.array(choice).min(1).max(64).optional(),
    variants: z.record(id, filename).optional(), link: media.optional(), points: z.array(text).max(100).optional(),
    before: media.optional(), after: media.optional(), alt: text.optional(), diagram: id.optional(),
    warn: text.optional(), how: text.optional(), link_text: text.optional(), toggles: id.optional(), toggles_label: text.optional(),
    updated: z.object({ date: text, text, long: text, new: z.boolean(), href: media }).optional(),
    fov: z.object({
        cvar: z.literal('r_aspectratio'), default: z.string().regex(/^\d+(\.\d+)?$/),
        from: z.number().positive(), to: z.number().positive(), by: z.number().positive(),
        src: media.optional(), src_at: z.number().finite().optional(), alt: text.optional(),
    }).optional(),
    patchFragility: z.enum(['resilient', 'moderate', 'fragile']).optional(),
    unsupportedWith: z.array(text).max(50).optional(),
    validatedBuildId: z.string().regex(/^\d+$/).optional(), validatedClientVersion: id.optional(),
    // Don't silently interpret a future multi-VPK component as its first VPK.
    paks: z.array(filename).max(0).optional(),
});
const schema = z.object({
    game: id, revision: z.number().int().safe().positive(), app_min: z.number().int().max(4).optional(),
    credits, contributors: credits, benchmark: details.optional(),
    base: z.array(item).min(1).max(64), option: z.array(item).max(128).default([]),
    group: z.array(z.object({ id, title: text, text: text.optional() })).max(64).default([]),
    gameinfo: z.string().max(1024 ** 2).optional(),
    files: z.record(filename, z.object({
        parts: z.array(z.object({
            name: z.string().regex(/^pak\d{2}_dir\.vpk$/), size, csize: size, crc: z.number().int().min(0).max(0xffffffff),
            sha256: z.string().regex(/^[a-f0-9]{64}$/i),
            url: z.union([artifactPath, z.array(artifactPath).min(1).max(16)]),
        })).length(1),
    })),
});

type Feed = z.infer<typeof schema>;
type Option = z.infer<typeof choice>;
export interface VerifiedCatalog extends CompLockCatalog {
    /** The template never leaves main. It is only input to the guarded diff. */
    engineTemplate?: string;
}

function pct(value?: string): number | null {
    const number = value?.replace(/^±0/, '0').replace('−', '-').match(/^([+-]?\d+(?:\.\d+)?)%$/);
    return number ? Number(number[1]) : null;
}

function benchmark(feed: Feed, option: Option, parent?: Option): CompLockBenchmark {
    const b = { ...feed.benchmark, ...parent?.benchmark, ...option.benchmark };
    return {
        avgPct: option.benchmark?.avgPct ?? pct(option.avg),
        onePercentLowPct: option.benchmark?.onePercentLowPct ?? pct(option.low),
        hardware: b.hardware ?? null, renderer: b.renderer ?? null, gameBuild: b.gameBuild ?? null,
        baseline: option.benchmark?.baseline ?? option.vs ?? b.baseline ?? parent?.vs ?? null,
        methodologyUrl: b.methodologyUrl ?? null,
    };
}

function visuals(option: Option) {
    return [...(option.shot ?? []), ...(option.pic ?? []), ...(option.clip ? [{ clip: option.clip }] : [])];
}

function component(feed: Feed, entry: z.infer<typeof item>, base: boolean): CompLockComponent {
    const choices = entry.choice ?? [{ id: 'default', title: entry.title }];
    const variants = choices.map((variant): CompLockVariant => {
        const file = variant.pak ?? (variant.flag && entry.variants?.[variant.flag]) ?? entry.pak;
        const part = file ? feed.files[file]?.parts[0] : undefined;
        if (file && !part) throw new Error('COMPLOCK_ARTIFACT_MISSING');
        const values = { ...entry.gameinfo, ...variant.gameinfo };
        for (const key of Object.keys({ ...entry.gameinfo_off, ...variant.gameinfo_off })) {
            if (!variant.gameinfo?.[key]) delete values[key];
        }
        return {
            id: variant.id, title: variant.title, description: variant.text, convars: values,
            benchmark: benchmark(feed, variant, entry), visuals: visuals(variant),
            artifact: part && file ? {
                file, sha256: part.sha256.toLowerCase(), size: part.size, crc32: part.crc,
                compressedSize: part.csize, urls: Array.isArray(part.url) ? part.url : [part.url],
            } : undefined,
        };
    });
    if (new Set(choices.map(c => c.id)).size !== choices.length || choices.filter(c => c.default).length > 1 ||
        Object.values(entry.variants ?? {}).some(f => !feed.files[f])) throw new Error('COMPLOCK_INVALID_VARIANTS');
    const fov = entry.fov;
    if (fov && (fov.from > fov.to || Number(fov.default) < fov.from || Number(fov.default) > fov.to)) {
        throw new Error('COMPLOCK_INVALID_FOV');
    }
    return {
        id: entry.id, title: entry.title, by: entry.by, group: entry.group, base, defaultEnabled: base || !!entry.on,
        credits: [...new Set([...(entry.credits ?? []), ...(entry.contributors ?? []),
            ...(entry.by?.replace(/^By /i, '').split(/ and |, /) ?? [])])],
        variants, defaultVariant: (choices.find(c => c.default) ?? choices[0]).id,
        choiceLabel: entry.choice_label, description: entry.text, details: entry.how, points: entry.points, warning: entry.warn,
        patchFragility: entry.patchFragility ?? (entry.id === 'hud' ? 'fragile' : entry.id === 'gameinfo' ? 'resilient' : 'moderate'),
        benchmark: benchmark(feed, entry), visuals: [...visuals(entry), ...(fov?.src ? [{ src: fov.src, alt: fov.alt }] : [])],
        before: entry.before, after: entry.after, alt: entry.alt, diagram: entry.diagram, builderUrl: entry.link,
        builderLabel: entry.link_text, updated: entry.updated, toggles: entry.toggles, togglesLabel: entry.toggles_label,
        fov: fov && { cvar: fov.cvar, default: fov.default, from: fov.from, to: fov.to, by: fov.by, previewAt: fov.src_at },
        unsupportedWith: entry.unsupportedWith ?? [],
        validatedBuildId: entry.validatedBuildId, validatedClientVersion: entry.validatedClientVersion,
    };
}

export function verifyComplockCatalog(bytes: Buffer, signature: string, publicKey = KEY): VerifiedCatalog {
    if (bytes.length > MAX_FEED || signature.length > 256) throw new Error('COMPLOCK_TOO_LARGE');
    const encoded = signature.trim();
    if (publicKey.asymmetricKeyType !== 'ed25519' || !/^[A-Za-z0-9+/]{86}==$/.test(encoded) ||
        !verify(null, bytes, publicKey, Buffer.from(encoded, 'base64'))) throw new Error('COMPLOCK_BAD_SIGNATURE');
    const feed = schema.parse(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)));
    const components = [...feed.base.map(o => component(feed, o, true)), ...feed.option.map(o => component(feed, o, false))];
    if (new Set(components.map(c => c.id)).size !== components.length ||
        components.some(c => c.id === 'gameinfo') && !feed.gameinfo?.match(/\bConVars\b/i)) {
        throw new Error('COMPLOCK_INVALID_CATALOG');
    }
    const digest = byteDigest(bytes);
    if (publicKey === KEY) checkRevision({ revision: feed.revision, digest }, BASELINE);
    return {
        revision: feed.revision, digest, game: feed.game, groups: feed.group, components,
        credits: [...new Set(['HoppCX', 'jcStani', ...(feed.credits ?? []), ...(feed.contributors ?? []), ...components.flatMap(c => c.credits)])],
        engineTemplate: feed.gameinfo, offline: false, checkedAt: 0,
    };
}

export function checkRevision(next: Pick<CompLockCatalog, 'revision' | 'digest'>,
    previous: Pick<CompLockCatalog, 'revision' | 'digest'>) {
    if (next.revision < previous.revision || (next.revision === previous.revision && next.digest !== previous.digest)) {
        throw new Error('COMPLOCK_CATALOG_ROLLBACK');
    }
}

async function bounded(response: Response, max: number) {
    if (!response.body || Number(response.headers.get('content-length')) > max) {
        await response.body?.cancel();
        throw new Error('COMPLOCK_TOO_LARGE');
    }
    const reader = response.body.getReader();
    const parts: Buffer[] = [];
    let size = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
            await reader.cancel();
            throw new Error('COMPLOCK_TOO_LARGE');
        }
        parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(parts, size);
}

const cacheSchema = z.object({
    bytes: z.string(), signature: z.string().max(256), etag: z.string().max(512).nullable(),
    checkedAt: z.number().finite(),
});
type Cache = z.infer<typeof cacheSchema>;
export interface CatalogOptions {
    cacheDir: string;
    now?: () => number;
    publicKey?: KeyObject;
    baseUrl?: string;
    loader?: typeof fetch;
}

export function atomicJson(path: string, value: unknown) {
    mkdirSync(dirname(path), { recursive: true });
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
        writeFileSync(temp, JSON.stringify(value), { flag: 'wx', flush: true, mode: 0o600 });
        renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
}

/** Only main can inject a fixture origin, clock, key or transport. No timer.
 * A 304 extends the lifetime of a signature that was verified again on read. */
export function createComplockCatalog(options: CatalogOptions) {
    const now = options.now ?? Date.now;
    const path = join(options.cacheDir, 'catalog.json');
    const origin = new URL(options.baseUrl ?? COMPLOCK_ORIGIN);
    if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname))) {
        throw new Error('COMPLOCK_ORIGIN');
    }
    let inFlight: Promise<VerifiedCatalog> | undefined;
    let lastFailure = -Infinity;
    const read = () => {
        if (!existsSync(path)) return;
        if (statSync(path).size > 2 * MAX_FEED) throw new Error('COMPLOCK_TOO_LARGE');
        const cache = cacheSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
        const catalog = verifyComplockCatalog(Buffer.from(cache.bytes, 'base64'), cache.signature, options.publicKey);
        return { cache, catalog: { ...catalog, checkedAt: cache.checkedAt } };
    };
    const request = async (url: string, etag?: string | null) => {
        if (!options.loader) await complockRateLimiter.acquire();
        return (options.loader ?? fetch)(origin.origin + url, {
            headers: etag ? { 'If-None-Match': etag } : {}, redirect: 'error', credentials: 'omit',
            signal: AbortSignal.timeout(url.startsWith(FEED) ? 20_000 : 120_000),
        });
    };
    async function refresh(force: boolean) {
        const previous = read();
        const age = now() - (previous?.cache.checkedAt ?? 0);
        if (previous && age >= 0 && age < (force ? MIN_INTERVAL : TTL)) return previous.catalog;
        if (now() - lastFailure < MIN_INTERVAL) {
            if (!previous) throw new Error('COMPLOCK_OFFLINE');
            return { ...previous.catalog, offline: true };
        }
        let next: Cache;
        try {
            const response = await request(FEED, previous?.cache.etag);
            if (response.status === 304 && previous) {
                next = { ...previous.cache, checkedAt: now() };
            } else {
                if (!response.ok) throw new Error('COMPLOCK_OFFLINE');
                const bytes = await bounded(response, MAX_FEED);
                const sig = await request(FEED + '.sig');
                if (!sig.ok) throw new Error('COMPLOCK_OFFLINE');
                next = cacheSchema.parse({
                    bytes: bytes.toString('base64'), signature: (await bounded(sig, 256)).toString('utf8'),
                    etag: response.headers.get('etag'), checkedAt: now(),
                });
            }
        } catch (error) {
            if (error instanceof Error && error.message === 'COMPLOCK_TOO_LARGE') throw error;
            lastFailure = now();
            if (!previous) throw error;
            return { ...previous.catalog, offline: true };
        }
        const catalog = verifyComplockCatalog(Buffer.from(next.bytes, 'base64'), next.signature, options.publicKey);
        if (previous) checkRevision(catalog, previous.catalog);
        atomicJson(path, next);
        return { ...catalog, checkedAt: next.checkedAt };
    }
    async function download(artifact: CompLockArtifact) {
        const parts: Buffer[] = [];
        let remaining = artifact.compressedSize;
        for (const url of artifact.urls) {
            const response = await request(artifactPath.parse(url));
            if (!response.ok) throw new Error('COMPLOCK_DOWNLOAD_FAILED');
            const bytes = await bounded(response, remaining);
            remaining -= bytes.length;
            parts.push(bytes);
        }
        if (remaining !== 0) throw new Error('COMPLOCK_COMPRESSED_SIZE');
        const bytes = await new Promise<Buffer>((resolve, reject) => {
            inflateRaw(Buffer.concat(parts), { maxOutputLength: artifact.size }, (error, result) =>
                error ? reject(error) : resolve(result));
        });
        validateArtifact(bytes, artifact);
        return bytes;
    }
    return {
        cached: () => read()?.catalog,
        load: (force = false) => inFlight ??= refresh(force).finally(() => { inFlight = undefined; }),
        download,
    };
}
export type CompLockCatalogClient = ReturnType<typeof createComplockCatalog>;

export function validateArtifact(bytes: Buffer, artifact: CompLockArtifact) {
    if (bytes.length !== artifact.size || bytes.length < 12 || bytes.readUInt32LE(0) !== 0x55aa1234 ||
        crc32(bytes) !== artifact.crc32 || byteDigest(bytes) !== artifact.sha256) throw new Error('COMPLOCK_INVALID_ARTIFACT');
}
