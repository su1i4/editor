'use client';

import { meSchema, sessionInfoSchema } from '@editor/schema';
import { useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/shared/api/client';

export const useMe = () =>
  useQuery({ queryKey: ['me'], queryFn: ({ signal }) => api('/me', { schema: meSchema, signal }), staleTime: 60_000 });

export const useSessions = () =>
  useQuery({ queryKey: ['me', 'sessions'], queryFn: ({ signal }) => api('/me/sessions', { schema: z.array(sessionInfoSchema), signal }) });

/** После выхода на экране не должно остаться чужих данных, поэтому страница грузится заново. */
export const useLogout = () =>
  useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => location.assign('/login'),
  });
