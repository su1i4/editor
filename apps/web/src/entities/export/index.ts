'use client';

import { exportSchema, exportUrlSchema, presetSchema, type CreateExport, type ExportRecord, type ExportSettings } from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';
import { every } from '@/shared/api/events';

export const exportKeys = {
  list: (projectId: string) => ['exports', projectId] as const,
  presets: (workspaceId: string) => ['export-presets', workspaceId] as const,
};

const active = (e: ExportRecord) => e.status === 'queued' || e.status === 'running';

export const useExports = (projectId: string) =>
  useQuery({
    queryKey: exportKeys.list(projectId),
    queryFn: ({ signal }) => api(`/projects/${projectId}/exports`, { schema: z.array(exportSchema), signal }),
    refetchInterval: (q) => (q.state.data?.some((e) => e.runner === 'server' && active(e)) ? every(2000) : false),
  });

export const createExport = (projectId: string, body: CreateExport) => api(`/projects/${projectId}/exports`, { method: 'POST', body, schema: exportSchema });
export const cancelExport = (projectId: string, id: string) => api(`/projects/${projectId}/exports/${id}/cancel`, { method: 'POST' });
export const removeExport = (projectId: string, id: string) => api(`/projects/${projectId}/exports/${id}`, { method: 'DELETE' });
export const exportUrl = async (projectId: string, id: string) => (await api(`/projects/${projectId}/exports/${id}/url`, { schema: exportUrlSchema })).url;

export const usePresets = (workspaceId: string) =>
  useQuery({
    queryKey: exportKeys.presets(workspaceId),
    queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/export-presets`, { schema: z.array(presetSchema), signal }),
  });
export const addPreset = (workspaceId: string, body: { name: string; shared: boolean; settings: ExportSettings }) =>
  api(`/workspaces/${workspaceId}/export-presets`, { method: 'POST', body, schema: presetSchema });
export const removePreset = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/export-presets/${id}`, { method: 'DELETE' });
