'use client';

import { SCOPES } from '@editor/engine';
import type { Project } from '@editor/schema';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { SIDES, useEditor, useEditorState } from '@/features/editor';
import { useAssistant } from '@/entities/assistant';
import { Assistant } from '../assistant';
import { Captions } from '../captions';
import { Checks } from '../checks';
import { ColorPanel } from '../color';
import { Effects } from '../effects';
import { Inspector } from '../inspector';
import { Loudness } from './loudness';
import { Mixer } from '../mixer';
import { Monitor } from '../monitor';
import { Titles } from '../titles';
import { TranscriptPanel } from '../transcript';

/** Место рядом с Program: исходник, свойства, эффекты и приборы. Source не выгружаем, его плеер готовится долго. */
export function SidePanel({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const { workspaceId } = project;
  const t = useTranslations('look');
  const s = useEditor();
  const side = useEditorState((x) => x.side);
  // «Без ИИ»: помощника нет совсем, даже закрытой вкладкой (AS-02).
  const on = (useAssistant(project.id).data?.mode ?? 'off') !== 'off';
  return (
    <div data-side className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] bg-panel">
      <div className="flex gap-0.5 overflow-x-auto border-b border-line px-2 pt-1" role="tablist">
        {SIDES.filter((x) => x !== 'assistant' || on).map((x) => (
          <button key={x} type="button" role="tab" aria-selected={x === side} onClick={() => s.setSide(x)} className="border-b-2 border-transparent px-2.5 py-1 text-sm text-muted hover:text-text aria-selected:border-accent aria-selected:text-text">{t(`sides.${x}`)}</button>
        ))}
      </div>
      {side === 'assistant' && on && <div className="min-h-0"><Assistant project={project} readOnly={readOnly} /></div>}
      <div className={`grid min-h-0 min-w-0 ${side === 'source' ? '' : 'hidden'}`}><Monitor which="source" /></div>
      {side === 'props' && <div className="min-h-0"><Inspector workspaceId={workspaceId} readOnly={readOnly} /></div>}
      {side === 'titles' && <div className="min-h-0"><Titles readOnly={readOnly} /></div>}
      {side === 'text' && <div className="min-h-0"><TranscriptPanel project={project} readOnly={readOnly} /></div>}
      {side === 'captions' && <div className="min-h-0"><Captions project={project} readOnly={readOnly} /></div>}
      {side === 'effects' && <div className="min-h-0"><Effects workspaceId={workspaceId} readOnly={readOnly} /></div>}
      {side === 'color' && <div className="min-h-0"><ColorPanel readOnly={readOnly} /></div>}
      {side === 'mixer' && <div className="min-h-0"><Mixer readOnly={readOnly} /></div>}
      {side === 'checks' && <div className="min-h-0"><Checks project={project} readOnly={readOnly} /></div>}
      {side === 'scopes' && <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]"><Scopes /><Loudness /></div>}
    </div>
  );
}

function Scopes() {
  const t = useTranslations('look');
  const s = useEditor();
  const kind = useEditorState((x) => x.scope);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (s.scopeCanvas) host.current!.append(s.scopeCanvas); }, [s]);
  const scale = kind === 'vector' ? [] : kind === 'histogram' ? [] : ['100', '75', '50', '25', '0'];
  return (
    <div className="flex min-h-0 flex-col gap-2 p-3">
      <select aria-label={t('scope')} value={kind} onChange={(e) => s.setScope(e.target.value as typeof kind)} className="h-8 self-start rounded bg-raised px-1.5 text-sm">
        {SCOPES.map((k) => <option key={k} value={k}>{t(`scopes.${k}`)}</option>)}
      </select>
      <div className="flex min-h-0 flex-1 gap-1.5">
        {scale.length > 0 && <div className="flex flex-col justify-between py-0 text-right text-xs leading-none text-muted tabular-nums" aria-hidden>{scale.map((v) => <span key={v}>{v}</span>)}</div>}
        <div ref={host} role="img" aria-label={t(`scopes.${kind}`)} className="min-h-0 min-w-0 flex-1 *:size-full! *:object-fill!" />
      </div>
    </div>
  );
}
