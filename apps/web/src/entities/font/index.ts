'use client';

import { fontInfoSchema } from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api, apiBytes } from '@/shared/api/client';

export const fontKeysOf = (w: string) => ['fonts', w] as const;
export const useFonts = (workspaceId: string) =>
  useQuery({ queryKey: fontKeysOf(workspaceId), queryFn: ({ signal }) => api(`/workspaces/${workspaceId}/fonts`, { schema: z.array(fontInfoSchema), signal }) });
/** Ключ g:inter/0 из витрины или u:<id> свой. */
export const loadFont = (workspaceId: string, key: string) =>
  apiBytes(key.startsWith('g:') ? `/fonts/${key.slice(2)}` : `/workspaces/${workspaceId}/fonts/${key.slice(2)}`);
export const addFont = (workspaceId: string, file: Blob) => api(`/workspaces/${workspaceId}/fonts`, { method: 'POST', body: file, schema: fontInfoSchema });
export const removeFont = (workspaceId: string, id: string) => api(`/workspaces/${workspaceId}/fonts/${id}`, { method: 'DELETE' });
