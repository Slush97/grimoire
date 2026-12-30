import { generateKeyPairSync, sign } from 'crypto';
import { crc32, deflateRawSync } from 'zlib';
import { byteDigest, createComplockCatalog } from '../complockCatalog';
import { safetyPanoramaText, safetyResource, safetyVpk } from '../modSafetyFixtures';

export const original = '1'.repeat(64);
export const layout = 'panorama/layout/hud.xml';
export const sound = 'soundstacks/soundstacks_citadel_base_3d.vsndstck_c';
export const model = 'models/heroes/ivy/ivy.vmdl_c';
export const bars = 'panorama/styles/unit_status_v2.vcss_c';

export function vpk(files: Record<string, string>, imprint = false) {
    const payload = Object.entries(files).map(([path, text]) => {
        const bytes = path.endsWith('.vcss_c') ? safetyResource(safetyPanoramaText('.Health { /* ' + text + ' */ }')) : Buffer.from(text);
        return { path, bytes, crc: crc32(bytes) };
    });
    if (imprint) {
        const entry = 'AddonInfo\n{\n"originalSha256" "' + original + '"\n"originalSize" "42"\n"modinfoVersion" "1"\n}\n';
        payload.push({ path: 'addoninfo.txt', bytes: Buffer.from(entry), crc: crc32(entry) });
        payload.push({ path: 'modinfo.json', bytes: Buffer.from('{}'), crc: crc32('{}') });
    }
    return safetyVpk(payload, 2);
}

export function fixtureFeed(revision = 1, hudVersion = 1, compatibleClient?: string, hudScript?: string) {
    const vpks: Record<string, Buffer> = {
        'hud.vpk': vpk({ [layout]: '<root/><!--' + hudVersion + '-->' }, true),
        'hud_hidden.vpk': vpk({ [layout]: '<root/><!--hidden' + hudVersion + '-->',
            ...(hudScript && { 'panorama/scripts/hud.js': hudScript }) }, true),
        'soundcap.vpk': vpk({ [sound]: 'capped' }, true),
        'hpbars.vpk': vpk({ [bars]: 'bars' }, true),
        'nocloth_dir.vpk': vpk({ [model]: 'no cloth' }, true),
        'particles.vpk': vpk({ 'particles/ivy.vpcf_c': 'reduced' }),
        'particlepruning_stocktracers.vpk': vpk({ 'particles/ivy.vpcf_c': 'stock tracers' }),
        'lowdetailmap.vpk': vpk({ 'maps/street.vmap_c': 'low detail' }),
    };
    const blobs = new Map<string, Buffer>();
    const files = Object.fromEntries(Object.entries(vpks).map(([file, bytes], i) => {
        const compressed = deflateRawSync(bytes);
        const url = '/dl/pack/' + file + '.z';
        const split = file === 'nocloth_dir.vpk';
        if (split) {
            blobs.set(url + '.0.z', compressed.subarray(0, 3));
            blobs.set(url + '.1.z', compressed.subarray(3));
        } else blobs.set(url, compressed);
        return [file, { parts: [{ name: 'pak0' + (i + 1) + '_dir.vpk', size: bytes.length, csize: compressed.length,
            crc: crc32(bytes), sha256: byteDigest(bytes), url: split ? [url + '.0.z', url + '.1.z'] : url }] }];
    }));
    const data = {
        revision, game: '6860', contributors: ['Contributor'], files,
        gameinfo: 'GameInfo\n{\n FileSystem\n {\n SearchPaths\n {\n Game "untrusted"\n }\n }\n' +
            ' SceneSystem\n {\n CubemapFog "1"\n }\n ConVars\n {\n "r_ssao" "1"\n "cloth_update" "true"\n "fps_max" "400"\n }\n}',
        base: [
            { id: 'hud', title: 'HUD++', by: 'By HoppCX and jcStani', pak: 'hud.vpk', patchFragility: 'fragile',
                validatedClientVersion: compatibleClient, variants: { nodamage: 'hud_hidden.vpk' },
                choice: [{ id: 'cumulative', title: 'Cumulative', default: true, gameinfo: { citadel_damage_text_batching_window_individual: '2' } },
                    { id: 'hidden', title: 'Hidden', flag: 'nodamage', gameinfo: { citadel_damage_text_batching_window_individual: '2' } }],
                shot: [{ src: '/docs/img/top.webp', w: 30, h: 12, alt: 'Top bar' }],
                avg: '+7.9%', low: '+8.1%', benchmark: { hardware: 'GPU', renderer: 'Vulkan', gameBuild: '6860',
                    baseline: 'Stock HUD', methodologyUrl: 'https://deadlockconfig.com/docs/' } },
            { id: 'gameinfo', title: 'Engine', fov: { cvar: 'r_aspectratio', default: '2.15', from: 1.85, to: 2.6, by: 0.05 } },
        ],
        option: [
            { id: 'soundcap', title: 'Sound cap', pak: 'soundcap.vpk' },
            { id: 'hpbars', title: 'HP Bars', pak: 'hpbars.vpk' },
            { id: 'cloth', title: 'No Cloth', pak: 'nocloth_dir.vpk', gameinfo: { cloth_update: 'false' } },
            { id: 'ragdolls', title: 'Ragdolls off', gameinfo: { cl_disable_ragdolls: 'true' } },
            { id: 'ticklines', title: 'Health ticks', gameinfo: { citadel_unit_status_breakpoint_line_small_amt: '1000000' } },
            { id: 'particles', title: 'Particles', pak: 'particles.vpk', choice: [
                { id: 'default', title: 'Reduced', default: true },
                { id: 'stock', title: 'Stock tracers', pak: 'particlepruning_stocktracers.vpk' },
            ] },
            { id: 'lowdetailmap', title: 'Low Detail Map', pak: 'lowdetailmap.vpk' },
        ],
    };
    return { vpks, blobs, data };
}

export function signedFixture(cacheDir: string) {
    const keys = generateKeyPairSync('ed25519');
    const state = {
        feed: fixtureFeed(), now: 10_000, offline: false, notModified: false, tamper: false,
        requests: [] as { path: string; etag?: string | null }[],
    };
    function signed(value: unknown) {
        const bytes = Buffer.from(JSON.stringify(value));
        return { bytes, signature: sign(null, bytes, keys.privateKey).toString('base64') };
    }
    const loader: typeof fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        state.requests.push({ path, etag: new Headers(init?.headers).get('If-None-Match') });
        if (state.offline) throw new Error('offline');
        const { bytes, signature } = signed(state.feed.data);
        if (path.endsWith('.sig')) return new Response(signature);
        if (path.endsWith('.json')) {
            if (state.notModified) return new Response(null, { status: 304 });
            return new Response(state.tamper ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes, { headers: { etag: '"fixture"' } });
        }
        const blob = state.feed.blobs.get(path);
        if (!blob) throw new Error('Missing fixture: ' + path);
        return new Response(new Uint8Array(blob));
    };
    const options = { cacheDir, publicKey: keys.publicKey, loader, baseUrl: 'http://127.0.0.1:8080', now: () => state.now };
    return { state, signed, options, client: createComplockCatalog(options) };
}
