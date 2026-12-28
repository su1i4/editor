import type { SegmentKind, ShotMeta } from '@editor/schema';
import type { Query } from './index.js';

export type SegmentRow = { id: string; assetId: string; kind: SegmentKind; number: number; from: number; to: number; text: string; quality: number | null; meta: ShotMeta & { speaker?: number; words?: [number, number]; kind?: string; db?: number } };
const COLUMNS = `s.id, s.asset_id AS "assetId", s.kind, s.number, s.start_tick::float8 AS "from", s.end_tick::float8 AS "to", s.text, s.quality, s.meta`;
/** Только файлы этого проекта: по нему и проверен доступ. */
const FROM = `FROM media_segments s JOIN project_assets p ON p.asset_id = s.asset_id AND p.project_id = $1`;

export const segmentsOf = (q: Query, projectId: string, kinds: SegmentKind[], assetIds?: string[]) =>
  q<SegmentRow>(`SELECT ${COLUMNS} ${FROM} WHERE s.kind = ANY($2) ${assetIds ? 'AND s.asset_id = ANY($3::uuid[])' : ''} ORDER BY s.asset_id, s.kind, s.number`, [projectId, kinds, ...(assetIds ? [assetIds] : [])]);

/**
 * Запрос для поиска по словам. Окончания у русского и кыргызского меняются, поэтому длинные слова ищем по началу:
 * «свадьбой» найдёт «свадьба», «балдарга» найдёт «балдар».
 */
export function wordsQuery(text: string): string {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const useful = words.filter((w) => w.length > 2 || /\d/.test(w));
  return [...new Set((useful.length ? useful : words).map((w) => (w.length > 7 ? w.slice(0, -3) : w.length > 5 ? w.slice(0, -2) : w.length > 3 ? w.slice(0, -1) : w)))].slice(0, 12).map((w) => `${w}:*`).join(' | ');
}

/** AI-07. По словам и по смыслу, списки сливаются по местам: так не нужно сравнивать несравнимые оценки. */
export async function searchMaterial(q: Query, o: { projectId: string; query: string; vector: number[] | null; kinds: SegmentKind[]; limit: number }): Promise<SegmentRow[]> {
  const words = wordsQuery(o.query);
  const [byWord, byMeaning] = await Promise.all([
    words ? q<SegmentRow>(`SELECT ${COLUMNS} ${FROM} WHERE s.kind = ANY($2) AND s.words @@ to_tsquery('simple', $3) ORDER BY ts_rank(s.words, to_tsquery('simple', $3)) DESC, s.id LIMIT 60`, [o.projectId, o.kinds, words]) : [],
    o.vector ? q<SegmentRow>(`SELECT ${COLUMNS} ${FROM} WHERE s.kind = ANY($2) AND s.vector IS NOT NULL ORDER BY s.vector <=> $3::vector, s.id LIMIT 60`, [o.projectId, o.kinds, `[${o.vector.join(',')}]`]) : [],
  ]);
  const score = new Map<string, { row: SegmentRow; score: number }>();
  for (const list of [byWord, byMeaning]) list.forEach((row, n) => { const x = score.get(row.id) ?? { row, score: 0 }; x.score += 1 / (20 + n); score.set(row.id, x); });
  return [...score.values()].sort((a, b) => b.score - a.score).slice(0, o.limit).map((x) => x.row);
}
