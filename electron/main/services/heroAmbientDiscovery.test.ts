import { describe, expect, it, vi } from 'vitest';
import type { KVObject } from '../../../src/lib/particles/kv';
import { discoverAmbientEffects } from './heroAmbientDiscovery';
import type { PackageStack } from './heroParticleSources';

function stack(entries: Record<string, KVObject>): PackageStack {
    return {
        decode: async (entry: string) => entries[entry] ?? null,
        read: () => null,
        decodeLoose: async () => ({}),
    } as unknown as PackageStack;
}

describe('nested animation particle events', () => {
    const root = 'animgraphs/hero.vnmgraph+dynamo.vnmgraph_c';
    const child = 'animgraphs/reload.vnmgraph+dynamo.vnmgraph_c';
    const a = 'models/heroes_wip/dynamo/clips/reload_idle.vnmclip_c';
    const b = 'models/heroes_wip/other/clips/reload_idle.vnmclip_c';
    const cfg = {
        _class: 'CNmParticleEvent', m_type: 'Create_CFG', m_config: 'preview', m_attachmentType0: 'PATTACH_INVALID',
        m_hParticleSystem: 'particles/abilities/dynamo/dynamo_anim_reload_steam.vpcf',
        m_flStartTime: { m_flValue: 0.125 }, m_flDuration: { m_flValue: 0.5 }, m_relevance: 'ClientOnly', m_target: 'Self',
        m_bStopImmediately: true, m_bDetachFromOwner: true, m_bPlayEndCap: true,
    };
    const direct = {
        ...cfg, m_type: 'Create', m_attachmentType0: 'PATTACH_POINT_FOLLOW', m_attachmentPoint0: 'attach_book_dash_fx',
        m_attachmentType1: 'PATTACH_POINT', m_attachmentPoint1: 'chamber_fx', m_flDuration: { m_flValue: 0 }, m_relevance: 'ServerOnly',
    };
    function graph(entries: Record<string, KVObject>, identifier = '') {
        return stack({
            'scripts/heroes.vdata_c': { hero_dynamo: { m_strModelName: 'models/dynamo.vmdl' } },
            'models/dynamo.vmdl_c': { m_animGraph2Refs: [{ m_sIdentifier: identifier, m_hGraph: root }] },
            [root]: { m_resources: [child.slice(0, -2), child, '../unsafe.vnmgraph'] },
            [child]: { m_resources: [root, a, b, a, 'models/unrelated.vnmclip'] },
            ...entries,
        });
    }

    it('handles cyclic graphs, source paths with duplicate stems, repeated rows, and mixed event order', async () => {
        const source = graph({
            [a]: { m_events: [
                { _class: 'CNmTaggedSoundEvent' },
                { _class: 'CNmLegacyEvent', m_animEventClassName: 'AE_CL_CREATE_PARTICLE_EFFECT', m_KV: { name: 'particles/a.vpcf' } },
                cfg, cfg,
            ] },
            [b]: { m_events: [direct] },
        });
        const decode = vi.spyOn(source, 'decode');
        const result = await discoverAmbientEffects(source, 'Dynamo', { clips: ['RELOAD_IDLE'] });
        expect(decode.mock.calls.map(([path]) => path)).toEqual(['scripts/heroes.vdata_c', 'models/dynamo.vmdl_c', root, child, a, b]);
        expect(result.effects.map(e => e.particleEvent?.ordinal)).toEqual([undefined, 2, 3, 0]);
        expect(result.effects[1]).toMatchObject({
            attachment: null, attachmentCp1: null, configuration: 'preview',
            particleEvent: { path: a, graphPath: child, duration: 0.5, relevance: 'ClientOnly', target: 'Self', type: 'Create_CFG',
                stopImmediately: true, detachFromOwner: true, playEndCap: true },
            clip: { name: 'reload_idle', start: 0.125, stops: [{ time: 0.625, immediately: true, endCap: true }], stopOnClipChange: false },
        });
        expect(result.effects[3]).toMatchObject({
            configuration: null, attachment: { type: 'point_follow', point: 'attach_book_dash_fx' },
            attachmentCp1: { type: 'point', point: 'chamber_fx' },
            particleEvent: { path: b, graphPath: child, type: 'Create', relevance: 'ServerOnly' }, clip: { stops: [] },
        });
    });

    it('decodes an exact path without loading any graph or same-named embedded clip', async () => {
        const source = graph({ [b]: { m_events: [direct] } }, 'UI');
        const decode = vi.spyOn(source, 'decode');
        const result = await discoverAmbientEffects(source, 'Dynamo', { clips: [b] });
        expect(decode.mock.calls.map(([path]) => path)).toEqual(['scripts/heroes.vdata_c', 'models/dynamo.vmdl_c', b]);
        expect(result.effects[0].particleEvent?.path).toBe(b);
    });

    it('walks UI variations by default and opts into inactive gameplay branches for inspection', async () => {
        const entries = { [child]: { m_dataSet: { m_resources: [a] } }, [a]: { m_events: [cfg] } };
        expect((await discoverAmbientEffects(graph(entries), 'Dynamo')).effects).toEqual([]);
        expect((await discoverAmbientEffects(graph(entries, 'UI'), 'Dynamo')).effects).toHaveLength(1);
        expect((await discoverAmbientEffects(graph(entries), 'Dynamo', { allAnimationClips: true })).effects).toHaveLength(1);
    });

    it('bounds long chains, broad graphs and the number of inspected clips', async () => {
        const chain: Record<string, KVObject> = { [root]: { m_resources: ['g0.vnmgraph'] } };
        for (let i = 0; i < 25; i++) chain[`g${i}.vnmgraph_c`] = { m_resources: [`g${i + 1}.vnmgraph`] };
        expect((await discoverAmbientEffects(graph(chain, 'UI'), 'Dynamo')).notes.join()).toContain('depth');
        const resources = Array.from({ length: 160 }, (_, i) => `g${i}.vnmgraph`);
        const broad = graph({ [root]: { m_resources: resources } }, 'UI');
        const decode = vi.spyOn(broad, 'decode');
        expect((await discoverAmbientEffects(broad, 'Dynamo')).notes.join()).toContain('graphs');
        expect(decode.mock.calls.filter(([path]) => path.endsWith('.vnmgraph_c'))).toHaveLength(128);
        const many = graph({ [root]: { m_resources: resources.map((_, i) => `c${i}.vnmclip`) } }, 'UI');
        expect((await discoverAmbientEffects(many, 'Dynamo')).notes.join()).toContain('48 of 160');
    });

    it('reserves room for a requested clip even after a long UI resource list', async () => {
        const ui = Array.from({ length: 50 }, (_, i) => `ui${i}.vnmclip`);
        const source = graph({ [root]: { m_resources: [...ui, child] }, [a]: { m_events: [cfg] } }, 'UI');
        const result = await discoverAmbientEffects(source, 'Dynamo', { clips: ['reload_idle'] });
        expect(result.effects.map(effect => effect.particleEvent?.path)).toEqual([a]);
    });
});

