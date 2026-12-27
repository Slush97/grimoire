import { describe, expect, it } from 'vitest';
import { hideoutProp, modelEntitySchema, readHideoutTrain, renderableModelEntity, sourceEntityMatrix } from './source2Entity';
import { readMapParticles } from './hideoutParticles';

describe('compiled model entities', () => {
    it('accepts typed vectors and legacy string vectors at the data boundary', () => {
        expect(modelEntitySchema.parse({ rendercolor: '62 155 119', origin: [1, 2, 3] })).toEqual({ rendercolor: [62, 155, 119], origin: [1, 2, 3] });
        expect(modelEntitySchema.safeParse({ rendercolor: '1 nope 3' }).success).toBe(false);
    });

    it('accepts string and numeric booleans from untyped Hammer entities', () => {
        expect(modelEntitySchema.parse({ StartDisabled: '0' }).StartDisabled).toBe(false);
        expect(modelEntitySchema.parse({ StartDisabled: '1' }).StartDisabled).toBe(true);
        expect(modelEntitySchema.parse({ StartDisabled: 'false' }).StartDisabled).toBe(false);
        expect(modelEntitySchema.parse({ StartDisabled: 'true' }).StartDisabled).toBe(true);
        expect(modelEntitySchema.parse({ StartDisabled: 0 }).StartDisabled).toBe(false);
        expect(modelEntitySchema.parse({ StartDisabled: 1 }).StartDisabled).toBe(true);
        expect(modelEntitySchema.safeParse({ StartDisabled: 'maybe' }).success).toBe(false);
    });

    it('composes Source yaw, pitch and nonuniform scale before translation', () => {
        const matrix = sourceEntityMatrix({ origin: [10, 20, 30], angles: [90, 90, 0], scales: [2, 3, 4] });
        // A forward point pitches down; the left axis yaws toward negative X.
        expect(matrix[0]).toBeCloseTo(0); expect(matrix[1]).toBeCloseTo(0); expect(matrix[2]).toBeCloseTo(-2);
        expect(matrix[4]).toBeCloseTo(-3); expect(matrix[5]).toBeCloseTo(0); expect(matrix[6]).toBeCloseTo(0);
        expect(matrix.slice(12)).toEqual([10, 20, 30, 1]);
    });

    it('uses render state, excluding disabled props and non-rendering trigger models', () => {
        const prop = { model: 'models/a.vmdl', origin: [1, 2, 3], renderamt: 255 };
        expect(renderableModelEntity(modelEntitySchema.parse(prop))).toBe(true);
        expect(renderableModelEntity(modelEntitySchema.parse({ ...prop, StartDisabled: true }))).toBe(false);
        expect(renderableModelEntity(modelEntitySchema.parse({ ...prop, renderamt: 0 }))).toBe(false);
        expect(renderableModelEntity(modelEntitySchema.parse({ model: prop.model, origin: prop.origin }))).toBe(false);
    });
});

describe('hideout movers and familiar spawn points', () => {
    const lead = { classname: 'func_mover', targetname: 'engine', path_name: 'track', origin: [0, 0, 0], speed: 100 };
    const path = { classname: 'path_mover', targetname: 'track', hammerUniqueId: 'map:17', closed_loop: '1' };
    const nodes = [2, 0, 1].map(i => ({
        classname: 'path_node_mover', path_Index: i, path_uniqueid: 'map:17', origin: [i * 80, i * i, 0],
        angles: [0, 90, 0], in_tangent_local: [-10, 0, 0], out_tangent_local: [15, 0, 0],
    }));
    const props = [
        { classname: 'prop_dynamic', model: 'models/winter/winter_01_toy_locomotive_01.vmdl', renderamt: 255, origin: lead.origin, parentname: 'engine' },
        { classname: 'prop_dynamic', targetname: 'wagon', parentname: 'rear' },
        { ...lead, targetname: 'rear', origin: [0, -40, 0], follow_other_mover_entity: 'middle', follow_other_mover_distance: 37 },
        { ...lead, targetname: 'middle', origin: [3, -4, 0], follow_other_mover_entity: 'engine', follow_other_mover_distance: -1 },
        lead,
    ];
    const entities = (list: unknown[]) => list.map(item => modelEntitySchema.passthrough().parse(item));

    it('resolves out-of-order knots and mover chains, rotates handles and preserves the two spacing modes', () => {
        const parsed = readHideoutTrain(entities([...props, ...nodes, path, { ...nodes[0], path_uniqueid: 'unrelated' }]));
        expect(parsed?.train.speed).toBe(100);
        expect(parsed?.train.nodes.map(node => node.origin[0])).toEqual([0, 80, 160]);
        expect(parsed?.train.nodes[0].outgoing[1]).toBeCloseTo(15);
        expect(parsed?.train.nodes[0].incoming[0]).toBeCloseTo(0);
        expect(parsed?.train.cars.map(car => car.offset)).toEqual([0, 5, 42]);
        expect(parsed?.parentCar('wagon')).toBe(parsed?.train.cars[2]);
        expect(parsed?.parentCar('engine')).toBe(parsed?.train.cars[0]);
        expect(parsed?.parentCar('unknown')).toBeUndefined();
    });

    it('leaves the optional train out on non-winter maps, incomplete paths and invalid node numbering', () => {
        expect(readHideoutTrain([])).toBeUndefined();
        expect(readHideoutTrain(entities([...props, ...nodes, { ...path, closed_loop: false }]))).toBeUndefined();
        expect(readHideoutTrain(entities([...props, path, nodes[0], nodes[0], nodes[1]]))).toBeUndefined();
        expect(readHideoutTrain(entities([...props, path, nodes[0], nodes[2]]))).toBeUndefined();
    });

    it('keeps a delayed map-start lamp on its mover without starting unrelated gameplay effects', () => {
        const movers = readHideoutTrain(entities([...props, ...nodes, path]));
        const lamp = { classname: 'info_particle_system', effect_name: 'particles/train_light.vpcf',
            origin: [0, 10, 20], start_active: '0', targetname: 'headlight', parentname: 'engine' };
        const [light, other] = readMapParticles([lamp, { ...lamp, targetname: 'triggered' }], movers, new Map([['headlight', 1]]));
        expect(light).toMatchObject({ startActive: true, issues: [] });
        expect(movers?.train.cars[0].particles).toEqual([{ id: light.id, delay: 1 }]);
        expect(other.startActive).toBe(false);
        expect(readMapParticles([lamp])[0].startActive).toBe(false);
    });

    it('spawns the idle rig at the authored transform without requiring a holiday mover', () => {
        const helper = modelEntitySchema.parse({ classname: 'info_citadel_familiar_helper', origin: '1 2 3', angles: '0 87 0', scales: '1 1 1', parentname: 'wagon' });
        expect(hideoutProp(helper)).toMatchObject({ ...helper, model: 'models/abilities/familiar/familiar_helper_npc.vmdl',
            renderamt: 255, StartingAnim: 'hideout_helper_idle', StartingAnimationLoopMode: 'ANIM_LOOP_MODE_LOOPING' });
        expect(hideoutProp({ ...helper, StartDisabled: true })).toBeUndefined();
        expect(hideoutProp({ classname: 'info_citadel_familiar_helper' })).toBeUndefined();
    });
});
