'use client';

import {
  aiSettingsSchema, aiStateSchema, foundSchema, materialStateSchema, memorySchema, openRun, runSchema, shotsSchema, threadSchema,
  type AiSettings, type CreateRun, type MaterialState, type Memory, type Prepare, type Run,
} from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';
import { every } from '@/shared/api/events';

export const assistantKeys = {
  all: ['assistant'] as const,
  state: (projectId: string) => ['assistant', projectId, 'state'] as const,
  threads: (projectId: string) => ['assistant', projectId, 'threads'] as const,
  runs: (projectId: string, threadId: string) => ['assistant', projectId, 'runs', threadId] as const,
  material: (projectId: string) => ['assistant', projectId, 'material'] as const,
  shots: (projectId: string) => ['assistant', projectId, 'shots'] as const,
  settings: (workspaceId: string) => ['ai-settings', workspaceId] as const,
  memory: (workspaceId: string) => ['ai-memory', workspaceId] as const,
};
const memories = z.array(memorySchema.extend({ projectId: z.string().nullable() }));

export const useAssistant = (projectId: string) =>
  useQuery({ queryKey: assistantKeys.state(projectId), queryFn: ({ signal }) => api(`/projects/${projectId}/ai`, { schema: aiStateSchema, signal }), refetchInterval: (q) => (q.state.data && q.state.data.mode !== 'off' ? 60_000 : false) });
export const setAssistant = (projectId: string, body: { mode?: 'off' | 'assist'; quality?: 'fast' | 'careful' }) => api(`/projects/${projectId}/ai`, { method: 'PUT', body, schema: aiStateSchema });

export const useAiSettings = (workspaceId: string) => useQuery({ queryKey: assistantKeys.settings(workspaceId), queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/ai/settings`, { schema: aiSettingsSchema, signal }) });
export const saveAiSettings = (workspaceId: string, body: AiSettings) => api(`/workspaces/${workspaceId}/ai/settings`, { method: 'PUT', body, schema: aiSettingsSchema });
/** AS-02. Владелец скрыл кнопки с ИИ: их нет ни у кого в пространстве. Пока не знаем, не показываем. */
export const useAiHidden = (workspaceId: string): boolean => useAiSettings(workspaceId).data?.hidden ?? true;

export const useThreads = (projectId: string) => useQuery({ queryKey: assistantKeys.threads(projectId), queryFn: ({ signal }) => api(`/projects/${projectId}/ai/threads`, { schema: z.array(threadSchema), signal }) });
export const useRuns = (projectId: string, threadId: string | null) =>
  useQuery({
    queryKey: assistantKeys.runs(projectId, threadId ?? ''), enabled: !!threadId,
    queryFn: ({ signal }) => api(`/projects/${projectId}/ai/threads/${threadId}/runs`, { schema: z.array(runSchema), signal }),
    refetchInterval: (q) => (q.state.data?.some((r) => openRun(r.status)) ? every(2000) : false),
  });
const act = (projectId: string, id: string, what: string, body?: unknown): Promise<Run> => api(`/projects/${projectId}/ai/runs/${id}/${what}`, { method: 'POST', ...(body === undefined ? {} : { body }), schema: runSchema });
export const createRun = (projectId: string, body: CreateRun): Promise<Run> => api(`/projects/${projectId}/ai/runs`, { method: 'POST', body, schema: runSchema });
export const answerRun = (projectId: string, id: string, text: string) => act(projectId, id, 'answer', { text });
export const approveRun = (projectId: string, id: string) => act(projectId, id, 'approve');
export const cancelRun = (projectId: string, id: string) => act(projectId, id, 'cancel');
export const resumeRun = (projectId: string, id: string, baseVersion: number) => act(projectId, id, 'resume', { baseVersion });
export const acceptRun = (projectId: string, id: string, how: 'here' | 'version' | 'no') => act(projectId, id, 'accept', { how });

export const materialBusy = (m: MaterialState | undefined) => !!m?.jobs.some((j) => j.status === 'queued' || j.status === 'running');
export const useMaterial = (projectId: string, enabled = true) =>
  useQuery({ queryKey: assistantKeys.material(projectId), enabled, queryFn: ({ signal }) => api(`/projects/${projectId}/ai/material`, { schema: materialStateSchema, signal }), refetchInterval: (q) => (materialBusy(q.state.data) ? every(2000) : false) });
export const prepareMaterial = (projectId: string, body: Prepare) => api(`/projects/${projectId}/ai/material`, { method: 'POST', body, schema: materialStateSchema });
export const loadShots = (projectId: string) => api(`/projects/${projectId}/ai/shots`, { schema: shotsSchema });
export const searchMaterial = (projectId: string, query: string, signal: AbortSignal) => api(`/projects/${projectId}/ai/search`, { method: 'POST', body: { query }, schema: foundSchema, signal });

export const useMemory = (workspaceId: string, enabled = true) => useQuery({ queryKey: assistantKeys.memory(workspaceId), enabled, queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/ai/memory`, { schema: memories, signal }) });
export const remember = (workspaceId: string, body: { scope: Memory['scope']; projectId?: string; text: string }) => api(`/workspaces/${workspaceId}/ai/memory`, { method: 'POST', body, schema: memories });
export const forget = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/ai/memory/${id}`, { method: 'DELETE' });
