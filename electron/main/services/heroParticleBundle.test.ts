import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { bundleDefinitionSource } from '../../../src/lib/particles/host/bundleSource';
import type { KVObject } from '../../../src/lib/particles/kv';
import { ParticleSystemSimulation } from '../../../src/lib/particles/simulation';
import { exportParticleBundle } from './heroParticleBundle';
import { PackageStack } from './heroParticleSources';

it('bundles an authored snapshot shared by two animation subtrees and resolves raw format IDs', async () => {
    const outDir = await fs.mkdtemp(join(tmpdir(), 'hero-particle-bundle-test-'));
    try {
        const runner = { stdout: async () => '--mips --with-format' };
        const stack = new PackageStack([], runner, outDir);
        const snapshot = 'particles/models/trace.vsnap';
        const root = 'particles/reload.vpcf';
        const trace = (path: string): KVObject => ({
            _class: 'CParticleSystemDefinition', m_hSnapshot: path, m_nSnapshotControlPoint: 6,
            m_Initializers: [{ _class: 'C_INIT_InitFromCPSnapshot', m_nControlPointNumber: 6, m_nAttributeToWrite: 21 }],
            m_Operators: [{ _class: 'C_OP_SetFromCPSnapshot', m_nControlPointNumber: 6, m_nAttributeToWrite: 21 }],
        });
        const systems: Record<string, KVObject> = {
            [`${root}_c`]: {
                _class: 'CParticleSystemDefinition',
                m_Children: [{ m_ChildRef: 'particles/a.vpcf' }, { m_ChildRef: 'particles/b.vpcf_c' }],
            },
            'particles/a.vpcf_c': trace(`${snapshot}_c`),
            'particles/b.vpcf_c': trace(snapshot),
        };
        stack.decodeWithFormat = async path => ({ data: systems[path], format: 'c726819c-1f3b-4d66-8945-f1bf0f03be4e' });
        // Single uncompressed SNAP block, one normal (0, 1, 0).
        const bytes = Buffer.alloc(44);
        bytes.writeUInt32LE(8, 8);
        bytes.writeUInt32LE(1, 12);
        bytes.write('SNAP', 16);
        bytes.writeUInt32LE(8, 20);
        bytes.writeUInt32LE(16, 24);
        bytes.writeUInt32LE(0x8000000c, 28);
        bytes.writeFloatLE(1, 36);
        const read = vi.spyOn(stack, 'read').mockReturnValue(bytes);
        stack.decode = async path => path === `${snapshot}_c` ? { num_particles: 1, attributes: [{ name: 'normal', type: 'float3' }] } : null;
        const bundle = await exportParticleBundle(stack, {
            modelEntry: 'models/test.vmdl_c', heroKey: 'hero_test', notes: [],
            effects: [{ system: root, source: 'anim-event', id: '0', evidence: 'reload', configuration: 'preview', attachment: null, attachmentCp1: null }],
        }, {
            hero: 'test', outDir, vpkmerge: runner,
            modelBinding: { model: { name: 'test', bones: [], hitboxSets: [], bounds: { min: [0, 0, 0], max: [0, 0, 0] } }, attachments: [] },
        });
        expect(read.mock.calls).toEqual([[`${snapshot}_c`]]);
        expect(bundle.diagnostics).toEqual([]);
        expect(bundle.systems[root].format).toBe('vpcf67');
        expect(Object.keys(bundle.snapshots)).toEqual([snapshot]);
        const source = bundleDefinitionSource(bundle);
        const sim = new ParticleSystemSimulation(source.loadSystem(root)!, source);
        expect(sim.children).toHaveLength(2);
        expect(sim.children[0].renderState.getControlPointSnapshot(6)?.columns?.[0].data.values).toEqual(new Float32Array([0, 1, 0]));
        expect(sim.diagnostics.entries).toEqual([]);
    } finally {
        await fs.rm(outDir, { recursive: true, force: true });
    }
});
