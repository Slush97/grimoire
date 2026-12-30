import { z } from 'zod';
import { PERFORMANCE_LAYERS } from '../services/performancePolicy';

// Never accept renderer-supplied operations, files, hardware or approvals.
export const performanceRequest = z.object({
    presetId: z.string().max(100).optional(),
    version: z.string().max(128).nullable().optional(),
    videoVariant: z.string().max(100).nullable().optional(),
    optIns: z.array(z.string().max(128)).max(200).optional(),
    safetyShield: z.boolean().optional(),
    allowDisplayOverrides: z.boolean().optional(),
    layers: z.record(z.enum(PERFORMANCE_LAYERS), z.boolean()).optional(),
    allowedKeys: z.array(z.string().max(256)).max(500).optional(),
    resetOverrides: z.boolean().optional(),
    restoreVideo: z.boolean().optional(),
    replaceLayers: z.boolean().optional(),
    pinnedUpdates: z.record(z.string().max(128), z.object({
        value: z.string().max(1024).nullable().optional(),
        enabled: z.boolean().optional(),
    })).optional(),
}).strict();
