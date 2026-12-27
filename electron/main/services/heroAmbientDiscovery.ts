// Finds the particle effects a hero plays on its own, the way the game names them, rather than from a
// hand-picked list. Node only, no Electron (shared with the dev scripts). Every source is game data
// read through the mounted package stack, so a skin mod that replaces the model or the vdata changes
// what is found:
//
// - the model's keyvalues (m_modelInfo.m_keyValueText): `particle_cfg_list` (system and control point
//   configuration, the hero's idle ambient; 9 heroes as of 2026-10), VRF's `particles_list` (system and
//   attachment) and `CCitadelHeroModelGameData_t.m_hAmbientParticle`;
// - scripts/heroes.vdata: the hero's `m_hAmbientParticle` (Infernus);
// - scripts/abilities.vdata: the primary weapon's `m_PassiveWeaponParticle` (Rem, Graves, Baba), and the
//   particles its code spawns itself (Celeste's `m_BatonFlameParticle`) through their authored preview
//   system (see CODE_SPAWNED_WEAPON_PARTICLES);
// - animation events: CNmParticleEvent, AE_CL_CREATE_PARTICLE_EFFECT(_CFG) and AE_CL_STOP_PARTICLE_EFFECT of the clips of the
//   model's `ui` animation graph (what hero select, the shop and the reveal play) and of any clips the
//   viewer plays, from AnimGraph2 clips (.vnmclip) and from the embedded legacy animations (ANIM blocks).

import { type KVObject, type KVValue, getArray, getString, getSubCollection, isCollection } from '../../../src/lib/particles/kv';
import type { BundleEffect, EffectAttachment } from '../../../src/lib/particles/host/bundle';
import { codenamesForHero } from './heroCodenames';
import { parseKv3Text } from './kv3Text';
import { resourceBlocks } from './particleModelExport';
import type { PackageStack } from './heroParticleSources';

const EVENT_LIMITS = { graphs: 128, depth: 16, resources: 4096, bytes: 64 * 1024 * 1024, previewClips: 48, allClips: 512 };

/** Authored data retained alongside the host's normalized clip trigger. */
export interface AnimationParticleEvent {
    path: string;
    graphPath?: string;
    ordinal: number;
    type: 'Create' | 'Create_CFG';
    duration: number;
    relevance: string;
    target: string;
    tags: string;
    effectForConfig: string;
    stopImmediately: boolean;
    detachFromOwner: boolean;
    playEndCap: boolean;
}

export interface DiscoveredEffect extends BundleEffect {
    particleEvent?: AnimationParticleEvent;
}

export interface AmbientDiscovery {
    /** The heroes.vdata entry the hero was found under (`hero_atlas`). */
    heroKey: string;
    /** The body model, compiled path. */
    modelEntry: string;
    effects: DiscoveredEffect[];
    /** What was looked at and not found, for the report and diagnostics. */
    notes: string[];
}

export interface DiscoveryOptions {
    /** Hero model previews omit hero gameplay ambients; weapon and model-bound effects still play. */
    context?: 'showcase' | 'match';
    /** The model the viewer shows, when it pins one; otherwise heroes.vdata's m_strModelName. */
    modelEntry?: string;
    /** Viewer clip names or exact compiled paths. Exact paths bypass graph and embedded lookup. */
    clips?: readonly string[];
    /** Inspect the whole reachable graph for one model, including inactive gameplay alternatives. */
    allAnimationClips?: boolean;
    /** Skip animation events (they cost a decode per clip). */
    skipAnimationEvents?: boolean;
}

const compiled = (path: string) => (path.endsWith('_c') ? path : `${path}_c`).replace(/\\/g, '/');

/**
 * Weapon fields naming a particle the game's code spawns itself, on attachments no data names, with
 * the authored preview system that places it (two baton ends for Celeste's flame). The preview system
 * is used only while its children are the named particle, so a mod that renames either side is not
 * misattributed.
 */
const CODE_SPAWNED_WEAPON_PARTICLES: ReadonlyArray<readonly [field: string, preview: string]> = [
    ['m_BatonFlameParticle', 'particles/abilities/unicorn/unicorn_ambient_weapon.vpcf'],
];
const source = (path: string) => path.replace(/_c$/, '').replace(/\\/g, '/');

/**
 * heroes.vdata m_hAmbientParticle is an actor gameplay ambient, not a model preview declaration.
 * hero_base.m_vecAmbientParticleSettings binds Infernus' effect to palm_R in match. The vanilla
 * showcase recording inf.mp4 has no palm flame, while its material hat fire and arm outline remain.
 * Keep the source available for a future match host, without suppressing model or weapon effects.
 */
