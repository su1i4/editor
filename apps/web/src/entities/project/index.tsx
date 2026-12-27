'use client';

import { documentSchema, projectPageSchema, projectSchema, type Project, type ProjectState } from '@editor/schema';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import { api } from '@/shared/api/client';

export const projectKeys = {
  all: ['projects'] as const,
  list: (workspaceId: string, state: ProjectState, search: string) => ['projects', 'list', workspaceId, state, search] as const,
  one: (id: string) => ['projects', id] as const,
  document: (id: string) => ['projects', id, 'document'] as const,
};

export const useProjects = (workspaceId: string, state: ProjectState, search: string) =>
  useInfiniteQuery({
    queryKey: projectKeys.list(workspaceId, state, search),
    initialPageParam: '',
    placeholderData: (previous) => previous,
    getNextPageParam: (page: z.output<typeof projectPageSchema>) => page.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const q = new URLSearchParams({ state });
      if (search) q.set('search', search);
      if (pageParam) q.set('cursor', pageParam);
      return api(`/workspaces/${workspaceId}/projects?${q}`, { schema: projectPageSchema, signal });
    },
  });

export const useProject = (id: string) =>
  useQuery({ queryKey: projectKeys.one(id), queryFn: ({ signal }) => api(`/projects/${id}`, { schema: projectSchema, signal }) });

export const useProjectDocument = (id: string) =>
  useQuery({ queryKey: projectKeys.document(id), queryFn: ({ signal }) => api(`/projects/${id}/document`, { schema: documentSchema, signal }),
    // Дальше документ ведёт DocumentWriter. Фоновое обновление стёрло бы несохранённую правку.
    staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false,
  });

/** Рамка в настоящих пропорциях кадра: вертикальный ролик видно с первого взгляда. */
export function FrameShape({ summary, className = '' }: { summary: Pick<Project['summary'], 'width' | 'height'>; className?: string }) {
  return (
    <div className={`aspect-video bg-black ${className}`} aria-hidden>
      <svg viewBox={`0 0 ${summary.width} ${summary.height}`} className="size-full">
        <rect width={summary.width} height={summary.height} className="fill-panel stroke-line stroke-1" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

export const formatFps = (fps: number) => String(Math.round(fps * 1000) / 1000);
