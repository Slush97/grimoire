import { describe, expect, it } from 'vitest';
import { ParticleDiagnostics } from './diagnostics';
import type { KVObject } from './kv';
import { LATEST_FORMAT, upgradeToLatest } from './upgrade';

describe('vpcf67', () => {
  it.each(['vpcf67', 'c726819c-1f3b-4d66-8945-f1bf0f03be4e', 'vpcf68', 'vpcf100'])(
    'preserves newyears_countdown_explode_firework_seed local velocities in %s', (format) => {
      const definition = { m_Initializers: [{
        _class: 'C_INIT_CreateWithinSphereTransform',
        m_LocalCoordinateSystemSpeedMin: { m_nType: 'PVEC_TYPE_LITERAL', m_vLiteralValue: [-50, -50, 100] },
        m_LocalCoordinateSystemSpeedMax: { m_nType: 'PVEC_TYPE_LITERAL', m_vLiteralValue: [50, 50, 200] },
      }] };
      const diagnostics = new ParticleDiagnostics();
      expect(LATEST_FORMAT).toBe('vpcf67');
      const result = upgradeToLatest(definition, format, diagnostics);
      expect(result.m_Initializers).toEqual(definition.m_Initializers);
      expect(result.m_Initializers).not.toBe(definition.m_Initializers);
      expect(diagnostics.ofKind('unsupported-upgrade')).toEqual([]);
    });

  it('migrates nested lightning endpoints once, merging path parameters and filling defaults', () => {
    const lightning = 'C_OP_LightningSnapshotGenerator';
    const original: { m_PreEmissionOperators: KVObject[] } = { m_PreEmissionOperators: [
      { _class: lightning, m_nCPStartPnt: 8, m_nCPEndPnt: 4, m_PathParams: { m_flBulge: 5 } },
      { _class: lightning }, { _class: 'other', m_nCPStartPnt: 3 },
    ] };
    const diagnostics = new ParticleDiagnostics();
    const result = upgradeToLatest(original, 'vpcf66', diagnostics);
    expect(result.m_PreEmissionOperators).toEqual([
      { _class: lightning, m_PathParams: { m_nStartControlPointNumber: 8, m_nEndControlPointNumber: 4, m_flBulge: 5 } },
      { _class: lightning, m_PathParams: { m_nStartControlPointNumber: 0, m_nEndControlPointNumber: 1 } },
      { _class: 'other', m_nCPStartPnt: 3 },
    ]);
    expect(upgradeToLatest(result, LATEST_FORMAT, diagnostics)).toEqual(result);
    expect(original.m_PreEmissionOperators[0].m_nCPStartPnt).toBe(8);
    expect(diagnostics.entries).toEqual([]);
  });

  it.each(['vpcf60', 'vpcf?', 'unknown-guid', null])('reports the unported format %s', (format) => {
    const diagnostics = new ParticleDiagnostics();
    upgradeToLatest({}, format, diagnostics);
    expect(diagnostics.ofKind('unsupported-upgrade')).toHaveLength(1);
  });
});
