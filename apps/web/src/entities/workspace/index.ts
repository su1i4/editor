'use client';

import { invitationSchema, memberSchema, workspaceSchema } from '@editor/schema';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';

export const workspaceKeys = {
  all: ['workspaces'] as const,
  members: (id: string) => ['workspaces', id, 'members'] as const,
  invitations: (id: string) => ['workspaces', id, 'invitations'] as const,
};

export const useWorkspaces = () =>
  useQuery({ queryKey: workspaceKeys.all, queryFn: ({ signal }) => api('/workspaces', { schema: z.array(workspaceSchema), signal }) });

export const useMembers = (id: string) =>
  useQuery({ queryKey: workspaceKeys.members(id), queryFn: ({ signal }) => api(`/workspaces/${id}/members`, { schema: z.array(memberSchema), signal }) });

export const useInvitations = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: workspaceKeys.invitations(id),
    enabled,
    queryFn: ({ signal }) => api(`/workspaces/${id}/invitations`, { schema: z.array(invitationSchema), signal }),
  });
