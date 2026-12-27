import type { Key, Spot, Tick, TrackMode } from '@editor/schema';
import type { SourceSpec } from '../protocol';
import type { Box } from './faces';

/** Кадр клипа: время ключа и секунда исходника. */
export type Shot = { t: Tick; seconds: number };
export type VisionRequest =
  /** Первый кадр тот, на котором стоит маска. Назад: кадры идут в обратном порядке. outline: контур в долях клипа. */
  | { type: 'track'; source: SourceSpec; shots: Shot[]; mode: TrackMode; outline: Spot[] }
  | { type: 'points'; source: SourceSpec; shots: Shot[]; spots: Spot[] }
  | { type: 'camera'; source: SourceSpec; from: number; to: number }
  | { type: 'faces'; source: SourceSpec; shots: Shot[]; assets: string }
  | { type: 'person'; source: SourceSpec; from: number; to: number; assets: string };

/** Почему не вышло. Тексты лежат в переводах, vision.errors. */
export const VISION_ERRORS = ['NO_DETAIL', 'NO_MEDIA', 'NO_MODEL', 'FAILED'] as const;
export type VisionError = (typeof VISION_ERRORS)[number];

export type FoundFace = { /** Время ключа и рамка в долях клипа. */ boxes: { t: Tick; box: Box }[]; thumb: string; score: number };
export type VisionEvent =
  | { type: 'progress'; done: number; total: number }
  /** Где объект на этом кадре: преобразование для маски или сами точки. */
  | { type: 'step'; t: Tick; plane?: readonly number[]; spots?: number[] }
  | { type: 'tracked'; /** Преобразование из первого кадра в каждый. */ planes: { t: Tick; plane: readonly number[] }[]; lostAt: Tick | null }
  | { type: 'pointed'; points: { t: Tick; v: number[] }[]; lostAt: Tick | null }
  | { type: 'camera'; from: number; step: number; aspect: number; data: number[]; lost: number }
  | { type: 'faces'; faces: FoundFace[] }
  | { type: 'person'; file: Blob; from: number; device: 'gpu' | 'cpu' }
  | { type: 'error'; code: VisionError; message: string };
export type { Box, Key };
