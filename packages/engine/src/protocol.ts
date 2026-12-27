import type { AdapterSummary } from './renderer';
import type { Scene } from './scene';
import type { MediaLocation } from './source';

/** Где лежит файл. Пока выгрузки нет, это файл с диска, потом прокси по ссылке. */
export type SourceSpec = { original: MediaLocation | null; proxy: MediaLocation | null; image?: boolean; /** Поправка цветовой метки, 3×4 (CC-02). */ color?: number[] };
import type { Lut, Tick } from '@editor/schema';
import type { FontBytes } from './text/fonts';
import type { ScopeKind } from './scopes';
import type { ViewMode } from './shaders';

export type Luts = Record<string, Lut>;

/** Момент в общем для всех потоков времени: timeOrigin + now. */
export const wallNow = () => performance.timeOrigin + performance.now();

export type PreviewStats = {
  expected: number;
  shown: number;
  dropped: { decoder: number; gpu: number; thread: number };
  gpuMs: number;
  openFrames: number;
  peakFrames: number;
  clockErrorMs: number;
  /** Во сколько раз уменьшена картинка при игре: 1, 0.5, 0.25, 0.125. */
  quality: number;
};

export type PreviewRequest =
  | { type: 'init'; canvas: OffscreenCanvas; forceCopy: boolean }
  | { type: 'sources'; sources: Record<string, SourceSpec> }
  /** Открыть все файлы сразу и сообщить об ошибке. Обычно они открываются по мере надобности. */
  | { type: 'openAll'; reqId: number }
  | { type: 'scene'; scene: Scene }
  | { type: 'lut'; id: string; lut: Lut }
  | { type: 'font'; key: string; bytes: ArrayBuffer }
  /** canvas передаётся один раз. kind null: приборы закрыты. */
  | { type: 'scopes'; canvas?: OffscreenCanvas; kind: ScopeKind | null }
  | { type: 'view'; view: ViewMode }
  | { type: 'useProxy'; value: boolean }
  /** Доля от полного разрешения во время игры. 0: подбирать самому. */
  | { type: 'quality'; value: number }
  | { type: 'prepare'; reqId: number; tick: Tick }
  | { type: 'start'; tick: Tick; at: number; rate: number; end: Tick }
  | { type: 'clock'; tick: Tick; at: number }
  | { type: 'pause'; reqId: number }
  | { type: 'seek'; reqId: number; tick: Tick; refine: boolean }
  | { type: 'flush'; reqId: number };

export type PreviewEvent =
  | { type: 'initialized'; adapter: AdapterSummary; path: 'external' | 'texture' }
  | { type: 'reply'; reqId: number; error?: string; shown?: boolean; openFrames?: number }
  | { type: 'firstFrame'; at: number }
  | { type: 'stats'; stats: PreviewStats }
  | { type: 'ended' }
  | { type: 'fatal'; message: string };

export type JobRequest =
  | { type: 'proxy'; file: File }
  /** Сколько стоит каждый эффект на этой видеокарте (FX-04). */
  | { type: 'loads'; forceCopy: boolean }
  | { type: 'testClip'; width: number; height: number; seconds: number }
  | { type: 'still'; scene: Scene; tick: Tick; sources: Record<string, SourceSpec>; luts?: Luts; fonts?: FontBytes; forceCopy: boolean };

export type JobResult = {
  buffer: ArrayBuffer;
  mime: string;
  videoCodec: string;
  audioCodec: string | null;
  /** Как кадр попал в кодировщик: сразу из канваса или чтением из памяти GPU. */
  capture: 'canvas' | 'readback' | null;
  openFrames: number;
};

export type JobEvent =
  | { type: 'progress'; value: number }
  | { type: 'loads'; ms: Record<string, number> }
  | ({ type: 'done' } & JobResult)
  | { type: 'error'; message: string };