const SOURCE_CONTEXTS: Partial<Record<BundleEffect['source'], readonly NonNullable<DiscoveryOptions['context']>[]>> = { 'hero-ambient': ['match'] };

function vector3(value: KVValue | undefined): [number, number, number] {
    return Array.isArray(value) ? [Number(value[0]) || 0, Number(value[1]) || 0, Number(value[2]) || 0] : [0, 0, 0];
}

function attachmentOf(type: KVValue | undefined, point: KVValue | undefined, offset?: KVValue): EffectAttachment | null {
    if (typeof type !== 'string' || type === '') return null;
    return { type: type.toLowerCase().replace(/^pattach_/, ''), point: typeof point === 'string' ? point : '', offset: vector3(offset) };
}

export async function discoverAmbientEffects(stack: PackageStack, heroName: string, options: DiscoveryOptions = {}): Promise<AmbientDiscovery> {
    const notes: string[] = [];
    const effects: DiscoveredEffect[] = [];
    const seen = new Set<string>();
    const add: AddEffect = (effect) => {
        if (!/^particles\/[a-zA-Z0-9_./-]+\.vpcf$/.test(effect.system) || effect.system.includes('..')) {
            notes.push(`Skipped invalid system path ${effect.system} (${effect.evidence})`);
            return;
        }
        // Repeated authored events can have identical timing, system and attachments.
        const key = effect.particleEvent
            ? JSON.stringify([effect.particleEvent.path, effect.particleEvent.ordinal])
            : JSON.stringify([effect.system, effect.source, effect.clip?.name, effect.clip?.start, effect.clip && effect.evidence]);
        if (seen.has(key)) return;
        seen.add(key);
        effects.push({ attachment: null, attachmentCp1: null, ...effect, id: `${effects.length}` });
    };

    const heroes = await stack.decode('scripts/heroes.vdata_c');
    if (!heroes) throw new Error('scripts/heroes.vdata_c is not in any mounted package.');
    const heroKey = codenamesForHero(heroName).map((codename) => `hero_${codename}`).find((key) => isCollection(heroes[key] ?? null));
    if (!heroKey) throw new Error(`No heroes.vdata entry for ${heroName}.`);
    const hero = heroes[heroKey] as KVObject;

    const vdataModel = getString(hero, 'm_strModelName');
    const modelEntry = compiled(options.modelEntry ?? vdataModel ?? '');
    if (!/^models\/[a-zA-Z0-9_./-]+\.vmdl_c$/.test(modelEntry)) throw new Error(`No model for ${heroName}.`);

    // The model's keyvalues
    const model = await stack.decode(modelEntry);
    if (!model) throw new Error(`${modelEntry} is not in any mounted package.`);
    const keyValueText = getString(getSubCollection(model, 'm_modelInfo') ?? {}, 'm_keyValueText') ?? '';
    let keyValues: KVObject = {};
    try {
        keyValues = keyValueText ? parseKv3Text(keyValueText) : {};
    } catch (error) {
        notes.push(`${modelEntry} keyvalues unreadable: ${String(error)}`);
    }

    (getArray(keyValues, 'particle_cfg_list') ?? []).filter(isCollection).forEach((entry, i) => {
        const name = getString(entry, 'name');
        if (name) add({ system: source(name), source: 'model-particle-cfg', evidence: `${modelEntry} m_modelInfo particle_cfg_list[${i}]`, configuration: getString(entry, 'config') });
    });
    (getArray(keyValues, 'particles_list') ?? []).filter(isCollection).forEach((entry, i) => {
        const name = getString(entry, 'name');
        if (name) {
            add({
                system: source(name), source: 'model-particles-list', evidence: `${modelEntry} m_modelInfo particles_list[${i}]`, configuration: null,
                attachment: attachmentOf(entry.attachment_type, entry.attachment_point, entry.attachment_offset),
            });
        }
    });
    const modelAmbient = getString(getSubCollection(keyValues, 'CCitadelHeroModelGameData_t') ?? {}, 'm_hAmbientParticle');
    if (modelAmbient) add({ system: source(modelAmbient), source: 'model-ambient', evidence: `${modelEntry} CCitadelHeroModelGameData_t.m_hAmbientParticle`, configuration: null });

    // heroes.vdata
    const heroAmbient = getString(hero, 'm_hAmbientParticle');
    if (heroAmbient) {
        if ((SOURCE_CONTEXTS['hero-ambient'] ?? []).includes(options.context ?? 'showcase')) {
            add({ system: source(heroAmbient), source: 'hero-ambient', evidence: `scripts/heroes.vdata ${heroKey}.m_hAmbientParticle`, configuration: null });
        } else {
            notes.push(`Omitted ${heroAmbient} from showcase: ${heroKey}.m_hAmbientParticle is a match ambient.`);
        }
    }

    // The primary weapon's passive particle
    const weaponKey = getString(getSubCollection(hero, 'm_mapBoundAbilities') ?? {}, 'ESlot_Weapon_Primary');
    if (weaponKey) {
        const abilities = await stack.decode('scripts/abilities.vdata_c');
        const weapon = abilities && isCollection(abilities[weaponKey] ?? null) ? abilities[weaponKey] as KVObject : null;
        const passive = weapon ? getString(weapon, 'm_PassiveWeaponParticle') : null;
        if (passive) {
            const attachSource = getString(weapon!, 'm_strPassiveWeaponAttachmentSource');
            add({
                system: source(passive), source: 'weapon-passive',
                evidence: `scripts/abilities.vdata ${weaponKey}.m_PassiveWeaponParticle${attachSource ? ` (m_strPassiveWeaponAttachmentSource ${attachSource})` : ''}`,
                configuration: null,
                // The weapon names the attachment the game plays its passive particle on (Graves' hand,
                // where the effect's own preview configuration names the muzzle); bound as a model
                // particle there. Without one the effect's configuration places it.
                attachment: attachSource ? { type: 'point_follow', point: attachSource, offset: [0, 0, 0] } : null,
            });
        }
        for (const [field, preview] of CODE_SPAWNED_WEAPON_PARTICLES) {
            const named = weapon ? getString(weapon, field) : null;
            if (!named) continue;
            const definition = await stack.decode(compiled(preview)).catch(() => null);
            const children = (definition ? getArray(definition, 'm_Children') ?? [] : [])
                .map((child) => (isCollection(child) ? getString(child, 'm_ChildRef') : null))
                .filter((ref): ref is string => ref !== null)
                .map(source);
            if (children.length === 0 || !children.every((ref) => ref === source(named))) {
                notes.push(`${weaponKey}.${field} names ${named}, but ${preview} does not place it; not shown`);
                continue;
            }
            add({
                system: preview, source: 'weapon-code', configuration: 'preview',
                evidence: `scripts/abilities.vdata ${weaponKey}.${field} (${source(named)}), placed by ${preview}`,
            });
        }
    }

    if (!options.skipAnimationEvents) {
        await discoverAnimationEvents(stack, modelEntry, model, options, add, notes);
    }

    return { heroKey, modelEntry, effects, notes };
}

