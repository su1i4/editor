'use client';

import { assetSchema, assetUrlsSchema, usageSchema, type Asset } from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';
import { every } from '@/shared/api/events';

export const assetKeys = {
  project: (projectId: string) => ['assets', projectId] as const,
  urls: (assetId: string) => ['assets', 'urls', assetId] as const,
  usage: (workspaceId: string) => ['usage', workspaceId] as const,
};

const busy = (a: Asset) => a.status === 'queued' || a.status === 'processing';

export const useProjectAssets = (projectId: string) =>
  useQuery({
    queryKey: assetKeys.project(projectId),
    queryFn: ({ signal }) => api(`/projects/${projectId}/assets`, { schema: z.array(assetSchema), signal }),
    refetchInterval: (q) => (q.state.data?.some(busy) ? every(2000) : 20 * 60_000),
  });

export const useAssetUrls = (workspaceId: string, assetId: string, enabled: boolean) =>
  useQuery({
    queryKey: assetKeys.urls(assetId),
    enabled,
    // Ссылки живут не меньше получаса.
    staleTime: 20 * 60_000,
    queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/assets/${assetId}/urls`, { schema: assetUrlsSchema, signal }),
  });

export const useUsage = (workspaceId: string | undefined) =>
  useQuery({
    queryKey: assetKeys.usage(workspaceId ?? ''),
    enabled: !!workspaceId,
    queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/usage`, { schema: usageSchema, signal }),
  });

export function formatSize(bytes: number, locale: string): string {
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  const latin = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1000 && i < 4) { n /= 1024; i++; }
  return `${n.toLocaleString(locale === 'ky' ? 'ru' : locale, { maximumFractionDigits: n < 10 && i > 1 ? 1 : 0 })} ${(locale === 'en' ? latin : units)[i]}`;
}
