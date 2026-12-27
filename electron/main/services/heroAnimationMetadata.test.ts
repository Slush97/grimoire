import { describe, expect, it, vi } from 'vitest';
vi.mock('./modMerger', () => ({ runVpkmergeStdout: vi.fn() }));
import { heroAnimationMetadataPaths, parseHeroAnimationMetadata } from './heroAnimationMetadata';
const clip = { name: 'ui_shop_idle', frameCount: 91, fps: 30, durationSeconds: 3, looping: true, default: false };

const yamato = { ...clip, name: 'ui_hero_select', frameCount: 10, durationSeconds: 0.3 };
const still = {
  m_nNumFrames: 10, m_flDuration: 0.3, m_bIsAdditive: false, m_compressedPoseOffsets: Array(10).fill(0),
  m_trackCompressionSettings: Array.from({ length: 93 }, () => ({
    m_bIsRotationStatic: true, m_bIsTranslationStatic: true, m_bIsScaleStatic: true,
  })),
  m_rootMotion: { m_transforms: [[0, 0, 0, 1, 0, 0, 0, 1]] }, m_events: [],
};

describe('compiled motion evidence', () => {
  it('recognizes the ten-frame Yamato hold, including its single root sample', () => {
    expect(parseHeroAnimationMetadata(still, yamato)).toEqual({ additive: false, rootMotion: false, motion: 'held', hasEvents: false });
  });
  it.each(['m_bIsRotationStatic', 'm_bIsTranslationStatic', 'm_bIsScaleStatic'])('detects a dynamic channel in %s', key => {
    const raw = { ...still, m_trackCompressionSettings: [...still.m_trackCompressionSettings, { ...still.m_trackCompressionSettings[0], [key]: false }] };
    expect(parseHeroAnimationMetadata(raw, yamato)?.motion).toBe('animated');
  });
  it('keeps event and root evidence independently on a still pose', () => {
    const withEvents = { ...still, m_events: [{ _class: 'CNmParticleEvent' }] };
    expect(parseHeroAnimationMetadata(withEvents, yamato)).toMatchObject({ motion: 'event-bearing', hasEvents: true, rootMotion: false });
    const moving = { ...withEvents, m_rootMotion: { m_transforms: [[0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0, 1, 4, 0, 0, 1]] } };
    expect(parseHeroAnimationMetadata(moving, yamato)).toMatchObject({ motion: 'root-driven', rootMotion: true, hasEvents: true });
  });
  it('leaves incomplete or conflicting compression metadata unclassified', () => {
    for (const extra of [{ m_trackCompressionSettings: [] }, { m_trackCompressionSettings: [{}] },
      { m_compressedPoseOffsets: [] }, { m_compressedPoseOffsets: [...Array(9).fill(0), 2] }]) {
      expect(parseHeroAnimationMetadata({ ...still, ...extra }, yamato)?.motion).toBeUndefined();
    }
  });
});

describe('compiled animation metadata provenance', () => {
  it('limits reload alias lookup to the three reviewed neighboring model clips', () => {
    for (const hero of ['dynamo', 'wraith', 'yamato']) {
      const folder = `models/heroes_wip/${hero}`;
      expect(heroAnimationMetadataPaths(`${folder}/${hero}.vmdl_c`, 'primary_stand_reload')).toEqual([
        `${folder}/clips/primary_stand_reload.vnmclip_c`, `${folder}/clips/reload_idle.vnmclip_c`,
      ]);
      expect(heroAnimationMetadataPaths(`${folder}/${hero}.vmdl_c`, 'primary_stand_reload_quick')).toHaveLength(1);
    }
    expect(heroAnimationMetadataPaths('models/heroes_wip/mirage/mirage.vmdl_c', 'primary_stand_reload')).toHaveLength(1);
    expect(heroAnimationMetadataPaths('models/heroes_wip/wraith/skin/model.vmdl_c', 'primary_stand_reload')).toHaveLength(1);
  });
  it('preserves additive and root-motion flags from a matching NmClip', () => {
    expect(parseHeroAnimationMetadata({ m_nNumFrames: 91, m_flDuration: 3, m_bIsAdditive: true,
      m_rootMotion: { m_flAverageLinearVelocity: 329.1 } }, clip)).toEqual({ additive: true, rootMotion: true });
  });
  it('reads reviewed production aliases only at their exact selected model entries', () => {
    expect(heroAnimationMetadataPaths('models/heroes_wip/inferno/inferno.vmdl_c', 'shop_menu_base')).toEqual([
      'models/heroes_wip/inferno/clips/shop_menu_base.vnmclip_c', 'models/heroes_wip/inferno/clips/ui_shop_idle.vnmclip_c',
    ]);
    expect(heroAnimationMetadataPaths('models/heroes_staging/chrono/chrono.vmdl_c', 'primary_stand_reload')).toEqual([
      'models/heroes_staging/chrono/clips/primary_stand_reload.vnmclip_c', 'models/heroes_staging/chrono/clips/reload_idle.vnmclip_c',
    ]);
    expect(heroAnimationMetadataPaths('models/heroes_wip/inferno/skin/model.vmdl_c', 'shop_menu_base')).toHaveLength(1);
    expect(heroAnimationMetadataPaths('models/heroes_wip/inferno/inferno.vmdl_c', 'primary_stand_reload')).toHaveLength(1);
  });
  it('does not attach a current short pose flag to a different legacy sequence', () => {
    expect(parseHeroAnimationMetadata({ m_nNumFrames: 11, m_flDuration: 0.3333, m_bIsAdditive: false }, clip)).toBeNull();
    expect(parseHeroAnimationMetadata({ m_nNumFrames: 91, m_flDuration: 0.3333, m_bIsAdditive: false }, clip)).toBeNull();
    expect(parseHeroAnimationMetadata({ m_nNumFrames: 91, m_flDuration: 3 }, clip)).toBeNull();
  });
});
