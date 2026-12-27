import { z } from 'zod';
import { effectSchema, maskSchema } from './document.js';

/** Таблицы цвета и свои наборы эффектов: договор api и web. */
const line = (max: number) => z.string().trim().min(1).max(max).refine((s) => !s.includes('\0'));

export const CUBE_MAX_BYTES = 9_000_000;
export const createLutSchema = z.object({ name: line(200), cube: z.string().min(1).max(CUBE_MAX_BYTES).refine((s) => !s.includes('\0')) });
export const lutSchema = z.object({ id: z.string(), name: z.string() });
export type LutInfo = z.infer<typeof lutSchema>;
export const lutFileSchema = z.object({ cube: z.string() });

export const createEffectPresetSchema = z.object({
  name: line(100), shared: z.boolean().default(false), effects: z.array(effectSchema).min(1).max(50), masks: z.array(maskSchema).max(32).default([]),
});
export const effectPresetSchema = z.object({ id: z.string(), name: z.string(), shared: z.boolean(), mine: z.boolean(), effects: z.array(effectSchema), masks: z.array(maskSchema) });
export type EffectPreset = z.infer<typeof effectPresetSchema>;