const keyValues = `<!-- kv3 encoding:text:version{e21c7f3c-8a33-41c5-9977-a76d3a32aa0d} format:vmdlkeys4:version{9f5c1002-f19f-470c-bd42-c3c26c063d33} -->
{
	CCitadelHeroModelGameData_t = { m_hAmbientParticle = resource_name:"" }
	particle_cfg_list = [ { name = resource:"particles/abilities/abrams/abrams_ambient_book.vpcf" config = "preview" } ]
	particles_list = [ { name = resource:"particles/x/glow.vpcf" attachment_type = "point_follow" attachment_point = "hand_R" attachment_offset = [ 1.0, 2.0, 3.0 ] } ]
}`;

describe('discoverAmbientEffects', () => {
    it('keeps actor gameplay ambients out of showcase while retaining model effects', async () => {
        const entries = {
            'scripts/heroes.vdata_c': { hero_inferno: { m_strModelName: 'models/inferno.vmdl', m_hAmbientParticle: 'particles/abilities/inferno/inferno_hand_ambient.vpcf' } },
            'models/inferno.vmdl_c': { m_modelInfo: { m_keyValueText: keyValues } },
        };
        const showcase = await discoverAmbientEffects(stack(entries), 'Infernus');
        expect(showcase.effects.map((effect) => effect.source)).toEqual(['model-particle-cfg', 'model-particles-list']);
        expect(showcase.notes.some((note) => note.includes('match ambient'))).toBe(true);
        const match = await discoverAmbientEffects(stack(entries), 'Infernus', { context: 'match' });
        expect(match.effects.find((effect) => effect.source === 'hero-ambient')?.system).toBe('particles/abilities/inferno/inferno_hand_ambient.vpcf');
    });
    it('reads model keyvalues, hero vdata, the passive weapon particle and clip events', async () => {
        const result = await discoverAmbientEffects(stack({
            'scripts/heroes.vdata_c': {
                hero_atlas: {
                    m_strModelName: 'models/heroes_wip/abrams/abrams.vmdl',
                    m_hAmbientParticle: 'particles/x/hero_ambient.vpcf',
                    m_mapBoundAbilities: { ESlot_Weapon_Primary: 'weapon_atlas' },
                },
            },
            'scripts/abilities.vdata_c': { weapon_atlas: { m_PassiveWeaponParticle: 'particles/x/weapon.vpcf', m_strPassiveWeaponAttachmentSource: 'attach_fx' } },
            'models/heroes_wip/abrams/abrams.vmdl_c': {
                m_modelInfo: { m_keyValueText: keyValues },
                m_animGraph2Refs: [{ m_sIdentifier: 'ui', m_hGraph: 'animgraphs/hero_ui.vnmgraph' }],
            },
            'animgraphs/hero_ui.vnmgraph_c': { m_resources: ['models/abrams/clips/ui_hero_select.vnmclip'] },
            'models/abrams/clips/ui_hero_select.vnmclip_c': {
                m_events: [
                    { m_animEventClassName: 'AE_CL_CREATE_PARTICLE_EFFECT', m_flStartTime: { m_flValue: 0.25 },
                        m_KV: { name: 'particles/x/event.vpcf', attachment_type: 'point_follow', attachment_point: 'head', stop_on_seq_change: true } },
                    { m_animEventClassName: 'AE_CL_STOP_PARTICLE_EFFECT', m_flStartTime: { m_flValue: 0.75 }, m_KV: { name: 'particles/x/event.vpcf', stop_instantly: true } },
                    { m_animEventClassName: 'AE_CL_PLAYSOUND', m_flStartTime: { m_flValue: 0.1 }, m_KV: { name: 'x' } },
                ],
            },
        }), 'Abrams', { context: 'match' });

        expect(result.heroKey).toBe('hero_atlas');
        expect(result.modelEntry).toBe('models/heroes_wip/abrams/abrams.vmdl_c');
        expect(result.effects.map((effect) => [effect.source, effect.system, effect.configuration])).toEqual([
            ['model-particle-cfg', 'particles/abilities/abrams/abrams_ambient_book.vpcf', 'preview'],
            ['model-particles-list', 'particles/x/glow.vpcf', null],
            ['hero-ambient', 'particles/x/hero_ambient.vpcf', null],
            ['weapon-passive', 'particles/x/weapon.vpcf', null],
            ['anim-event', 'particles/x/event.vpcf', null],
        ]);
        expect(result.effects[1].attachment).toEqual({ type: 'point_follow', point: 'hand_R', offset: [1, 2, 3] });
        expect(result.effects[4].clip).toEqual({ name: 'ui_hero_select', start: 0.25, stops: [{ time: 0.75, immediately: true, endCap: false }], stopOnClipChange: true });
        expect(result.effects[4].attachment).toEqual({ type: 'point_follow', point: 'head', offset: [0, 0, 0] });
    });

    it('shows a code-spawned weapon particle through the preview system that places it', async () => {
        const vdata = (field: string) => ({
            'scripts/heroes.vdata_c': {
                hero_unicorn: { m_strModelName: 'models/heroes_wip/unicorn/unicorn.vmdl', m_mapBoundAbilities: { ESlot_Weapon_Primary: 'citadel_weapon_unicorn_set' } },
            },
            'scripts/abilities.vdata_c': { citadel_weapon_unicorn_set: { [field]: 'particles/abilities/unicorn/unicorn_ambient_baton_fire.vpcf' } },
            'models/heroes_wip/unicorn/unicorn.vmdl_c': { m_modelInfo: { m_keyValueText: '' } },
        });
        const wrapper = (child: string) => ({
            'particles/abilities/unicorn/unicorn_ambient_weapon.vpcf_c': { m_Children: [{ m_ChildRef: child }, { m_ChildRef: child }] },
        });

        const found = await discoverAmbientEffects(stack({ ...vdata('m_BatonFlameParticle'), ...wrapper('particles/abilities/unicorn/unicorn_ambient_baton_fire.vpcf') }), 'Celeste', { skipAnimationEvents: true });
        expect(found.effects.map((effect) => [effect.source, effect.system, effect.configuration])).toEqual([
            ['weapon-code', 'particles/abilities/unicorn/unicorn_ambient_weapon.vpcf', 'preview'],
        ]);

        // A mod that points the field elsewhere is not shown through the stock preview system.
        const renamed = await discoverAmbientEffects(stack({ ...vdata('m_BatonFlameParticle'), ...wrapper('particles/mod/other_fire.vpcf') }), 'Celeste', { skipAnimationEvents: true });
        expect(renamed.effects).toEqual([]);
        expect(renamed.notes.some((note) => note.includes('m_BatonFlameParticle'))).toBe(true);
    });

    it('fails for a hero the vdata does not know', async () => {
        await expect(discoverAmbientEffects(stack({ 'scripts/heroes.vdata_c': {} }), 'Abrams')).rejects.toThrow(/heroes.vdata/);
    });
});
