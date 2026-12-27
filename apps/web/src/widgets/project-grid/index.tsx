'use client';

import type { Project } from '@editor/schema';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { formatFps, FrameShape } from '@/entities/project';
import { ProjectActions } from '@/features/project-actions';
import { formatAgo, formatDay } from '@/shared/lib/dates.mjs';

export function ProjectGrid({ projects, onError }: { projects: Project[]; onError: (text: string) => void }) {
  return (
    <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {projects.map((p) => <Card key={p.id} project={p} onError={onError} />)}
    </ul>
  );
}

function Card({ project: p, onError }: { project: Project; onError: (text: string) => void }) {
  const t = useTranslations('projects');
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 });
  return (
    <li className="relative rounded-lg bg-panel hover:bg-raised">
      <FrameShape summary={p.summary} className="rounded-t-lg p-3" />
      <div className="flex items-start gap-2 p-3">
        <div className="min-w-0 flex-1">
          {/* Обычная ссылка: страница проекта открывается с изоляцией для движка. */}
          <a href={`/projects/${p.id}`} className="block truncate font-medium after:absolute after:inset-0 after:rounded-lg">{p.name}</a>
          <p className="text-sm text-muted">{p.summary.width}×{p.summary.height}, {t('fps', { fps: formatFps(p.summary.fps) })}</p>
          <p className="text-sm text-muted">
            {p.purgeAt
              ? t('purge', { when: formatDay(new Date(p.purgeAt), locale) })
              : t('updated', { when: formatAgo(new Date(p.updatedAt), now, locale) })}
          </p>
        </div>
        <div className="relative"><ProjectActions project={p} onError={onError} /></div>
      </div>
    </li>
  );
}
