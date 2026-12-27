'use client';

import { ticksToSeconds, type Asset } from '@editor/schema';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { formatSize, useAssetUrls } from '@/entities/asset';
import { formatFps } from '@/entities/project';
import { formatDay } from '@/shared/lib/dates.mjs';
import { Dialog } from '@/shared/ui';
import type { Entry } from './model';

export function clock(ticks: number): string {
  const s = Math.round(ticksToSeconds(ticks));
  const p = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}

export function PreviewDialog({ entry, workspaceId, onClose }: { entry: Entry | null; workspaceId: string; onClose: () => void }) {
  return (
    <Dialog open={entry !== null} title={entry?.name ?? ''} onClose={onClose} wide>
      {entry && <Preview key={entry.asset?.id ?? entry.id} entry={entry} workspaceId={workspaceId} />}
    </Dialog>
  );
}

function Preview({ entry, workspaceId }: { entry: Entry; workspaceId: string }) {
  const t = useTranslations('media.details');
  const { asset, local } = entry;
  const urls = useAssetUrls(workspaceId, asset?.id ?? '', !!asset?.hasProxy);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const file = !asset?.hasProxy ? local?.file : undefined;
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const [broken, setBroken] = useState(false);
  const src = urls.data?.proxy ?? localUrl;
  const kind = asset?.kind ?? entry.ref?.kind ?? local?.info.kind;
  const media = { src: src ?? undefined, crossOrigin: 'anonymous' as const, onError: () => setBroken(true) };
  return (
    <div className="grid gap-4">
      {src && kind && !broken ? (
        <>
          {kind === 'video' && <video {...media} controls autoPlay playsInline className="max-h-[55vh] w-full bg-black" />}
          {kind === 'audio' && <audio {...media} controls autoPlay className="w-full" />}
          {kind === 'image' && <img {...media} alt={entry.name} className="max-h-[55vh] w-full bg-black object-contain" />}
          <p className="text-sm text-muted">{urls.data?.proxy ? (kind === 'video' ? t('proxy') : null) : t('local')}</p>
        </>
      ) : (
        <p className="py-10 text-center text-muted">{t('noPreview')}</p>
      )}
      {asset?.meta && <Details asset={asset} />}
    </div>
  );
}

function Details({ asset }: { asset: Asset }) {
  const t = useTranslations('media.details');
  const locale = useLocale();
  const { video, audio, bitrate, camera, timecode, createdAt } = asset.meta!;
  const fps = video?.fps && formatFps(video.fps.num / video.fps.den);
  const rows: [string, string | undefined][] = [
    [t('codec'), video && `${video.codec}, ${video.width}×${video.height}`],
    [t('fps'), fps && (video.variableFps ? t('variable', { fps }) : fps)],
    [t('color'), video && [video.hdr ? `HDR ${video.hdr.toUpperCase()}` : video.primaries, t('depth', { bits: video.bitDepth })].filter(Boolean).join(', ')],
    [t('audio'), audio && t('channels', { codec: audio.codec, rate: audio.sampleRate / 1000, channels: audio.channels })],
    [t('bitrate'), bitrate ? `${(bitrate / 1e6).toFixed(1)} Mbit/s` : undefined],
    [t('camera'), camera],
    [t('timecode'), timecode],
    [t('shot'), createdAt && `${formatDay(new Date(createdAt), locale)} ${new Date(createdAt).getFullYear()}`],
    [t('size'), formatSize(asset.size, locale)],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([k, v]) => v && (
        <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>
      ))}
    </dl>
  );
}