interface ClipEvent {
    className: string;
    ordinal?: number;
    /** Normalized time in the clip, 0 to 1. */
    time: number;
    data: KVObject;
}

type AddEffect = (effect: Omit<DiscoveredEffect, 'id' | 'attachment' | 'attachmentCp1'> & Partial<Pick<BundleEffect, 'attachment' | 'attachmentCp1'>>) => void;

function clipStem(path: string): string {
    return source(path).split('/').pop()!.replace(/\.vnmclip$/, '');
}

/** The particle events of one clip, as effects that start and stop with it. */
function addClipEffects(clipName: string, evidence: string, events: ClipEvent[], add: AddEffect, graphPath?: string): void {
    for (const event of events) {
        if (event.className === 'CNmParticleEvent' && event.ordinal !== undefined) {
            addTypedEffect(event.data, evidence, graphPath, event.ordinal, add);
            continue;
        }
        if (event.className !== 'AE_CL_CREATE_PARTICLE_EFFECT' && event.className !== 'AE_CL_CREATE_PARTICLE_EFFECT_CFG') continue;
        const name = getString(event.data, 'name');
        if (!name) continue;
        const stops = events
            .filter((stop) => stop.className === 'AE_CL_STOP_PARTICLE_EFFECT' && getString(stop.data, 'name') === name && stop.time >= event.time)
            .map((stop) => ({ time: stop.time, immediately: stop.data.stop_instantly === true || stop.data.stop_immediately === true, endCap: stop.data.play_endcap === true }));
        const config = event.className === 'AE_CL_CREATE_PARTICLE_EFFECT_CFG' ? getString(event.data, 'config') : null;
        add({
            system: source(name), source: 'anim-event', evidence: `${evidence} ${event.className} at ${event.time.toFixed(3)}`,
            configuration: config,
            attachment: config === null ? attachmentOf(event.data.attachment_type ?? 'absorigin_follow', event.data.attachment_point) : null,
            attachmentCp1: config === null && typeof event.data.attachment_point_cp1 === 'string' && event.data.attachment_point_cp1 !== ''
                ? attachmentOf(event.data.attachment_type_cp1, event.data.attachment_point_cp1) : null,
            clip: { name: clipName, start: event.time, stops, stopOnClipChange: event.data.stop_on_seq_change === true },
        });
    }
}

