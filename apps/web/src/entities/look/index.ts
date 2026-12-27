'use client';

import { effectPresetSchema, lutFileSchema, lutSchema, parseCube, type Effect, type Lut, type Mask } from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';

export const lookKeys = { luts: (w: string) => ['luts', w] as const, presets: (w: string) => ['effect-presets', w] as const };

export const useLuts = (workspaceId: string) =>
  useQuery({ queryKey: lookKeys.luts(workspaceId), queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/luts`, { schema: z.array(lutSchema), signal }) });
export const loadLut = async (workspaceId: string, id: string): Promise<Lut> => parseCube((await api(`/workspaces/${workspaceId}/luts/${id}`, { schema: lutFileSchema })).cube);
export const addLut = (workspaceId: string, name: string, cube: string) => api(`/workspaces/${workspaceId}/luts`, { method: 'POST', body: { name, cube }, schema: lutSchema });
export const removeLut = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/luts/${id}`, { method: 'DELETE' });

export const useEffectPresets = (workspaceId: string) =>
  useQuery({ queryKey: lookKeys.presets(workspaceId), queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/effect-presets`, { schema: z.array(effectPresetSchema), signal }) });
export const addEffectPreset = (workspaceId: string, body: { name: string; shared: boolean; effects: Effect[]; masks: Mask[] }) =>
  api(`/workspaces/${workspaceId}/effect-presets`, { method: 'POST', body, schema: effectPresetSchema });
export const removeEffectPreset = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/effect-presets/${id}`, { method: 'DELETE' });
