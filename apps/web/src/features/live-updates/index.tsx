'use client';

import type { Asset, ExportRecord, SpeechState } from '@editor/schema';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { speechKeys } from '@/entities/speech';
import { listenServer } from '@/shared/api/events';

/** Раскладывает события сервера по спискам. Ход правим на месте, а перемену состояния перечитываем. */
export function LiveUpdates() {
  const client = useQueryClient();
  // На страницах входа слушать некого.
  const inside = /^\/(projects|workspaces|settings)/.test(usePathname());
  useEffect(() => {
    if (!inside) return;
    const due = new Map<string, ReturnType<typeof setTimeout>>();
    // Двести файлов заканчивают обработку почти разом: перечитываем список один раз, а не двести.
    const reread = (...key: string[]) => {
      const name = key.join('/');
      if (!due.has(name)) due.set(name, setTimeout(() => { due.delete(name); void client.invalidateQueries({ queryKey: key }); }, 400));
    };
    const off = listenServer((e) => {
      if (e.job === 'export') {
        let known = false;
        client.setQueriesData<ExportRecord[]>({ queryKey: ['exports'] }, (list) => list?.map((x) => { if (x.id !== e.id || x.status !== e.status) return x; known = true; return { ...x, progress: e.progress }; }));
        if (!known) reread('exports');
      } else if (e.job === 'speech') {
        let known = false;
        client.setQueriesData<SpeechState>({ queryKey: speechKeys.all }, (s) => (s && Array.isArray(s.jobs) ? { ...s, jobs: s.jobs.map((j) => { if (j.id !== e.id || j.status !== e.status) return j; known = true; return { ...j, progress: e.progress }; }) } : s));
        if (!known) reread(...speechKeys.all);
      } else {
        let known = false;
        client.setQueriesData<Asset[]>({ queryKey: ['assets'], predicate: (q) => q.queryKey.length === 2 }, (list) => (Array.isArray(list) ? list.map((a) => { if (a.id !== e.assetId || e.status !== 'running' || a.status !== 'processing') return a; known = true; return { ...a, progress: e.progress }; }) : list));
        if (!known) reread('assets');
      }
    }, () => { reread('exports'); reread('assets'); reread(...speechKeys.all); });
    return () => { off(); for (const t of due.values()) clearTimeout(t); };
  }, [client, inside]);
  return null;
}
