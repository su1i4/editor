/**
 * Какие куски секвенции экспортировать (EX-08).
 * По маркерам: главы, а если их нет, то все маркеры. Маркер с длиной сам задаёт кусок, точка тянется до следующей.
 */
export function rangesOf(kind, { end, marks, selected, markers }) {
  const clip = (from, to, name) => (Math.min(to, end) > Math.max(0, from) ? [{ from: Math.max(0, from), to: Math.min(to, end), name }] : []);
  if (kind === 'marks') return marks.in === null && marks.out === null ? [] : clip(marks.in ?? 0, marks.out ?? end, '');
  if (kind === 'selection') return selected.length ? clip(Math.min(...selected.map((i) => i.start)), Math.max(...selected.map((i) => i.start + i.duration)), '') : [];
  if (kind === 'markers') {
    const chapters = markers.filter((m) => m.kind === 'chapter');
    const list = (chapters.length ? chapters : markers).toSorted((a, b) => a.at - b.at);
    return list.flatMap((m, i) => clip(m.at, m.duration > 0 ? m.at + m.duration : (list[i + 1]?.at ?? end), m.name));
  }
  return clip(0, end, '');
}

/** Участки без картинки. spans: видимые клипы в любом порядке. */
export function emptySpans(spans, from, to) {
  const out = [];
  let at = from;
  for (const s of spans.toSorted((a, b) => a.start - b.start)) {
    if (s.start >= to) break;
    if (s.start > at) out.push({ from: at, to: s.start });
    at = Math.max(at, s.start + s.duration);
  }
  if (at < to) out.push({ from: at, to });
  return out;
}
