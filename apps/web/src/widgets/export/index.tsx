'use client';

import { checkExport, checkMontage, rangesOf, type Problem, type Range, type RangeKind } from '@editor/checks';
import { compileSequence, encodableVideo, measureScene, type Measured, type Scene } from '@editor/engine';
import {
  EXPORT_FORMAT_KEYS, EXPORT_FORMATS, EXPORT_PRESET_KEYS, EXPORT_PRESETS, estimateSize, exportSettingsSchema, formatTimecode, FRAME_RATE_KEYS, FRAME_RATES,
  QUALITIES, resolveExport, videoBitrate, type ExportRecord, type ExportSettings, type Project, type Sequence,
} from '@editor/schema';
import { sequenceEnd } from '@editor/timeline';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatSize } from '@/entities/asset';
import { useDocument } from '@/entities/document';
import { addPreset, cancelExport, createExport, exportKeys, exportUrl, removeExport, removePreset, useExports, usePresets } from '@/entities/export';
import { useEditor, useEditorState, type EditorSession } from '@/features/editor';
import {
  cancelLocal, download, enqueue, fontChecks, forgetLocal, lutChecks, proxyChecks, useExportQueue, type ExportJob, type LocalExport,
} from '@/features/export';
import { useErrorText } from '@/shared/api/use-error-text';
import { formatAgo } from '@/shared/lib/dates.mjs';
import { Button, Dialog, FormError, Menu, SelectField, TextField } from '@/shared/ui';

const HEIGHTS = [2160, 1440, 1080, 720, 480] as const;
const SECOND = 240_000;

/** Собирает задания из того, что сейчас на таймлайне. Дальнейшие правки в уже начатый экспорт не попадают. */
function makeJobs(s: EditorSession, project: Project, seq: Sequence, settings: ExportSettings, ranges: Range[], name: string, allowProxy: boolean): ExportJob[] {
  const scene = compileSequence(s.doc.document, seq, { captions: settings.captions });
  const base = {
    projectId: project.id, settings, version: s.doc.version, sources: s.specs(), luts: s.lutTables(), fonts: s.fontBytes(), allowProxy, forceCopy: s.program?.forceCopy ?? false,
    sequence: { id: seq.id, width: seq.width, height: seq.height, fps: seq.fps },
  };
  const stems = settings.stems && EXPORT_FORMATS[settings.format].kind === 'audio';
  const parts: { scene: Scene; suffix: string }[] = stems
    ? seq.trackOrder.map((t) => seq.tracks[t]!).filter((t) => t.kind === 'audio').flatMap((t) => {
        const audio = scene.audio!.filter((a) => seq.items[a.id]?.trackId === t.id);
        return audio.length ? [{ scene: { ...scene, audio }, suffix: ` ${t.name}` }] : [];
      })
    : [{ scene, suffix: '' }];
  return ranges.flatMap((r, i) => parts.map((p) => ({
    ...base, id: crypto.randomUUID(), scene: p.scene, from: r.from, to: r.to,
    name: `${name}${ranges.length > 1 ? ` ${String(i + 1).padStart(2, '0')}${r.name ? ` ${r.name}` : ''}` : ''}${p.suffix}`.slice(0, 200),
  })));
}

