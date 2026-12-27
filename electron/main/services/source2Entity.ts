import { z } from 'zod';
import type { HideoutTrain } from '../../../src/lib/source2MapData';

export const entityVec3 = z.preprocess(value => typeof value === 'string' ? value.trim().split(/\s+/).map(Number) : value,
    z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]));
export const entityBool = z.preprocess(value => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === '1' || normalized === 'true') return true;
        if (normalized === '0' || normalized === 'false' || normalized === '') return false;
    }
    return value;
}, z.boolean());
export const modelEntitySchema = z.object({
    classname: z.string().optional(), model: z.string().optional(), origin: entityVec3.optional(), angles: entityVec3.optional(),
    scales: entityVec3.optional(), rendercolor: entityVec3.optional(), renderamt: z.coerce.number().min(0).max(255).optional(),
    StartDisabled: entityBool.optional(), skin: z.string().optional(), StartingAnim: z.string().optional(),
    IdleAnim: z.string().optional(), defaultanim: z.string().optional(), parentname: z.string().optional(),
    StartingAnimationLoopMode: z.string().optional(),
});

/** Source QAngle: yaw about Z, pitch about Y, roll about X, then translation. */
export function sourceEntityMatrix(entity: z.infer<typeof modelEntitySchema>): number[] {
    const [pitch, yaw, roll] = (entity.angles ?? [0, 0, 0]).map(value => value * Math.PI / 180);
    const [sp, sy, sr] = [Math.sin(pitch), Math.sin(yaw), Math.sin(roll)];
    const [cp, cy, cr] = [Math.cos(pitch), Math.cos(yaw), Math.cos(roll)];
    const [x, y, z] = entity.scales ?? [1, 1, 1];
    const origin = entity.origin ?? [0, 0, 0];
    return [cy * cp * x, sy * cp * x, -sp * x, 0,
        (cy * sp * sr - sy * cr) * y, (sy * sp * sr + cy * cr) * y, cp * sr * y, 0,
        (cy * sp * cr + sy * sr) * z, (sy * sp * cr - cy * sr) * z, cp * cr * z, 0,
        ...origin, 1];
}

export function renderableModelEntity(entity: z.infer<typeof modelEntitySchema>): boolean {
    // Brush triggers and post volumes also name models, but carry no render state.
    return !!entity.model && !!entity.origin && entity.renderamt !== undefined && entity.renderamt > 0
        && entity.StartDisabled !== true;
}

type ModelEntity = z.infer<typeof modelEntitySchema>;

/** The game spawns an NPC at these points. They carry the transform, while
 *  the matching dynamic props supply the rig and its looping sequence. */
export function hideoutProp(entity: ModelEntity): ModelEntity | undefined {
    if (entity.classname === 'info_citadel_familiar_helper' && entity.origin && !entity.StartDisabled) {
        return { ...entity, model: 'models/abilities/familiar/familiar_helper_npc.vmdl', renderamt: 255,
            StartingAnim: 'hideout_helper_idle', StartingAnimationLoopMode: 'ANIM_LOOP_MODE_LOOPING' };
    }
    if (renderableModelEntity(entity)) return entity;
}

const pathNode = z.object({
    origin: entityVec3, angles: entityVec3.optional(), path_Index: z.coerce.number().int().nonnegative(),
    in_tangent_local: entityVec3, out_tangent_local: entityVec3,
});
const mover = z.object({
    targetname: z.string().min(1), origin: entityVec3, angles: entityVec3.optional(),
    path_name: z.string().min(1), speed: z.coerce.number().positive().finite(),
    follow_other_mover_entity: z.string().optional(), follow_other_mover_distance: z.coerce.number().finite().optional(),
});

/** Link by Hammer IDs and target names, independent of entity order, prefab
 *  prefix or seasonal map revision. A broken optional path cannot break a room. */
export function readHideoutTrain(entities: (ModelEntity & Record<string, unknown>)[]) {
    const engine = entities.find(item => item.classname === 'prop_dynamic' && item.parentname
        && item.model?.includes('_toy_locomotive_') && renderableModelEntity(item));
    if (!engine) return;
    const movers = entities.flatMap(item => {
        if (item.classname !== 'func_mover' || item.StartDisabled) return [];
        const parsed = mover.safeParse(item);
        return parsed.success ? [parsed.data] : [];
    });
    const lead = movers.find(item => item.targetname === engine.parentname);
    if (!lead) return;
    const path = entities.find(item => item.classname === 'path_mover' && item.targetname === lead.path_name);
    if (!path?.hammerUniqueId || entityBool.safeParse(path.closed_loop).data !== true) return;
    const parsed = z.array(pathNode).min(3).max(512).safeParse(entities.filter(item =>
        item.classname === 'path_node_mover' && item.path_uniqueid === path.hammerUniqueId));
    if (!parsed.success) return;
    const ordered = parsed.data.sort((a, b) => a.path_Index - b.path_Index);
    if (ordered.some((node, index) => node.path_Index !== index)) return;
    const nodes = ordered.map(node => {
        const m = sourceEntityMatrix({ angles: node.angles });
        const rotate = ([x, y, z]: number[]): [number, number, number] => [
            m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z,
        ];
        return { origin: node.origin, incoming: rotate(node.in_tangent_local), outgoing: rotate(node.out_tangent_local) };
    });
    const train: HideoutTrain = { nodes, speed: lead.speed, cars: [] };
    const byName = new Map<string, HideoutTrain['cars'][number]>();
    let car: typeof lead | undefined = lead;
    let offset = 0;
    while (car && !byName.has(car.targetname) && train.cars.length < 64) {
        const entry = { matrix: sourceEntityMatrix(car), offset, instances: [], particles: [] };
        train.cars.push(entry);
        byName.set(car.targetname, entry);
        const previous: typeof lead = car;
        car = movers.find(item => item.path_name === lead.path_name && item.follow_other_mover_entity === previous.targetname);
        if (car) {
            // -1 means keep the authored separation between mover origins.
            const distance = car.follow_other_mover_distance;
            offset += distance && distance > 0 ? distance : Math.hypot(...car.origin.map((v, i) => v - previous.origin[i]));
        }
    }
    const parents = new Map(entities.flatMap(item => typeof item.targetname === 'string' && item.targetname && item.parentname
        ? [[item.targetname, item.parentname] as const] : []));
    return { train, parentCar(name: string | undefined) {
        // Passengers can be parented to the wagon prop rather than its mover.
        for (let i = 0; name && i <= parents.size; i++) {
            const car = byName.get(name);
            if (car) return car;
            name = parents.get(name);
        }
    } };
}