function percent(event: KVObject, key: string): number {
    const value = getSubCollection(event, key)?.m_flValue ?? event[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function directAttachment(row: KVObject, cp: 0 | 1): EffectAttachment | null {
    const mode = getString(row, `m_attachmentType${cp}`);
    return mode === 'PATTACH_INVALID' ? null : attachmentOf(mode, row[`m_attachmentPoint${cp}`], row[`m_attachmentOffset${cp}`]);
}

function addNmClipEffects(clip: KVObject, path: string, graphPath: string | undefined, add: AddEffect): void {
    const events: ClipEvent[] = [];
    for (const [ordinal, row] of (getArray(clip, 'm_events') ?? []).entries()) {
        if (!isCollection(row)) continue;
        const typed = row._class === 'CNmParticleEvent';
        events.push({
            ordinal, time: percent(row, 'm_flStartTime'),
            className: typed ? 'CNmParticleEvent' : getString(row, 'm_animEventClassName', ''),
            data: typed ? row : getSubCollection(row, 'm_KV') ?? {},
        });
    }
    addClipEffects(clipStem(path), path, events, add, graphPath);
}

function addTypedEffect(row: KVObject, path: string, graphPath: string | undefined, ordinal: number, add: AddEffect): void {
    const system = getString(row, 'm_hParticleSystem');
    const type = row.m_type;
    if (!system || (type !== 'Create' && type !== 'Create_CFG')) return;
    const start = percent(row, 'm_flStartTime');
    const duration = percent(row, 'm_flDuration');
    const stopImmediately = row.m_bStopImmediately === true;
    const playEndCap = row.m_bPlayEndCap === true;
    const detachFromOwner = row.m_bDetachFromOwner === true;
    add({
        system: source(system), source: 'anim-event', evidence: `${path} m_events[${ordinal}] CNmParticleEvent ${type}`,
        configuration: type === 'Create_CFG' ? getString(row, 'm_config') : null,
        attachment: type === 'Create' ? directAttachment(row, 0) : null,
        attachmentCp1: type === 'Create' ? directAttachment(row, 1) : null,
        particleEvent: {
            path, graphPath, ordinal, type, duration, stopImmediately, playEndCap, detachFromOwner,
            relevance: getString(row, 'm_relevance', ''), target: getString(row, 'm_target', ''),
            tags: getString(row, 'm_tags', ''), effectForConfig: getString(row, 'm_effectForConfig', ''),
        },
        clip: {
            name: clipStem(path), start, stopOnClipChange: duration > 0 && !detachFromOwner,
            stops: duration > 0 ? [{ time: Math.min(1, start + duration), immediately: stopImmediately, endCap: playEndCap }] : [],
        },
    });
}

function animationPath(value: KVValue | undefined): string | null {
    if (typeof value !== 'string') return null;
    const path = compiled(value);
    return /^[a-zA-Z0-9_][a-zA-Z0-9_./+-]*\.vnm(?:graph|var|clip)_c$/.test(path) && !path.includes('..') ? path : null;
}

async function discoverAnimationEvents(stack: PackageStack, modelEntry: string, model: KVObject, options: DiscoveryOptions, add: AddEffect, notes: string[]): Promise<void> {
    const budget = { remainingBytes: EVENT_LIMITS.bytes };
    const all = options.allAnimationClips;
    const wanted = new Set<string>();
    const clipPaths = new Map<string, string | undefined>();
    for (const clip of options.clips ?? []) {
        const path = animationPath(clip);
        if (path?.endsWith('.vnmclip_c')) clipPaths.set(path, undefined);
        else wanted.add(clip.toLowerCase());
    }

    // Visit UI roots first so a shared graph keeps its UI provenance. A resource slot is
    // relative to its owning graph. Different paths can have the same basename.
    const visited = new Set<string>();
    const queue: { path: string; ui: boolean; depth: number }[] = [];
    const limits = new Set<string>();
    let resources = 0;
    const enqueue = (path: string, ui: boolean, depth: number) => {
        if (visited.has(path)) return;
        if (depth > EVENT_LIMITS.depth) { limits.add('depth'); return; }
        if (visited.size >= EVENT_LIMITS.graphs) { limits.add('graphs'); return; }
        visited.add(path);
        queue.push({ path, ui, depth });
    };
    if (all || wanted.size || !clipPaths.size) {
        for (const ref of getArray(model, 'm_animGraph2Refs') ?? []) {
            if (!isCollection(ref)) continue;
            const ui = getString(ref, 'm_sIdentifier', '').toLowerCase() === 'ui';
            const path = animationPath(ref.m_hGraph);
            if (path && (all || ui || wanted.size)) enqueue(path, ui, 0);
        }
        queue.sort((a, b) => Number(b.ui) - Number(a.ui));
    }
    const decode = (path: string) => stack.decode(path, budget).catch((error: unknown) => {
        notes.push(`${path} unreadable: ${String(error)}`);
        return null;
    });
    for (let offset = 0; offset < queue.length && budget.remainingBytes > 0;) {
        const batch = queue.slice(offset, offset + 4);
        offset += batch.length;
        const graphs = await Promise.all(batch.map(({ path }) => decode(path)));
        for (const [index, graph] of graphs.entries()) {
            if (!graph) continue;
            const { path, ui, depth } = batch[index];
            const data = getSubCollection(graph, 'm_dataSet') ?? graph;
            for (const ref of getArray(data, 'm_resources') ?? []) {
                if (++resources > EVENT_LIMITS.resources) { limits.add('resources'); break; }
                const child = animationPath(ref);
                if (!child) continue;
                if (!child.endsWith('.vnmclip_c')) enqueue(child, ui, depth + 1);
                else if ((all || ui || wanted.has(clipStem(child).toLowerCase())) && !clipPaths.has(child)) clipPaths.set(child, path);
            }
        }
        if (resources > EVENT_LIMITS.resources) break;
    }

    // Decode bounded batches, then publish in resource order regardless of subprocess timing.
    const candidates = [...clipPaths];
    const requested = (path: string) => !clipPaths.get(path) || wanted.has(clipStem(path).toLowerCase());
    // Keep requested clips ahead of incidental UI clips when the preview budget is full.
    if (!all && candidates.length > EVENT_LIMITS.previewClips) {
        candidates.sort(([a], [b]) => Number(requested(b)) - Number(requested(a)));
    }
    const entries = candidates.slice(0, all ? EVENT_LIMITS.allClips : EVENT_LIMITS.previewClips);
    for (let offset = 0; offset < entries.length && budget.remainingBytes > 0; offset += 4) {
        const batch = entries.slice(offset, offset + 4);
        const decoded = await Promise.all(batch.map(([path]) => decode(path)));
        for (const [index, clip] of decoded.entries()) {
            const [path, graph] = batch[index];
            if (clip) addNmClipEffects(clip, path, graph, add);
        }
    }
    if (clipPaths.size > entries.length) notes.push(`Read events of ${entries.length} of ${clipPaths.size} clips.`);
    if (!budget.remainingBytes) limits.add('bytes');
    if (limits.size) notes.push(`Animation discovery limit reached: ${[...limits].join(', ')}.`);

    // Legacy embedded animations, for the clips the viewer plays
    if (wanted.size === 0) return;
    const bytes = stack.read(modelEntry);
    const animBlocks = bytes ? resourceBlocks(bytes, new Set(['ANIM'])) : [];
    for (const block of animBlocks) {
        const anims = await stack.decodeLoose(block.resource).catch(() => null);
        for (const anim of anims ? (getArray(anims, 'm_animArray') ?? []).filter(isCollection) : []) {
            const name = getString(anim, 'm_name') ?? '';
            if (!wanted.has(name.toLowerCase())) continue;
            const events = (getArray(anim, 'm_eventArray') ?? []).filter(isCollection).map((event): ClipEvent => ({
                className: getString(event, 'm_sEventName') ?? '',
                time: Number(event.m_flCycle ?? 0),
                data: getSubCollection(event, 'm_EventData') ?? {},
            }));
            addClipEffects(name, `${modelEntry} ANIM ${name}`, events, add);
        }
    }
}
