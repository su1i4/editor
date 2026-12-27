'use client';

import { aiJobSchema, consentSchema, CONSENT_VERSION, readTranscript, speechStateSchema, type AiJob, type ConsentScope, type CreateAiJob, type MediaRef, type SpeechState, type Transcript } from '@editor/schema';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { z } from 'zod';
import { api } from '@/shared/api/client';
import { every } from '@/shared/api/events';

export const speechKeys = {
  all: ['speech'] as const,
  project: (projectId: string) => ['speech', projectId] as const,
  file: (id: string) => ['transcript', id] as const,
  consents: (workspaceId: string) => ['ai-consents', workspaceId] as const,
};
export const speechBusy = (j: AiJob) => j.status === 'queued' || j.status === 'running';

/** Идёт ли расшифровка, что готово и работает ли сервис. */
export const useSpeech = (projectId: string) =>
  useQuery({
    queryKey: speechKeys.project(projectId),
    queryFn: ({ signal }) => api(`/projects/${projectId}/ai/speech`, { schema: speechStateSchema, signal }),
    // Ссылки на файлы живут не меньше получаса.
    refetchInterval: (q) => (q.state.data?.jobs.some(speechBusy) ? every(2000) : 20 * 60_000),
  });

/** Слова всех расшифрованных файлов проекта, по id файла в документе. Каждая расшифровка скачивается один раз. */
export function useTranscripts(state: SpeechState | undefined, refs: Readonly<Record<string, MediaRef>>): { transcripts: Record<string, Transcript>; loading: boolean } {
  const list = useMemo(() => state?.transcripts ?? [], [state]);
  return useQueries({
    queries: list.map((t) => ({
      queryKey: speechKeys.file(t.id), staleTime: Infinity, gcTime: Infinity,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const r = await fetch(t.url, { signal });
        if (!r.ok) throw new Error(`Расшифровка не скачалась: ${r.status}`);
        return readTranscript(await r.json());
      },
    })),
    combine: useMemo(() => {
      const byAsset = new Map(Object.values(refs).map((r) => [r.assetId, r.id]));
      let last: { data: (Transcript | undefined)[]; out: { transcripts: Record<string, Transcript>; loading: boolean } } | null = null;
      return (results: { data: Transcript | undefined; isPending: boolean }[]) => {
        const data = results.map((r) => r.data);
        // Тот же ответ возвращаем тем же объектом: на нём держатся расчёты по всем словам.
        if (last && last.data.length === data.length && data.every((d, i) => d === last!.data[i])) return last.out;
        const transcripts: Record<string, Transcript> = {};
        data.forEach((d, i) => { const id = byAsset.get(list[i]!.assetId); if (d && id) transcripts[id] = d; });
        last = { data, out: { transcripts, loading: results.some((r) => r.isPending) } };
        return last.out;
      };
    }, [list, refs]),
  });
}

export const startSpeech = (projectId: string, body: CreateAiJob) => api(`/projects/${projectId}/ai/jobs`, { method: 'POST', body, schema: z.array(aiJobSchema) });
export const cancelSpeech = (projectId: string, id: string) => api(`/projects/${projectId}/ai/jobs/${id}/cancel`, { method: 'POST', schema: aiJobSchema });

export const useConsents = (workspaceId: string) =>
  useQuery({ queryKey: speechKeys.consents(workspaceId), queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/ai/consents`, { schema: z.array(consentSchema), signal }) });
export const giveConsent = (workspaceId: string, scope: ConsentScope) => api(`/workspaces/${workspaceId}/ai/consents`, { method: 'POST', body: { scope, version: CONSENT_VERSION }, schema: z.array(consentSchema) });
export const revokeConsent = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/ai/consents/${id}`, { method: 'DELETE' });
