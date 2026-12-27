'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { runBenchmark, type Report } from '@editor/engine';
import { runJob, startExport as exportInWorker } from '@editor/engine';
import { buildScene, probe, type MediaInfo } from '@editor/engine';
import { Player } from '@editor/engine';
import type { LabExport, PreviewStats } from '@editor/engine';
import type { Layer, Scene } from '@editor/engine';
import styles from './lab.module.css';
import { defaultExport, formatTimecode, frameDuration, resolveExport, type Tick } from '@editor/schema';

type Task = { label: string; progress: number };
type Project = { scene: Scene; mediaOf: MediaInfo[] };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

export function LabView() {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const proxies = useRef(new Map<File, File>());
  const abort = useRef<AbortController | null>(null);
  const playheadEl = useRef<HTMLDivElement>(null);
  const timecodeEl = useRef<HTMLOutputElement>(null);
  const projectRef = useRef<Project | null>(null);

  const [ready, setReady] = useState(false);
  const [project, setProject] = useState<Project | null>(null);
  const [selected, setSelected] = useState('v1');
  const [playing, setPlaying] = useState(false);
  const [useProxy, setUseProxy] = useState(true);
  const [proxyCount, setProxyCount] = useState(0);
  const [stats, setStats] = useState<PreviewStats | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [exported, setExported] = useState<{ url: string; size: number } | null>(null);
  const [copied, setCopied] = useState(false);

  projectRef.current = project;

  // Канвас создаётся вручную: отдать его воркеру можно только один раз за жизнь элемента.
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    host.current!.append(canvas);
    const p = new Player(canvas, new URLSearchParams(location.search).has('copy'));
    player.current = p;
    p.onStats = setStats;
    p.onPlaying = setPlaying;
    p.onFatal = setError;
    p.initialized.then(() => setReady(true));

    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const scene = projectRef.current?.scene;
      if (!scene) return;
      const t = p.position();
      if (playheadEl.current) playheadEl.current.style.left = `${(t / scene.duration) * 100}%`;
      if (timecodeEl.current) timecodeEl.current.textContent = formatTimecode(t, scene.fps);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      p.dispose();
      canvas.remove();
    };
  }, []);

  /** Одна тяжёлая задача за раз, с прогрессом, отменой и понятной ошибкой. */
  const run = useCallback(async (label: string, fn: (signal: AbortSignal) => Promise<void>) => {
    if (abort.current) return;
    const c = new AbortController();
    abort.current = c;
    setError(null);
    setTask({ label, progress: 0 });
    try {
      await fn(c.signal);
    } catch (e) {
      if (!isAbort(e)) setError(errorText(e));
    } finally {
      abort.current = null;
      setTask(null);
    }
  }, []);

  const loadPlayer = useCallback(async (p: Project) => {
    await player.current!.load(
      p.scene.layers.map((l, i) => ({
        id: l.id,
        original: p.mediaOf[i].file,
        proxy: proxies.current.get(p.mediaOf[i].file) ?? null,
      })),
      p.scene,
    );
  }, []);

  const openFiles = useCallback(
    async (files: File[]) => {
      const media = await Promise.all(files.slice(0, 3).map(probe));
      const next = buildScene(media);
      proxies.current.clear();
      setProxyCount(0);
      setReport(null);
      setStats(null);
      await loadPlayer(next);
      setProject(next);
      setSelected('v1');
      await player.current!.seek(0);
    },
    [loadPlayer],
  );

  const makeTestClip = (width: number, height: number) =>
    run(`Делаю тестовый ролик ${width}×${height}`, async (signal) => {
      const seconds = Number(new URLSearchParams(location.search).get('seconds')) || 32;
      const r = await runJob(
        { type: 'testClip', width, height, seconds },
        (progress) => setTask({ label: `Делаю тестовый ролик ${width}×${height}`, progress }),
        signal,
      );
      await openFiles([new File([r.buffer], `test-${height}p.mp4`, { type: r.mime })]);
    });

  const ensureProxies = useCallback(
    async (p: Project, onProgress: (v: number) => void, signal: AbortSignal) => {
      const todo = [...new Set(p.mediaOf)].filter((m) => !proxies.current.has(m.file));
      if (!todo.length) return { seconds: null, sourceSeconds: 0 };
      const t0 = performance.now();
      for (const [i, m] of todo.entries()) {
        const r = await runJob({ type: 'proxy', file: m.file }, (v) => onProgress((i + v) / todo.length), signal);
        proxies.current.set(m.file, new File([r.buffer], `proxy-${m.file.name}`, { type: r.mime }));
      }
      const seconds = (performance.now() - t0) / 1000;
      setProxyCount(proxies.current.size);
      const at = player.current!.position();
      await loadPlayer(p);
      await player.current!.seek(at, false);
      return { seconds, sourceSeconds: todo.reduce((s, m) => s + m.seconds, 0) };
    },
    [loadPlayer],
  );

  const exportRange = useCallback(
    async (p: Project, from: Tick, to: Tick, onProgress: (v: number) => void, signal: AbortSignal): Promise<LabExport> => {
      const r = await exportInWorker({
        scene: p.scene, from, to,
        sources: Object.fromEntries(p.scene.layers.map((l, i) => [l.id, { original: p.mediaOf[i].file, proxy: null }])),
        settings: resolveExport(defaultExport({ format: 'h264', rate: 'vbr', mbps: 12 }), p.scene),
        forceCopy: player.current!.forceCopy, allowProxy: false, fileName: `lab-${Date.now()}.mp4`,
      }, { onProgress, signal }).done;
      return { file: r.file, videoCodec: 'avc', audioCodec: 'aac', capture: r.capture, openFrames: r.openFrames };
    },
    [],
  );

  const startExport = () =>
    run('Экспорт', async (signal) => {
      const p = projectRef.current!;
      await player.current!.pause();
      const r = await exportRange(p, 0, p.scene.duration, (progress) => setTask({ label: 'Экспорт', progress }), signal);
      if (exported) URL.revokeObjectURL(exported.url);
      setExported({ url: URL.createObjectURL(r.file), size: r.file.size });
    });

  const startBenchmark = () =>
    run('Замер', async (signal) => {
      const p = projectRef.current!;
      const pl = player.current!;
      const q = new URLSearchParams(location.search);
      const num = (k: string) => Number(q.get(k)) || undefined;
      setReport(null);
      setCopied(false);
      try {
        setReport(
          await runBenchmark({
            player: pl,
            scene: p.scene,
            media: p.mediaOf.map((m) => `${m.width}×${m.height} ${m.codec}`),
            ensureProxies: (on) => ensureProxies(p, on, signal),
            exportRange: (from, to, on) => exportRange(p, from, to, on, signal),
            onStep: (label, progress) => setTask({ label, progress }),
            signal,
            playSeconds: num('play'),
            exportSeconds: num('export'),
            starts: num('starts'),
            seeks: num('seeks'),
          }),
        );
      } finally {
        pl.setUseProxy(useProxy);
        await pl.seek(0).catch(() => {});
      }
    });

  const toggle = useCallback(() => {
    const p = player.current;
    if (!p || !projectRef.current || abort.current) return;
    (p.playing ? p.pause() : p.play()).catch((e) => setError(errorText(e)));
  }, []);

  const seek = useCallback((t: Tick) => {
    const p = player.current;
    const scene = projectRef.current?.scene;
    if (!p || !scene || abort.current) return;
    const step = frameDuration(scene.fps);
    const last = scene.duration - step;
    p.seek(Math.round(Math.min(last, Math.max(0, t)) / step) * step).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, button, a, textarea') && e.code === 'Space') return;
      if ((e.target as HTMLElement).closest('input, textarea')) return;
      const scene = projectRef.current?.scene;
      if (!scene) return;
      const step = frameDuration(scene.fps) * (e.shiftKey ? 5 : 1);
      if (e.code === 'Space') toggle();
      else if (e.code === 'ArrowLeft') seek(player.current!.position() - step);
      else if (e.code === 'ArrowRight') seek(player.current!.position() + step);
      else if (e.code === 'Home') seek(0);
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [seek, toggle]);

  const patchLayer = (patch: Partial<Layer>) => {
    if (!project) return;
    const scene = {
      ...project.scene,
      layers: project.scene.layers.map((l) => (l.id === selected ? { ...l, ...patch } : l)),
    };
    setProject({ ...project, scene });
    player.current!.setScene(scene);
  };

  const busy = task !== null;
  const layer = project?.scene.layers.find((l) => l.id === selected);
  const lost = stats ? stats.dropped.decoder + stats.dropped.gpu + stats.dropped.thread : 0;

  return (
    <div
      className={styles.app}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        if (files.length && ready) void run('Открываю файлы', () => openFiles(files));
      }}
    >
      <header>
        <h1><a href="/projects">Editor</a>: замер скорости</h1>
        <div className="row">
          <label className={`btn ${busy || !ready ? 'off' : ''}`}>
            Открыть видео, до 3
            <input
              type="file"
              accept="video/*,.mkv"
              multiple
              disabled={busy || !ready}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) void run('Открываю файлы', () => openFiles(files));
              }}
            />
          </label>
          <button disabled={busy || !ready} onClick={() => makeTestClip(3840, 2160)}>Тестовый ролик 4K</button>
          <button disabled={busy || !ready} onClick={() => makeTestClip(1920, 1080)}>1080p</button>
        </div>
      </header>

      {error && (
        <div className="error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError(null)}>Закрыть</button>
        </div>
      )}

      <main>
        <section className="monitor">
          <div className="screen" ref={host}>
            {!project && !busy && !error && <p>Перетащите сюда видео или сделайте тестовый ролик</p>}
          </div>
          <div className="transport">
            <button className="play" disabled={!project || busy} onClick={toggle}>
              {playing ? 'Пауза' : 'Играть'}
            </button>
            <output ref={timecodeEl}>00:00:00:00</output>
            <label className="check">
              <input
                type="checkbox"
                checked={useProxy && proxyCount > 0}
                disabled={!proxyCount || busy}
                onChange={async (e) => {
                  const v = e.target.checked;
                  setUseProxy(v);
                  const p = player.current!;
                  const at = p.position();
                  await p.pause();
                  p.setUseProxy(v);
                  await p.seek(at);
                }}
              />
              Прокси
            </label>
            <span className="grow" />
            {stats && (
              <span className={lost ? 'warn' : 'muted'}>
                Пропущено {lost} из {stats.expected}
                {lost > 0 && ` (декодер ${stats.dropped.decoder}, GPU ${stats.dropped.gpu}, поток ${stats.dropped.thread})`}
              </span>
            )}
          </div>
        </section>

        <aside>
          <h2>{layer ? `Слой ${selected.toUpperCase()}` : 'Свойства'}</h2>
          {layer ? (
            <>
              <Slider label="Масштаб" min={0.1} max={2} value={layer.scale} reset={1} onChange={(scale) => patchLayer({ scale })} />
              <Slider label="По горизонтали" min={0} max={1} value={layer.x} reset={0.5} onChange={(x) => patchLayer({ x })} />
              <Slider label="По вертикали" min={0} max={1} value={layer.y} reset={0.5} onChange={(y) => patchLayer({ y })} />
              <Slider label="Прозрачность" min={0} max={1} value={layer.opacity} reset={1} onChange={(opacity) => patchLayer({ opacity })} />
              <Slider label="Громкость" min={0} max={1} value={layer.volume} reset={1} onChange={(volume) => patchLayer({ volume })} />
              <h3>Цвет</h3>
              <Slider label="Экспозиция" min={-3} max={3} value={layer.color.exposure} reset={0} onChange={(exposure) => patchLayer({ color: { ...layer.color, exposure } })} />
              <Slider label="Контраст" min={0.2} max={2} value={layer.color.contrast} reset={1} onChange={(contrast) => patchLayer({ color: { ...layer.color, contrast } })} />
              <Slider label="Насыщенность" min={0} max={2} value={layer.color.saturation} reset={1} onChange={(saturation) => patchLayer({ color: { ...layer.color, saturation } })} />
              <Slider label="Температура" min={-1} max={1} value={layer.color.temperature} reset={0} onChange={(temperature) => patchLayer({ color: { ...layer.color, temperature } })} />
              <p className="muted small">Двойной клик по ползунку сбрасывает значение</p>
            </>
          ) : (
            <p className="muted">Появятся, когда откроете видео</p>
          )}
        </aside>
      </main>

      {project && (
        <section className="timeline" aria-label="Дорожки">
          <div className="names">
            {[...project.scene.layers].reverse().map((l) => (
              <button key={l.id} aria-pressed={l.id === selected} onClick={() => setSelected(l.id)}>
                {l.id.toUpperCase()}
              </button>
            ))}
          </div>
          <div
            className="lanes"
            onPointerDown={(e) => {
              if (busy) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const r = e.currentTarget.getBoundingClientRect();
              seek(((e.clientX - r.left) / r.width) * project.scene.duration);
            }}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const r = e.currentTarget.getBoundingClientRect();
              seek(((e.clientX - r.left) / r.width) * project.scene.duration);
            }}
          >
            {[...project.scene.layers].reverse().map((l) => (
              <div key={l.id} className="lane">
                <div
                  className={`clip ${l.id === selected ? 'on' : ''}`}
                  style={{
                    left: `${(l.start / project.scene.duration) * 100}%`,
                    width: `${(l.duration / project.scene.duration) * 100}%`,
                  }}
                >
                  {l.name}
                </div>
              </div>
            ))}
            <div className="playhead" ref={playheadEl} />
          </div>
        </section>
      )}

      <section className="actions">
        {task ? (
          <div className="task">
            <span>{task.label}</span>
            <progress value={task.progress} max={1} />
            <span className="num">{Math.round(task.progress * 100)}%</span>
            <button onClick={() => abort.current?.abort(new DOMException('Отменено', 'AbortError'))}>Отменить</button>
          </div>
        ) : (
          <div className="row">
            <button className="primary" disabled={!project} onClick={startBenchmark}>Запустить замер</button>
            <button
              disabled={!project || proxyCount > 0}
              onClick={() =>
                run('Делаю прокси', async (signal) => {
                  await ensureProxies(projectRef.current!, (progress) => setTask({ label: 'Делаю прокси', progress }), signal);
                })
              }
            >
              {proxyCount ? 'Прокси готовы' : 'Сделать прокси'}
            </button>
            <button disabled={!project} onClick={startExport}>Экспорт MP4</button>
            {exported && (
              <a className="btn" href={exported.url} download="stage0-export.mp4">
                Скачать, {(exported.size / 1e6).toFixed(1)} МБ
              </a>
            )}
          </div>
        )}
        <p className="muted small">
          Во время замера не переключайте вкладку: в фоне браузер замедляет картинку, и цифры будут неверными.
        </p>
      </section>

      {report && (
        <section className="report">
          <div className="row">
            <h2>Результат</h2>
            <span className="grow" />
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(report.text);
                  setCopied(true);
                } catch {
                  setError('Браузер не дал скопировать. Выделите текст отчёта вручную.');
                }
              }}
            >
              {copied ? 'Скопировано' : 'Скопировать отчёт'}
            </button>
          </div>
          <table>
            <thead>
              <tr><th>Показатель</th><th>Получилось</th><th>Цель</th><th>Итог</th></tr>
            </thead>
            <tbody>
              {report.rows.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td className="num">{r.value}</td>
                  <td className="muted">{r.target}</td>
                  <td className={r.ok === null ? 'muted' : r.ok ? 'good' : 'bad'}>
                    {r.ok === null ? '' : r.ok ? 'Да' : 'Нет'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <details>
            <summary>Отчёт текстом</summary>
            <pre>{report.text}</pre>
          </details>
        </section>
      )}
    </div>
  );
}

function Slider(p: { label: string; min: number; max: number; value: number; reset: number; onChange: (v: number) => void }) {
  return (
    <label className="slider">
      <span>{p.label}</span>
      <output>{p.value.toFixed(2)}</output>
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={0.01}
        value={p.value}
        onChange={(e) => p.onChange(e.target.valueAsNumber)}
        onDoubleClick={() => p.onChange(p.reset)}
      />
    </label>
  );
}
