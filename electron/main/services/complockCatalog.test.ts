import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createComplockCatalog, verifyComplockCatalog } from './complockCatalog';
import { fixtureFeed, signedFixture } from './__fixtures__/complock';
import { resolveComplockComponent, resolveComplockPackCode } from './complockResolver';

let root: string;
let fixture: ReturnType<typeof signedFixture>;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'complock-catalog-'));
    fixture = signedFixture(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('CompLock signed catalog', () => {
    it('validates detached signatures, keeps primary-source measurements separate and preserves visual credits', async () => {
        const { client, signed, options, state } = fixture;
        const catalog = await client.load();
        expect(catalog.credits).toEqual(['HoppCX', 'jcStani', 'Contributor']);
        expect(catalog.components[0]).toMatchObject({
            id: 'hud', patchFragility: 'fragile',
            benchmark: { avgPct: 7.9, onePercentLowPct: 8.1, hardware: 'GPU', renderer: 'Vulkan', gameBuild: '6860',
                baseline: 'Stock HUD', methodologyUrl: 'https://deadlockconfig.com/docs/' },
            visuals: [{ src: 'https://deadlockconfig.com/docs/img/top.webp', alt: 'Top bar', w: 30, h: 12 }],
        });
        expect(catalog.components[2].benchmark.gameBuild).toBeNull();
        expect(catalog.components[0].variants[0].benchmark).toMatchObject({
            hardware: 'GPU', baseline: 'Stock HUD', avgPct: null, onePercentLowPct: null,
        });
        const { bytes, signature } = signed(state.feed.data);
        expect(() => verifyComplockCatalog(bytes, signature)).toThrow('COMPLOCK_BAD_SIGNATURE');
        expect(() => verifyComplockCatalog(Buffer.concat([bytes, Buffer.from(' ')]), signature, options.publicKey)).toThrow('COMPLOCK_BAD_SIGNATURE');
        expect(() => verifyComplockCatalog(bytes, 'fake', options.publicKey)).toThrow('COMPLOCK_BAD_SIGNATURE');
        expect(() => verifyComplockCatalog(Buffer.alloc(2 * 1024 ** 2 + 1), signature, options.publicKey)).toThrow('COMPLOCK_TOO_LARGE');
    });

    it('coalesces requests, respects TTL, revalidates with ETag and verifies cached bytes again when offline', async () => {
        const { client, state, options } = fixture;
        const [first, next] = await Promise.all([client.load(), client.load(true)]);
        expect(first).toEqual(next);
        await client.load(true);
        expect(state.requests).toHaveLength(2);
        state.now += 7 * 60 * 60_000;
        state.notModified = true;
        expect((await client.load()).checkedAt).toBe(state.now);
        expect(state.requests).toHaveLength(3);
        expect(state.requests.at(-1)?.etag).toBe('"fixture"');
        state.now += 7 * 60 * 60_000;
        state.offline = true;
        const offline = createComplockCatalog(options);
        expect((await offline.load()).offline).toBe(true);
        await offline.load();
        expect(state.requests).toHaveLength(4);
        const path = join(root, 'catalog.json');
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), bytes: 'AAAA' }));
        await expect(offline.load()).rejects.toThrow('COMPLOCK_BAD_SIGNATURE');
    });

    it('backs off on a cold offline start, then recovers without polling', async () => {
        fixture.state.offline = true;
        await expect(fixture.client.load()).rejects.toThrow('offline');
        await expect(fixture.client.load(true)).rejects.toThrow('COMPLOCK_OFFLINE');
        expect(fixture.state.requests).toHaveLength(1);
        fixture.state.offline = false;
        fixture.state.now += 5 * 60_000;
        expect((await fixture.client.load()).revision).toBe(1);
    });

    it('refuses older, equivocated or tampered deployments without destroying the verified fallback', async () => {
        const { state, client } = fixture;
        state.feed = fixtureFeed(10);
        await client.load();
        state.now += 8 * 60 * 60_000;
        state.feed = fixtureFeed(9);
        await expect(client.load()).rejects.toThrow('COMPLOCK_CATALOG_ROLLBACK');
        state.feed = fixtureFeed(10, 2);
        await expect(client.load()).rejects.toThrow('COMPLOCK_CATALOG_ROLLBACK');
        state.tamper = true;
        await expect(client.load()).rejects.toThrow('COMPLOCK_BAD_SIGNATURE');
        expect(client.cached()?.revision).toBe(10);
    });

    it.each(['../x', '/dl/pack/../../other.z', '//example.org/pak.z', '/dl/pack/%2e.z', 'https://example.invalid/a.z'])(
        'rejects a signed unsafe artifact reference %s', async url => {
            fixture.state.feed.data.files['hud.vpk'].parts[0].url = url;
            await expect(fixture.client.load()).rejects.toThrow();
        });

    it('rejects duplicate components, truncated compressed streams and modified artifacts', async () => {
        const { state, client } = fixture;
        state.feed.data.option.push(state.feed.data.option[0]);
        await expect(client.load()).rejects.toThrow('COMPLOCK_INVALID_CATALOG');
        state.feed = fixtureFeed();
        const catalog = await client.load();
        const cloth = resolveComplockComponent(catalog, { componentId: 'cloth' }).variant.artifact!;
        expect(await client.download(cloth)).toEqual(state.feed.vpks['nocloth_dir.vpk']);
        await expect(client.download({ ...cloth, sha256: '0'.repeat(64) })).rejects.toThrow('COMPLOCK_INVALID_ARTIFACT');
        state.feed.blobs.set(cloth.urls[1], Buffer.alloc(1));
        await expect(client.download(cloth)).rejects.toThrow('COMPLOCK_COMPRESSED_SIZE');
    });

    it('resolves exact variant URLs, optional config, FOV steps and rejects unknown options', async () => {
        const catalog = await fixture.client.load();
        const choices = resolveComplockPackCode(catalog, 'hud:hidden,cloth,ticklines,ragdolls,fov:2.35');
        const entries = choices.map(c => resolveComplockComponent(catalog, c));
        expect(entries[0].variant.artifact?.file).toBe('hud_hidden.vpk');
        expect(entries[1].source?.convars).toContainEqual(['r_aspectratio', '2.35']);
        expect(JSON.stringify(entries[1].source)).not.toMatch(/filesystem|searchpaths|untrusted|fps_max|cloth_update/i);
        expect(entries[2].source?.convars).toContainEqual(['cloth_update', 'false']);
        expect(entries[3].source?.convars).toContainEqual(['citadel_unit_status_breakpoint_line_small_amt', '1000000']);
        expect(entries[4].source?.convars).toContainEqual(['cl_disable_ragdolls', 'true']);
        expect(resolveComplockPackCode(catalog, 'fov:0')).toContainEqual(expect.objectContaining({ componentId: 'gameinfo', fov: '0' }));
        for (const code of ['hud:unknown', 'fov:2.37', 'cloth,cloth', 'unknown', '../x']) {
            expect(() => resolveComplockPackCode(catalog, code)).toThrow();
        }
    });
});