export function ExportDialogs({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('export');
  const s = useEditor();
  const kind = useEditorState((x) => (x.dialog?.kind === 'export' || x.dialog?.kind === 'exports' ? x.dialog.kind : null));
  const close = () => s.ui.setState((x) => (x.dialog?.kind === 'export' || x.dialog?.kind === 'exports' ? { dialog: null } : {}));
  const show = kind === 'export' && readOnly ? 'exports' : kind;
  return (
    <Dialog open={show !== null} title={show === 'exports' ? t('list') : t('title')} onClose={close} wide>
      {show === 'export' && <ExportForm project={project} />}
      {show === 'exports' && <ExportList project={project} readOnly={readOnly} />}
    </Dialog>
  );
}

const remembered = (projectId: string): { preset: string; settings: ExportSettings } => {
  try {
    const x = JSON.parse(localStorage.getItem(`export:${projectId}`) ?? 'null');
    if (x) return { preset: String(x.preset), settings: exportSettingsSchema.parse(x.settings) };
  } catch {
    // настройки из старой версии
  }
  return { preset: '', settings: exportSettingsSchema.parse({ format: 'h264' }) };
};

function ExportForm({ project }: { project: Project }) {
  const t = useTranslations('export');
  const locale = useLocale();
  const errorText = useErrorText();
  const s = useEditor();
  const queries = useQueryClient();
  const doc = useDocument(s.doc);
  const seq = doc.sequences[s.state.sequenceId]!;
  const [start] = useState(() => remembered(project.id));
  const [preset, setPreset] = useState(start.preset);
  const [settings, setSettings] = useState(start.settings);
  const [name, setName] = useState(seq.name);
  const [range, setRange] = useState<RangeKind>(s.marks.in !== null || s.marks.out !== null ? 'marks' : 'all');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [codecs, setCodecs] = useState<string[] | null>(null);
  const [proxies, setProxies] = useState<Problem[] | null>(null);

  const change = (p: Partial<ExportSettings>) => { setSettings({ ...settings, ...p }); setPreset(''); };
  const f = EXPORT_FORMATS[settings.format];
  const full = resolveExport(settings, seq);
  const scene = useMemo(() => compileSequence(doc, seq, { captions: settings.captions }), [doc, seq, settings.captions]);
  const ranges = useMemo(() => {
    const at = (k: RangeKind) => rangesOf(k, { end: sequenceEnd(seq), marks: s.marks, selected: s.selected(), markers: Object.values(seq.markers) });
    return { all: at('all'), marks: at('marks'), selection: at('selection'), markers: at('markers') };
  }, [seq, s]);
  const chosen = ranges[range];
  const seconds = chosen.reduce((n, r) => n + r.to - r.from, 0) / SECOND;
  const size = estimateSize(full, seconds);
  const nameOf = (id: string) => doc.mediaRefs[id]?.name ?? '';
  const valid = exportSettingsSchema.safeParse(settings).success;

  useEffect(() => {
    let on = true;
    void encodableVideo(full.width, full.height).then((c) => on && setCodecs(c), () => on && setCodecs([]));
    return () => { on = false; };
  }, [full.width, full.height]);
  useEffect(() => {
    let on = true;
    void Promise.all([proxyChecks(scene, s.specs(), nameOf), s.ready()]).then(([c]) => on && setProxies([...c, ...lutChecks(scene, s.lutTables()), ...fontChecks(scene, s.fontBytes())]));
    return () => { on = false; };
  }, [scene]);

  const montage = useMemo(() => (f.kind === 'audio' ? [] : checkMontage({ doc, sequenceId: seq.id, ranges: chosen, missingLetters: (font, text) => s.book?.lacks(font, text) ?? [] })), [doc, seq, chosen, f.kind, s]);
  const checks = [
    ...checkExport({ doc, sequenceId: seq.id, ranges: chosen, settings: full, stateOf: (id) => s.fileState(id) }),
    // Пустые места окно считает само одной строкой, субтитры без вшивания в файл не попадут.
    ...montage.filter((p) => p.rule !== 'CH-01' && (settings.captions || p.rule !== 'CH-06')),
    ...(f.kind === 'audio' ? [] : (proxies ?? [])),
  ].sort((a, b) => Number(b.level === 'stop') - Number(a.level === 'stop'));
  const encodes = !f.video || !codecs || codecs.includes(f.video);
  const stopped = (runner: 'browser' | 'server') => checks.some((c) => c.level === 'stop' && (c.runner ?? runner) === runner);
  const ready = valid && chosen.length > 0 && name.trim() !== '' && !sending;

  const go = async (runner: 'browser' | 'server') => {
    setError(null);
    setSending(true);
    try {
      try {
        localStorage.setItem(`export:${project.id}`, JSON.stringify({ preset, settings }));
      } catch {
        // без хранилища просто не запомним
      }
      await s.ready();
      const jobs = makeJobs(s, project, seq, settings, chosen, name.trim(), proxies?.some((c) => c.key === 'proxy') ?? false);
      if (runner === 'browser') enqueue(jobs);
      else {
        await s.doc.settled();
        for (const j of jobs) {
          await createExport(project.id, { id: j.id, runner, name: j.name, version: s.doc.version, sequenceId: seq.id, from: j.from, to: j.to, settings });
        }
      }
      s.ui.setState({ dialog: { kind: 'exports' } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      void queries.invalidateQueries({ queryKey: exportKeys.list(project.id) });
      setSending(false);
    }
  };

  return (
    <div className="-m-1 grid max-h-[75vh] gap-6 overflow-y-auto p-1 pr-3">
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label={t('name')} value={name} maxLength={150} onChange={(e) => setName(e.target.value)} />
        <PresetPicker project={project} value={preset} settings={settings} onPick={(id, x) => { setPreset(id); setSettings(x); }} onError={(e) => setError(errorText(e))} />
        <SelectField label={t('range')} value={range} onChange={(e) => setRange(e.target.value as RangeKind)}>
          {(['all', 'marks', 'selection', 'markers'] as const).map((k) => (
            <option key={k} value={k} disabled={!ranges[k].length}>{t(`ranges.${k}`, { count: ranges[k].length })}</option>
          ))}
        </SelectField>
      </div>
      <Settings settings={settings} change={change} seq={seq} codecs={codecs} />
      <div className="grid gap-2">
        <p className="tabular-nums">
          {[f.kind !== 'audio' && `${full.width}×${full.height}, ${Math.round((full.fps.num / full.fps.den) * 1000) / 1000} fps`, formatTimecode(Math.round(seconds * SECOND), seq.fps),
            size && t('about', { size: formatSize(size * (settings.stems && f.kind === 'audio' ? Math.max(1, seq.trackOrder.filter((x) => seq.tracks[x]!.kind === 'audio').length) : 1), locale) }), f.video && `${(videoBitrate(full) / 1e6).toFixed(1)} ${t('mbps')}`]
            .filter(Boolean).join(', ')}
        </p>
        {!chosen.length && <p className="text-bad">{t('nothing')}</p>}
        <Checks checks={checks} onSeek={(at) => { s.seek(at); s.ui.setState({ dialog: null }); }} />
        {valid && chosen.length > 0 && <Measure key={`${range}${f.kind}${settings.sound}`} scene={scene} range={chosen[0]!} picture={f.kind !== 'audio'} sound={f.audio !== null && (f.kind === 'audio' || settings.sound)} />}
      </div>
      <FormError>{error}</FormError>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!ready || !encodes || stopped('browser')} onClick={() => void go('browser')}>{t('here')}</Button>
        <Button disabled={!ready || !f.server || stopped('server')} onClick={() => void go('server')}>{t('onServer')}</Button>
        <Button variant="quiet" className="ml-auto" onClick={() => s.ui.setState({ dialog: { kind: 'exports' } })}>{t('list')}</Button>
        <p className="w-full text-sm text-muted">{!encodes ? t('cannotEncode') : t('hereHint')}</p>
      </div>
    </div>
  );
}

function PresetPicker({ project, value, settings, onPick, onError }: {
  project: Project; value: string; settings: ExportSettings; onPick: (id: string, s: ExportSettings) => void; onError: (e: unknown) => void;
}) {
  const t = useTranslations('export');
  const app = useTranslations('app');
  const queries = useQueryClient();
  const presets = usePresets(project.workspaceId);
  const [naming, setNaming] = useState<{ shared: boolean } | null>(null);
  const [name, setName] = useState('');
  const own = presets.data?.find((p) => p.id === value);
  const refresh = () => queries.invalidateQueries({ queryKey: exportKeys.presets(project.workspaceId) });
  const save = async () => {
    if (!name.trim()) return;
    try {
      const p = await addPreset(project.workspaceId, { name: name.trim(), shared: naming!.shared, settings });
      await refresh();
      onPick(p.id, settings);
      setNaming(null);
    } catch (e) {
      onError(e);
    }
  };
  if (naming) {
    return (
      <div className="flex items-end gap-1">
        <div className="min-w-0 flex-1"><TextField label={t('presetName')} value={name} autoFocus maxLength={100} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') { e.preventDefault(); setNaming(null); } }} /></div>
        <Button className="min-h-10" onClick={() => void save()}>{app('save')}</Button>
      </div>
    );
  }
  return (
    <div className="flex items-end gap-1">
      <div className="min-w-0 flex-1">
        <SelectField label={t('preset')} value={value} onChange={(e) => {
          const id = e.target.value;
          const p = id in EXPORT_PRESETS ? EXPORT_PRESETS[id as keyof typeof EXPORT_PRESETS] : presets.data?.find((x) => x.id === id)?.settings;
          if (p) onPick(id, p);
        }}>
          <option value="">{t('custom')}</option>
          <optgroup label={t('builtin')}>{EXPORT_PRESET_KEYS.map((k) => <option key={k} value={k}>{t(`presets.${k}`)}</option>)}</optgroup>
          {(['mine', 'shared'] as const).map((g) => {
            const list = presets.data?.filter((p) => p.shared === (g === 'shared')) ?? [];
            return list.length > 0 && <optgroup key={g} label={t(g)}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>;
          })}
        </SelectField>
      </div>
      <Menu label={t('presetMenu')} items={[
        { label: t('saveMine'), onSelect: () => { setName(''); setNaming({ shared: false }); } },
        { label: t('saveShared'), onSelect: () => { setName(''); setNaming({ shared: true }); } },
        ...(own ? [{ label: t('removePreset'), danger: true, onSelect: () => void removePreset(project.workspaceId, own.id).then(refresh).then(() => onPick('', settings), onError) }] : []),
      ]} />
    </div>
  );
}

function Settings({ settings: x, change, seq, codecs }: { settings: ExportSettings; change: (p: Partial<ExportSettings>) => void; seq: Sequence; codecs: string[] | null }) {
  const t = useTranslations('export');
  const f = EXPORT_FORMATS[x.format];
  const picture = f.kind !== 'audio';
  const spoken = Object.values(seq.tracks).some((k) => k.kind === 'caption');
  const known = x.width === null && x.height === null ? 'sequence' : x.width === null && HEIGHTS.includes(x.height as never) ? String(x.height) : 'custom';
  const [custom, setCustom] = useState(false);
  const size = custom ? 'custom' : known;
  const full = resolveExport(x, seq);
  const fps = x.fps ? (FRAME_RATE_KEYS.find((k) => FRAME_RATES[k].num * x.fps!.den === x.fps!.num * FRAME_RATES[k].den) ?? `${x.fps.num}/${x.fps.den}`) : 'sequence';
  const number = (v: string) => Math.round(Number(v.replace(',', '.')));
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <SelectField label={t('format')} value={x.format} onChange={(e) => change({ format: e.target.value as ExportSettings['format'] })}>
        {(['video', 'animation', 'audio'] as const).map((k) => (
          <optgroup key={k} label={t(`kinds.${k}`)}>
            {EXPORT_FORMAT_KEYS.filter((i) => EXPORT_FORMATS[i].kind === k).map((i) => <option key={i} value={i}>{t(`formats.${i}`)}{EXPORT_FORMATS[i].video && codecs && !codecs.includes(EXPORT_FORMATS[i].video!) ? ` (${t('serverOnly')})` : ''}</option>)}
          </optgroup>
        ))}
      </SelectField>
      {picture && (
        <>
          <SelectField label={t('size')} value={size} onChange={(e) => {
            const v = e.target.value;
            setCustom(v === 'custom');
            change(v === 'sequence' ? { width: null, height: null } : v === 'custom' ? { width: full.width, height: full.height } : { width: null, height: Number(v) });
          }}>
            <option value="sequence">{t('asSequence', { value: `${seq.width}×${seq.height}` })}</option>
            {HEIGHTS.map((h) => <option key={h} value={h}>{resolveExport({ ...x, width: null, height: h }, seq).width}×{h}</option>)}
            <option value="custom">{t('customSize')}</option>
          </SelectField>
          <SelectField label={t('fps')} value={fps} onChange={(e) => e.target.value in FRAME_RATES ? change({ fps: { ...FRAME_RATES[e.target.value as keyof typeof FRAME_RATES] } }) : e.target.value === '15/1' ? change({ fps: { num: 15, den: 1 } }) : change({ fps: null })}>
            <option value="sequence">{t('asSequence', { value: Math.round((seq.fps.num / seq.fps.den) * 1000) / 1000 })}</option>
            <option value="15/1">15</option>
            {FRAME_RATE_KEYS.map((k) => <option key={k} value={k}>{k}</option>)}
            {fps.includes('/') && fps !== '15/1' && <option value={fps}>{fps}</option>}
          </SelectField>
        </>
      )}
      {picture && size === 'custom' && (
        <>
          <TextField label={t('width')} inputMode="numeric" defaultValue={x.width ?? full.width} invalid={!exportSettingsSchema.shape.width.safeParse(x.width).success} hint={t('evenHint')} onChange={(e) => change({ width: number(e.target.value) })} />
          <TextField label={t('height')} inputMode="numeric" defaultValue={x.height ?? full.height} invalid={!exportSettingsSchema.shape.height.safeParse(x.height).success} hint={t('evenHint')} onChange={(e) => change({ height: number(e.target.value) })} />
        </>
      )}
      {picture && Math.abs(full.width / full.height / (seq.width / seq.height) - 1) > 0.01 && (
        <SelectField label={t('fit')} value={x.fit} onChange={(e) => change({ fit: e.target.value as 'fit' | 'fill' })}>
          <option value="fit">{t('fits.fit')}</option>
          <option value="fill">{t('fits.fill')}</option>
        </SelectField>
      )}
      {f.kind === 'video' && (
        <SelectField label={t('rate')} value={x.rate} onChange={(e) => change({ rate: e.target.value as ExportSettings['rate'], ...(x.rate === 'quality' ? { mbps: Math.min(400, Math.max(0.1, Math.round(videoBitrate(full) / 1e5) / 10)) } : {}) })}>
          {(['quality', 'vbr', 'cbr'] as const).map((r) => <option key={r} value={r}>{t(`rates.${r}`)}</option>)}
        </SelectField>
      )}
      {((f.kind === 'video' && x.rate === 'quality') || x.format === 'webp') && (
        <SelectField label={t('quality')} value={x.quality} onChange={(e) => change({ quality: e.target.value as ExportSettings['quality'] })}>
          {QUALITIES.map((q) => <option key={q} value={q}>{t(`qualities.${q}`)}</option>)}
        </SelectField>
      )}
      {f.kind === 'video' && x.rate !== 'quality' && (
        <TextField label={t('bitrate')} inputMode="decimal" defaultValue={x.mbps} invalid={!exportSettingsSchema.shape.mbps.safeParse(x.mbps).success} hint={t('bitrateHint')} onChange={(e) => change({ mbps: Number(e.target.value.replace(',', '.')) })} />
      )}
      {x.format === 'h264' && (
        <SelectField label={t('profile')} value={x.profile} onChange={(e) => change({ profile: e.target.value as ExportSettings['profile'] })}>
          <option value="auto">{t('auto')}</option>
          <option value="high">High</option><option value="main">Main</option><option value="baseline">Baseline</option>
        </SelectField>
      )}
      {f.kind === 'video' && (
        <SelectField label={t('gop')} value={String(x.gop)} onChange={(e) => change({ gop: Number(e.target.value) })}>
          {[...new Set([0.5, 1, 2, 5, 10, x.gop])].sort((a, b) => a - b).map((g) => <option key={g} value={g}>{t('gopValue', { value: g })}</option>)}
        </SelectField>
      )}
      {f.audio && x.format !== 'wav' && x.format !== 'flac' && (f.kind === 'audio' || x.sound) && (
        <SelectField label={t('audioRate')} value={String(x.audioKbps)} onChange={(e) => change({ audioKbps: Number(e.target.value) })}>
          {[...new Set([96, 128, 192, 256, 320, x.audioKbps])].sort((a, b) => a - b).map((k) => <option key={k} value={k}>{t('kbps', { value: k })}</option>)}
        </SelectField>
      )}
      {x.format === 'gif' && (
        <SelectField label={t('colors')} value={String(x.colors)} onChange={(e) => change({ colors: Number(e.target.value) })}>
          {[...new Set([32, 64, 128, 256, x.colors])].sort((a, b) => a - b).map((c) => <option key={c} value={c}>{c}</option>)}
        </SelectField>
      )}
      <div className="grid content-end gap-2 sm:col-span-3 sm:flex sm:flex-wrap sm:gap-x-6">
        {f.kind === 'video' && <Tick label={t('sound')} on={x.sound} set={(sound) => change({ sound })} />}
        {picture && spoken && <Tick label={t('captions')} on={x.captions} set={(captions) => change({ captions })} />}
        {f.alpha && <Tick label={t('alpha')} on={x.alpha} set={(alpha) => change({ alpha })} />}
        {f.kind === 'animation' && <Tick label={t('loop')} on={x.loop} set={(loop) => change({ loop })} />}
        {f.kind === 'audio' && <Tick label={t('stems')} on={x.stems} set={(stems) => change({ stems })} />}
      </div>
    </div>
  );
}

const Tick = ({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) => (
  <label className="flex items-center gap-2"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="size-4 accent-accent" />{label}</label>
);

function Checks({ checks, onSeek }: { checks: Problem[]; onSeek: (at: number) => void }) {
  const t = useTranslations('export');
  const s = useEditor();
  if (!checks.length) return null;
  return (
    <ul className="grid gap-1 text-sm">
      {checks.slice(0, 8).map((c, i) => (
        <li key={i} className={c.level === 'stop' ? 'text-bad' : 'text-accent'}>
          {t(`checks.${c.key}`, c.values)}
          {c.at !== undefined && <button type="button" className="ml-2 underline" onClick={() => onSeek(c.at!)}>{formatTimecode(c.at, s.sequence.fps)}</button>}
        </li>
      ))}
      {checks.length > 8 && <li className="text-muted">{t('moreChecks', { count: checks.length - 8 })}</li>}
    </ul>
  );
}

/** Громкость и пересвет считаются по кнопке: на длинном ролике это не мгновенно. */
function Measure({ scene, range, picture, sound }: { scene: Scene; range: Range; picture: boolean; sound: boolean }) {
  const t = useTranslations('export');
  const locale = useLocale();
  const s = useEditor();
  const [state, setState] = useState<'idle' | 'failed' | number | Measured>('idle');
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const start = () => {
    const { signal } = (abort.current = new AbortController());
    setState(0);
    s.ready().then(() => measureScene({ luts: s.lutTables(), fonts: s.fontBytes(), scene: { ...scene, layers: picture ? scene.layers : [], audio: sound ? scene.audio : [] }, sources: s.specs(), from: range.from, to: range.to, forceCopy: s.program?.forceCopy ?? false }, { signal, onProgress: setState }))
      .then(setState, (e: unknown) => { if (!(e instanceof DOMException)) { console.error(e); setState('failed'); } });
  };
  if (state === 'idle') return <button type="button" className="justify-self-start text-sm text-muted underline hover:text-text" onClick={start}>{t('measure')}</button>;
  if (state === 'failed') return <p className="text-sm text-bad">{t('measureFailed')}</p>;
  if (typeof state === 'number') return <p role="status" className="text-sm text-muted">{t('measuring', { percent: Math.round(state * 100) })}</p>;
  const n = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const lines: [boolean, string][] = [];
  if (sound) {
    if (state.lufs === null) lines.push([true, t('loudness.none')]);
    else lines.push([state.lufs < -24 || state.lufs > -9, t(state.lufs < -24 ? 'loudness.quiet' : state.lufs > -9 ? 'loudness.loud' : 'loudness.fine', { lufs: n(state.lufs) })]);
    if (state.peakDb > 0) lines.push([true, t('loudness.clip', { peak: n(state.peakDb) })]);
  }
  if (picture) lines.push([state.worst > 0.05, state.worst > 0.05 ? t('hot', { percent: Math.round(state.worst * 100), time: formatTimecode(state.worstAt, s.sequence.fps) }) : t('notHot')]);
  return <ul className="grid gap-1 text-sm">{lines.map(([bad, text]) => <li key={text} className={bad ? 'text-accent' : 'text-muted'}>{text}</li>)}</ul>;
}

// ---------- список ----------

type Entry = { id: string; name: string; createdAt: number; settings: ExportSettings; local: LocalExport | null; record: ExportRecord | null };

function ExportList({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const t = useTranslations('export');
  const app = useTranslations('app');
  const errorText = useErrorText();
  const s = useEditor();
  const queries = useQueryClient();
  const history = useExports(project.id);
  const jobs = useExportQueue((x) => x.jobs);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queries.invalidateQueries({ queryKey: exportKeys.list(project.id) });
  const statuses = jobs.map((j) => j.status).join();
  useEffect(() => { void refresh(); }, [statuses]);

  const mine = jobs.filter((j) => j.projectId === project.id);
  const local = new Map(mine.map((j) => [j.id, j]));
  const seen = new Set(history.data?.map((r) => r.id));
  const list: Entry[] = [
    ...mine.filter((j) => !seen.has(j.id)).toReversed().map((j) => ({ id: j.id, name: j.name, createdAt: j.startedAt || Date.now(), settings: j.settings, local: j, record: null })),
    ...(history.data ?? []).map((r) => ({ id: r.id, name: r.name, createdAt: Date.parse(r.createdAt), settings: r.settings, local: local.get(r.id) ?? null, record: r })),
  ];

  const act = async (f: () => Promise<unknown> | void) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    }
    void refresh();
  };
  /** Тот же экспорт, но с тем, что на таймлайне сейчас. */
  const repeat = async (e: Entry, runner: 'browser' | 'server') => {
    const from = e.local?.from ?? e.record!.from;
    const seq = s.doc.document.sequences[e.local?.sequence.id ?? e.record!.sequenceId];
    const to = seq && Math.min(sequenceEnd(seq), e.local?.to ?? e.record!.to);
    if (!seq || !to || to <= from) return setError(t('repeatGone'));
    if (runner === 'server') {
      await s.doc.settled();
      return void (await createExport(project.id, { id: crypto.randomUUID(), runner, name: e.name, version: s.doc.version, sequenceId: seq.id, from, to, settings: e.settings }));
    }
    await s.ready();
    enqueue(makeJobs(s, project, seq, { ...e.settings, stems: false }, [{ from, to, name: '' }], e.name, true));
  };

  return (
    <div className="grid gap-4">
      <FormError>{error ?? (history.error && errorText(history.error))}</FormError>
      {list.length === 0 && !history.isPending && <p className="py-8 text-center text-muted">{t('empty')}</p>}
      <ul className="grid max-h-[60vh] gap-px overflow-y-auto">
        {list.map((e) => <Item key={e.id} e={e} readOnly={readOnly} act={act} repeat={repeat} projectId={project.id} />)}
      </ul>
      <div className="flex gap-2">
        {!readOnly && <Button variant="primary" onClick={() => s.ui.setState({ dialog: { kind: 'export' } })}>{t('new')}</Button>}
        <Button onClick={() => s.ui.setState({ dialog: null })}>{app('close')}</Button>
      </div>
    </div>
  );
}

function Item({ e, readOnly, act, repeat, projectId }: { e: Entry; readOnly: boolean; act: (f: () => Promise<unknown> | void) => Promise<void>; repeat: (e: Entry, runner: 'browser' | 'server') => Promise<void>; projectId: string }) {
  const t = useTranslations('export');
  const locale = useLocale();
  const { local, record } = e;
  const server = record?.runner === 'server';
  const status = local?.status ?? (record!.status === 'queued' ? 'waiting' : record!.status);
  const live = status === 'waiting' || status === 'running';
  // Экспорт идёт в другой вкладке или на другом компьютере: управлять им отсюда нельзя.
  const elsewhere = live && !local && !server;
  const progress = local?.progress ?? record?.progress ?? 0;
  const size = local?.file?.size ?? record?.size;
  const started = local?.startedAt || Date.parse(record?.createdAt ?? '');
  const left = local && status === 'running' && progress > 0.02 ? Math.ceil((((Date.now() - started) / progress) * (1 - progress)) / 60_000) : null;
  const errorCode = local?.error ?? record?.error;
  const info = [
    t(`formats.${e.settings.format}`), server ? t('server') : t('browser'), record?.author, record && t('version', { version: record.version }),
    size ? formatSize(size, locale) : null, formatAgo(new Date(e.createdAt), new Date(), locale),
  ].filter(Boolean).join(', ');
  return (
    <li className="flex items-center gap-3 rounded-md bg-raised px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate">{e.name}</p>
        <p className="truncate text-sm text-muted">{info}</p>
        {status === 'running' && (
          <div className="mt-1.5 flex items-center gap-3">
            <progress value={progress} max={1} aria-label={e.name} className="h-1.5 flex-1 accent-accent" />
            <span className="text-sm text-muted tabular-nums">{Math.floor(progress * 100)}%{left !== null && `, ${t('left', { minutes: left })}`}</span>
          </div>
        )}
        {status === 'waiting' && <p className="text-sm text-muted">{t('waiting')}</p>}
        {status === 'canceled' && <p className="text-sm text-muted">{t('canceled')}</p>}
        {status === 'failed' && <p className="text-sm text-bad">{t(`errors.${errorCode ?? 'RENDER_FAILED'}`)}</p>}
      </div>
      {local?.file ? <Button className="bg-raised-hover" onClick={() => download(e.id)}>{t('download')}</Button>
        : record?.hasFile ? <Button className="bg-raised-hover" onClick={() => void act(async () => { location.assign(await exportUrl(projectId, e.id)); })}>{t('download')}</Button> : null}
      {live && !elsewhere && !readOnly && <Button onClick={() => void act(() => (local ? cancelLocal(e.id) : cancelExport(projectId, e.id)))}>{t('cancel')}</Button>}
      {!readOnly && !elsewhere && (
        <Menu label={t('actions', { name: e.name })} items={[
          ...(live && local && EXPORT_FORMATS[e.settings.format].server ? [{ label: t('moveToServer'), onSelect: () => void act(async () => { await repeat(e, 'server'); cancelLocal(e.id); }) }] : []),
          ...(!live ? [{ label: t('repeat'), onSelect: () => void act(() => repeat(e, server ? 'server' : 'browser')) }] : []),
          { label: t('remove'), danger: true, onSelect: () => void act(async () => { if (record) await removeExport(projectId, e.id); forgetLocal(e.id); }) },
        ]} />
      )}
    </li>
  );
}

/** Кнопка в шапке: показывает ход экспорта, пока окно закрыто. */
export function ExportButton({ projectId, readOnly }: { projectId: string; readOnly: boolean }) {
  const t = useTranslations('export');
  const s = useEditor();
  const jobs = useExportQueue((x) => x.jobs);
  const server = useExports(projectId).data?.find((e) => e.runner === 'server' && e.status === 'running');
  const run = jobs.find((j) => j.status === 'running');
  const progress = run?.progress ?? server?.progress;
  if (progress === undefined) {
    return <Button variant={readOnly ? 'plain' : 'primary'} className="min-h-7! px-3 text-sm" onClick={() => s.ui.setState({ dialog: { kind: readOnly ? 'exports' : 'export' } })}>{readOnly ? t('list') : t('button')}</Button>;
  }
  return <Button className="min-h-7! px-3 text-sm tabular-nums" onClick={() => s.ui.setState({ dialog: { kind: 'exports' } })}>{t('running', { percent: Math.floor(progress * 100) })}</Button>;
}
