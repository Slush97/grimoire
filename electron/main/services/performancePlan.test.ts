import { describe, expect, it } from 'vitest';
import { DEFAULT_PRESET_ID, getPreset } from './performanceConfigData';
import {
    finalizePerformancePlan, presetPlanSource, resolvePerformancePlan, type PerformancePlanSource,
} from './performancePlan';
import { PERFORMANCE_LAYERS } from './performancePolicy';

const base: PerformancePlanSource = {
    kind: 'bundled', id: 'base', version: '1', revision: 'aaaaaa',
    sectionOps: [{ path: ['SceneSystem'], key: 'CubemapFog', value: '0' }],
    convars: [['r_ssao', '0'], ['r_aspectratio', '1.3'], ['cl_ragdoll_limit', '2']],
    video: [['r_ssao', 'false'], ['fullscreen', '1']],
    inactiveOptIns: ['citadel_camera_fov'],
};

describe('pure performance planner', () => {
    it('defaults to a reviewed Grimoire source without touched scheduling, pool, camera or spectator defaults', () => {
        expect(DEFAULT_PRESET_ID).toBe('grimoire-clean');
        const clean = getPreset(DEFAULT_PRESET_ID);
        expect(clean).toMatchObject({ name: 'Clean FPS', author: 'Grimoire', optIn: [], video: [] });
        const plan = resolvePerformancePlan({ sources: [presetPlanSource(clean, [])] });
        expect(plan.heldBack).toEqual([]);
        expect(plan.effectiveSectionOps.map((op) => op.key)).toEqual(
            expect.arrayContaining(['CubemapFog', 'VolumetricFog', 'GrassCastsShadows']));
        const values = Object.fromEntries(plan.effectiveConvars);
        expect(values).toMatchObject({
            r_ssao: '0', r_effects_bloom: '0', r_depth_of_field: '0', csm_viewmodel_shadows: 'false',
            r_citadel_fog_quality: '0', lb_enable_shadow_casting: '0', snd_steamaudio_max_occlusion_samples: '32',
            panorama_disable_blur: 'true', panorama_allow_transitions: 'false', snd_boxverb_simd: 'false',
            r_citadel_disable_particle_lights: 'true', sc_clutter_enable: 'false', cl_ragdoll_limit: '1',
        });
        for (const key of ['sc_disable_spotlight_shadows', 'r_enable_volume_fog', 'r_enable_cubemap_fog']) {
            expect(values).not.toHaveProperty(key);
        }
        expect([...Object.keys(values), ...plan.effectiveSectionOps.map((op) => op.key)].join(' ')).not.toMatch(
            /thread|QueuedCommand|texture|streamingpool|farz|mapextents|fade_distance|lightmap|phys_enabled|delta_frames|aspectratio/i);
    });

    it('merges by qualified name, then applies omissions, edits, pins and hard blocks deterministically', () => {
        const sources: PerformancePlanSource[] = [base, {
            kind: 'complock', id: 'overlay', version: '2', revision: 'bbbbbb',
            convars: [['R_SSAO', '1'], ['r_extra_render_frames', '1'], ['fog_option', 'false']],
            sectionOps: [{ path: ['RenderSystem'], key: 'ExecuteQueuedCommandBuffers', value: '1' }],
        }];
        const input = {
            sources,
            overrides: {
                'ConVars/r_ssao': { value: '0' }, 'ConVars/cl_ragdoll_limit': { omit: true },
                'ConVars/r_aspectratio': { omit: true }, 'ConVars/citadel_camera_fov': { value: '110' },
                'RenderSystem/ExecuteQueuedCommandBuffers': { value: 'false' },
                'ConVars/local_option': { value: '4' },
            },
            pinnedConvars: {
                r_ssao: { value: '2', enabled: true }, r_aspectratio: { value: '1.8', enabled: true },
                fog_option: { value: '7', enabled: false }, sv_cheats: { value: '1', enabled: true },
            },
        };
        const copy = structuredClone(input);
        const result = resolvePerformancePlan(input);
        expect(input).toEqual(copy);
        expect(resolvePerformancePlan(copy)).toEqual(result);
        expect(result.effectiveConvars).toEqual([
            ['R_SSAO', '2'], ['r_aspectratio', '1.8'], ['fog_option', 'false'], ['local_option', '4'],
        ]);
        expect(result.effectiveVideo).toEqual([['r_ssao', '2']]);
        expect(result.effectiveSectionOps).toEqual(base.sectionOps);
        expect(result.heldBack.map((item) => item.id)).toEqual(expect.arrayContaining([
            'RenderSystem/ExecuteQueuedCommandBuffers', 'ConVars/sv_cheats', 'ConVars/r_extra_render_frames',
            'video.txt/fullscreen',
        ]));
        expect(result.skipped).toEqual([{ id: 'ConVars/cl_ragdoll_limit', reason: 'omitted' }]);
        expect(result.warnings).toContain('conflict');
        expect(result.conflicts).toContainEqual({
            id: 'ConVars/R_SSAO', winningSourceId: 'pinned-convars', winningSourceKind: 'pin', winningValue: '2',
            overridden: [
                { sourceId: 'base', sourceKind: 'bundled', value: '0' },
                { sourceId: 'overlay', sourceKind: 'complock', value: '1' },
                { sourceId: 'local-edits', sourceKind: 'override', value: '0' },
            ],
        });
        expect(result.sourceSummary.find((s) => s.sourceId === 'overlay')?.overridden).toEqual(['ConVars/R_SSAO']);
        expect(result.layerSummaries.map(({ layer }) => layer)).toEqual(PERFORMANCE_LAYERS);
        expect(result.counts).toEqual({ sectionOps: 1, convars: 4, video: 1, heldBack: 4, skipped: 1 });
        expect(result.layerSummaries.reduce((a, s) => a + s.applied, 0)).toBe(6);
        expect(resolvePerformancePlan({ sources }).sourceDigest).toBe(result.sourceDigest);
        expect(resolvePerformancePlan({ sources }).planId).not.toBe(result.planId);
        sources[1].revision = 'cccccc';
        expect(resolvePerformancePlan(input).sourceDigest).not.toBe(result.sourceDigest);
    });

    it('reports disabled layers and missing dependencies separately from policy decisions', () => {
        const plan = resolvePerformancePlan({
            sources: [{ ...base, dependencies: { 'particles-physics': ['shadows-fog'] } }],
            layers: { 'shadows-fog': false },
        });
        expect(plan.effectiveConvars).toEqual([['r_aspectratio', '1.3']]);
        expect(plan.effectiveVideo).toEqual([]);
        expect(plan.effectiveSectionOps).toEqual([]);
        expect(plan.skipped.filter((s) => s.reason === 'disabled')).toHaveLength(3);
        expect(plan.skipped).toContainEqual({ id: 'ConVars/cl_ragdoll_limit', reason: 'dependency' });
        expect(plan.warnings).toEqual(['dependency']);
        expect(plan.heldBack).toHaveLength(1);
    });

    it('normalizes equivalent values for conflict detection while preserving source spelling', () => {
        const plan = resolvePerformancePlan({ sources: [base, {
            kind: 'custom', id: 'boolean', version: '1', revision: 'bbbbbb', convars: [['r_ssao', 'false']],
        }] });
        expect(plan.warnings).toEqual([]);
        expect(plan.conflicts).toEqual([]);
        expect(plan.effectiveConvars).toContainEqual(['r_ssao', 'false']);
    });

    it('checks transitive dependencies while leaving an enabled global pin independent of its source layer', () => {
        const plan = resolvePerformancePlan({
            sources: [{ ...base, dependencies: { 'particles-physics': ['cpu-engine'], 'cpu-engine': ['audio'] } }],
            layers: { audio: false, 'visibility-camera': false },
            pinnedConvars: { r_aspectratio: { value: '1.7', enabled: true }, fps_max: { value: '30', enabled: true } },
        });
        expect(plan.skipped).toContainEqual({ id: 'ConVars/cl_ragdoll_limit', reason: 'dependency' });
        expect(plan.effectiveConvars).toContainEqual(['r_aspectratio', '1.7']);
        expect(plan.heldBack.find((op) => op.key === 'fps_max')?.tier).toBe('display');
    });

    it('withholds newly introduced scheduling patterns on tracked releases across all three destinations', () => {
        const source: PerformancePlanSource = {
            ...base, kind: 'tracked', convars: [['experimental_worker_count', '8']],
            sectionOps: [{ path: ['RenderSystem'], key: 'RenderThreadAffinity', value: '1' }],
            video: [['engine_experimental', 'true']],
            withheld: [{ where: 'ConVars', key: 'worker_preload', value: '8', kind: 'unreviewed-risk' }],
        };
        const plan = resolvePerformancePlan({ sources: [source] });
        expect(plan.heldBack).toHaveLength(4);
        expect(plan.heldBack.every((item) => item.reason === 'unreviewed')).toBe(true);
        expect(plan.counts).toEqual({ sectionOps: 0, convars: 0, video: 0, heldBack: 4, skipped: 0 });
    });

    it('removes unavailable operations from every preview count without changing the pure plan', () => {
        const pure = resolvePerformancePlan({ sources: [base] });
        const actual = finalizePerformancePlan(pure, new Map([
            ['SceneSystem/CubemapFog', 'missingSection'], ['video.txt/r_ssao', 'videoEdited'],
        ]), 'before-files');
        expect(pure.counts.skipped).toBe(0);
        expect(actual.counts).toEqual({ sectionOps: 0, convars: 3, video: 0, heldBack: 1, skipped: 2 });
        expect(actual.layerSummaries.find((s) => s.layer === 'shadows-fog')).toMatchObject({ skipped: 2, applied: 1 });
        expect(actual.warnings).toEqual(['missingSection', 'videoEdited']);
        expect(actual.planId).not.toBe(finalizePerformancePlan(pure, new Map(), 'after-files').planId);
    });
});
